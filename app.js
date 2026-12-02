// The Express app. Started by server.js after configuration (and AWS secrets) are loaded.
const express = require('express');
const { connectDB, prisma } = require('./config/db');
const { errorHandler, notFound } = require('./middleware/errorHandler');
const { initCronJobs } = require('./utils/cronJobs');

const app = express();

// Configure CORS (tolerates spaces and a trailing "/" in ALLOWED_ORIGINS)
const normalizeOrigin = (o) => o.trim().replace(/\/+$/, '');
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(normalizeOrigin).filter(Boolean)
  : [
      'http://localhost:3000',
      'http://localhost:3001',
      'http://127.0.0.1:3000',
      'http://127.0.0.1:3001'
    ];

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (!origin || allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Tenant-Id');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  next();
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get('/', (req, res) => {
  res.json({ message: 'Real Estate CRM API is running...' });
});

// Health check for deploys/monitoring: 200 only when the database answers.
app.get('/api/health', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', db: 'up', commit: process.env.GIT_COMMIT || null });
  } catch {
    res.status(503).json({ status: 'error', db: 'down' });
  }
});

app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api/users', require('./routes/userRoutes'));
app.use('/api/property-types', require('./routes/propertyTypeRoutes'));
app.use('/api/property-conditions', require('./routes/propertyConditionRoutes'));
app.use('/api/landmarks', require('./routes/landmarkRoutes'));
app.use('/api/leads', require('./routes/leadRoutes'));
app.use('/api/builders', require('./routes/builderRoutes'));
app.use('/api/investors', require('./routes/investorRoutes'));
app.use('/api/whatsapp', require('./routes/whatsappRoutes'));
app.use('/api/notifications', require('./routes/notificationRoutes'));
app.use('/api/tenants', require('./routes/tenantRoutes'));

app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 5000;

// Start server
const startServer = async () => {
  await connectDB();
  initCronJobs();
  const server = app.listen(PORT, () => {
    console.log(`Server running in ${process.env.NODE_ENV} mode on port ${PORT}`);
  });

  // Close the database pool cleanly on restart/deploy (PM2 sends SIGINT, systemd/Docker SIGTERM)
  const shutdown = (signal) => {
    console.log(`${signal} received, shutting down...`);
    server.close(async () => {
      await prisma.$disconnect().catch(() => {});
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 10000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
};

module.exports = { app, startServer };
