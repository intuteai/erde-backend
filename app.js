require('dotenv').config();
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const logger = require('./utils/logger');

/* =========================
   ROUTES
========================= */
const authRoutes               = require('./routes/auth.js');
const userRoutes               = require('./routes/user.js');
const customerRoutes           = require('./routes/customer.js');
const vehicleTypeRoutes        = require('./routes/vehicleType.js');
const vehicleCategoryRoutes    = require('./routes/vehicleCategory.js');
const vehicleMasterRoutes      = require('./routes/vehicle-master.js');
const vehicleRoutes            = require('./routes/vehicle.js');
const vehicleLocationRoutes    = require('./routes/vehicleLocation.js'); // ✅ NEW
const batteryRoutes            = require('./routes/battery.js');
const motorRoutes              = require('./routes/motor.js');
const faultsRoutes             = require('./routes/faults.js');
const configRoutes             = require('./routes/config.js');
const telemetryRoutes          = require('./routes/telemetry.js');
const locationRoutes           = require('./routes/location.js');
const databaseLogsRoutes       = require('./routes/databaseLogs.js');
const databaseLogsExportRoutes = require('./routes/database-logs-export.js');
const vcuRoutes                = require('./routes/vcu.js');
const hmiRoutes                = require('./routes/hmi.js');

/* =========================
   RATE LIMITERS
========================= */
const { generalLimiter, strictLimiter } = require('./middleware/rateLimiter');

const app = express();

// Express 5 parses query strings "simple" by default; keep Express 4's nested parsing
// (a[b]=1, ids[]=1) so existing clients behave exactly as before.
app.set('query parser', 'extended');

/* =========================
   CORS CONFIG
========================= */
// CORS_ALLOWED_ORIGINS in .env was previously defined but never read here —
// the allowlist was a hardcoded array, so entries like the production
// .env's localhost:8080 (VPN tunnel access) had no actual effect. Merging
// it in, additively, so the env var does what its name says without
// dropping any of the origins already known to work below.
const envOrigins = (process.env.CORS_ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const allowedOrigins = [
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
  'http://analytics.erdeenergy.in',
  'https://analytics.erdeenergy.in',
  ...envOrigins,
];

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        logger.warn(`CORS blocked origin: ${origin}`);
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
  })
);

/* =========================
   BODY PARSERS
========================= */
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
// Express 5 leaves req.body undefined when a request has no body; routes destructure it,
// so keep Express 4's empty-object default (a missing field then gets a 400, not a 500).
app.use((req, res, next) => {
  if (req.body === undefined) req.body = {};
  next();
});

/* =========================
   COOKIE & SECURITY
========================= */
app.use(cookieParser());
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc:  ["'self'"],
        connectSrc: ["'self'", 'https://analytics.erdeenergy.in'],
        imgSrc:     ["'self'", 'data:'],
        styleSrc:   ["'self'", "'unsafe-inline'"],
      },
    },
    hsts:       { maxAge: 31536000, includeSubDomains: true },
    frameguard: { action: 'deny' },
    noSniff:    true,
  })
);

/* =========================
   PUBLIC ROUTES
========================= */
app.use('/api/auth', strictLimiter, authRoutes);

app.get('/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
  });
});

/* =========================
   PROTECTED ROUTES
========================= */
app.use('/api/user',               generalLimiter, userRoutes);
app.use('/api/customers',          generalLimiter, customerRoutes);
app.use('/api/vehicle-types',      generalLimiter, vehicleTypeRoutes);
app.use('/api/vehicle-categories', generalLimiter, vehicleCategoryRoutes);

app.use('/api/vehicle-master',     generalLimiter, vehicleMasterRoutes);
app.use('/vehicle-master',         generalLimiter, vehicleMasterRoutes); // legacy

app.use('/api/vehicles',           generalLimiter, vehicleRoutes);
app.use('/api/vehicles',           generalLimiter, vehicleLocationRoutes); // ✅ LIVE LOCATION SSE

app.use('/api/battery',            generalLimiter, batteryRoutes);
app.use('/api/motor',              generalLimiter, motorRoutes);
app.use('/api/faults',             generalLimiter, faultsRoutes);

app.use('/api/database-logs',       generalLimiter, databaseLogsRoutes);
app.use('/api/database-logs',       generalLimiter, databaseLogsExportRoutes);

app.use('/api/config',              generalLimiter, configRoutes);
app.use('/api/telemetry',           generalLimiter, telemetryRoutes);
app.use('/api/location',            generalLimiter, locationRoutes);
app.use('/api/vcu',                 generalLimiter, vcuRoutes);
app.use('/api/hmi',                 generalLimiter, hmiRoutes);

/* =========================
   404 HANDLER
========================= */
app.use((req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

/* =========================
   GLOBAL ERROR HANDLER
========================= */
app.use((err, req, res, next) => {
  logger.error(`Unhandled error: ${err.message}`, {
    stack: err.stack,
  });

  res.status(err.status || 500).json({
    error:
      process.env.NODE_ENV === 'production'
        ? 'Internal server error'
        : err.message,
  });
});

module.exports = app;
