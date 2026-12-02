const asyncHandler = require('express-async-handler');
const { prisma } = require('../config/db');
const { matchPassword } = require('../db/passwords');
const generateToken = require('../utils/generateToken');

const tenantInfo = (tenant) => (tenant ? { _id: tenant.id, name: tenant.name } : null);

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  // Emails are stored lowercase (as the Mongoose schema did)
  const admin = typeof email === 'string'
    ? await prisma.admin.findUnique({
      where: { email: email.trim().toLowerCase() },
      include: { tenant: { select: { id: true, name: true, isActive: true } } },
    })
    : null;

  if (admin && (await matchPassword(password, admin.password))) {
    if (admin.role !== 'superadmin' && admin.tenant && !admin.tenant.isActive) {
      res.status(403);
      throw new Error('Your business account is disabled. Contact the administrator.');
    }
    res.json({
      success: true,
      data: {
        _id: admin.id,
        name: admin.name,
        email: admin.email,
        role: admin.role,
        tenant: tenantInfo(admin.tenant),
        token: generateToken(admin.id)
      }
    });
  } else {
    res.status(401);
    throw new Error('Invalid email or password');
  }
});

// req.admin is loaded by the protect middleware (with its business)
const getProfile = asyncHandler(async (req, res) => {
  const admin = req.admin;
  res.json({
    success: true,
    data: {
      _id: admin.id,
      name: admin.name,
      email: admin.email,
      role: admin.role,
      tenant: tenantInfo(admin.tenant)
    }
  });
});

module.exports = { login, getProfile };
