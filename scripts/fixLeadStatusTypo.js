/**
 * One-time fix: renames the misspelled lead status 'booed someware else'
 * to 'booked somewhere else' on existing leads.
 *
 * Usage (from backend/):  node scripts/fixLeadStatusTypo.js
 * Safe to run more than once.
 */
require('dotenv').config();
const { prisma } = require('../config/db');

(async () => {
  const result = await prisma.lead.updateMany({
    where: { leadStatus: 'booed someware else' },
    data: { leadStatus: 'booked somewhere else' },
  });
  console.log(`Updated ${result.count} lead(s).`);
})()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
