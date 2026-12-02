/**
 * Smoke test against a running server (used by CI and after each deploy).
 *   BASE_URL=http://localhost:5000 node scripts/ci/smoke.js            -> health check only
 *   SMOKE_EMAIL=... SMOKE_PASSWORD=... node scripts/ci/smoke.js         -> also logs in and reads leads
 */
const BASE = (process.env.BASE_URL || 'http://localhost:5000').replace(/\/$/, '');
const WAIT_SECONDS = Number(process.env.SMOKE_WAIT_SECONDS || 60);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const call = async (method, path, { token, body } = {}) => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
};

const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) process.exitCode = 1;
  return ok;
};

(async () => {
  // 1. Wait until the server is up and the database answers
  let health;
  for (let i = 0; i < WAIT_SECONDS; i++) {
    try {
      health = await call('GET', '/api/health');
      if (health.status === 200) break;
    } catch {
      /* not listening yet */
    }
    await sleep(1000);
  }
  if (!check('GET /api/health', health?.status === 200, health ? `status ${health.status}` : 'no response')) return;

  // 2. Optional authenticated checks
  const email = process.env.SMOKE_EMAIL;
  const password = process.env.SMOKE_PASSWORD;
  if (!email || !password) return;

  const login = await call('POST', '/api/auth/login', { body: { email, password } });
  const token = login.json?.data?.token;
  if (!check('POST /api/auth/login', login.status === 200 && !!token, `status ${login.status}`)) return;

  const stats = await call('GET', '/api/leads/stats', { token });
  check('GET /api/leads/stats', stats.status === 200, `status ${stats.status}`);

  const leads = await call('GET', '/api/leads?page=1&limit=5', { token });
  check('GET /api/leads', leads.status === 200, `status ${leads.status}`);

  const notifications = await call('GET', '/api/notifications', { token });
  check('GET /api/notifications', notifications.status === 200, `status ${notifications.status}`);
})().catch((err) => {
  console.error(`FAIL  ${err.message}`);
  process.exitCode = 1;
});
