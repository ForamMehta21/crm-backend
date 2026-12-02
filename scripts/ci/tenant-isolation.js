/**
 * End-to-end check that businesses (tenants) cannot see each other's data.
 * Creates a throwaway business, so run it against a test database (CI does).
 *
 *   BASE_URL=http://localhost:5000 \
 *   SUPER_EMAIL=... SUPER_PASSWORD=... \
 *   GOYAM_EMAIL=admin@realestate.com GOYAM_PASSWORD=admin123 \
 *   node scripts/ci/tenant-isolation.js
 */
const BASE = (process.env.BASE_URL || 'http://localhost:5000').replace(/\/$/, '');
const { SUPER_EMAIL, SUPER_PASSWORD } = process.env;
const GOYAM_EMAIL = process.env.GOYAM_EMAIL || 'admin@realestate.com';
const GOYAM_PASSWORD = process.env.GOYAM_PASSWORD || 'admin123';

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures += 1;
};

const call = async (method, path, { token, tenant, body } = {}) => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(tenant ? { 'X-Tenant-Id': tenant } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
};

const login = async (email, password) => {
  const r = await call('POST', '/api/auth/login', { body: { email, password } });
  if (r.status !== 200) throw new Error(`login ${email} failed: ${r.status} ${r.json.message || ''}`);
  return r.json.data;
};

(async () => {
  if (!SUPER_EMAIL || !SUPER_PASSWORD) throw new Error('Set SUPER_EMAIL and SUPER_PASSWORD');
  const run = Date.now().toString().slice(-8);
  const phone = `98${run}`;

  // Super admin creates a second business and its admin
  const superUser = await login(SUPER_EMAIL, SUPER_PASSWORD);
  check('super admin login has no business', superUser.role === 'superadmin' && !superUser.tenant);
  const S = superUser.token;

  const tenants = await call('GET', '/api/tenants', { token: S });
  const goyam = (tenants.json.data || []).find((t) => t.name === 'Goyam Consultancy');
  check('Goyam Consultancy exists', Boolean(goyam), `${tenants.json.count} business(es)`);

  const created = await call('POST', '/api/tenants', {
    token: S,
    body: { name: `Test Business ${run}`, waAccessToken: 'secret-token', gmailUser: `test${run}@gmail.com`, gmailAppPassword: 'app-pass' },
  });
  const t2 = created.json.data;
  check('create business', created.status === 201, `status ${created.status}`);
  check('secrets are never returned', t2 && t2.hasWaAccessToken === true && t2.hasGmailAppPassword === true && !('waAccessToken' in t2) && !('gmailAppPassword' in t2));

  const t2AdminEmail = `admin${run}@testbiz.com`;
  const adminRes = await call('POST', `/api/tenants/${t2._id}/admins`, {
    token: S, body: { name: 'Test Admin', email: t2AdminEmail, password: 'secret123' },
  });
  check('create admin for the business', adminRes.status === 201, `status ${adminRes.status}`);

  const goyamUser = await login(GOYAM_EMAIL, GOYAM_PASSWORD);
  const G = goyamUser.token;
  const t2User = await login(t2AdminEmail, 'secret123');
  const T = t2User.token;
  check('login returns the business', goyamUser.tenant?.name === 'Goyam Consultancy' && t2User.tenant?._id === t2._id);

  // Goyam creates a lead
  const gLead = await call('POST', '/api/leads', { token: G, body: { fullName: `Goyam ${run}`, phoneNumber: phone, leadType: 'Buyer' } });
  check('Goyam creates a lead', gLead.status === 201, `status ${gLead.status}`);
  const gLeadId = gLead.json.data?._id;

  // The second business cannot see or touch it
  const t2Leads = await call('GET', '/api/leads?limit=100', { token: T });
  check('new business sees no Goyam leads', t2Leads.status === 200 && t2Leads.json.total === 0, `total ${t2Leads.json.total}`);
  check('cannot open a Goyam lead', (await call('GET', `/api/leads/${gLeadId}`, { token: T })).status === 404);
  check('cannot update a Goyam lead', (await call('PUT', `/api/leads/${gLeadId}`, { token: T, body: { fullName: 'hacked' } })).status === 404);
  check('cannot delete a Goyam lead', (await call('DELETE', `/api/leads/${gLeadId}`, { token: T })).status === 404);
  check('cannot comment on a Goyam lead', (await call('POST', `/api/leads/${gLeadId}/comments`, { token: T, body: { text: 'x' } })).status === 404);
  const stats = await call('GET', '/api/leads/stats', { token: T });
  check('stats only count own leads', stats.json.data?.total === 0, `total ${stats.json.data?.total}`);

  // Same phone number is allowed in another business, but not twice in the same one
  const t2Lead = await call('POST', '/api/leads', { token: T, body: { fullName: `T2 ${run}`, phoneNumber: phone, leadType: 'Buyer' } });
  check('same phone allowed in another business', t2Lead.status === 201, `status ${t2Lead.status}`);
  const dup = await call('POST', '/api/leads', { token: T, body: { fullName: 'dup', phoneNumber: phone } });
  check('duplicate phone refused within a business', dup.status === 409, `status ${dup.status}`);
  const crossAssign = await call('POST', '/api/leads', { token: T, body: { phoneNumber: `97${run}`, assignedTo: goyamUser._id } });
  check('cannot assign to a user of another business', crossAssign.status === 400, `status ${crossAssign.status}`);

  // Users and builders are per business
  const t2Users = await call('GET', '/api/users', { token: T });
  check('users list shows own business only', (t2Users.json.data || []).every((u) => u.tenant?._id === t2._id), `${t2Users.json.count} user(s)`);
  check('cannot open a Goyam user', (await call('GET', `/api/users/${goyamUser._id}`, { token: T })).status === 404);
  const builder = await call('POST', '/api/builders', { token: T, body: { name: `B ${run}`, number: '1', companyName: 'C' } });
  check('business creates a builder', builder.status === 201, `status ${builder.status}`);
  const gBuilders = await call('GET', '/api/builders', { token: G });
  check('Goyam does not see it', !(gBuilders.json.data || []).some((b) => b._id === builder.json.data?._id));

  const gSearch = await call('GET', `/api/leads?search=${phone}`, { token: G });
  check('Goyam sees only its own lead with that phone', gSearch.json.total === 1, `total ${gSearch.json.total}`);

  // Super admin: all businesses, or one via X-Tenant-Id
  const allSearch = await call('GET', `/api/leads?search=${phone}`, { token: S });
  check('super admin sees both businesses', allSearch.json.total === 2, `total ${allSearch.json.total}`);
  check('lead shows its business name', (allSearch.json.data || []).every((l) => l.tenant && l.tenant.name));
  const oneSearch = await call('GET', `/api/leads?search=${phone}`, { token: S, tenant: t2._id });
  check('super admin can focus on one business', oneSearch.json.total === 1 && oneSearch.json.data[0]._id === t2Lead.json.data?._id);
  const noTenantCreate = await call('POST', '/api/builders', { token: S, body: { name: 'x', number: '1', companyName: 'c' } });
  check('super admin must pick a business to create', noTenantCreate.status === 400, `status ${noTenantCreate.status}`);
  const scopedCreate = await call('POST', '/api/leads', { token: S, tenant: t2._id, body: { phoneNumber: `96${run}` } });
  check('super admin creates in the picked business', scopedCreate.status === 201 && scopedCreate.json.data?.tenant?._id === t2._id);
  check('business admin cannot use the tenant API', (await call('GET', '/api/tenants', { token: G })).status === 403);
  check('X-Tenant-Id is ignored for business users', (await call('GET', `/api/leads?search=${phone}`, { token: G, tenant: t2._id })).json.total === 1);

  // Disabling a business locks its users out
  await call('PUT', `/api/tenants/${t2._id}`, { token: S, body: { isActive: false } });
  check('disabled business: API refused', (await call('GET', '/api/leads', { token: T })).status === 403);
  check('disabled business: login refused', (await call('POST', '/api/auth/login', { body: { email: t2AdminEmail, password: 'secret123' } })).status === 403);
  check('Goyam unaffected', (await call('GET', '/api/leads', { token: G })).status === 200);

  // Clean up the Goyam test lead (the throwaway business stays disabled)
  await call('DELETE', `/api/leads/${gLeadId}`, { token: G });

  console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll tenant isolation checks passed');
  process.exitCode = failures ? 1 : 0;
})().catch((err) => {
  console.error(`FAIL  ${err.message}`);
  process.exitCode = 1;
});
