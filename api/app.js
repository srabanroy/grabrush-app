const express = require('express');
const path = require('path');
const session = require('express-session');
const crypto = require('crypto');
require('dotenv').config();
const { testConnection, executeQuery, closeConnection } = require('./database');
const { stripeWebhook } = require('./src/customerRoutes');
const { sweep } = require('./src/orders');
const rateLimit = require('express-rate-limit');
// Modular routers & shared logger
const logger = require('./src/logger');
const { currentStaff, can } = require('./src/staff');

const { guardUploads } = require('./src/uploads');
const { removeAbandonedUploads } = require('./src/productPhotos');
const { DatabaseSessionStore } = require('./src/sessionStore');
const { sessionSecret, trustProxy } = require('./src/config');
const { wantsJson } = require('./src/authRoutes');
const { loadRules } = require('./src/settings');

const app = express();
// Behind a hosting proxy, the visitor's address and HTTPS are only known from what the proxy passes on.
app.set('trust proxy', trustProxy());
const PORT = process.env.PORT || 9001;

// Middleware
app.post('/stripe/webhook', express.raw({ type: 'application/json' }), stripeWebhook);
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
// A photo never changes under the same name, so browsers keep it.
app.use('/uploads', guardUploads, express.static(path.join(__dirname, 'uploads'), { maxAge: '365d', immutable: true }));

// Session middleware
const sessionStore = new DatabaseSessionStore();
const secret = sessionSecret();
// The app sends its token (a session id) as "Authorization: Bearer <token>". It is turned into the
// signed cookie express-session reads, so every route, sign-out and the suspension check work as for the web.
// Same signing as express-session's cookie-signature: "s:" + id + "." + base64 HMAC-SHA256 without padding.
const signed = id => `s:${id}.${crypto.createHmac('sha256', secret).update(id).digest('base64').replace(/=+$/, '')}`;
app.use((req, res, next) => {
  const token = /^Bearer ([\w-]+)$/.exec(req.headers.authorization || '');
  if (token) req.headers.cookie = `connect.sid=${encodeURIComponent(signed(token[1]))}`;
  next();
});
app.use(session({
  store: sessionStore,
  secret,
  resave: false,
  saveUninitialized: false,
  cookie: { secure: process.env.NODE_ENV === 'production' ? true : 'auto', httpOnly: true, sameSite: 'lax', maxAge: 24 * 60 * 60 * 1000 }
}));

// Rate limiters (kept central)
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: Number(process.env.LOGIN_LIMIT) || 10, skip: req => req.method === 'GET', message: { success: false, error: 'Too many login attempts. Please try again later.' } });
const vendorApiLimiter = rateLimit({ windowMs: 60 * 1000, max: 300, message: { success: false, error: 'Rate limit exceeded. Slow down.' } });
app.use('/login', loginLimiter);
app.use(['/admin/login', '/admin/invite'], loginLimiter);
app.use('/vendor', vendorApiLimiter);

// Business rules as last saved by an admin. Without them the request stops, so nobody is charged by the wrong rule.
app.use((req, res, next) => { loadRules().then(() => next(), next); });

// A suspended account is signed out on its next request.
app.use(async (req, res, next) => {
  if (!req.session.userId) return next();
  try {
    const table = req.session.userType === 'vendor' ? 'vendors' : 'users';
    const result = await executeQuery(`SELECT suspended_at FROM ${table} WHERE id = ?`, [req.session.userId]);
    if (!result.success || (result.data.length && !result.data[0].suspended_at)) return next();
    req.session.destroy(() => (wantsJson(req) || req.headers.authorization
      ? res.status(401).json({ success: false, error: 'This account is suspended.' })
      : res.redirect('/login?error=' + encodeURIComponent('This account is suspended.'))));
  } catch (error) { next(error); }
});

// Aggregated router mounts auth, general, and vendor routes
const { buildRouter } = require('./src/routes');
app.use('/', buildRouter());

// Get all users endpoint (for admin purposes)
app.get('/users', async (req, res) => {
  const staff = await currentStaff(req);
  if (!staff || !can(staff, 'accounts.view')) return res.status(403).json({ success: false, error: 'Staff only' });
  try {
    const result = await executeQuery('SELECT id, name, email, street, city, zip, phone, created_at FROM users WHERE is_verified = TRUE ORDER BY created_at DESC');
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Start server
const { initDatabase } = require('./src/bootstrap');
async function start() {
  const isConnected = await testConnection();
  if (!isConnected) {
    logger.error('Database connection failed. Please check configuration.');
    return;
  }
  logger.info('Database connected successfully');
  await initDatabase();
  // Releases unpaid checkouts and retries failed refunds.
  setInterval(sweep, 60 * 1000).unref();
  setInterval(() => removeAbandonedUploads().catch(error => logger.error('Removing unused photos failed', error)), 3600000).unref();
  setInterval(() => sessionStore.removeExpired().catch(error => logger.error('Removing old sessions failed', error)), 3600000).unref();
}

if (require.main === module) {
  app.listen(PORT, () => {
    logger.info(`Server running on http://localhost:${PORT}`);
    start();
  });

  // Graceful shutdown
  process.on('SIGINT', async () => {
    console.log('\n🛑 Shutting down server...');
    await closeConnection();
    process.exit(0);
  });
}

module.exports = { app };
