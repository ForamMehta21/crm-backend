const jwt = require('jsonwebtoken');
const asyncHandler = require('express-async-handler');
const { basePrisma } = require('../config/db');
const { runWithTenantContext } = require('../config/tenantContext');
const { ADMIN_PUBLIC } = require('../db/includes');

const isObjectId = (v) => /^[0-9a-fA-F]{24}$/.test(String(v || ''));

/**
 * Authenticates the request and fixes the tenant (business) it works in:
 *   - admin / agent: their own business (a disabled business cannot log in)
 *   - superadmin: the business chosen in the X-Tenant-Id header, or all businesses when absent
 * Everything after this middleware runs inside that tenant context (see config/db.js).
 */
const protect = asyncHandler(async (req, res, next) => {
  let token;

  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) {
    res.status(401);
    throw new Error('Not authorized, no token');
  }

  let admin;
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    admin = await basePrisma.admin.findUnique({
      where: { id: String(decoded.id) },
      select: { ...ADMIN_PUBLIC, tenant: { select: { id: true, name: true, isActive: true } } },
    });
  } catch (error) {
    res.status(401);
    throw new Error('Not authorized, token failed');
  }

  if (!admin) {
    res.status(401);
    throw new Error('Not authorized, admin not found');
  }

  let tenantId = null;
  if (admin.role === 'superadmin') {
    const requested = req.get('x-tenant-id');
    if (requested && requested !== 'all') {
      if (!isObjectId(requested)) {
        res.status(400);
        throw new Error('Invalid business id');
      }
      const tenant = await basePrisma.tenant.findUnique({ where: { id: requested }, select: { id: true } });
      if (!tenant) {
        res.status(400);
        throw new Error('Selected business not found');
      }
      tenantId = tenant.id;
    }
  } else {
    if (!admin.tenantId || !admin.tenant) {
      res.status(403);
      throw new Error('Your account is not linked to a business');
    }
    if (!admin.tenant.isActive) {
      res.status(403);
      throw new Error('Your business account is disabled. Contact the administrator.');
    }
    tenantId = admin.tenantId;
  }

  // `_id` kept as an alias so code written for Mongoose (req.admin._id) still works
  req.admin = { ...admin, _id: admin.id };
  req.tenantId = tenantId;

  runWithTenantContext({ tenantId, role: admin.role, adminId: admin.id }, next);
});

const isSuperAdmin = (admin) => admin?.role === 'superadmin';
const isAdminRole = (admin) => admin?.role === 'admin' || admin?.role === 'superadmin';

const adminOnly = (req, res, next) => {
  if (isAdminRole(req.admin)) {
    next();
  } else {
    res.status(403);
    throw new Error('Access denied. Admin only.');
  }
};

const superAdminOnly = (req, res, next) => {
  if (isSuperAdmin(req.admin)) {
    next();
  } else {
    res.status(403);
    throw new Error('Access denied. Super admin only.');
  }
};

const agentOnly = (req, res, next) => {
  if (req.admin && req.admin.role === 'agent') {
    next();
  } else {
    res.status(403);
    throw new Error('Access denied. Agent only.');
  }
};

const allowBoth = (req, res, next) => {
  if (req.admin && ['superadmin', 'admin', 'agent'].includes(req.admin.role)) {
    next();
  } else {
    res.status(403);
    throw new Error('Access denied.');
  }
};

module.exports = { protect, adminOnly, superAdminOnly, agentOnly, allowBoth, isSuperAdmin, isAdminRole };
