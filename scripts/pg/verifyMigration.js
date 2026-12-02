/**
 * Proves the migration lost nothing:
 *   node scripts/pg/verifyMigration.js
 *
 * For every MongoDB document it loads the matching PostgreSQL row, turns it into the API JSON the
 * app now returns (db/serialize.js), and compares EVERY field the MongoDB document has
 * (ids, text, numbers, dates to the millisecond, comments, categories, nested objects).
 * It also checks row counts and that every document is in mongo_archive.
 *
 * Differences are classified:
 *   - unexpected: a real mismatch -> exit code 1, must be fixed before going live
 *   - expected:   a reference to a record that no longer exists in MongoDB (stored as NULL /
 *                 dropped from an array, exactly what the app already showed); original kept in mongo_archive
 * MongoDB is only read.
 */
const { prisma } = require('../../config/db');
const { DEFAULT_TENANT_ID } = require('../../config/tenantContext');
const { toApi } = require('../../db/serialize');
const { COLLECTIONS: C, connectMongo, hex, toPlain, writeReport } = require('./lib');

const ID_RE = /^[0-9a-f]{24}$/;

const TABLES = [
  { collection: C.admins, model: 'Admin', delegate: 'admin' },
  { collection: C.propertyTypes, model: 'PropertyType', delegate: 'propertyType' },
  { collection: C.propertyConditions, model: 'PropertyCondition', delegate: 'propertyCondition' },
  { collection: C.landmarks, model: 'Landmark', delegate: 'landmark' },
  { collection: C.builders, model: 'Builder', delegate: 'builder' },
  { collection: C.investors, model: 'Investor', delegate: 'investor' },
  {
    collection: C.leads, model: 'Lead', delegate: 'lead',
    include: {
      propertyCategories: { orderBy: { position: 'asc' }, select: { propertyTypeId: true, position: true } },
      comments: { orderBy: [{ position: 'asc' }, { addedAt: 'asc' }, { id: 'asc' }] },
    },
  },
  {
    collection: C.notifications, model: 'Notification', delegate: 'notification',
    include: { leads: { orderBy: { position: 'asc' }, select: { leadId: true, position: true } } },
  },
  { collection: C.followUpPicks, model: 'FollowUpPick', delegate: 'followUpPick' },
  { collection: C.jobRuns, model: 'JobRun', delegate: 'jobRun' },
  { collection: C.waTemplates, model: 'WaTemplate', delegate: 'waTemplate' },
  { collection: C.waCampaigns, model: 'WaCampaign', delegate: 'waCampaign' },
  { collection: C.waMessageLogs, model: 'WaMessageLog', delegate: 'waMessageLog' },
  { collection: C.waOptOuts, model: 'WaOptOut', delegate: 'waOptOut' },
];

const TENANT_MODELS = new Set(['Admin', 'Lead', 'Builder', 'Investor', 'WaTemplate', 'WaCampaign', 'WaOptOut']);

const run = async () => {
  const { client, db } = await connectMongo();
  const result = { checkedAt: new Date().toISOString(), tables: {}, archive: {}, ok: true };

  try {
    const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));

    // every id that exists anywhere in MongoDB (to recognise references to deleted records)
    const allIds = new Set();
    const docsBy = {};
    for (const t of TABLES) {
      docsBy[t.collection] = existing.has(t.collection) ? await db.collection(t.collection).find({}).toArray() : [];
      docsBy[t.collection].forEach((d) => allIds.add(hex(d._id)));
    }
    const isDangling = (v) => typeof v === 'string' && ID_RE.test(v) && !allIds.has(v);

    for (const t of TABLES) {
      const docs = docsBy[t.collection];
      const rows = await prisma[t.delegate].findMany(t.include ? { include: t.include } : {});
      const byId = new Map(rows.map((r) => [r.id, r]));
      const stat = {
        mongo: docs.length, postgres: rows.length, missingRows: [], extraRows: 0,
        unexpected: 0, expected: 0, samples: [],
      };

      const note = (kind, id, path, mongo, pg) => {
        stat[kind] += 1;
        if (stat.samples.length < 50) stat.samples.push({ kind, id, path, mongo, postgres: pg });
      };

      const compare = (id, path, m, p) => {
        if (m === undefined) return;                       // field never existed in MongoDB
        if (m === null) {
          if (p !== null && p !== undefined) note('unexpected', id, path, m, p);
          return;
        }
        if (Array.isArray(m)) {
          const kept = m.filter((x) => !isDangling(x));
          if (kept.length !== m.length) note('expected', id, path, m, p);
          if (!Array.isArray(p) || p.length !== kept.length) {
            note('unexpected', id, path, kept, p);
            return;
          }
          kept.forEach((x, i) => compare(id, `${path}[${i}]`, x, p[i]));
          return;
        }
        if (typeof m === 'object') {
          if (!p || typeof p !== 'object') {
            note('unexpected', id, path, m, p);
            return;
          }
          for (const k of Object.keys(m)) {
            if (k === '__v') continue;
            compare(id, `${path}.${k}`, m[k], p[k]);
          }
          return;
        }
        if (isDangling(m) && (p === null || p === undefined)) {
          note('expected', id, path, m, p);
          return;
        }
        const same = typeof m === 'number' ? Number(p) === m : m === p;
        if (!same) note('unexpected', id, path, m, p);
      };

      const seen = new Set();
      for (const doc of docs) {
        const id = hex(doc._id);
        seen.add(id);
        const row = byId.get(id);
        if (!row) {
          stat.missingRows.push(id);
          continue;
        }
        const api = JSON.parse(JSON.stringify(toApi(t.model, row)));
        const mongo = toPlain(doc);
        if (t.model === 'Admin') api.password = row.password; // hidden by the API, compared here
        compare(id, t.collection, mongo, api);
      }
      stat.extraRows = rows.filter((r) => !seen.has(r.id)).length;

      // Every migrated row must belong to Goyam Consultancy
      if (TENANT_MODELS.has(t.model)) {
        stat.notGoyam = rows.filter((r) => seen.has(r.id) && r.tenantId !== DEFAULT_TENANT_ID).length;
        if (stat.notGoyam) result.ok = false;
      }

      if (stat.missingRows.length || stat.unexpected) result.ok = false;
      result.tables[t.collection] = stat;
    }

    // Raw archive must hold every document of every collection
    for (const name of existing) {
      if (name.startsWith('system.')) continue;
      const mongoCount = await db.collection(name).countDocuments();
      const archived = await prisma.mongoArchive.count({ where: { collection: name } });
      result.archive[name] = { mongo: mongoCount, archived };
      if (archived !== mongoCount) result.ok = false;
    }
  } finally {
    await client.close();
  }

  const file = writeReport('verify', result);
  console.table(Object.fromEntries(Object.entries(result.tables).map(([k, v]) => [k, {
    mongo: v.mongo, postgres: v.postgres, missing: v.missingRows.length, extra: v.extraRows,
    unexpectedDiffs: v.unexpected, expectedDiffs: v.expected, notGoyam: v.notGoyam ?? '-',
  }])));
  console.log('mongo_archive:');
  console.table(result.archive);
  console.log(result.ok
    ? '\nVERIFIED: every MongoDB document and field is present in PostgreSQL.'
    : '\nNOT VERIFIED: see missing rows / unexpected differences in the report.');
  console.log(`Report: ${file}`);
  if (!result.ok) process.exitCode = 1;
};

run()
  .catch((err) => {
    console.error('Verification failed:', err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
