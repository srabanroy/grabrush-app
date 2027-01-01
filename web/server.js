// The web app: serves the pages and forwards every other request to the API,
// so the browser sees one site and cookies, forms and redirects work unchanged.
const express = require('express');
const http = require('http');
const https = require('https');
const path = require('path');
const { pipeline } = require('stream');
require('dotenv').config();
const { welcomePage, accountPage } = require('./pages');

const publicDir = path.join(__dirname, 'public');
const UNAVAILABLE = { success: false, error: 'The service is not available. Please try again.' };

// How many proxies stand in front of the web app. Same rule as the API's.
function trustProxy() {
  const value = process.env.TRUST_PROXY;
  if (!value) return process.env.NODE_ENV === 'production' ? 1 : 0;
  if (!/^\d$/.test(value)) throw new Error('TRUST_PROXY must be the number of proxies, such as 1');
  return Number(value);
}

// Tells the API the visitor's address and protocol. Overwritten, never appended, so a visitor can't fake them.
const visitor = req => ({ 'x-forwarded-for': req.ip, 'x-forwarded-proto': req.protocol });

function createWeb(apiUrl) {
  const api = new URL(apiUrl);
  const client = api.protocol === 'https:' ? https : http;
  const app = express();
  app.set('trust proxy', trustProxy());
  app.use(express.static(publicDir));

  // Asks the API who is signed in. A suspended account gets the API's redirect instead.
  async function who(req, res, next) {
    req.who = {};
    if (!req.headers.cookie) return next();
    try {
      const reply = await fetch(new URL('/api/session', api), { redirect: 'manual', headers: { cookie: req.headers.cookie, ...visitor(req) } });
      const cookies = reply.headers.getSetCookie();
      if (cookies.length) res.setHeader('Set-Cookie', cookies);
      const location = reply.headers.get('location');
      if (location) return res.redirect(reply.status, location);
      if (!reply.ok) throw new Error(`/api/session answered ${reply.status}`);
      req.who = await reply.json();
      next();
    } catch (error) {
      console.error('Checking the sign-in failed:', error.message);
      res.status(502).json(UNAVAILABLE);
    }
  }

  const file = name => (req, res) => res.sendFile(path.join(publicDir, name));
  const page = (route, ...handlers) => app.get(route, who, ...handlers);
  const signedInHome = user => (user.userType === 'vendor' ? '/vendor/dashboard' : '/welcome');
  const signedIn = (req, res, next) => (req.who.signedIn ? next() : res.redirect('/login'));
  const customer = (req, res, next) => (req.who.signedIn && req.who.userType === 'customer' ? next() : res.redirect('/login'));
  const vendor = (req, res, next) => (req.who.signedIn && req.who.userType === 'vendor'
    ? next() : res.status(403).json({ success: false, error: 'Vendor authentication required' }));

  // Public pages. Old links to sign-in messages still work.
  page('/', (req, res) => {
    if (req.query.error || req.query.success) return res.redirect(`/login?${new URLSearchParams(req.query)}`);
    if (req.who.signedIn) return res.redirect(signedInHome(req.who));
    file('home.html')(req, res);
  });
  page('/login', (req, res) => (req.who.signedIn ? res.redirect(signedInHome(req.who)) : file('login.html')(req, res)));
  page('/for-restaurants', file('for-restaurants.html'));
  page('/verify-email', file('verify-email.html'));
  page('/register', (req, res) => (req.query.token ? file('register.html')(req, res) : res.redirect('/verify-email')));
  page('/forgot-password', file('forgot-password.html'));
  page('/reset-password', file('reset-password.html'));

  // Any signed-in account
  page('/food-photos', signedIn, file('food-photos.html'));
  page('/vendor-profile', signedIn, file('vendor-profile.html'));
  page('/support', signedIn, file('support.html'));
  page('/account', signedIn, (req, res) => res.send(accountPage(req.who)));
  page('/profile', signedIn, (req, res) => res.redirect('/account'));
  page('/welcome', signedIn, (req, res) => (req.who.userType === 'vendor' ? res.redirect('/vendor/dashboard') : res.send(welcomePage(req.who))));

  // Customers
  for (const name of ['mystery-box', 'cart', 'my-orders', 'order-confirmation', 'rewards', 'location', 'favorites']) {
    page(`/${name}`, customer, file(`${name}.html`));
  }

  // Vendors. Grocery stores get their own dashboard, and no mystery boxes.
  const forGrocers = { dashboard: 'vendor-grocery-dashboard', 'mystery-boxes/new': null };
  for (const [route, name] of [
    ['dashboard', 'vendor-dashboard'], ['orders-page', 'vendor-orders'], ['products-page', 'vendor-products'],
    ['product-edit', 'vendor-product-edit'], ['account', 'vendor-account'], ['products/new', 'vendor-product-new'], ['products/upload', 'vendor-product-upload'], ['product-photos', 'vendor-photos'],
    ['mystery-boxes/new', 'vendor-mystery-box-new'], ['schedule-offer', 'vendor-schedule-offer'], ['payouts', 'vendor-payouts'], ['insights', 'vendor-insights']
  ]) {
    page(`/vendor/${route}`, vendor, (req, res) => {
      const own = req.who.businessType === 'grocery' && route in forGrocers ? forGrocers[route] : name;
      return own ? file(`${own}.html`)(req, res) : res.redirect('/vendor/dashboard');
    });
  }

  // Back office
  page('/admin/login', file('admin-login.html'));
  page('/admin/invite', file('admin-login.html'));
  page('/admin', (req, res) => (req.who.staff ? file('admin.html')(req, res) : res.redirect('/admin/login')));

  // Everything else belongs to the API. Bodies are passed through untouched.
  app.use((req, res) => {
    const headers = { ...req.headers, ...visitor(req) };
    for (const name of ['host', 'connection', 'keep-alive']) delete headers[name];
    const upstream = client.request(api, { method: req.method, path: req.originalUrl, headers, agent: false }, reply => {
      const { connection, 'keep-alive': keepAlive, ...replyHeaders } = reply.headers;
      res.writeHead(reply.statusCode, replyHeaders);
      pipeline(reply, res, error => { if (error) console.error('Forwarding the reply failed:', error.message); });
    });
    upstream.on('error', error => {
      // After the reply has started, the pipeline above handles failures.
      if (res.headersSent) return;
      console.error('The API did not answer:', error.message);
      res.status(502).json(UNAVAILABLE);
    });
    res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
    req.pipe(upstream);
  });

  return app;
}

if (require.main === module) {
  const port = process.env.PORT || 9000;
  const apiUrl = process.env.API_URL || 'http://127.0.0.1:9001';
  createWeb(apiUrl).listen(port, () => console.log(`Web app on http://localhost:${port}, using the API at ${apiUrl}`));
}

module.exports = { createWeb };
