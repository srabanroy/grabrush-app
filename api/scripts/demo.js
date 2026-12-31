// Runs GrabRush on this computer with sample stores. Payments and email are faked, so nothing is charged or sent.
// It only ever uses its own database, grabrush_demo, on this machine.
// The hosted demo (demo/Dockerfile) sets DEMO_HOSTED=1 and brings its own passwords.
//   npm run demo             start, adding the sample stores if they are missing
//   npm run demo -- --reset  start again from fresh sample data
require('dotenv').config();
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

const HOUR = 60 * 60 * 1000;
const hosted = process.env.DEMO_HOSTED === '1';
const customerPassword = hosted ? process.env.DEMO_CUSTOMER_PASSWORD : 'Pass1234';
const staffPassword = hosted ? process.env.DEMO_STAFF_PASSWORD : 'Pass1234';
const port = (hosted && process.env.PORT) || process.env.DEMO_PORT || '9000';
const url = (hosted && (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL)) || `http://localhost:${port}`;

if (hosted && [customerPassword, staffPassword].some(p => !p || p.length < 10)) {
  console.error('Set DEMO_CUSTOMER_PASSWORD and DEMO_STAFF_PASSWORD, at least 10 characters each.');
  process.exit(1);
}

Object.assign(process.env, {
  NODE_ENV: 'development',
  PORT: port,
  PUBLIC_URL: url,
  EMAIL_TRANSPORT: 'log',
  STRIPE_SECRET_KEY: '',
  STRIPE_WEBHOOK_SECRET: '',
  DB_HOST: '127.0.0.1',
  DB_PORT: process.env.DEMO_DB_PORT || '3306',
  DB_USER: process.env.DEMO_DB_USER || 'root',
  DB_PASSWORD: process.env.DEMO_DB_PASSWORD || '',
  DB_NAME: 'grabrush_demo'
});

async function prepareDatabase() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD
  });
  if (process.argv.includes('--reset')) await connection.query('DROP DATABASE IF EXISTS grabrush_demo');
  await connection.query('CREATE DATABASE IF NOT EXISTS grabrush_demo');
  await connection.end();
}

async function addSampleData(pool) {
  const [existing] = await pool.query('SELECT id FROM vendors LIMIT 1');
  if (existing.length) return;
  const customerHash = bcrypt.hashSync(customerPassword, 8);
  const staffHash = bcrypt.hashSync(staffPassword, 8);
  const inHours = n => new Date(Date.now() + n * HOUR);

  await pool.query(
    `INSERT INTO users (name, email, password, street, city, zip, is_verified)
     VALUES ('Casey Rivera', 'cust@test.local', ?, '100 Congress Ave', 'Austin, TX', '78701', TRUE)`, [customerHash]);

  await pool.query("INSERT INTO staff (name, email, password, role, created_at) VALUES ('Demo Admin', 'admin@test.local', ?, 'admin', UTC_TIMESTAMP()), ('Demo Support', 'support@test.local', ?, 'support', UTC_TIMESTAMP())", [staffHash, staffHash]);

  // Stores have no map point, so they show up wherever the demo is opened.
  const store = async (email, name, type, address) => (await pool.query(
    `INSERT INTO vendors (business_name, email, password, location, business_contact, business_type, closing_time, is_verified, approved_at)
     VALUES (?, ?, ?, ?, '512-555-0100', ?, '22:00', TRUE, UTC_TIMESTAMP())`, [name, email, staffHash, address, type]))[0].insertId;
  const product = async (vendor, name, category, price, discount, premium, today) => (await pool.query(
    `INSERT INTO products (vendor_id, name, description, category, price, discount, quantity, is_premium, enable_today)
     VALUES (?, ?, 'Made fresh this morning', ?, ?, ?, 8, ?, ?)`, [vendor, name, category, price, discount, premium, today]))[0].insertId;
  const box = async (vendor, item, title, description, price, original, quantity, start, end) => {
    const [result] = await pool.query(
      `INSERT INTO mystery_boxes (vendor_id, title, description, price, original_price, quantity, pickup_start_time, pickup_end_time)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [vendor, title, description, price, original, quantity, inHours(start), inHours(end)]);
    await pool.query('INSERT INTO mystery_box_items (mystery_box_id, product_id) VALUES (?, ?)', [result.insertId, item]);
  };

  const bakery = await store('vend@test.local', 'Corner Bakery', 'restaurant', '12 Main St, Austin, TX');
  const kitchen = await store('vend2@test.local', "Mia's Kitchen", 'restaurant', '88 South Lamar Blvd, Austin, TX');
  const grocer = await store('vend3@test.local', 'Green Basket', 'grocery', '400 E 6th St, Austin, TX');
  const loaf = await product(bakery, 'Sourdough loaf', 'deals', 9, 30, 0, 1);
  const ribeye = await product(kitchen, 'Ribeye dinner', 'premium-dine-in', 48, 40, 1, 0);
  const dineIn = [ribeye];
  for (const [name, price, discount] of [['Shoyu ramen', 18, 35], ['Sushi set for one', 26, 45], ['Margherita pizza', 17, 30]]) {
    dineIn.push(await product(kitchen, name, 'premium-dine-in', price, discount, 1, 0));
  }
  await pool.query("UPDATE products SET dine_in_enabled = TRUE, dine_in_start = '11:00', dine_in_end = '23:30', service_charge_percent = 18 WHERE id IN (?)", [dineIn]);
  // The stores keep the clock of the computer the demo runs on.
  await pool.query("UPDATE vendors SET closing_time = '23:45' WHERE id = ?", [kitchen]);
  await pool.query('UPDATE vendors SET time_zone = ?', [Intl.DateTimeFormat().resolvedOptions().timeZone]);
  const grocery = async (name, brand, size, aisle, price, discount, days) => {
    const id = await product(grocer, name, 'grocery', price, discount, 0, 0);
    await pool.query('UPDATE products SET brand = ?, size = ?, grocery_type = ?, expiry_date = ? WHERE id = ?',
      [brand, size, aisle, inHours(days * 24).toISOString().slice(0, 10), id]);
  };
  await grocery('Fruit basket', 'Green Basket', '3 lb', 'Produce', 14, 25, 5);
  await grocery('Whole milk', 'Hill Farm', '1 gal', 'Dairy & eggs', 5, 50, 6);
  await grocery('Granola', 'Oat & Co', '16 oz', 'Pantry', 7, 10, 40);
  await grocery('Whole milk', 'Valley Co', '1 gal', 'Dairy & eggs', 6, 0, 12);
  await pool.query("UPDATE products SET product_type = 'Whole milk' WHERE vendor_id = ? AND name = 'Whole milk'", [grocer]);
  await box(bakery, loaf, 'Bakery box', "A surprise mix of today's freshly baked goods.", 7.99, 20, 3, 24, 26);
  await box(kitchen, ribeye, 'Dinner for two', "A chef's selection of today's meals, enough for two people.", 15, 38, 6, 1, 2);

  // Rated orders from the past week, so Mia's Kitchen shows an average. The other stores are still below the minimum.
  for (const [i, [item, stars]] of [['Shoyu ramen', [5, 5, 4]], ['Ribeye dinner', [5, 4, 4]], ['Sushi set for one', [4, 5, 5]],
    ['Shoyu ramen', [5, 5, 5]], ['Margherita pizza', [3, 4, 5]], ['Ribeye dinner', [5, 5, null]]].entries()) {
    const at = inHours(-24 * (i + 1) - [1, 4, 4, 1, 6, 4][i]);
    const [order] = await pool.query(
      `INSERT INTO orders (vendor_id, order_type, price, quantity, item_name, dine_in, status, pickup_start_time, pickup_end_time, created_at)
       VALUES (?, 'product', 20, 1, ?, TRUE, 'completed', ?, ?, ?)`, [kitchen, item, at, at, at]);
    await pool.query('INSERT INTO ratings (order_id, vendor_id, service_stars, quality_stars, quantity_stars, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [order.insertId, kitchen, ...stars, at]);
  }

  // Two days of finished orders and a question, so the back office has something to show.
  const { placeOrder } = require('../src/orders');
  const { openThread } = require('../src/support');
  const [[customer]] = await pool.query("SELECT id, email, name FROM users WHERE email = 'cust@test.local'");
  const [boxes] = await pool.query('SELECT id FROM mystery_boxes ORDER BY id');
  await pool.query('UPDATE users SET cart = ? WHERE id = ?', [JSON.stringify(boxes.map(b => ({ type: 'mystery_box', id: b.id, quantity: 1 }))), customer.id]);
  await placeOrder(customer.id, { acceptedLatePolicy: true });
  await pool.query("UPDATE orders SET status = 'completed', pickup_start_time = UTC_TIMESTAMP() - INTERVAL 50 HOUR, pickup_end_time = UTC_TIMESTAMP() - INTERVAL 48 HOUR WHERE checkout_id IS NOT NULL");
  await openThread({ contactType: 'customer', contactId: customer.id, email: customer.email, author: customer.name, tag: 'Order', subject: 'Can I pick up a little early?', body: 'Is the bakery box ready before the pickup window opens?' });
}

(async () => {
  await prepareDatabase();
  const { app } = require('../app');
  const { createWeb } = require('../../web/server');
  const { sweep } = require('../src/orders');
  const { pool } = require('../database');
  const { initDatabase } = require('../src/bootstrap');
  await initDatabase();
  await addSampleData(pool);
  const listen = (server, at, host) => new Promise((resolve, reject) => server.listen(at, host, resolve).on('error', reject));
  // The API stays private to this computer; visitors come in through the web app.
  app.set('trust proxy', 1);
  const apiPort = Number(process.env.DEMO_API_PORT || 9001);
  await listen(app, apiPort, '127.0.0.1');
  await listen(createWeb(`http://127.0.0.1:${apiPort}`), Number(port), hosted ? '0.0.0.0' : '127.0.0.1');
  setInterval(sweep, 60 * 1000);
  console.log(`\nGrabRush demo: ${url}\nCustomer: cust@test.local\nVendor:   vend@test.local\nBack office: ${url}/admin with admin@test.local or support@test.local\nPassword: ${hosted ? 'set in the hosting settings' : customerPassword}\n`);
})().catch(error => {
  console.error('The demo could not start:', error.message || error.code || error);
  process.exit(1);
});
