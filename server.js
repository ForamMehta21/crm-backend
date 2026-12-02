// Entry point: loads .env, then AWS Secrets Manager (only when AWS_SECRETS_IDS is set),
// and only then loads the app, so the database client sees the final DATABASE_URL.
require('dotenv').config();
const { loadSecrets } = require('./config/secrets');

loadSecrets()
  .then(() => require('./app').startServer())
  .catch((err) => {
    console.error(`Startup failed: ${err.message}`);
    process.exit(1);
  });
