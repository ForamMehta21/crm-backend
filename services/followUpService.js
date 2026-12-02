/**
 * Daily follow-up automation and call notifications.
 *
 * - Daily digest (08:00 IST): picks 5 random open leads that were not picked in the
 *   last 7 days, lists today's scheduled calls, notifies every admin in-app and by email.
 * - Call reminders (every 5 min): notifies the assigned agent (or the admins when the
 *   lead is unassigned) about 15 minutes before a scheduled call.
 *
 * Runs separately for every active business (tenant): each business gets its own picks, its own
 * admins are notified and emails go out through its own Gmail settings.
 *
 * Every step is idempotent (unique keys in job_runs, follow_up_picks and notifications), so it
 * is safe to run from node-cron, from the catch-up on startup, from the notifications
 * API, and from an external pinger at the same time.
 */
const { prisma, basePrisma, isDbConnected } = require('../config/db');
const { DEFAULT_TENANT_ID, runAsTenant } = require('../config/tenantContext');
const { buildConfig, listActiveTenants } = require('./tenantConfig');
const { toApi } = require('../db/serialize');
const { ADMIN_NAME_EMAIL, sel } = require('../db/includes');
const {
  istParts, istDateKey, istDateKeyDaysAgo, getTodayRangeIST, isMidnightIST, formatTimeIST,
} = require('../utils/dateIST');
const { sendDailyDigestEmail, sendCallReminderEmail } = require('../utils/emailService');

const DAILY_PICK_COUNT = 5;
const NO_REPEAT_DAYS = 7;
const DIGEST_HOUR_IST = 8;
const REMINDER_LEAD_MINUTES = 15;
// A reminder found late (server was asleep) is still sent if the call started at most this long ago
const REMINDER_GRACE_MINUTES = 10;
// Notifications older than this are deleted (replaces the MongoDB TTL index)
const NOTIFICATION_RETENTION_DAYS = 90;

// Leads in these statuses are never picked for random follow-up.
// 'booed someware else' is the old misspelling, kept until scripts/fixLeadStatusTypo.js has run.
const CLOSED_STATUSES = [
  'unqualified',
  'booked',
  'booked somewhere else',
  'booed someware else',
  'site visit planned',
];

const DAILY_JOB = 'daily-followup-digest';

// Unique constraint violation (was MongoDB error 11000)
const isDuplicateKey = (err) => err && err.code === 'P2002';
const dbReady = () => isDbConnected();

// Admins of the current business (queries run inside runAsTenant, so they are scoped)
const getAdmins = () => prisma.admin.findMany({ where: { role: 'admin' }, select: sel('name', 'email') });

// Goyam keeps the job key it had before tenants existed, so today's digest is not sent twice
const digestKey = (tenantId, dateKey) => (tenantId === DEFAULT_TENANT_ID ? dateKey : `${dateKey}:${tenantId}`);

/**
 * Runs fn(config) for one business (tenantId) or for every active business, each inside its own
 * tenant context. One business failing does not stop the others.
 * Returns the single result for one business, or { [business name]: result } for all.
 */
const perTenant = async (tenantId, label, fn) => {
  if (tenantId) {
    const tenant = await basePrisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) return { skipped: 'business not found' };
    return runAsTenant(tenant.id, () => fn(buildConfig(tenant)));
  }
  const results = {};
  for (const tenant of await listActiveTenants()) {
    try {
      results[tenant.name] = await runAsTenant(tenant.id, () => fn(buildConfig(tenant)));
    } catch (err) {
      console.error(`[FollowUps] ${label} failed for ${tenant.name}:`, err.message);
      results[tenant.name] = { error: err.message };
    }
  }
  return results;
};

const LEAD_DIGEST_SELECT = {
  ...sel('fullName', 'phoneNumber', 'leadStatus', 'nextCallDate', 'assignedToId'),
  assignedTo: ADMIN_NAME_EMAIL,
};

// Inserts a notification; returns null when one with the same dedupeKey already exists
const createNotification = async ({ recipient, leads = [], ...doc }) => {
  try {
    return await prisma.notification.create({
      data: {
        ...doc,
        recipientId: recipient,
        leads: { create: [...new Set(leads)].map((leadId, position) => ({ leadId, position })) },
      },
    });
  } catch (err) {
    if (isDuplicateKey(err)) return null;
    throw err;
  }
};

/**
 * Picks today's random follow-up leads. Reuses today's picks if they already exist
 * (for example after a crash halfway through the job).
 */
const pickDailyFollowUps = async ({ tenantId, dateKey, excludeLeadIds = [] }) => {
  const existing = await prisma.followUpPick.findMany({ where: { dateKey }, select: { leadId: true } });
  if (existing.length > 0) return existing.map((p) => p.leadId);

  // Picked on any of the last 7 IST days, today included, so a lead picked on a Monday
  // can come back no earlier than the next Monday
  const sinceKey = istDateKeyDaysAgo(NO_REPEAT_DAYS - 1);
  const recent = await prisma.followUpPick.findMany({
    where: { dateKey: { gte: sinceKey } },
    select: { leadId: true },
    distinct: ['leadId'],
  });
  const exclude = [...recent.map((p) => p.leadId), ...excludeLeadIds];

  // Random sample of open leads (was MongoDB $sample). A lead with no status counts as open.
  const sampled = await prisma.$queryRaw`
    SELECT id FROM leads
    WHERE tenant_id = ${tenantId}
      AND NOT (id = ANY(${exclude}::varchar[]))
      AND (lead_status IS NULL OR NOT (lead_status = ANY(${CLOSED_STATUSES}::text[])))
    ORDER BY random()
    LIMIT ${DAILY_PICK_COUNT}`;

  const leadIds = sampled.map((l) => l.id);
  if (leadIds.length === 0) return [];

  await prisma.followUpPick.createMany({
    data: leadIds.map((leadId) => ({ leadId, dateKey })),
    skipDuplicates: true,
  });

  // Another run may have inserted picks at the same moment; today's stored picks are the truth
  const stored = await prisma.followUpPick.findMany({ where: { dateKey }, select: { leadId: true } });
  return stored.map((p) => p.leadId);
};

/**
 * Runs the morning digest for the current IST day, once per business.
 * `force` skips the 08:00 check (used by the admin "run now" button).
 * `tenantId` limits it to one business; without it every active business is processed.
 */
const runDailyDigest = async ({ force = false, tenantId = null } = {}) => {
  if (!dbReady()) return { skipped: 'database not connected' };

  const now = new Date();
  if (!force && istParts(now).hours < DIGEST_HOUR_IST) return { skipped: 'before 08:00 IST' };

  return perTenant(tenantId, 'Daily digest', (config) => runTenantDigest(config, now));
};

// The digest for the business whose context is active
const runTenantDigest = async (config, now) => {
  const dateKey = istDateKey(now);
  const key = digestKey(config.tenantId, dateKey);

  try {
    await prisma.jobRun.create({ data: { job: DAILY_JOB, key } });
  } catch (err) {
    if (isDuplicateKey(err)) return { skipped: 'already ran today', dateKey };
    throw err;
  }

  try {
    const { start, end } = getTodayRangeIST(now);
    const calls = (await prisma.lead.findMany({
      where: { nextCallDate: { gte: start, lte: end } },
      select: LEAD_DIGEST_SELECT,
      orderBy: [{ nextCallDate: 'asc' }, { id: 'asc' }],
    })).map((l) => toApi('Lead', l));

    const followUpIds = await pickDailyFollowUps({
      tenantId: config.tenantId,
      dateKey,
      excludeLeadIds: calls.map((c) => c._id),
    });
    const followUps = (await prisma.lead.findMany({
      where: { id: { in: followUpIds } },
      select: LEAD_DIGEST_SELECT,
    })).map((l) => toApi('Lead', l));

    const admins = await getAdmins();

    for (const admin of admins) {
      if (followUps.length > 0) {
        await createNotification({
          recipient: admin.id,
          type: 'daily_followup',
          title: `Today's ${followUps.length} follow-up${followUps.length === 1 ? '' : 's'}`,
          message: followUps.map((l) => l.fullName || l.phoneNumber).join(', '),
          leads: followUps.map((l) => l._id),
          dateKey,
          dedupeKey: `daily_followup:${admin.id}:${dateKey}`,
        });
      }
      if (calls.length > 0) {
        await createNotification({
          recipient: admin.id,
          type: 'call_today',
          title: `${calls.length} call${calls.length === 1 ? '' : 's'} scheduled today`,
          message: calls
            .map((l) => `${l.fullName || l.phoneNumber}${isMidnightIST(l.nextCallDate) ? '' : ` at ${formatTimeIST(l.nextCallDate)}`}`)
            .join(', '),
          leads: calls.map((l) => l._id),
          dateKey,
          dedupeKey: `call_today:${admin.id}:${dateKey}`,
        });
      }
    }

    const summary = { dateKey, followUps: followUps.length, calls: calls.length, admins: admins.length };
    await prisma.jobRun.update({
      where: { job_key: { job: DAILY_JOB, key } },
      data: { status: 'done', summary },
    });
    console.log(`[FollowUps] Daily digest done for ${config.tenantName} ${dateKey}:`, summary);

    // Email is best effort: a mail failure must not undo the in-app notifications
    const to = config.email.notifyEmail
      ? config.email.notifyEmail.split(',').map((s) => s.trim())
      : admins.map((a) => a.email);
    sendDailyDigestEmail({ to, followUps, calls, mail: config.email }).catch((err) =>
      console.error('[FollowUps] Digest email failed:', err.message));

    return summary;
  } catch (err) {
    // Release today's claim so the next tick can retry
    await prisma.jobRun.deleteMany({ where: { job: DAILY_JOB, key } }).catch(() => {});
    throw err;
  }
};

/**
 * Sends a reminder for each call starting within the next 15 minutes.
 * Calls stored at exactly midnight IST have no real time and get no reminder.
 */
const runCallReminders = async ({ tenantId = null } = {}) => {
  if (!dbReady()) return { sent: 0, skipped: 'database not connected' };
  return perTenant(tenantId, 'Call reminders', runTenantCallReminders);
};

const runTenantCallReminders = async (config) => {
  const now = Date.now();
  const leads = (await prisma.lead.findMany({
    where: {
      nextCallDate: {
        gte: new Date(now - REMINDER_GRACE_MINUTES * 60 * 1000),
        lte: new Date(now + REMINDER_LEAD_MINUTES * 60 * 1000),
      },
    },
    select: LEAD_DIGEST_SELECT,
  })).map((l) => toApi('Lead', l));

  const due = leads.filter((l) => !isMidnightIST(l.nextCallDate));
  if (due.length === 0) return { sent: 0 };

  let admins = null;
  let sent = 0;

  for (const lead of due) {
    let recipients;
    if (lead.assignedTo) {
      recipients = [lead.assignedTo];
    } else {
      admins = admins || (await getAdmins()).map((a) => toApi('Admin', a));
      recipients = admins;
    }

    const time = formatTimeIST(lead.nextCallDate);

    for (const recipient of recipients) {
      const created = await createNotification({
        recipient: recipient._id,
        type: 'call_reminder',
        title: `Call at ${time}: ${lead.fullName || lead.phoneNumber}`,
        message: `${lead.phoneNumber}${lead.leadStatus ? ` · ${lead.leadStatus}` : ''}`,
        leads: [lead._id],
        dateKey: istDateKey(lead.nextCallDate),
        // Includes the call time, so rescheduling a call gives it a fresh reminder
        dedupeKey: `call_reminder:${recipient._id}:${lead._id}:${lead.nextCallDate.getTime()}`,
      });

      if (created) {
        sent += 1;
        sendCallReminderEmail({ to: recipient.email, lead, mail: config.email }).catch((err) =>
          console.error('[FollowUps] Call reminder email failed:', err.message));
      }
    }
  }

  if (sent > 0) console.log(`[FollowUps] Sent ${sent} call reminder(s) for ${config.tenantName}`);
  return { sent };
};

/**
 * Deletes notifications older than 90 days (the MongoDB TTL index used to do this).
 */
const cleanupOldNotifications = async () => {
  if (!dbReady()) return { deleted: 0 };
  const cutoff = new Date(Date.now() - NOTIFICATION_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const { count } = await prisma.notification.deleteMany({ where: { createdAt: { lt: cutoff } } });
  if (count > 0) console.log(`[FollowUps] Deleted ${count} notification(s) older than ${NOTIFICATION_RETENTION_DAYS} days`);
  return { deleted: count };
};

/**
 * Runs whatever is due: today's digest if it was missed, plus call reminders.
 * Throttled in-process so frequent callers (the bell polling every minute) stay cheap.
 */
let lastTickAt = 0;
let tickInFlight = null;
const TICK_THROTTLE_MS = 60 * 1000;

const runDueJobs = async ({ throttle = true } = {}) => {
  if (tickInFlight) return tickInFlight;
  if (throttle && Date.now() - lastTickAt < TICK_THROTTLE_MS) return { skipped: 'throttled' };
  lastTickAt = Date.now();

  tickInFlight = (async () => {
    const result = {};
    try {
      result.digest = await runDailyDigest();
    } catch (err) {
      console.error('[FollowUps] Daily digest failed:', err.message);
      result.digest = { error: err.message };
    }
    try {
      result.reminders = await runCallReminders();
    } catch (err) {
      console.error('[FollowUps] Call reminders failed:', err.message);
      result.reminders = { error: err.message };
    }
    return result;
  })();

  try {
    return await tickInFlight;
  } finally {
    tickInFlight = null;
  }
};

/**
 * Marks a lead's follow-up pick for today as done. Called when someone comments on
 * or updates a picked lead; does nothing if the lead was not picked today.
 */
const markFollowUpDone = async (leadId, adminId) => {
  if (!leadId) return null;
  return prisma.followUpPick.updateMany({
    where: { leadId: String(leadId), dateKey: istDateKey(), done: false },
    data: { done: true, doneAt: new Date(), doneById: adminId || null },
  });
};

module.exports = {
  CLOSED_STATUSES,
  DAILY_PICK_COUNT,
  NO_REPEAT_DAYS,
  pickDailyFollowUps,
  runDailyDigest,
  runCallReminders,
  runDueJobs,
  cleanupOldNotifications,
  markFollowUpDone,
};
