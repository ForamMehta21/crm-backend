/**
 * Creates the default admin of Goyam Consultancy if it does not exist yet.
 * Usage (from backend/): npm run seed
 */
require('dotenv').config();
const { prisma } = require('../config/db');
const { prepare } = require('../db/models');
const { hashPassword } = require('../db/passwords');
const { DEFAULT_TENANT_ID } = require('../config/tenantContext');

const EMAIL = 'admin@realestate.com';
const PASSWORD = 'admin123';

const seedAdmin = async () => {
  try {
    const adminExists = await prisma.admin.findUnique({ where: { email: EMAIL } });

    if (adminExists) {
      console.log('Admin already exists');
      return;
    }

    const data = prepare('Admin', { name: 'Admin', email: EMAIL, password: PASSWORD, role: 'admin' });
    data.password = await hashPassword(data.password);
    await prisma.admin.create({ data: { ...data, tenantId: DEFAULT_TENANT_ID } }); // admin of Goyam Consultancy

    console.log('Admin created successfully');
    console.log(`Email: ${EMAIL}`);
    console.log(`Password: ${PASSWORD}`);
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
};

seedAdmin();
