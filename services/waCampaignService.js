const { prisma, basePrisma } = require('../config/db');
const { runAsTenant } = require('../config/tenantContext');
const { getTenantConfig } = require('./tenantConfig');
const { toApi } = require('../db/serialize');
const { ADMIN_NAME_EMAIL } = require('../db/includes');
const metaWhatsappService = require('./metaWhatsappService');

const toArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]);

// Leads of one business matching the campaign filters (opted-out numbers excluded)
const getEligibleLeads = async (filters = {}, tenantId) => {
  if (!tenantId) throw new Error('getEligibleLeads needs the business (tenantId)');
  const and = [{ tenantId }];

  const statuses = toArray(filters.status);
  if (statuses.length > 0) and.push({ leadStatus: { in: statuses.map(String) } });

  const propertyTypes = toArray(filters.propertyType);
  if (propertyTypes.length > 0) and.push({ propertyType: { in: propertyTypes.map(String) } });

  if (filters.budgetMin || filters.budgetMax) {
    const budget = {};
    if (filters.budgetMin) budget.gte = Number(filters.budgetMin);
    if (filters.budgetMax) budget.lte = Number(filters.budgetMax);
    and.push({ budget });
  }

  if (filters.assignedTo) {
    const assignedTo = typeof filters.assignedTo === 'object' ? filters.assignedTo._id : filters.assignedTo;
    and.push({ assignedToId: String(assignedTo) });
  }

  if (filters.dateFrom || filters.dateTo) {
    const createdAt = {};
    if (filters.dateFrom) createdAt.gte = new Date(filters.dateFrom);
    if (filters.dateTo) createdAt.lte = new Date(filters.dateTo);
    and.push({ createdAt });
  }

  and.push({ phoneNumber: { not: '' } });

  const optedOut = await prisma.waOptOut.findMany({ where: { tenantId }, select: { phone: true } });
  const optOutSet = new Set(optedOut.map((o) => o.phone));

  const rows = await prisma.lead.findMany({
    where: { AND: and },
    include: { assignedTo: ADMIN_NAME_EMAIL },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

  // Same as the old MongoDB filter: phoneNumber must be 10+ digits only
  const leads = rows
    .filter((l) => /^\d{10,}$/.test(l.phoneNumber))
    .map((l) => toApi('Lead', l));

  const eligible = leads.filter(lead => {
    const phone = normalizePhone(lead.phoneNumber);
    return phone && !optOutSet.has(phone);
  });

  return eligible;
};

const normalizePhone = (phone) => {
  if (!phone) return null;
  let cleaned = phone.replace(/[^0-9]/g, '');
  if (cleaned.length < 10) return null;
  if (cleaned.length === 10) {
    cleaned = '91' + cleaned;
  }
  return cleaned;
};

const resolveVariables = (lead, variableMapping, assignedUser) => {
  const resolved = {};

  for (const [position, field] of Object.entries(variableMapping)) {
    let value = '';

    switch (field) {
      case 'lead.name':
      case 'lead.fullName':
        value = lead.fullName || '';
        break;
      case 'lead.phone':
      case 'lead.phoneNumber':
        value = lead.phoneNumber || '';
        break;
      case 'lead.email':
        value = lead.email || '';
        break;
      case 'lead.propertyType':
        value = lead.propertyType || '';
        break;
      case 'lead.budget':
        value = lead.budget ? String(lead.budget) : '';
        break;
      case 'lead.preferredLocation':
        value = lead.preferredLocation || '';
        break;
      case 'assignedUser.name':
      case 'user.name':
        value = assignedUser?.name || '';
        break;
      default:
        value = field || '';
        break;
    }

    resolved[position] = value;
  }

  return resolved;
};

const buildMetaComponents = (template, resolvedVars) => {
  const components = [];
  const bodyComponent = template.components?.find(c => c.type === 'BODY');

  if (bodyComponent && Object.keys(resolvedVars).length > 0) {
    const parameters = Object.keys(resolvedVars)
      .sort((a, b) => Number(a) - Number(b))
      .map(key => ({
        type: 'text',
        text: resolvedVars[key]
      }));

    components.push({
      type: 'body',
      parameters
    });
  }

  const headerComponent = template.components?.find(c => c.type === 'HEADER');
  if (headerComponent && headerComponent.format === 'TEXT' && headerComponent.text?.includes('{{')) {
    components.push({
      type: 'header',
      parameters: [{ type: 'text', text: resolvedVars['1'] || '' }]
    });
  }

  return components;
};

const renderMessage = (template, resolvedVars) => {
  const bodyComponent = template.components?.find(c => c.type === 'BODY');
  if (!bodyComponent?.text) return '';

  let message = bodyComponent.text;
  for (const [position, value] of Object.entries(resolvedVars)) {
    message = message.replace(`{{${position}}}`, value);
  }
  return message;
};

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const bumpStat = (campaignId, field) =>
  prisma.waCampaign.update({ where: { id: campaignId }, data: { [field]: { increment: 1 } } });

// Runs from the queue (no request): loads the campaign, then works inside its business's context
const executeCampaign = async (campaignId) => {
  const owner = await basePrisma.waCampaign.findUnique({ where: { id: String(campaignId) }, select: { tenantId: true } });
  if (!owner) throw new Error('Campaign not found');
  return runAsTenant(owner.tenantId, () => executeTenantCampaign(String(campaignId), owner.tenantId));
};

const executeTenantCampaign = async (campaignId, tenantId) => {
  const row = await prisma.waCampaign.findUnique({ where: { id: campaignId } });
  if (!row) throw new Error('Campaign not found');
  const campaign = toApi('WaCampaign', row);
  const { whatsapp } = await getTenantConfig(tenantId);

  const template = row.templateId
    ? await prisma.waTemplate.findUnique({ where: { id: row.templateId } })
    : null;
  if (!template) throw new Error('Template not found');

  try {
    await prisma.waCampaign.update({ where: { id: row.id }, data: { status: 'RUNNING' } });

    const leads = await getEligibleLeads(campaign.filters || {}, tenantId);

    await prisma.waCampaign.update({ where: { id: row.id }, data: { statsTotal: leads.length } });

    const BATCH_SIZE = 50;
    const BATCH_DELAY = 1000;

    for (let i = 0; i < leads.length; i += BATCH_SIZE) {
      const batch = leads.slice(i, i + BATCH_SIZE);

      for (const lead of batch) {
        const phone = normalizePhone(lead.phoneNumber);
        if (!phone) continue;

        const assignedUser = lead.assignedTo && typeof lead.assignedTo === 'object' ? lead.assignedTo : null;

        const resolvedVars = resolveVariables(lead, campaign.variableMapping || {}, assignedUser);
        const metaComponents = buildMetaComponents(template, resolvedVars);
        const renderedMessage = renderMessage(template, resolvedVars);

        const result = await metaWhatsappService.sendTemplateMessage(
          whatsapp,
          phone,
          template.name,
          template.language,
          metaComponents
        );

        await prisma.waMessageLog.create({
          data: {
            campaignId: row.id,
            leadId: lead._id,
            phone,
            renderedMessage,
            metaMessageId: result.success ? result.messageId : null,
            status: result.success ? 'SENT' : 'FAILED',
            failedReason: result.success ? null : result.error,
            sentAt: result.success ? new Date() : null
          }
        });

        await bumpStat(row.id, result.success ? 'statsSent' : 'statsFailed');
      }

      if (i + BATCH_SIZE < leads.length) {
        await delay(BATCH_DELAY);
      }
    }

    await prisma.waCampaign.update({ where: { id: row.id }, data: { status: 'COMPLETED' } });
    console.log(`[WA Campaign] Campaign ${campaignId} completed successfully`);
  } catch (error) {
    console.error(`[WA Campaign] Campaign ${campaignId} failed:`, error.message);
    await prisma.waCampaign.update({ where: { id: row.id }, data: { status: 'FAILED' } });
    throw error;
  }
};

module.exports = {
  getEligibleLeads,
  resolveVariables,
  buildMetaComponents,
  renderMessage,
  normalizePhone,
  executeCampaign,
  bumpStat
};
