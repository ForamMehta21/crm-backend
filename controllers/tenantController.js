// Businesses (tenants). Super admin only (see routes/tenantRoutes.js).
const asyncHandler = require('express-async-handler');
const { prisma } = require('../config/db');
const { prepare } = require('../db/models');
const { hashPassword } = require('../db/passwords');
const { toApi, many } = require('../db/serialize');
const { encrypt } = require('../utils/secretBox');

const COUNTS = { _count: { select: { admins: true, leads: true, builders: true, investors: true } } };

const slugify = (name) =>
  String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'business';

const uniqueSlug = async (name, exceptId) => {
  const base = slugify(name);
  for (let i = 1; i < 100; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const taken = await prisma.tenant.findFirst({ where: { slug, NOT: exceptId ? { id: exceptId } : undefined }, select: { id: true } });
    if (!taken) return slug;
  }
  throw new Error('Could not create a unique business slug');
};

/**
 * Builds tenant data from the request body.
 * Secrets (waAccessToken, gmailAppPassword): a non-empty string replaces the stored value,
 * null removes it, '' or absent keeps it.
 */
const tenantData = (body, { partial }) => {
  const plain = {};
  ['name', 'waPhoneNumberId', 'waBusinessAccountId', 'waWebhookVerifyToken', 'metaApiVersion', 'gmailUser', 'notifyEmail']
    .forEach((k) => {
      if (body[k] !== undefined && body[k] !== null && body[k] !== '') plain[k] = body[k];
    });
  const data = prepare('Tenant', plain, { partial });

  // Optional settings: an empty value clears them
  ['waPhoneNumberId', 'waBusinessAccountId', 'waWebhookVerifyToken', 'metaApiVersion', 'gmailUser', 'notifyEmail']
    .forEach((k) => {
      if (body[k] === '' || body[k] === null) data[k] = null;
    });

  if (body.isActive !== undefined) data.isActive = Boolean(body.isActive);

  for (const k of ['waAccessToken', 'gmailAppPassword']) {
    if (body[k] === null) data[k] = null;
    else if (typeof body[k] === 'string' && body[k].trim() !== '') data[k] = encrypt(body[k].trim());
  }
  return data;
};

// GET /api/tenants
const getTenants = asyncHandler(async (req, res) => {
  const tenants = await prisma.tenant.findMany({ include: COUNTS, orderBy: { createdAt: 'asc' } });
  res.json({ success: true, count: tenants.length, data: many('Tenant', tenants) });
});

// GET /api/tenants/:id
const getTenant = asyncHandler(async (req, res) => {
  const tenant = await prisma.tenant.findUnique({ where: { id: req.params.id }, include: COUNTS });
  if (!tenant) {
    res.status(404);
    throw new Error('Business not found');
  }
  res.json({ success: true, data: toApi('Tenant', tenant) });
});

// POST /api/tenants
const createTenant = asyncHandler(async (req, res) => {
  const data = tenantData(req.body, { partial: false });
  data.slug = await uniqueSlug(data.name);
  const tenant = await prisma.tenant.create({ data, include: COUNTS });
  res.status(201).json({ success: true, data: toApi('Tenant', tenant) });
});

// PUT /api/tenants/:id
const updateTenant = asyncHandler(async (req, res) => {
  const existing = await prisma.tenant.findUnique({ where: { id: req.params.id }, select: { id: true, name: true } });
  if (!existing) {
    res.status(404);
    throw new Error('Business not found');
  }
  const data = tenantData(req.body, { partial: true });
  if (data.name && data.name !== existing.name) data.slug = await uniqueSlug(data.name, existing.id);

  const tenant = await prisma.tenant.update({ where: { id: existing.id }, data, include: COUNTS });
  res.json({ success: true, data: toApi('Tenant', tenant) });
});

// POST /api/tenants/:id/admins — create an admin (or agent) for this business
const createTenantAdmin = asyncHandler(async (req, res) => {
  const tenant = await prisma.tenant.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!tenant) {
    res.status(404);
    throw new Error('Business not found');
  }

  const { name, email, password, role = 'admin' } = req.body;
  if (!['admin', 'agent'].includes(role)) {
    res.status(400);
    throw new Error('Invalid role. Must be admin or agent');
  }
  const exists = typeof email === 'string'
    ? await prisma.admin.findFirst({ where: { email: email.trim().toLowerCase() }, select: { id: true } })
    : null;
  if (exists) {
    res.status(400);
    throw new Error('User already exists with this email');
  }

  const data = prepare('Admin', { name, email, password, role });
  data.password = await hashPassword(data.password);
  const user = await prisma.admin.create({ data: { ...data, tenantId: tenant.id } });

  res.status(201).json({
    success: true,
    data: { _id: user.id, name: user.name, email: user.email, role: user.role, tenant: tenant.id, createdAt: user.createdAt },
  });
});

module.exports = { getTenants, getTenant, createTenant, updateTenant, createTenantAdmin };
