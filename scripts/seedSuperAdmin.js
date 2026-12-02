/**
 * Creates (or resets the password of) the super admin, who manages all businesses.
 * Usage (from backend/):
 *   npm run seed:superadmin -- <email> <password> [name]
 * or with SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD / SUPERADMIN_NAME set (e.g. in AWS Secrets Manager).
 */
require('dotenv').config();
const { prisma } = require('../config/db');
const { prepare } = require('../db/models');
const { hashPassword } = require('../db/passwords');

const [argEmail, argPassword, ...nameParts] = process.argv.slice(2);
const email = argEmail || process.env.SUPERADMIN_EMAIL;
const password = argPassword || process.env.SUPERADMIN_PASSWORD;
const name = nameParts.join(' ') || process.env.SUPERADMIN_NAME || 'Super Admin';

const run = async () => {
  if (!email || !password) {
    console.error('Usage: npm run seed:superadmin -- <email> <password> [name]');
    process.exitCode = 1;
    return;
  }
  try {
    const data = prepare('Admin', { name, email, password, role: 'superadmin' });
    data.password = await hashPassword(data.password);

    const existing = await prisma.admin.findUnique({ where: { email: data.email } });
    if (existing && existing.role !== 'superadmin') {
      console.error(`${data.email} is already a ${existing.role} of a business. Use another email for the super admin.`);
      process.exitCode = 1;
      return;
    }
    if (existing) {
      await prisma.admin.update({ where: { id: existing.id }, data: { password: data.password, name: data.name } });
      console.log(`Super admin ${data.email} already existed: password and name updated`);
    } else {
      await prisma.admin.create({ data: { ...data, tenantId: null } });
      console.log(`Super admin created: ${data.email}`);
    }
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
};

run();
