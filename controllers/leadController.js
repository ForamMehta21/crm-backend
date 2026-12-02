const asyncHandler = require('express-async-handler');
const { prisma, basePrisma } = require('../config/db');
const { prepare } = require('../db/models');
const { toApi, many } = require('../db/serialize');
const { LEAD_BASIC, LEAD_DETAIL, ADMIN_NAME_EMAIL, COMMENT_ORDER, sel, agentScope } = require('../db/includes');
const { getTodayRangeIST } = require('../utils/dateIST');
const { markFollowUpDone } = require('../services/followUpService');

// Best effort: ticks off today's random follow-up when someone works the lead
const tickFollowUp = (leadId, adminId) => {
  markFollowUpDone(leadId, adminId).catch((err) =>
    console.error('[FollowUps] Could not mark follow-up done:', err.message));
};

// Helper function to remove empty strings from object
const cleanLeadData = (data) => {
  const cleaned = { ...data };

  // propertyCategory is now an array — remove empty arrays or invalid values
  if (cleaned.propertyCategory !== undefined) {
    if (!Array.isArray(cleaned.propertyCategory)) {
      cleaned.propertyCategory = cleaned.propertyCategory ? [cleaned.propertyCategory] : [];
    }
    cleaned.propertyCategory = cleaned.propertyCategory.filter(v => v && v !== '');
    if (cleaned.propertyCategory.length === 0) delete cleaned.propertyCategory;
  }

  // --- Enum fields: delete if empty so they are left unchanged / defaulted ---
  const enumFields = [
    'leadType',
    'leadStatus',
    'propertyType',
    'propertyPreference',
    'ageOfProperty',
    'timelineToBuy',
    'purposeOfBuying',
  ];
  enumFields.forEach(field => {
    if (cleaned[field] === '' || cleaned[field] === null || cleaned[field] === undefined) {
      delete cleaned[field];
    }
  });

  // --- Reference fields: delete if empty ---
  const objectIdFields = ['propertyCondition', 'landmark', 'assignedTo'];
  objectIdFields.forEach(field => {
    if (cleaned[field] === '' || cleaned[field] === null || cleaned[field] === undefined) {
      delete cleaned[field];
    }
  });

  // --- Plain optional fields: delete if empty string ---
  const optionalFields = [
    'fullName', 'email', 'city', 'budget', 'ref',
    'preferredLocation', 'remarks', 'phoneNumber',
  ];
  optionalFields.forEach(field => {
    if (cleaned[field] === '') delete cleaned[field];
  });

  // nextCallDate: delete if empty string (keep null/valid date)
  if (cleaned.nextCallDate === '') delete cleaned.nextCallDate;

  // Never allow comments to be set via create/update — handled separately
  delete cleaned.comments;

  return cleaned;
};

// A lead can only be assigned to a user of the same business
const assertAssignee = async (res, assignedToId, tenantId) => {
  if (!assignedToId) return;
  const user = await basePrisma.admin.findUnique({ where: { id: assignedToId }, select: { tenantId: true } });
  if (!user || user.tenantId !== tenantId) {
    res.status(400);
    throw new Error('Assigned user must belong to the same business as the lead');
  }
};

// Join-table rows for lead.propertyCategory[], keeping the chosen order
const categoryRows = (ids) =>
  [...new Set(ids)].map((propertyTypeId, position) => ({ propertyTypeId, position }));

// Allowed sortable fields to prevent injection
const SORTABLE_FIELDS = ['createdAt', 'fullName', 'budget', 'leadStatus', 'leadType'];
const NULLABLE_SORT_FIELDS = ['fullName', 'budget', 'leadStatus', 'leadType'];

const toInt = (v, fallback) => {
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? fallback : n;
};

const getLeads = asyncHandler(async (req, res) => {
  const {
    leadType, minBudget, maxBudget, leadStatus, search, ref,
    page = 1, limit = 10,
    sortBy = 'createdAt', sortOrder = 'desc'
  } = req.query;

  // Role-based filtering: if agent, only show leads created by or assigned to them
  const and = [agentScope(req.admin)];

  if (leadType) and.push({ leadType: String(leadType) });
  if (leadStatus) and.push({ leadStatus: String(leadStatus) });
  if (ref) and.push({ ref: String(ref) });
  if (minBudget || maxBudget) {
    const budget = {};
    if (minBudget) budget.gte = Number(minBudget);
    if (maxBudget) budget.lte = Number(maxBudget);
    and.push({ budget });
  }
  if (search) {
    const s = String(search);
    and.push({
      OR: [
        { fullName: { contains: s, mode: 'insensitive' } },
        { phoneNumber: { contains: s, mode: 'insensitive' } },
        { email: { contains: s, mode: 'insensitive' } },
      ],
    });
  }
  const where = { AND: and };

  const pageNum = Math.max(toInt(page, 1), 1);
  const limitNum = Math.max(toInt(limit, 10), 1);
  const skip = (pageNum - 1) * limitNum;

  // Whitelisted sort; empty values sort like MongoDB did (first when ascending, last when descending)
  const sortField = SORTABLE_FIELDS.includes(sortBy) ? sortBy : 'createdAt';
  const sortDir = sortOrder === 'asc' ? 'asc' : 'desc';
  const orderBy = [
    NULLABLE_SORT_FIELDS.includes(sortField)
      ? { [sortField]: { sort: sortDir, nulls: sortDir === 'asc' ? 'first' : 'last' } }
      : { [sortField]: sortDir },
    { id: sortDir },
  ];

  const [leads, total] = await Promise.all([
    prisma.lead.findMany({ where, include: LEAD_BASIC, orderBy, skip, take: limitNum }),
    prisma.lead.count({ where }),
  ]);

  res.json({
    success: true,
    count: leads.length,
    total,
    page: pageNum,
    pages: Math.ceil(total / limitNum),
    data: many('Lead', leads)
  });
});

const getLeadById = asyncHandler(async (req, res) => {
  const lead = await prisma.lead.findUnique({ where: { id: req.params.id }, include: LEAD_DETAIL });

  if (!lead) {
    res.status(404);
    throw new Error('Lead not found');
  }

  // Role-based access: agent can only view their own created or assigned leads
  if (req.admin.role === 'agent') {
    const isCreator = lead.createdById === req.admin.id;
    const isAssigned = lead.assignedToId === req.admin.id;
    if (!isCreator && !isAssigned) {
      res.status(403);
      throw new Error('Access denied. You can only view leads you created or are assigned to.');
    }
  }

  res.json({
    success: true,
    data: toApi('Lead', lead)
  });
});

const createLead = asyncHandler(async (req, res) => {
  // Clean the data to remove empty strings
  const cleanedData = cleanLeadData(req.body);

  // Set createdBy from authenticated user
  cleanedData.createdBy = req.admin.id;

  const { propertyCategory = [], ...fields } = prepare('Lead', cleanedData);

  if (!req.tenantId) {
    res.status(400);
    throw new Error('Select a business first (use the business switcher at the top).');
  }
  await assertAssignee(res, fields.assignedToId, req.tenantId);

  const lead = await prisma.lead.create({
    data: {
      ...fields,
      propertyCategories: { create: categoryRows(propertyCategory) },
    },
    include: LEAD_BASIC,
  });

  res.status(201).json({
    success: true,
    data: toApi('Lead', lead)
  });
});

const updateLead = asyncHandler(async (req, res) => {
  const lead = await prisma.lead.findUnique({
    where: { id: req.params.id },
    select: { id: true, createdById: true, assignedToId: true, tenantId: true },
  });

  if (!lead) {
    res.status(404);
    throw new Error('Lead not found');
  }

  // Role-based access: agent can only update their own created or assigned leads
  if (req.admin.role === 'agent') {
    const isCreator = lead.createdById === req.admin.id;
    const isAssigned = lead.assignedToId === req.admin.id;
    if (!isCreator && !isAssigned) {
      res.status(403);
      throw new Error('Access denied. You can only update leads you created or are assigned to.');
    }
  }

  // Clean the data to remove empty strings
  const cleanedData = cleanLeadData(req.body);
  const { propertyCategory, ...fields } = prepare('Lead', cleanedData, { partial: true });
  await assertAssignee(res, fields.assignedToId, lead.tenantId);

  const data = { ...fields };
  if (propertyCategory !== undefined) {
    data.propertyCategories = { deleteMany: {}, create: categoryRows(propertyCategory) };
  }

  const updatedLead = await prisma.lead.update({ where: { id: lead.id }, data, include: LEAD_BASIC });
  tickFollowUp(updatedLead.id, req.admin.id);

  res.json({
    success: true,
    data: toApi('Lead', updatedLead)
  });
});

const deleteLead = asyncHandler(async (req, res) => {
  const lead = await prisma.lead.findUnique({ where: { id: req.params.id }, select: { id: true } });

  if (!lead) {
    res.status(404);
    throw new Error('Lead not found');
  }

  // Role-based access: only admins can delete leads
  if (req.admin.role === 'agent') {
    res.status(403);
    throw new Error('Access denied. Only admins can delete leads.');
  }

  await prisma.lead.delete({ where: { id: lead.id } });
  res.json({
    success: true,
    message: 'Lead removed'
  });
});

const getLeadStats = asyncHandler(async (req, res) => {
  // Role-based filtering for stats
  const baseQuery = agentScope(req.admin);

  const [totalLeads, buyerLeads, brokerLeads, sellerLeads, grouped] = await Promise.all([
    prisma.lead.count({ where: baseQuery }),
    prisma.lead.count({ where: { AND: [baseQuery, { leadType: 'Buyer' }] } }),
    prisma.lead.count({ where: { AND: [baseQuery, { leadType: 'Broker' }] } }),
    prisma.lead.count({ where: { AND: [baseQuery, { leadType: 'Seller' }] } }),
    prisma.lead.groupBy({ by: ['leadStatus'], where: baseQuery, _count: { _all: true } }),
  ]);

  // Same shape as the old MongoDB $group result: [{ _id: status, count }]
  const statusStats = grouped.map((g) => ({ _id: g.leadStatus, count: g._count._all }));

  res.json({
    success: true,
    data: {
      total: totalLeads,
      buyers: buyerLeads,
      brokers: brokerLeads,
      sellers: sellerLeads,
      byStatus: statusStats
    }
  });
});

// Appends a comment at the end of the lead's comment list
const appendComment = async (leadId, text, adminId) => {
  const position = await prisma.leadComment.count({ where: { leadId } });
  return prisma.leadComment.create({
    data: { leadId, text, addedById: adminId, addedAt: new Date(), position },
  });
};

// POST /api/leads/:id/comments — Add a comment to a lead
const addComment = asyncHandler(async (req, res) => {
  const { text } = req.body;
  if (!text || !String(text).trim()) {
    res.status(400);
    throw new Error('Comment text is required');
  }

  const lead = await prisma.lead.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!lead) {
    res.status(404);
    throw new Error('Lead not found');
  }

  await appendComment(lead.id, String(text).trim(), req.admin.id);
  await prisma.lead.update({ where: { id: lead.id }, data: { updatedAt: new Date() } });
  tickFollowUp(lead.id, req.admin.id);

  const comments = await prisma.leadComment.findMany({
    where: { leadId: lead.id },
    orderBy: COMMENT_ORDER,
    include: { addedBy: ADMIN_NAME_EMAIL },
  });

  res.json({
    success: true,
    data: many('LeadComment', comments)
  });
});

const getFBAdsLeads = asyncHandler(async (req, res) => {
  req.query.ref = 'FB-Ads-Scarlet';
  // Role-based filtering is handled in getLeads
  return await getLeads(req, res);
});

// POST /api/leads/whatsapp-log — Log WhatsApp send to multiple leads
const logWhatsApp = asyncHandler(async (req, res) => {
  const { leadIds, message } = req.body;
  if (!leadIds || !Array.isArray(leadIds) || leadIds.length === 0) {
    res.status(400);
    throw new Error('leadIds array is required');
  }
  if (!message || !message.trim()) {
    res.status(400);
    throw new Error('message is required');
  }

  const snippet = message.trim().substring(0, 80);
  const sentAt = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  const commentText = `📱 WhatsApp sent: "${snippet}" — ${sentAt}`;

  let count = 0;
  for (const id of leadIds) {
    try {
      const lead = await prisma.lead.findUnique({ where: { id: String(id) }, select: { id: true } });
      if (lead) {
        await appendComment(lead.id, commentText, req.admin.id);
        await prisma.lead.update({ where: { id: lead.id }, data: { updatedAt: new Date() } });
        count++;
      }
    } catch (err) {
      // Skip invalid IDs silently
    }
  }

  res.json({ success: true, sent: count });
});

// GET /api/leads/today-calls — leads whose nextCallDate falls on today (IST)
const getTodayCalls = asyncHandler(async (req, res) => {
  const { start, end } = getTodayRangeIST();

  // Role-based filtering: agents only see their own leads
  const where = { AND: [{ nextCallDate: { gte: start, lte: end } }, agentScope(req.admin)] };

  const leads = await prisma.lead.findMany({
    where,
    include: {
      assignedTo: ADMIN_NAME_EMAIL,
      createdBy: ADMIN_NAME_EMAIL,
      propertyCategories: {
        orderBy: { position: 'asc' },
        select: { propertyTypeId: true, position: true, propertyType: { select: sel('name') } },
      },
      comments: { orderBy: COMMENT_ORDER },
    },
    orderBy: [{ nextCallDate: 'asc' }, { id: 'asc' }],
  });

  res.json({
    success: true,
    count: leads.length,
    date: new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'long' }),
    data: many('Lead', leads),
  });
});

module.exports = {
  getLeads,
  getLeadById,
  createLead,
  updateLead,
  deleteLead,
  getLeadStats,
  addComment,
  getFBAdsLeads,
  logWhatsApp,
  getTodayCalls,
};
