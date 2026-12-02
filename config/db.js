const { PrismaClient } = require('@prisma/client');
const dotenv = require('dotenv');
const { getTenantContext } = require('./tenantContext');
const { HttpError } = require('../utils/httpError');
dotenv.config();

// One shared Prisma client for the whole app (it holds the connection pool).
// DATABASE_URL examples:
//   local: postgresql://postgres:<password>@localhost:5432/crm_dev
//   AWS RDS: postgresql://USER:PASS@xxxx.ap-south-1.rds.amazonaws.com:5432/crm?sslmode=require&connection_limit=10
const basePrisma = new PrismaClient({
  // 'error' is not logged by default: failed queries already throw, and some are expected and
  // handled in code (e.g. unique-key races in the daily jobs), so logging them would look like crashes.
  log: process.env.PRISMA_LOG_QUERIES === 'true' ? ['query', 'warn', 'error'] : ['warn'],
});

/**
 * Tenant isolation, applied to every query in one place (see TENANTS-PLAN.md).
 *
 * DIRECT models have a tenant_id column: reads/updates/deletes/counts get `tenantId = <current tenant>`
 * added to their where, creates get tenantId filled in (a different tenantId in the data is overwritten).
 * VIA models belong to a tenant through a parent relation and are filtered through it.
 * Property types, property conditions, landmarks, notifications (personal) and job runs are not scoped.
 */
const DIRECT = new Set(['Admin', 'Lead', 'Builder', 'Investor', 'WaTemplate', 'WaCampaign', 'WaOptOut']);
const VIA = { LeadComment: 'lead', LeadPropertyCategory: 'lead', FollowUpPick: 'lead', WaMessageLog: 'campaign' };

const WHERE_OPS = new Set([
  'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate',
  'groupBy', 'update', 'updateMany', 'updateManyAndReturn', 'delete', 'deleteMany', 'upsert',
]);
const CREATE_OPS = new Set(['create', 'createMany', 'createManyAndReturn', 'upsert']);

const scopeWhere = (model, where, tenantId) => {
  const w = { ...(where || {}) };
  if (DIRECT.has(model)) {
    w.tenantId = tenantId;
  } else {
    const rel = VIA[model];
    w[rel] = { ...(w[rel] || {}), tenantId };
  }
  return w;
};

const withTenant = (model, data, ctx) => {
  if (ctx.tenantId) return { ...data, tenantId: ctx.tenantId };
  // Super admin in "all businesses" mode: allowed only when the code names the tenant explicitly
  if (data && data.tenantId) return data;
  throw new HttpError(400, 'Select a business first (use the business switcher at the top).');
};

const applyTenantScope = (model, operation, args, ctx) => {
  const scoped = DIRECT.has(model) || VIA[model];
  if (!scoped) return args;
  const a = { ...(args || {}) };

  if (ctx.tenantId && WHERE_OPS.has(operation)) {
    a.where = scopeWhere(model, a.where, ctx.tenantId);
  }
  if (DIRECT.has(model) && CREATE_OPS.has(operation)) {
    if (operation === 'upsert') a.create = withTenant(model, a.create, ctx);
    else if (Array.isArray(a.data)) a.data = a.data.map((d) => withTenant(model, d, ctx));
    else a.data = withTenant(model, a.data, ctx);
  }
  return a;
};

const prisma = basePrisma.$extends({
  name: 'tenant-scope',
  query: {
    $allModels: {
      $allOperations({ model, operation, args, query }) {
        const ctx = getTenantContext();
        return ctx ? query(applyTenantScope(model, operation, args, ctx)) : query(args);
      },
    },
  },
});

let connected = false;

const connectDB = async () => {
  if (!process.env.DATABASE_URL) {
    console.warn('Warning: DATABASE_URL not set. Database features will be unavailable.');
    return;
  }
  try {
    await basePrisma.$connect();
    await basePrisma.$queryRaw`SELECT 1`;
    connected = true;
    const host = new URL(process.env.DATABASE_URL).host;
    console.log(`PostgreSQL Connected: ${host}`);
  } catch (error) {
    console.error(`PostgreSQL Connection Error: ${error.message}`);
    console.warn('Warning: Continuing without database connection. Some features may not work.');
  }
};

const isDbConnected = () => connected;

module.exports = connectDB;
module.exports.connectDB = connectDB;
module.exports.prisma = prisma;
module.exports.basePrisma = basePrisma;
module.exports.isDbConnected = isDbConnected;
module.exports.applyTenantScope = applyTenantScope;
