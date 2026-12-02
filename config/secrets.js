/**
 * Loads configuration from AWS Secrets Manager into process.env before the app starts.
 *
 * Off by default: when AWS_SECRETS_IDS is not set (local development) nothing happens and
 * the app uses backend/.env as before.
 *
 * On AWS set (in the EC2 .env or environment):
 *   AWS_REGION=ap-south-1
 *   AWS_SECRETS_IDS=crm/prod/app      (comma-separated names or ARNs; one secret is enough)
 *
 * Secret format (JSON key/value):
 *   - If it has "username", "password", "host" (+ optional "port", "dbname"), DATABASE_URL is
 *     built from them (password URL-encoded, SSL required).
 *   - Every other key ("JWT_SECRET", "GMAIL_APP_PASSWORD", ...) becomes an env var.
 *   DB and app keys can live in the same secret or in separate ones.
 *
 * Secret values override .env values. Only key NAMES are logged, never values.
 * Credentials come from the EC2 instance role (no AWS keys in files).
 */
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');

const DB_KEYS = ['username', 'password', 'host', 'port', 'dbname', 'engine', 'dbInstanceIdentifier', 'dbClusterIdentifier'];

const buildDatabaseUrl = (s) => {
  const user = encodeURIComponent(s.username);
  const pass = encodeURIComponent(s.password);
  const port = s.port || 5432;
  const db = encodeURIComponent(s.dbname || process.env.DB_NAME || 'crm');
  const params = new URLSearchParams({
    sslmode: process.env.DB_SSLMODE || 'require',
    connection_limit: process.env.DB_CONNECTION_LIMIT || '10',
  });
  return `postgresql://${user}:${pass}@${s.host}:${port}/${db}?${params}`;
};

const loadSecrets = async () => {
  const ids = (process.env.AWS_SECRETS_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (ids.length === 0) return { loaded: false };

  const client = new SecretsManagerClient({ region: process.env.AWS_REGION || 'ap-south-1' });

  for (const id of ids) {
    const res = await client.send(new GetSecretValueCommand({ SecretId: id }));
    if (!res.SecretString) throw new Error(`Secret "${id}" has no string value`);

    let data;
    try {
      data = JSON.parse(res.SecretString);
    } catch {
      throw new Error(`Secret "${id}" must be JSON key/value pairs`);
    }

    const isRdsSecret = data.username && data.password && data.host;
    if (isRdsSecret) {
      process.env.DATABASE_URL = buildDatabaseUrl(data);
    }

    const keys = [];
    for (const [key, value] of Object.entries(data)) {
      if (isRdsSecret && DB_KEYS.includes(key)) continue;
      process.env[key] = typeof value === 'string' ? value : JSON.stringify(value);
      keys.push(key);
    }

    console.log(`[Secrets] Loaded "${id}": ${isRdsSecret ? 'DATABASE_URL' : ''}${isRdsSecret && keys.length ? ', ' : ''}${keys.join(', ')}`);
  }

  return { loaded: true };
};

module.exports = { loadSecrets, buildDatabaseUrl };
