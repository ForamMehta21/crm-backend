const crypto = require('crypto');
const asyncHandler = require('express-async-handler');
const { prisma } = require('../config/db');
const { toApi, many } = require('../db/serialize');
const { LEAD_SUMMARY, ADMIN_NAME } = require('../db/includes');
const { istDateKey } = require('../utils/dateIST');
const { runDueJobs, runDailyDigest, runCallReminders } = require('../services/followUpService');

// notification.leads populated with 'fullName phoneNumber email leadStatus nextCallDate assignedTo'
const LEADS_POPULATED = {
  leads: { orderBy: { position: 'asc' }, select: { leadId: true, position: true, lead: LEAD_SUMMARY } },
};
const LEADS_IDS = { leads: { orderBy: { position: 'asc' }, select: { leadId: true, position: true } } };

// GET /api/notifications?limit=20&page=1&unread=true
const getNotifications = asyncHandler(async (req, res) => {
  // Opening the CRM also catches up on missed jobs (the host may have slept through 08:00).
  // Throttled to once a minute inside the service.
  await runDueJobs().catch(() => {});

  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);

  const where = { recipientId: req.admin.id };
  if (req.query.unread === 'true') where.read = false;

  const [data, total, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
      include: LEADS_POPULATED,
    }),
    prisma.notification.count({ where }),
    prisma.notification.count({ where: { recipientId: req.admin.id, read: false } }),
  ]);

  res.json({ success: true, data: many('Notification', data), total, page, pages: Math.ceil(total / limit), unreadCount });
});

// PATCH /api/notifications/:id/read
const markRead = asyncHandler(async (req, res) => {
  const { count } = await prisma.notification.updateMany({
    where: { id: req.params.id, recipientId: req.admin.id },
    data: { read: true, readAt: new Date() },
  });
  if (count === 0) {
    res.status(404);
    throw new Error('Notification not found');
  }
  const notification = await prisma.notification.findUnique({ where: { id: req.params.id }, include: LEADS_IDS });
  res.json({ success: true, data: toApi('Notification', notification) });
});

// PATCH /api/notifications/read-all
const markAllRead = asyncHandler(async (req, res) => {
  const result = await prisma.notification.updateMany({
    where: { recipientId: req.admin.id, read: false },
    data: { read: true, readAt: new Date() },
  });
  res.json({ success: true, updated: result.count });
});

// GET /api/notifications/followups/today — today's random follow-up leads (admins only)
const getTodayFollowUps = asyncHandler(async (req, res) => {
  const dateKey = istDateKey();
  const picks = await prisma.followUpPick.findMany({
    where: { dateKey },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { lead: LEAD_SUMMARY, doneBy: ADMIN_NAME },
  });

  const data = many('FollowUpPick', picks).filter((p) => p.lead);
  res.json({
    success: true,
    dateKey,
    total: data.length,
    done: data.filter((p) => p.done).length,
    data,
  });
});

// PATCH /api/notifications/followups/:id — body { done: true|false }
const setFollowUpDone = asyncHandler(async (req, res) => {
  const done = req.body.done !== false;
  const existing = await prisma.followUpPick.findUnique({ where: { id: req.params.id }, select: { id: true } });

  if (!existing) {
    res.status(404);
    throw new Error('Follow-up not found');
  }

  const pick = await prisma.followUpPick.update({
    where: { id: existing.id },
    data: done
      ? { done: true, doneAt: new Date(), doneById: req.admin.id }
      : { done: false, doneAt: null, doneById: null },
    include: { doneBy: ADMIN_NAME },
  });
  res.json({ success: true, data: toApi('FollowUpPick', pick) });
});

// POST /api/notifications/run-now — admin: run today's digest now (even before 08:00) and check reminders
const runNow = asyncHandler(async (req, res) => {
  // A business admin runs it for their business; the super admin for the selected one, or all
  const digest = await runDailyDigest({ force: true, tenantId: req.tenantId });
  const reminders = await runCallReminders({ tenantId: req.tenantId });
  res.json({ success: true, digest, reminders });
});

// GET|POST /api/notifications/cron?key=CRON_SECRET (or header x-cron-secret)
// For an external pinger (for example cron-job.org every 5 minutes): wakes a sleeping
// server and runs whatever is due. Disabled unless CRON_SECRET is set.
const cronTick = asyncHandler(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  const given = String(req.get('x-cron-secret') || req.query.key || '');
  const ok = secret
    && given.length === secret.length
    && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(secret));
  if (!ok) {
    res.status(404);
    throw new Error('Not found');
  }
  const result = await runDueJobs({ throttle: false });
  res.json({ success: true, ...result });
});

module.exports = {
  getNotifications,
  markRead,
  markAllRead,
  getTodayFollowUps,
  setFollowUpDone,
  runNow,
  cronTick,
};
