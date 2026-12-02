/**
 * The tenant (business) the current request or background job works for.
 *
 * Set once per request by middleware/auth.js (protect) and per background job with runAsTenant().
 * config/db.js reads it to scope every Prisma query, so controllers never filter by tenant themselves.
 *
 *   { tenantId: '...', role, adminId }  -> queries limited to that tenant
 *   { tenantId: null, role: 'superadmin' } -> super admin viewing all tenants (reads/edits allowed,
 *                                           creating tenant data is refused: "Select a business first")
 *   no context (startup, scripts, cron loop) -> unscoped; code must filter explicitly
 */
const { AsyncLocalStorage } = require('async_hooks');

const DEFAULT_TENANT_ID = '000000000000000000000001'; // Goyam Consultancy (created by the tenants migration)

const storage = new AsyncLocalStorage();

const getTenantContext = () => storage.getStore() || null;

const runWithTenantContext = (ctx, fn) => storage.run(ctx, fn);

// Background work for one tenant (daily digest, reminders, campaign sending)
const runAsTenant = (tenantId, fn) => storage.run({ tenantId, role: 'system' }, fn);

// Escape hatch for code that must see every tenant even inside a request (e.g. webhook routing)
const runUnscoped = (fn) => storage.run(undefined, fn);

module.exports = { DEFAULT_TENANT_ID, getTenantContext, runWithTenantContext, runAsTenant, runUnscoped };
