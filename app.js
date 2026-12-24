const express = require('express');
const path = require('path');
const session = require('express-session');
require('dotenv').config();
const { testConnection, executeQuery, closeConnection } = require('./database');
const { stripeWebhook } = require('./src/customerRoutes');
const { sweep } = require('./src/orders');
const rateLimit = require('express-rate-limit');
// Modular routers & shared logger
const logger = require('./src/logger');
const { currentStaff, can } = require('./src/staff');

const { guardUploads } = require('./src/uploads');
const { DatabaseSessionStore } = require('./src/sessionStore');
const { sessionSecret, trustProxy } = require('./src/config');

const app = express();
// Behind a hosting proxy, the visitor's address and HTTPS are only known from what the proxy passes on.
app.set('trust proxy', trustProxy());
const PORT = process.env.PORT || 9000;

// Middleware
app.post('/stripe/webhook', express.raw({ type: 'application/json' }), stripeWebhook);
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use('/uploads', guardUploads);
app.use(express.static('public'));

// Session middleware
const sessionStore = new DatabaseSessionStore();
app.use(session({
  store: sessionStore,
  secret: sessionSecret(),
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

// A suspended account is signed out on its next request.
app.use(async (req, res, next) => {
  if (!req.session.userId) return next();
  try {
    const table = req.session.userType === 'vendor' ? 'vendors' : 'users';
    const result = await executeQuery(`SELECT suspended_at FROM ${table} WHERE id = ?`, [req.session.userId]);
    if (!result.success || (result.data.length && !result.data[0].suspended_at)) return next();
    req.session.destroy(() => res.redirect('/login?error=' + encodeURIComponent('This account is suspended.')));
  } catch (error) { next(error); }
});

const signedInHome = req => (req.session.userType === 'vendor' ? '/vendor/dashboard' : '/welcome');
const publicPage = file => (req, res) => res.sendFile(path.join(__dirname, 'public', file));

// The public home page. Old links to sign-in messages still work.
app.get('/', (req, res, next) => {
  if (req.query.error || req.query.success) return res.redirect(`/login?${new URLSearchParams(req.query)}`);
  if (req.session.userId) return res.redirect(signedInHome(req));
  return publicPage('home.html')(req, res, next);
});
app.get('/login', (req, res, next) => (req.session.userId ? res.redirect(signedInHome(req)) : publicPage('login.html')(req, res, next)));
app.get('/for-restaurants', publicPage('for-restaurants.html'));

// Serve the email verification page
app.get('/verify-email', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'verify-email.html'));
});

// Serve the register page
app.get('/register', (req, res) => {
  const token = req.query.token;
  if (!token) {
    return res.redirect('/verify-email');
  }
  res.sendFile(path.join(__dirname, 'public', 'register.html'));
});

// Serve the food photos page
app.get('/food-photos', (req, res) => {
  if (!req.session.userId) {
    return res.redirect('/login');
  }
  res.sendFile(path.join(__dirname, 'public', 'food-photos.html'));
});

// Aggregated router mounts auth, general, and vendor routes
const { buildRouter } = require('./src/routes');
app.use('/', buildRouter());

// (Removed large inline auth & vendor route implementations - now handled by modular routers)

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

// /welcome now handled in generalRoutes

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
