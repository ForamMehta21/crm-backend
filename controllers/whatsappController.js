const asyncHandler = require('express-async-handler');
const ExcelJS = require('exceljs');
const { prisma, basePrisma } = require('../config/db');
const { getTenantConfig, findTenantByWaPhoneNumberId, isKnownWebhookVerifyToken } = require('../services/tenantConfig');
const { prepare } = require('../db/models');
const { toApi, many } = require('../db/serialize');
const { sel, ADMIN_NAME, ADMIN_NAME_EMAIL } = require('../db/includes');
const metaWhatsappService = require('../services/metaWhatsappService');
const waCampaignService = require('../services/waCampaignService');
const { addCampaignJob } = require('../queues/waCampaignQueue');

// Mongoose used to cast campaign filters to this shape:
// { status: [String], propertyType: [String], budgetMin: Number, budgetMax: Number, assignedTo: ObjectId, dateFrom: Date, dateTo: Date }
const normalizeFilters = (f = {}) => {
  const arr = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).map(String);
  const num = (v) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? undefined : Number(v));
  const date = (v) => {
    if (v === undefined || v === null || v === '') return undefined;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  };
  const filters = { status: arr(f.status), propertyType: arr(f.propertyType) };
  const extra = { budgetMin: num(f.budgetMin), budgetMax: num(f.budgetMax), dateFrom: date(f.dateFrom), dateTo: date(f.dateTo) };
  Object.entries(extra).forEach(([k, v]) => { if (v !== undefined) filters[k] = v; });
  const rawAssigned = f.assignedTo && typeof f.assignedTo === 'object' ? f.assignedTo._id : f.assignedTo;
  const assignedTo = /^[0-9a-fA-F]{24}$/.test(String(rawAssigned || '')) ? String(rawAssigned).toLowerCase() : null;
  return { filters, assignedTo };
};

// Business-specific actions need one business (the super admin picks it in the switcher)
const requireTenant = (req, res) => {
  if (!req.tenantId) {
    res.status(400);
    throw new Error('Select a business first (use the business switcher at the top).');
  }
  return req.tenantId;
};

const syncTemplates = asyncHandler(async (req, res) => {
  const tenantId = requireTenant(req, res);
  const { whatsapp } = await getTenantConfig(tenantId);
  const result = await metaWhatsappService.getTemplates(whatsapp);

  if (!result.success) {
    res.status(502);
    throw new Error(`Failed to fetch templates from Meta: ${result.error}`);
  }

  const synced = [];

  for (const tpl of result.templates) {
    const variables = [];
    const bodyComp = tpl.components?.find(c => c.type === 'BODY');
    if (bodyComp?.text) {
      const matches = bodyComp.text.match(/\{\{(\d+)\}\}/g);
      if (matches) {
        matches.forEach(m => {
          variables.push(m.replace(/[{}]/g, ''));
        });
      }
    }

    // Only the component fields the old schema kept
    const components = (tpl.components || []).map((c) => {
      const out = {};
      ['type', 'format', 'text', 'example'].forEach((k) => {
        if (c[k] !== undefined) out[k] = c[k];
      });
      return out;
    });

    const fields = {
      name: tpl.name,
      language: tpl.language || 'en',
      category: tpl.category,
      status: tpl.status || 'PENDING',
      components,
      variables: [...new Set(variables)],
      syncedAt: new Date()
    };

    const updated = await prisma.waTemplate.upsert({
      where: { tenantId_metaTemplateId: { tenantId, metaTemplateId: String(tpl.id) } },
      create: { metaTemplateId: String(tpl.id), ...fields },
      update: fields
    });

    synced.push(toApi('WaTemplate', updated));
  }

  res.json({
    success: true,
    message: `Synced ${synced.length} templates from Meta`,
    data: synced
  });
});

const getTemplates = asyncHandler(async (req, res) => {
  const templates = await prisma.waTemplate.findMany({ orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  res.json({ success: true, data: many('WaTemplate', templates) });
});

const createCampaign = asyncHandler(async (req, res) => {
  const { name, templateId, variableMapping, filters, scheduledAt } = req.body;

  if (!name || !templateId) {
    res.status(400);
    throw new Error('Campaign name and template are required');
  }

  const template = await prisma.waTemplate.findUnique({ where: { id: String(templateId) } });
  if (!template) {
    res.status(404);
    throw new Error('Template not found');
  }

  if (template.status !== 'APPROVED') {
    res.status(400);
    throw new Error('Only APPROVED templates can be used for campaigns');
  }

  const { filters: cleanFilters, assignedTo } = normalizeFilters(filters || {});
  if (assignedTo) {
    const user = await basePrisma.admin.findUnique({ where: { id: assignedTo }, select: { tenantId: true } });
    if (!user || user.tenantId !== template.tenantId) {
      res.status(400);
      throw new Error('The "assigned to" filter must be a user of the same business');
    }
  }
  const data = prepare('WaCampaign', { name, templateId, scheduledAt: scheduledAt || null, status: 'DRAFT' });

  const campaign = await prisma.waCampaign.create({
    data: {
      ...data,
      variableMapping: variableMapping && typeof variableMapping === 'object' ? variableMapping : {},
      filters: cleanFilters,
      filterAssignedToId: assignedTo,
      createdById: req.admin.id
    }
  });

  res.status(201).json({ success: true, data: toApi('WaCampaign', campaign) });
});

const previewAudience = asyncHandler(async (req, res) => {
  const row = await prisma.waCampaign.findUnique({ where: { id: req.params.id } });
  const filters = row ? toApi('WaCampaign', row).filters : req.body.filters || {};
  const tenantId = row ? row.tenantId : requireTenant(req, res);

  const leads = await waCampaignService.getEligibleLeads(filters, tenantId);

  const sample = leads.slice(0, 5).map(l => ({
    _id: l._id,
    fullName: l.fullName,
    phoneNumber: l.phoneNumber,
    leadStatus: l.leadStatus,
    propertyType: l.propertyType
  }));

  res.json({
    success: true,
    data: {
      count: leads.length,
      sample
    }
  });
});

const sendCampaign = asyncHandler(async (req, res) => {
  const campaign = await prisma.waCampaign.findUnique({ where: { id: req.params.id } });

  if (!campaign) {
    res.status(404);
    throw new Error('Campaign not found');
  }

  if (campaign.status !== 'DRAFT' && campaign.status !== 'SCHEDULED') {
    res.status(400);
    throw new Error(`Cannot send campaign with status: ${campaign.status}`);
  }

  const { scheduledAt } = req.body;

  if (scheduledAt && new Date(scheduledAt) > new Date()) {
    const updated = await prisma.waCampaign.update({
      where: { id: campaign.id },
      data: { status: 'SCHEDULED', scheduledAt: new Date(scheduledAt) }
    });
    await addCampaignJob(campaign.id, scheduledAt);

    res.json({
      success: true,
      message: 'Campaign scheduled successfully',
      data: toApi('WaCampaign', updated)
    });
  } else {
    const updated = await prisma.waCampaign.update({
      where: { id: campaign.id },
      data: { status: 'RUNNING' }
    });
    await addCampaignJob(campaign.id, null);

    res.json({
      success: true,
      message: 'Campaign queued for immediate sending',
      data: toApi('WaCampaign', updated)
    });
  }
});

const getCampaigns = asyncHandler(async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 20;
  const skip = (page - 1) * limit;

  const total = await prisma.waCampaign.count();
  const campaigns = await prisma.waCampaign.findMany({
    include: { template: { select: sel('name', 'category') }, createdBy: ADMIN_NAME },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip,
    take: limit
  });

  res.json({
    success: true,
    data: many('WaCampaign', campaigns),
    page,
    pages: Math.ceil(total / limit),
    total
  });
});

const getCampaignDetail = asyncHandler(async (req, res) => {
  const campaign = await prisma.waCampaign.findUnique({
    where: { id: req.params.id },
    include: { template: true, createdBy: ADMIN_NAME_EMAIL }
  });

  if (!campaign) {
    res.status(404);
    throw new Error('Campaign not found');
  }

  res.json({ success: true, data: toApi('WaCampaign', campaign) });
});

const getCampaignLogs = asyncHandler(async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 20;
  const skip = (page - 1) * limit;

  const campaign = await prisma.waCampaign.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!campaign) {
    res.status(404);
    throw new Error('Campaign not found');
  }

  const where = { campaignId: campaign.id };

  if (req.query.status) {
    where.status = String(req.query.status);
  }

  if (req.query.search) {
    where.phone = { contains: String(req.query.search), mode: 'insensitive' };
  }

  const total = await prisma.waMessageLog.count({ where });
  const logs = await prisma.waMessageLog.findMany({
    where,
    include: { lead: { select: sel('fullName', 'phoneNumber') } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip,
    take: limit
  });

  res.json({
    success: true,
    data: many('WaMessageLog', logs),
    page,
    pages: Math.ceil(total / limit),
    total
  });
});

const handleWebhookVerify = asyncHandler(async (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  // One webhook URL for all businesses: any business's verify token is accepted
  if (mode === 'subscribe' && (await isKnownWebhookVerifyToken(token))) {
    console.log('[WA Webhook] Verification successful');
    res.status(200).send(challenge);
  } else {
    console.warn('[WA Webhook] Verification failed');
    res.status(403).send('Forbidden');
  }
});

const handleWebhookPost = asyncHandler(async (req, res) => {
  const body = req.body;

  if (body.object !== 'whatsapp_business_account') {
    return res.sendStatus(404);
  }

  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value;

      if (value.statuses) {
        for (const status of value.statuses) {
          const metaMessageId = status.id;
          const newStatus = status.status?.toUpperCase();
          const timestamp = status.timestamp ? new Date(Number(status.timestamp) * 1000) : new Date();

          const updateFields = {};

          if (newStatus === 'SENT') {
            updateFields.status = 'SENT';
            updateFields.sentAt = timestamp;
          } else if (newStatus === 'DELIVERED') {
            updateFields.status = 'DELIVERED';
            updateFields.deliveredAt = timestamp;
          } else if (newStatus === 'READ') {
            updateFields.status = 'READ';
            updateFields.readAt = timestamp;
          } else if (newStatus === 'FAILED') {
            updateFields.status = 'FAILED';
            updateFields.failedReason = status.errors?.[0]?.title || 'Unknown error';
          }

          if (Object.keys(updateFields).length > 0 && metaMessageId) {
            const existing = await prisma.waMessageLog.findFirst({
              where: { metaMessageId: String(metaMessageId) },
              select: { id: true }
            });
            const log = existing
              ? await prisma.waMessageLog.update({ where: { id: existing.id }, data: updateFields })
              : null;

            if (log) {
              const statField = newStatus === 'DELIVERED' ? 'statsDelivered'
                : newStatus === 'READ' ? 'statsRead'
                : newStatus === 'FAILED' ? 'statsFailed'
                : null;

              if (statField) {
                await waCampaignService.bumpStat(log.campaignId, statField);
              }
            }
          }
        }
      }

      if (value.messages) {
        // Which business received the message (its WhatsApp phone number id)
        const tenant = await findTenantByWaPhoneNumberId(value.metadata?.phone_number_id);
        if (!tenant) {
          console.warn(`[WA Webhook] Message for unknown phone number id ${value.metadata?.phone_number_id}; ignored`);
          continue;
        }

        for (const message of value.messages) {
          const from = String(message.from);
          const msgBody = message.text?.body?.trim()?.toUpperCase();

          if (msgBody === 'STOP') {
            const optOut = { reason: 'User sent STOP', optedOutAt: new Date() };
            await prisma.waOptOut.upsert({
              where: { tenantId_phone: { tenantId: tenant.id, phone: from } },
              create: { tenantId: tenant.id, phone: from, ...optOut },
              update: optOut
            });
            console.log(`[WA Webhook] Opt-out recorded for ${from} (${tenant.name})`);
          }

          const log = await prisma.waMessageLog.findFirst({
            where: { phone: from, status: { not: 'FAILED' }, campaign: { tenantId: tenant.id } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
          });

          if (log) {
            await prisma.waMessageLog.update({
              where: { id: log.id },
              data: { status: 'REPLIED', repliedAt: new Date() }
            });

            await waCampaignService.bumpStat(log.campaignId, 'statsReplied');
          }
        }
      }
    }
  }

  res.sendStatus(200);
});

const exportCampaignReport = asyncHandler(async (req, res) => {
  const campaign = await prisma.waCampaign.findUnique({
    where: { id: req.params.id },
    include: { template: { select: sel('name') } }
  });

  if (!campaign) {
    res.status(404);
    throw new Error('Campaign not found');
  }

  const logs = many('WaMessageLog', await prisma.waMessageLog.findMany({
    where: { campaignId: campaign.id },
    include: { lead: { select: sel('fullName', 'phoneNumber', 'email') } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
  }));

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Campaign Report');

  sheet.columns = [
    { header: 'Lead Name', key: 'leadName', width: 25 },
    { header: 'Phone', key: 'phone', width: 18 },
    { header: 'Email', key: 'email', width: 25 },
    { header: 'Message', key: 'message', width: 50 },
    { header: 'Status', key: 'status', width: 12 },
    { header: 'Sent At', key: 'sentAt', width: 20 },
    { header: 'Delivered At', key: 'deliveredAt', width: 20 },
    { header: 'Read At', key: 'readAt', width: 20 },
    { header: 'Failed Reason', key: 'failedReason', width: 30 }
  ];

  for (const log of logs) {
    sheet.addRow({
      leadName: log.leadId?.fullName || '',
      phone: log.phone,
      email: log.leadId?.email || '',
      message: log.renderedMessage || '',
      status: log.status,
      sentAt: log.sentAt ? log.sentAt.toISOString() : '',
      deliveredAt: log.deliveredAt ? log.deliveredAt.toISOString() : '',
      readAt: log.readAt ? log.readAt.toISOString() : '',
      failedReason: log.failedReason || ''
    });
  }

  sheet.getRow(1).font = { bold: true };

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename=campaign-${campaign.name}-report.xlsx`);

  await workbook.xlsx.write(res);
  res.end();
});

module.exports = {
  syncTemplates,
  getTemplates,
  createCampaign,
  previewAudience,
  sendCampaign,
  getCampaigns,
  getCampaignDetail,
  getCampaignLogs,
  handleWebhookVerify,
  handleWebhookPost,
  exportCampaignReport
};
