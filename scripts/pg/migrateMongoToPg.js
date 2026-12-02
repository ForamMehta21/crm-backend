/**
 * Copies every MongoDB collection into PostgreSQL.
 *
 *   node scripts/pg/migrateMongoToPg.js --dry-run   # audit only: reads MongoDB, writes nothing anywhere but a report
 *   node scripts/pg/migrateMongoToPg.js             # copy into the DATABASE_URL database
 *
 * Guarantees:
 *  - MongoDB is only read, never written.
 *  - Original ids and createdAt/updatedAt are kept exactly; values are copied as stored (no trimming/fixing).
 *  - Every original document is also stored untouched in the `mongo_archive` table (canonical Extended JSON),
 *    including collections and fields the app does not know about.
 *  - Re-runnable: rows that already exist are skipped, never overwritten or duplicated.
 *  - Anything that could not be copied as-is (missing required value, duplicate phone number, a reference to
 *    a record that no longer exists) is listed in scripts/pg/reports/migration-*.json. The full original
 *    document is still in mongo_archive.
 */
const crypto = require('crypto');
const { EJSON } = require('mongodb').BSON;
const { prisma } = require('../../config/db');
const { DEFAULT_TENANT_ID } = require('../../config/tenantContext');

// Everything in MongoDB belongs to the first business, Goyam Consultancy (see TENANTS-PLAN.md)
const TENANT_TABLES = new Set(['admin', 'lead', 'builder', 'investor', 'waTemplate', 'waCampaign', 'waOptOut']);
const { COLLECTIONS, connectMongo, hex, toPlain, toDate, writeReport } = require('./lib');

const DRY_RUN = process.argv.includes('--dry-run');
const BATCH = 500;

const report = {
  startedAt: new Date().toISOString(),
  dryRun: DRY_RUN,
  source: {},
  inserted: {},
  alreadyPresent: {},
  skipped: [],        // rows that could not be inserted (still in mongo_archive)
  nulledRefs: [],     // references to missing records, stored as NULL
  droppedRefs: [],    // array entries pointing to missing records (lead categories, notification leads)
  coerced: [],        // values whose type had to change (e.g. budget stored as text)
  defaultsApplied: {}, // missing fields filled with the old Mongoose default
  unknownFields: {},  // fields present in MongoDB but not in the schema (kept in mongo_archive)
  unknownCollections: [],
};

const skip = (collection, id, reason) => {
  report.skipped.push({ collection, id, reason });
  return false;
};
// keeps a row only if `ok`, otherwise reports it as skipped
const keepIf = (ok, collection, id, reason) => (ok ? true : skip(collection, id, reason));

// missing field filled with the old Mongoose default (what the app already showed for it)
const withDefault = (field, value) => {
  report.defaultsApplied[field] = (report.defaultsApplied[field] || 0) + 1;
  return value;
};

const KNOWN_FIELDS = {
  admins: ['_id', '__v', 'email', 'password', 'role', 'name', 'createdAt', 'updatedAt'],
  propertytypes: ['_id', '__v', 'name', 'description', 'category', 'createdAt', 'updatedAt'],
  propertyconditions: ['_id', '__v', 'name', 'description', 'createdAt', 'updatedAt'],
  landmarks: ['_id', '__v', 'name', 'city', 'area', 'description', 'createdAt', 'updatedAt'],
  builders: ['_id', '__v', 'name', 'number', 'companyName', 'runningProjects', 'upcomingProjects', 'completedProjects', 'remarks', 'createdAt', 'updatedAt'],
  investors: ['_id', '__v', 'name', 'number', 'details', 'createdAt', 'updatedAt'],
  leads: ['_id', '__v', 'leadType', 'fullName', 'phoneNumber', 'email', 'city', 'budget', 'ref', 'propertyType', 'propertyCategory',
    'propertyCondition', 'preferredLocation', 'landmark', 'leadStatus', 'assignedTo', 'createdBy', 'remarks', 'nextCallDate',
    'purposeOfBuying', 'propertyPreference', 'ageOfProperty', 'timelineToBuy', 'comments', 'createdAt', 'updatedAt'],
  notifications: ['_id', '__v', 'recipient', 'type', 'title', 'message', 'leads', 'dateKey', 'dedupeKey', 'read', 'readAt', 'createdAt', 'updatedAt'],
  followuppicks: ['_id', '__v', 'lead', 'dateKey', 'done', 'doneAt', 'doneBy', 'createdAt', 'updatedAt'],
  jobruns: ['_id', '__v', 'job', 'key', 'status', 'summary', 'createdAt', 'updatedAt'],
  watemplates: ['_id', '__v', 'metaTemplateId', 'name', 'language', 'category', 'status', 'components', 'variables', 'syncedAt', 'createdAt', 'updatedAt'],
  wacampaigns: ['_id', '__v', 'name', 'templateId', 'variableMapping', 'filters', 'scheduledAt', 'status', 'stats', 'createdBy', 'createdAt', 'updatedAt'],
  wamessagelogs: ['_id', '__v', 'campaignId', 'leadId', 'phone', 'renderedMessage', 'metaMessageId', 'status', 'failedReason',
    'sentAt', 'deliveredAt', 'readAt', 'repliedAt', 'createdAt', 'updatedAt'],
  waoptouts: ['_id', '__v', 'phone', 'leadId', 'reason', 'optedOutAt', 'createdAt', 'updatedAt'],
};

// ---- value helpers ---------------------------------------------------------------------------

const str = (v) => (v === null || v === undefined ? null : typeof v === 'string' ? v : String(toPlain(v)));

const num = (collection, id, field, v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(toPlain(v));
  if (Number.isNaN(n)) {
    report.coerced.push({ collection, id, field, from: toPlain(v), to: null });
    return null;
  }
  if (typeof v !== 'number') report.coerced.push({ collection, id, field, from: toPlain(v), to: n });
  return n;
};

const date = (collection, id, field, v) => {
  const d = toDate(v);
  if (d === undefined) {
    report.coerced.push({ collection, id, field, from: toPlain(v), to: null });
    return null;
  }
  return d;
};

const int = (v) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : 0);

const strArray = (v) => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v])
  .filter((x) => x !== null && x !== undefined)
  .map((x) => str(x));

const timestamps = (collection, doc) => {
  const created = date(collection, hex(doc._id), 'createdAt', doc.createdAt)
    // Very old docs without timestamps: the ObjectId holds the creation time
    || (doc._id && doc._id.getTimestamp ? doc._id.getTimestamp() : new Date());
  const updated = date(collection, hex(doc._id), 'updatedAt', doc.updatedAt) || created;
  return { createdAt: created, updatedAt: updated };
};

// Reference to another collection; NULL (and reported) if that record does not exist
const ref = (ids, collection, id, field, v, target) => {
  const h = hex(v);
  if (!h) return null;
  if (!ids[target].has(h)) {
    report.nulledRefs.push({ collection, id, field, missing: h, target });
    return null;
  }
  return h;
};

// ---- load + insert ---------------------------------------------------------------------------

const loadAll = async (db, name) => {
  const docs = await db.collection(name).find({}).sort({ _id: 1 }).toArray();
  report.source[name] = docs.length;
  const known = KNOWN_FIELDS[name];
  if (known) {
    for (const doc of docs) {
      for (const k of Object.keys(doc)) {
        if (!known.includes(k)) {
          report.unknownFields[name] = report.unknownFields[name] || {};
          report.unknownFields[name][k] = (report.unknownFields[name][k] || 0) + 1;
        }
      }
    }
  }
  return docs;
};

const ID_RE = /^[0-9a-f]{24}$/;

// Inserts rows (skipping ones that already exist) and reports rows rejected by a unique constraint
const insertRows = async (table, collection, rows, { idField = 'id', delegate } = {}) => {
  const valid = [];
  for (const row of rows) {
    if (TENANT_TABLES.has(table)) row.tenantId = DEFAULT_TENANT_ID;
    if (idField && !ID_RE.test(row[idField])) {
      skip(collection, row[idField], 'id is not a 24-char ObjectId hex string');
      continue;
    }
    valid.push(row);
  }
  if (DRY_RUN) {
    report.inserted[table] = (report.inserted[table] || 0) + valid.length;
    return;
  }
  const model = delegate || prisma[table];
  for (let i = 0; i < valid.length; i += BATCH) {
    const batch = valid.slice(i, i + BATCH);
    const { count } = await model.createMany({ data: batch, skipDuplicates: true });
    report.inserted[table] = (report.inserted[table] || 0) + count;
    if (count < batch.length && idField) {
      const ids = batch.map((r) => r[idField]);
      const present = new Set((await model.findMany({ where: { [idField]: { in: ids } }, select: { [idField]: true } }))
        .map((r) => r[idField]));
      const notInserted = batch.length - count;
      // Rows whose id is present but were not inserted now = migrated by an earlier run
      const already = ids.filter((id) => present.has(id)).length - count;
      report.alreadyPresent[table] = (report.alreadyPresent[table] || 0) + Math.max(already, 0);
      for (const id of ids) {
        if (!present.has(id)) skip(collection, id, 'unique value already used by another row (e.g. duplicate phone number / email / name)');
      }
      if (notInserted < 0) throw new Error('unexpected insert count');
    } else if (count < batch.length) {
      report.alreadyPresent[table] = (report.alreadyPresent[table] || 0) + (batch.length - count);
    }
  }
};

// Unique values must not collide; in a dry run we detect duplicates ourselves
const checkUnique = (collection, docs, field, normalize = (v) => v) => {
  if (!DRY_RUN) return; // a real run reports these from the database insert itself
  const seen = new Map();
  for (const doc of docs) {
    const v = doc[field];
    if (v === null || v === undefined) continue;
    const key = normalize(v);
    if (seen.has(key)) {
      report.skipped.push({
        collection, id: hex(doc._id), reason: `DUPLICATE ${field} "${v}" (also on ${seen.get(key)}); only the first is kept as a row`,
        dryRunDetected: true,
      });
    } else {
      seen.set(key, hex(doc._id));
    }
  }
};

// ---- main ------------------------------------------------------------------------------------

const run = async () => {
  if (!DRY_RUN && !process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const { client, db } = await connectMongo();
  console.log(`Reading MongoDB database "${db.databaseName}"${DRY_RUN ? ' (DRY RUN — nothing will be written)' : ''}`);

  try {
    const existing = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    const known = new Set(Object.values(COLLECTIONS));
    report.unknownCollections = existing.filter((n) => !known.has(n) && !n.startsWith('system.'));

    const C = COLLECTIONS;
    const docs = {};
    for (const name of Object.values(C)) docs[name] = existing.includes(name) ? await loadAll(db, name) : [];

    // ids that exist, per target collection (to detect references to deleted records)
    const ids = Object.fromEntries(Object.values(C).map((name) => [name, new Set(docs[name].map((d) => hex(d._id)))]));

    // 0. The business all MongoDB data belongs to (normally created by the tenants migration)
    if (!DRY_RUN) {
      await prisma.tenant.upsert({
        where: { id: DEFAULT_TENANT_ID },
        create: { id: DEFAULT_TENANT_ID, name: 'Goyam Consultancy', slug: 'goyam-consultancy' },
        update: {},
      });
    }

    // 1. Raw archive of EVERY collection (including unknown ones)
    let archived = 0;
    for (const name of [...Object.values(C).filter((n) => existing.includes(n)), ...report.unknownCollections]) {
      const all = docs[name] || await db.collection(name).find({}).toArray();
      if (!docs[name]) report.source[name] = all.length;
      const rows = all.map((d) => ({
        collection: name,
        mongoId: d._id === undefined ? '' : (hex(d._id) || ''),
        doc: JSON.parse(EJSON.stringify(d, { relaxed: false })),
      }));
      if (!DRY_RUN) {
        for (let i = 0; i < rows.length; i += BATCH) {
          const { count } = await prisma.mongoArchive.createMany({ data: rows.slice(i, i + BATCH), skipDuplicates: true });
          archived += count;
        }
      } else {
        archived += rows.length;
      }
    }
    report.inserted.mongo_archive = archived;
    console.log(`Archived ${archived} raw document(s) into mongo_archive`);

    // 2. Admins
    checkUnique(C.admins, docs[C.admins], 'email');
    await insertRows('admin', C.admins, docs[C.admins].map((d) => {
      const id = hex(d._id);
      if (!d.email || !d.password || !d.name) skip(C.admins, id, 'missing email, password or name');
      return {
        id, email: str(d.email), password: str(d.password),
        role: d.role === undefined ? withDefault('admins.role', 'agent') : str(d.role), name: str(d.name),
        ...timestamps(C.admins, d),
      };
    }).filter((r) => r.email && r.password && r.name));

    // 3. Lookups
    checkUnique(C.propertyTypes, docs[C.propertyTypes], 'name');
    await insertRows('propertyType', C.propertyTypes, docs[C.propertyTypes].map((d) => ({
      id: hex(d._id), name: str(d.name), description: str(d.description), category: str(d.category), ...timestamps(C.propertyTypes, d),
    })).filter((r) => keepIf(r.name, C.propertyTypes, r.id, 'missing name')));

    checkUnique(C.propertyConditions, docs[C.propertyConditions], 'name');
    await insertRows('propertyCondition', C.propertyConditions, docs[C.propertyConditions].map((d) => ({
      id: hex(d._id), name: str(d.name), description: str(d.description), ...timestamps(C.propertyConditions, d),
    })).filter((r) => keepIf(r.name, C.propertyConditions, r.id, 'missing name')));

    await insertRows('landmark', C.landmarks, docs[C.landmarks].map((d) => ({
      id: hex(d._id), name: str(d.name) ?? '', city: str(d.city) ?? '', area: str(d.area) ?? '',
      description: str(d.description), ...timestamps(C.landmarks, d),
    })));

    await insertRows('builder', C.builders, docs[C.builders].map((d) => ({
      id: hex(d._id), name: str(d.name) ?? '', number: str(d.number) ?? '', companyName: str(d.companyName) ?? '',
      runningProjects: strArray(d.runningProjects), upcomingProjects: strArray(d.upcomingProjects),
      completedProjects: strArray(d.completedProjects), remarks: str(d.remarks), ...timestamps(C.builders, d),
    })));

    await insertRows('investor', C.investors, docs[C.investors].map((d) => ({
      id: hex(d._id), name: str(d.name) ?? '', number: str(d.number) ?? '', details: str(d.details), ...timestamps(C.investors, d),
    })));

    // 4. Leads (+ property categories + comments)
    checkUnique(C.leads, docs[C.leads], 'phoneNumber');
    const leadRows = [];
    const categoryRows = [];
    const commentRows = [];
    for (const d of docs[C.leads]) {
      const id = hex(d._id);
      if (d.phoneNumber === null || d.phoneNumber === undefined) {
        skip(C.leads, id, 'missing phoneNumber (required, unique)');
        continue;
      }
      leadRows.push({
        id,
        leadType: str(d.leadType),
        fullName: str(d.fullName),
        phoneNumber: str(d.phoneNumber),
        email: str(d.email),
        city: str(d.city),
        budget: num(C.leads, id, 'budget', d.budget),
        ref: str(d.ref),
        propertyType: str(d.propertyType),
        propertyConditionId: ref(ids, C.leads, id, 'propertyCondition', d.propertyCondition, C.propertyConditions),
        preferredLocation: str(d.preferredLocation),
        landmarkId: ref(ids, C.leads, id, 'landmark', d.landmark, C.landmarks),
        leadStatus: d.leadStatus === undefined ? withDefault('leads.leadStatus', 'New') : str(d.leadStatus),
        assignedToId: ref(ids, C.leads, id, 'assignedTo', d.assignedTo, C.admins),
        createdById: ref(ids, C.leads, id, 'createdBy', d.createdBy, C.admins),
        remarks: str(d.remarks),
        nextCallDate: date(C.leads, id, 'nextCallDate', d.nextCallDate),
        purposeOfBuying: str(d.purposeOfBuying),
        propertyPreference: str(d.propertyPreference),
        ageOfProperty: str(d.ageOfProperty),
        timelineToBuy: str(d.timelineToBuy),
        ...timestamps(C.leads, d),
      });

      const cats = Array.isArray(d.propertyCategory) ? d.propertyCategory : d.propertyCategory ? [d.propertyCategory] : [];
      const seen = new Set();
      cats.forEach((c) => {
        const cid = hex(c);
        if (!cid) return;
        if (!ids[C.propertyTypes].has(cid)) {
          report.droppedRefs.push({ collection: C.leads, id, field: 'propertyCategory', missing: cid });
          return;
        }
        if (seen.has(cid)) {
          report.droppedRefs.push({ collection: C.leads, id, field: 'propertyCategory', duplicate: cid });
          return;
        }
        seen.add(cid);
        categoryRows.push({ leadId: id, propertyTypeId: cid, position: seen.size - 1 });
      });

      (Array.isArray(d.comments) ? d.comments : []).forEach((c, position) => {
        // Mongoose always gave comments an _id; if one is missing, derive a stable one so re-runs don't duplicate it
        const cid = hex(c._id) || crypto.createHash('md5').update(`${id}:comment:${position}`).digest('hex').slice(0, 24);
        commentRows.push({
          id: cid,
          leadId: id,
          text: str(c.text) ?? '',
          addedById: ref(ids, C.leads, id, `comments.${position}.addedBy`, c.addedBy, C.admins),
          addedAt: date(C.leads, id, `comments.${position}.addedAt`, c.addedAt) || timestamps(C.leads, d).createdAt,
          position,
        });
      });
    }
    await insertRows('lead', C.leads, leadRows);

    // Only children of leads that are now in Postgres
    const leadIdsInPg = DRY_RUN
      ? new Set(leadRows.map((r) => r.id))
      : new Set((await prisma.lead.findMany({ select: { id: true } })).map((r) => r.id));
    await insertRows('leadPropertyCategory', C.leads, categoryRows.filter((r) => leadIdsInPg.has(r.leadId)), { idField: null });
    await insertRows('leadComment', C.leads, commentRows.filter((r) => leadIdsInPg.has(r.leadId)));

    // 5. WhatsApp
    await insertRows('waTemplate', C.waTemplates, docs[C.waTemplates].map((d) => ({
      id: hex(d._id),
      metaTemplateId: str(d.metaTemplateId) ?? hex(d._id),
      name: str(d.name) ?? '',
      language: str(d.language) ?? 'en',
      category: str(d.category) ?? '',
      status: str(d.status) ?? 'PENDING',
      components: toPlain(d.components) ?? [],
      variables: strArray(d.variables),
      syncedAt: date(C.waTemplates, hex(d._id), 'syncedAt', d.syncedAt) || timestamps(C.waTemplates, d).createdAt,
      ...timestamps(C.waTemplates, d),
    })));

    await insertRows('waCampaign', C.waCampaigns, docs[C.waCampaigns].map((d) => {
      const id = hex(d._id);
      const f = d.filters || {};
      const filters = { status: strArray(f.status), propertyType: strArray(f.propertyType) };
      ['budgetMin', 'budgetMax'].forEach((k) => {
        if (f[k] !== undefined && f[k] !== null) filters[k] = num(C.waCampaigns, id, `filters.${k}`, f[k]);
      });
      ['dateFrom', 'dateTo'].forEach((k) => {
        if (f[k] !== undefined && f[k] !== null) filters[k] = toPlain(f[k]);
      });
      const s = d.stats || {};
      return {
        id,
        name: str(d.name) ?? '',
        templateId: ref(ids, C.waCampaigns, id, 'templateId', d.templateId, C.waTemplates),
        variableMapping: toPlain(d.variableMapping) ?? {},
        filters,
        filterAssignedToId: ref(ids, C.waCampaigns, id, 'filters.assignedTo', f.assignedTo, C.admins),
        scheduledAt: date(C.waCampaigns, id, 'scheduledAt', d.scheduledAt),
        status: str(d.status) ?? 'DRAFT',
        statsTotal: int(s.total), statsSent: int(s.sent), statsDelivered: int(s.delivered),
        statsRead: int(s.read), statsFailed: int(s.failed), statsReplied: int(s.replied),
        createdById: ref(ids, C.waCampaigns, id, 'createdBy', d.createdBy, C.admins),
        ...timestamps(C.waCampaigns, d),
      };
    }));

    await insertRows('waMessageLog', C.waMessageLogs, docs[C.waMessageLogs].map((d) => {
      const id = hex(d._id);
      const campaignId = hex(d.campaignId);
      if (!campaignId || !ids[C.waCampaigns].has(campaignId)) {
        skip(C.waMessageLogs, id, `campaign ${campaignId} does not exist`);
        return null;
      }
      return {
        id,
        campaignId,
        leadId: ref(ids, C.waMessageLogs, id, 'leadId', d.leadId, C.leads),
        phone: str(d.phone) ?? '',
        renderedMessage: str(d.renderedMessage),
        metaMessageId: str(d.metaMessageId),
        status: str(d.status) ?? 'PENDING',
        failedReason: str(d.failedReason),
        sentAt: date(C.waMessageLogs, id, 'sentAt', d.sentAt),
        deliveredAt: date(C.waMessageLogs, id, 'deliveredAt', d.deliveredAt),
        readAt: date(C.waMessageLogs, id, 'readAt', d.readAt),
        repliedAt: date(C.waMessageLogs, id, 'repliedAt', d.repliedAt),
        ...timestamps(C.waMessageLogs, d),
      };
    }).filter(Boolean));

    checkUnique(C.waOptOuts, docs[C.waOptOuts], 'phone');
    await insertRows('waOptOut', C.waOptOuts, docs[C.waOptOuts].map((d) => {
      const id = hex(d._id);
      const ts = timestamps(C.waOptOuts, d);
      return {
        id,
        phone: str(d.phone) ?? '',
        leadId: ref(ids, C.waOptOuts, id, 'leadId', d.leadId, C.leads),
        reason: str(d.reason) ?? 'User sent STOP',
        optedOutAt: date(C.waOptOuts, id, 'optedOutAt', d.optedOutAt) || ts.createdAt,
        ...ts,
      };
    }));

    // 6. Jobs, follow-ups, notifications
    await insertRows('jobRun', C.jobRuns, docs[C.jobRuns].map((d) => ({
      id: hex(d._id), job: str(d.job) ?? '', key: str(d.key) ?? '', status: str(d.status) ?? 'running',
      summary: d.summary === undefined || d.summary === null ? undefined : toPlain(d.summary),
      ...timestamps(C.jobRuns, d),
    })));

    await insertRows('followUpPick', C.followUpPicks, docs[C.followUpPicks].map((d) => {
      const id = hex(d._id);
      const leadId = hex(d.lead);
      if (!leadId || !leadIdsInPg.has(leadId)) {
        skip(C.followUpPicks, id, `lead ${leadId} does not exist (pick was already hidden in the app)`);
        return null;
      }
      return {
        id, leadId, dateKey: str(d.dateKey) ?? '', done: Boolean(d.done),
        doneAt: date(C.followUpPicks, id, 'doneAt', d.doneAt),
        doneById: ref(ids, C.followUpPicks, id, 'doneBy', d.doneBy, C.admins),
        ...timestamps(C.followUpPicks, d),
      };
    }).filter(Boolean));

    const notificationLinks = [];
    await insertRows('notification', C.notifications, docs[C.notifications].map((d) => {
      const id = hex(d._id);
      const recipientId = hex(d.recipient);
      if (!recipientId || !ids[C.admins].has(recipientId)) {
        skip(C.notifications, id, `recipient ${recipientId} does not exist`);
        return null;
      }
      const seen = new Set();
      (Array.isArray(d.leads) ? d.leads : []).forEach((l) => {
        const lid = hex(l);
        if (!lid) return;
        if (!leadIdsInPg.has(lid)) {
          report.droppedRefs.push({ collection: C.notifications, id, field: 'leads', missing: lid });
          return;
        }
        if (seen.has(lid)) return;
        seen.add(lid);
        notificationLinks.push({ notificationId: id, leadId: lid, position: seen.size - 1 });
      });
      return {
        id, recipientId, type: str(d.type) ?? '', title: str(d.title) ?? '', message: str(d.message) ?? '',
        dateKey: str(d.dateKey) ?? '', dedupeKey: str(d.dedupeKey) ?? `migrated:${id}`,
        read: Boolean(d.read), readAt: date(C.notifications, id, 'readAt', d.readAt),
        ...timestamps(C.notifications, d),
      };
    }).filter(Boolean));
    const notifIdsInPg = DRY_RUN
      ? new Set(notificationLinks.map((r) => r.notificationId))
      : new Set((await prisma.notification.findMany({ select: { id: true } })).map((r) => r.id));
    await insertRows('notificationLead', C.notifications,
      notificationLinks.filter((r) => notifIdsInPg.has(r.notificationId)), { idField: null });
  } finally {
    await client.close();
  }

  report.finishedAt = new Date().toISOString();
  const file = writeReport(DRY_RUN ? 'audit' : 'migration', report);

  console.log('\nSource documents per collection:');
  console.table(report.source);
  console.log(`Rows ${DRY_RUN ? 'that would be ' : ''}inserted per table:`);
  console.table(report.inserted);
  if (Object.keys(report.alreadyPresent).length) {
    console.log('Already present from an earlier run (left untouched):');
    console.table(report.alreadyPresent);
  }
  console.log(`Skipped rows (kept in mongo_archive): ${report.skipped.length}`);
  console.log(`References to missing records stored as NULL: ${report.nulledRefs.length}`);
  console.log(`Array references to missing records dropped: ${report.droppedRefs.length}`);
  console.log(`Values with changed type: ${report.coerced.length}`);
  console.log(`Fields not in the schema (kept in mongo_archive): ${JSON.stringify(report.unknownFields)}`);
  if (report.unknownCollections.length) console.log(`Unknown collections (archived only): ${report.unknownCollections.join(', ')}`);
  console.log(`\nFull report: ${file}`);
};

run()
  .catch((err) => {
    console.error('Migration failed:', err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
