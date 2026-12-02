/**
 * Per-business WhatsApp and Gmail settings.
 *
 * Each tenant stores its own settings (Businesses page). For Goyam Consultancy only, any setting it has
 * not filled in yet falls back to the server environment (.env / AWS Secrets Manager), which is what
 * the CRM used before tenants existed. Other tenants never fall back, so they can never send from
 * Goyam's WhatsApp number or Gmail account.
 */
const { basePrisma } = require('../config/db');
const { DEFAULT_TENANT_ID } = require('../config/tenantContext');
const { decrypt } = require('../utils/secretBox');

const env = (name) => process.env[name] || null;

const safeDecrypt = (value, label, tenant) => {
  try {
    return decrypt(value);
  } catch (err) {
    console.error(`[Tenant ${tenant.name}] Cannot decrypt ${label} (TENANT_SECRET_KEY changed?): ${err.message}`);
    return null;
  }
};

const buildConfig = (tenant) => {
  const fallback = tenant.id === DEFAULT_TENANT_ID;
  const pick = (own, envName) => own || (fallback ? env(envName) : null);

  return {
    tenantId: tenant.id,
    tenantName: tenant.name,
    isActive: tenant.isActive,
    whatsapp: {
      accessToken: pick(safeDecrypt(tenant.waAccessToken, 'WhatsApp token', tenant), 'WA_ACCESS_TOKEN'),
      phoneNumberId: pick(tenant.waPhoneNumberId, 'WA_PHONE_NUMBER_ID'),
      businessAccountId: pick(tenant.waBusinessAccountId, 'WA_BUSINESS_ACCOUNT_ID'),
      webhookVerifyToken: pick(tenant.waWebhookVerifyToken, 'WA_WEBHOOK_VERIFY_TOKEN'),
      apiVersion: tenant.metaApiVersion || env('META_API_VERSION') || 'v18.0',
    },
    email: {
      user: pick(tenant.gmailUser, 'GMAIL_USER'),
      pass: pick(safeDecrypt(tenant.gmailAppPassword, 'Gmail app password', tenant), 'GMAIL_APP_PASSWORD'),
      notifyEmail: pick(tenant.notifyEmail, 'NOTIFY_EMAIL'),
      fromName: tenant.name,
    },
  };
};

const getTenantConfig = async (tenantId) => {
  const tenant = await basePrisma.tenant.findUnique({ where: { id: String(tenantId) } });
  if (!tenant) throw new Error(`Business ${tenantId} not found`);
  return buildConfig(tenant);
};

const listActiveTenants = () =>
  basePrisma.tenant.findMany({ where: { isActive: true }, orderBy: { createdAt: 'asc' } });

// Which tenant a WhatsApp webhook event belongs to (Meta sends metadata.phone_number_id)
const findTenantByWaPhoneNumberId = async (phoneNumberId) => {
  if (!phoneNumberId) return null;
  const own = await basePrisma.tenant.findUnique({ where: { waPhoneNumberId: String(phoneNumberId) } });
  if (own) return own;
  if (String(phoneNumberId) === env('WA_PHONE_NUMBER_ID')) {
    return basePrisma.tenant.findUnique({ where: { id: DEFAULT_TENANT_ID } });
  }
  return null;
};

// Webhook verification: one URL for all businesses, so any business's verify token is accepted
const isKnownWebhookVerifyToken = async (token) => {
  if (!token) return false;
  if (token === env('WA_WEBHOOK_VERIFY_TOKEN')) return true;
  const match = await basePrisma.tenant.findFirst({ where: { waWebhookVerifyToken: String(token) }, select: { id: true } });
  return Boolean(match);
};

module.exports = {
  buildConfig,
  getTenantConfig,
  listActiveTenants,
  findTenantByWaPhoneNumberId,
  isKnownWebhookVerifyToken,
};
