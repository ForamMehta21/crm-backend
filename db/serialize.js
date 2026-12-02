/**
 * Turns Prisma rows into the exact JSON shape the API returned with Mongoose, so the
 * frontend needs no changes:
 *   - `id` -> `_id`
 *   - a foreign key (`assignedToId`) is returned as `assignedTo`: the populated object when
 *     the relation was loaded, otherwise the plain id
 *   - join tables become arrays again (lead.propertyCategory, notification.leads)
 *   - nested objects come back (campaign.stats, campaign.filters.assignedTo)
 *   - null fields are left out, as Mongoose did for unset fields, except fields that had
 *     `default: null` in the old schema
 * Only the fields that were actually selected are returned (like Mongoose populate select).
 */

// Tenant-owned rows expose `tenant`: the business id, or { _id, name } when loaded
const TENANT_FK = { fks: { tenantId: ['tenant', 'tenant'] }, rels: { tenant: ['Tenant', 'tenant'] } };
const withTenant = (spec = {}) => ({
  ...spec,
  fks: { ...TENANT_FK.fks, ...(spec.fks || {}) },
  rels: { ...TENANT_FK.rels, ...(spec.rels || {}) },
});

const SPECS = {
  // Secrets are never returned; the API says whether they are set instead
  Tenant: {
    hide: ['waAccessToken', 'gmailAppPassword'],
    custom: (row, out) => {
      if (row.waAccessToken !== undefined) out.hasWaAccessToken = Boolean(row.waAccessToken);
      if (row.gmailAppPassword !== undefined) out.hasGmailAppPassword = Boolean(row.gmailAppPassword);
      if (row._count) {
        out.counts = row._count;
        delete out._count;
      }
    },
  },
  Admin: withTenant({ hide: ['password'] }),
  PropertyType: {},
  PropertyCondition: {},
  Landmark: {},
  Builder: withTenant(),
  Investor: withTenant(),
  JobRun: { keepNull: ['summary'] },
  WaTemplate: withTenant(),
  WaOptOut: withTenant({
    fks: { leadId: ['leadId', 'lead'] },
    rels: { lead: ['Lead', 'leadId'] },
  }),
  LeadComment: {
    hide: ['leadId', 'position'],
    fks: { addedById: ['addedBy', 'addedBy'] },
    rels: { addedBy: ['Admin', 'addedBy'] },
  },
  Lead: withTenant({
    keepNull: ['leadStatus', 'assignedTo', 'createdBy', 'purposeOfBuying'],
    fks: {
      propertyConditionId: ['propertyCondition', 'propertyCondition'],
      landmarkId: ['landmark', 'landmark'],
      assignedToId: ['assignedTo', 'assignedTo'],
      createdById: ['createdBy', 'createdBy'],
    },
    rels: {
      propertyCondition: ['PropertyCondition', 'propertyCondition'],
      landmark: ['Landmark', 'landmark'],
      assignedTo: ['Admin', 'assignedTo'],
      createdBy: ['Admin', 'createdBy'],
      comments: ['LeadComment', 'comments'],
    },
    custom: (row, out) => {
      if (row.propertyCategories !== undefined) {
        out.propertyCategory = [...row.propertyCategories]
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
          .map((pc) => (pc.propertyType ? toApi('PropertyType', pc.propertyType) : pc.propertyTypeId));
      }
    },
    skip: ['propertyCategories'],
  }),
  Notification: {
    keepNull: ['readAt'],
    fks: { recipientId: ['recipient', 'recipient'] },
    rels: { recipient: ['Admin', 'recipient'] },
    custom: (row, out) => {
      if (row.leads !== undefined) {
        out.leads = [...row.leads]
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
          .map((nl) => (nl.lead !== undefined ? (nl.lead ? toApi('Lead', nl.lead) : null) : nl.leadId))
          .filter((l) => l !== null);
      }
    },
    skip: ['leads'],
  },
  FollowUpPick: {
    keepNull: ['doneAt', 'doneBy'],
    fks: { leadId: ['lead', 'lead'], doneById: ['doneBy', 'doneBy'] },
    rels: { lead: ['Lead', 'lead'], doneBy: ['Admin', 'doneBy'] },
  },
  WaCampaign: withTenant({
    keepNull: ['scheduledAt'],
    fks: { templateId: ['templateId', 'template'], createdById: ['createdBy', 'createdBy'] },
    rels: { template: ['WaTemplate', 'templateId'], createdBy: ['Admin', 'createdBy'], filterAssignedTo: [null, null] },
    custom: (row, out) => {
      const stats = {};
      let hasStats = false;
      for (const k of ['Total', 'Sent', 'Delivered', 'Read', 'Failed', 'Replied']) {
        if (row[`stats${k}`] !== undefined) {
          stats[k.toLowerCase()] = row[`stats${k}`];
          hasStats = true;
        }
      }
      if (hasStats) out.stats = stats;
      if (row.filters !== undefined) {
        const filters = { status: [], propertyType: [], ...(row.filters || {}) };
        if (row.filterAssignedToId) filters.assignedTo = row.filterAssignedToId;
        out.filters = filters;
      }
    },
    skip: ['statsTotal', 'statsSent', 'statsDelivered', 'statsRead', 'statsFailed', 'statsReplied', 'filters', 'filterAssignedToId'],
  }),
  WaMessageLog: {
    keepNull: ['metaMessageId', 'failedReason', 'sentAt'],
    fks: { campaignId: ['campaignId', 'campaign'], leadId: ['leadId', 'lead'] },
    rels: { campaign: ['WaCampaign', 'campaignId'], lead: ['Lead', 'leadId'] },
  },
};

function toApi(model, row) {
  if (row === null || row === undefined) return row;
  const spec = SPECS[model] || {};
  const hide = new Set([...(spec.hide || []), ...(spec.skip || [])]);
  const fks = spec.fks || {};
  const rels = spec.rels || {};
  const keepNull = new Set(spec.keepNull || []);
  const out = {};

  for (const [key, value] of Object.entries(row)) {
    if (hide.has(key)) continue;
    if (key === 'id') {
      out._id = value;
    } else if (fks[key]) {
      const [apiKey, relField] = fks[key];
      // The loaded relation (populated object) wins over the bare id
      if (row[relField] === undefined) out[apiKey] = value;
    } else if (rels[key]) {
      const [relModel, apiKey] = rels[key];
      if (!relModel) continue;
      out[apiKey] = Array.isArray(value)
        ? value.map((v) => toApi(relModel, v))
        : value === null ? null : toApi(relModel, value);
    } else {
      out[key] = value;
    }
  }

  if (spec.custom) spec.custom(row, out);

  for (const key of Object.keys(out)) {
    if (out[key] === null && !keepNull.has(key)) delete out[key];
  }
  return out;
}

const many = (model, rows) => rows.map((r) => toApi(model, r));

module.exports = { toApi, many };
