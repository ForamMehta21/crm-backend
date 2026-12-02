/**
 * Runs a command with .env + AWS Secrets Manager values in its environment.
 *   node scripts/with-secrets.js prisma migrate deploy
 *   node scripts/with-secrets.js node scripts/pg/verifyMigration.js
 * Without AWS_SECRETS_IDS it just uses .env (local development).
 */
require('dotenv').config();
const path = require('path');
const { spawn } = require('child_process');
const { loadSecrets } = require('../config/secrets');

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) {
  console.error('Usage: node scripts/with-secrets.js <command> [args...]');
  process.exit(1);
}

loadSecrets()
  .then(() => {
    // Local binaries (prisma) resolve from node_modules/.bin
    const bin = path.join(__dirname, '..', 'node_modules', '.bin');
    const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    // Windows needs a shell to run .cmd shims (npx/prisma); pass one command string to avoid DEP0190
    const child = process.platform === 'win32'
      ? spawn([cmd, ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '), { stdio: 'inherit', env, shell: true })
      : spawn(cmd, args, { stdio: 'inherit', env });
    child.on('exit', (code) => process.exit(code ?? 1));
  })
  .catch((err) => {
    console.error(`Could not load secrets: ${err.message}`);
    process.exit(1);
  });
