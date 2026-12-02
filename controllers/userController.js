const asyncHandler = require('express-async-handler');
const { prisma, basePrisma } = require('../config/db');
const { prepare } = require('../db/models');
const { hashPassword } = require('../db/passwords');
const { toApi, many } = require('../db/serialize');
const { ADMIN_PUBLIC, TENANT_NAME } = require('../db/includes');

// Users of the current business (all businesses for the super admin), with the business name
const USER_SELECT = { ...ADMIN_PUBLIC, tenant: TENANT_NAME };

// Get all users (admin only)
const getUsers = asyncHandler(async (req, res) => {
  const users = await prisma.admin.findMany({ select: USER_SELECT, orderBy: { createdAt: 'desc' } });
  res.json({
    success: true,
    count: users.length,
    data: many('Admin', users)
  });
});

// Get user by ID (admin only)
const getUserById = asyncHandler(async (req, res) => {
  const user = await prisma.admin.findUnique({ where: { id: req.params.id }, select: USER_SELECT });
  if (user) {
    res.json({
      success: true,
      data: toApi('Admin', user)
    });
  } else {
    res.status(404);
    throw new Error('User not found');
  }
});

// Create new user (admin only)
const createUser = asyncHandler(async (req, res) => {
  const { name, email, password, role } = req.body;

  // Emails are unique across all businesses (they are the login)
  const userExists = typeof email === 'string'
    ? await basePrisma.admin.findUnique({ where: { email: email.trim().toLowerCase() } })
    : null;
  if (userExists) {
    res.status(400);
    throw new Error('User already exists with this email');
  }

  // Validate role
  const validRoles = ['admin', 'agent'];
  if (role && !validRoles.includes(role)) {
    res.status(400);
    throw new Error('Invalid role. Must be admin or agent');
  }

  const data = prepare('Admin', { name, email, password, role: role || 'agent' });
  data.password = await hashPassword(data.password);

  // The user joins the current business. The super admin viewing all businesses names one in `tenant`.
  if (!req.tenantId && req.body.tenant) {
    const tenant = await basePrisma.tenant.findUnique({ where: { id: String(req.body.tenant) }, select: { id: true } });
    if (!tenant) {
      res.status(400);
      throw new Error('Business not found');
    }
    data.tenantId = tenant.id;
  }
  const user = await prisma.admin.create({ data });

  res.status(201).json({
    success: true,
    data: {
      _id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      tenant: user.tenantId,
      createdAt: user.createdAt
    }
  });
});

// Update user (admin only)
const updateUser = asyncHandler(async (req, res) => {
  const user = await prisma.admin.findUnique({ where: { id: req.params.id } });

  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  const { name, email, role, password } = req.body;

  if (user.role === 'superadmin' && role && role !== 'superadmin') {
    res.status(400);
    throw new Error('The super admin role cannot be changed here');
  }

  // Validate role if provided
  if (role) {
    const validRoles = ['admin', 'agent'];
    if (!validRoles.includes(role)) {
      res.status(400);
      throw new Error('Invalid role. Must be admin or agent');
    }
  }

  const changes = {};
  if (role) changes.role = role;
  if (name) changes.name = name;
  if (email) changes.email = email;
  if (password) changes.password = password;

  const data = prepare('Admin', changes, { partial: true });
  if (data.password) data.password = await hashPassword(data.password);

  const updatedUser = await prisma.admin.update({ where: { id: user.id }, data });

  res.json({
    success: true,
    data: {
      _id: updatedUser.id,
      name: updatedUser.name,
      email: updatedUser.email,
      role: updatedUser.role,
      createdAt: updatedUser.createdAt,
      updatedAt: updatedUser.updatedAt
    }
  });
});

// Delete user (admin only)
const deleteUser = asyncHandler(async (req, res) => {
  const user = await prisma.admin.findUnique({ where: { id: req.params.id }, select: { id: true } });

  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  // Prevent deleting yourself
  if (user.id === req.admin.id) {
    res.status(400);
    throw new Error('You cannot delete your own account');
  }

  // Leads, comments and campaigns that pointed to this user keep existing (reference set to null)
  await prisma.admin.delete({ where: { id: user.id } });
  res.json({
    success: true,
    message: 'User removed'
  });
});

module.exports = {
  getUsers,
  getUserById,
  createUser,
  updateUser,
  deleteUser
};
