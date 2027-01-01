// Runs the real app against a throwaway MySQL database. Nothing here reaches Stripe, Gmail or a map service.
process.env.LOGIN_LIMIT = '1000';
process.env.NODE_ENV = 'test';
process.env.EMAIL_TRANSPORT = 'log';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';
delete process.env.STRIPE_SECRET_KEY;
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
process.env.DB_HOST = process.env.TEST_DB_HOST || '127.0.0.1';
process.env.DB_PORT = process.env.TEST_DB_PORT || '3306';
process.env.DB_USER = process.env.TEST_DB_USER || 'root';
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD || '';
process.env.DB_NAME = process.env.TEST_DB_NAME || 'grabrush_test';
if (!process.env.DB_NAME.endsWith('_test')) throw new Error('Tests delete data, so TEST_DB_NAME must end in _test');

const bcrypt = require('bcryptjs');
const { pool, closeConnection } = require('../database');
const { initDatabase } = require('../src/bootstrap');
const { app } = require('../app');
const { loadRules } = require('../src/settings');
const { createWeb } = require('../../web/server');

const HOUR = 60 * 60 * 1000;
const PASSWORD = 'Test-pass-1';
// As deployed: the web app is in front of the API, and tests go through it.
app.set('trust proxy', 1);
let server;
let apiServer;
let base;

async function listen(application) {
  const listening = application.listen(0, '127.0.0.1');
  await new Promise(resolve => listening.once('listening', resolve));
  return listening;
}

const urlOf = listening => `http://127.0.0.1:${listening.address().port}`;
const close = listening => new Promise(resolve => { listening.close(resolve); listening.closeAllConnections(); });

async function startApp() {
  await initDatabase();
  apiServer = await listen(app);
  server = await listen(createWeb(urlOf(apiServer)));
  base = urlOf(server);
  return base;
}

async function stopApp() {
  await close(server);
  await close(apiServer);
  await closeConnection();
}

async function resetData() {
  // These two refuse DELETE, so only emptying the whole table works.
  for (const table of ['transactions', 'audit_log']) await pool.query(`TRUNCATE ${table}`);
  for (const table of ['settlement_events', 'settlement_items', 'settlements', 'customer_promos', 'promo_claims', 'promo_offers', 'referrals', 'credits', 'support_threads', 'email_log',
    'contact_notes', 'contact_tags', 'sessions', 'app_settings', 'staff', 'notifications', 'orders', 'checkouts', 'mystery_box_items', 'mystery_boxes', 'offers', 'products', 'vendors', 'users']) {
    await pool.query(`DELETE FROM ${table}`);
  }
  await loadRules();
}

const passwordHash = bcrypt.hashSync(PASSWORD, 4);
let counter = 0;

async function createCustomer() {
  const email = `customer${++counter}@test.local`;
  const [result] = await pool.execute(
    'INSERT INTO users (name, email, password, is_verified) VALUES (?, ?, ?, TRUE)', ['Casey Customer', email, passwordHash]);
  return { id: result.insertId, email };
}

async function createVendor(name = 'Corner Bakery', type = 'restaurant') {
  const email = `vendor${++counter}@test.local`;
  const [result] = await pool.execute(
    `INSERT INTO vendors (business_name, business_type, email, password, location, business_contact, closing_time, is_verified, approved_at)
     VALUES (?, ?, ?, ?, '12 Main St, Austin, TX', '512-555-0100', '22:00', TRUE, UTC_TIMESTAMP())`, [name, type, email, passwordHash]);
  return { id: result.insertId, email };
}

async function createBox(vendorId, { price = 10, original = 25, quantity = 5, startsIn = 5, endsIn = 7, title = 'Bakery box' } = {}) {
  const [result] = await pool.execute(
    `INSERT INTO mystery_boxes (vendor_id, title, description, price, original_price, quantity, pickup_start_time, pickup_end_time)
     VALUES (?, ?, 'Fresh surprises', ?, ?, ?, ?, ?)`,
    [vendorId, title, price, original, quantity, new Date(Date.now() + startsIn * HOUR), new Date(Date.now() + endsIn * HOUR)]);
  return result.insertId;
}

async function createProduct(vendorId, { price = 20, discount = 25, quantity = 5 } = {}) {
  const [result] = await pool.execute(
    "INSERT INTO products (vendor_id, name, price, discount, quantity, category) VALUES (?, 'Pasta', ?, ?, ?, 'deals')",
    [vendorId, price, discount, quantity]);
  return result.insertId;
}

// Signs in by setting up a session the way the login form does.
async function login(email) {
  const response = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual', body: new URLSearchParams({ email, password: PASSWORD })
  });
  const cookie = response.headers.get('set-cookie').split(';')[0];
  return async (method, path, body) => {
    const result = await fetch(base + path, {
      method, redirect: 'manual', headers: { cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body)
    });
    const text = await result.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* a page or redirect */ }
    return { status: result.status, location: result.headers.get('location'), data, text };
  };
}

async function one(sql, params = []) {
  const [rows] = await pool.query(sql, params);
  return rows[0];
}

module.exports = { HOUR, pool, one, startApp, stopApp, resetData, createCustomer, createVendor, createBox, createProduct, login, baseUrl: () => base };
