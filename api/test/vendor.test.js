const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const orders = require('../src/orders');

let customer, vendor, asVendor;
before(async () => {
  await h.startApp();
  await h.resetData();
  customer = await h.createCustomer();
  vendor = await h.createVendor();
  asVendor = await h.login(vendor.email);
});
after(() => h.stopApp());
beforeEach(async () => {
  await h.pool.query('TRUNCATE transactions');
  for (const table of ['notifications', 'orders', 'checkouts', 'mystery_box_items', 'mystery_boxes', 'products']) await h.pool.query(`DELETE FROM ${table}`);
});

const inHours = n => new Date(Date.now() + n * h.HOUR).toISOString();
const boxForm = productId => ({
  title: 'Evening box', description: 'Bread and pastries', price: 8, original_price: 20, quantity: 4,
  pickup_start_time: inHours(4), pickup_end_time: inHours(6), product_ids: [{ id: productId, quantity: 1 }]
});

async function buy(id) {
  await h.pool.query('UPDATE users SET cart = ? WHERE id = ?', [JSON.stringify([{ type: 'mystery_box', id, quantity: 1 }]), customer.id]);
  return orders.placeOrder(customer.id, { acceptedLatePolicy: true });
}

test('a vendor publishes a box, a customer buys it, and the vendor works the order', async () => {
  const product = await h.createProduct(vendor.id);
  const form = boxForm(product);
  const created = await asVendor('POST', '/vendor/mystery-boxes', form);
  assert.equal(created.status, 201);
  assert.equal(new Date(created.data.data.pickup_start_time).toISOString().slice(0, 19), form.pickup_start_time.slice(0, 19), 'pickup time is kept exactly');
  await buy(created.data.data.id);

  const [order] = (await asVendor('GET', '/vendor/orders')).data.data;
  assert.equal(order.item_title, 'Evening box');
  assert.equal((await asVendor('PUT', `/vendor/orders/${order.id}/status`, { status: 'ready' })).status, 200);
  assert.ok(await h.one("SELECT id FROM notifications WHERE recipient_type = 'customer' AND title LIKE '%ready for pickup'"));
  assert.equal((await asVendor('GET', '/vendor/dashboard/metrics')).data.data.todaysOrders, 1);

  await orders.cancelOrder(customer.id, order.id);
  assert.equal((await asVendor('PUT', `/vendor/orders/${order.id}/status`, { status: 'completed' })).status, 409);
  assert.equal(Number((await asVendor('GET', '/vendor/account/summary')).data.data.stats.monthlyEarnings), 0);
});

test('box rules are enforced on the server', async () => {
  const product = await h.createProduct(vendor.id);
  const bad = async change => (await asVendor('POST', '/vendor/mystery-boxes', { ...boxForm(product), ...change })).status;
  assert.equal(await bad({ description: '' }), 400);
  assert.equal(await bad({ quantity: 0 }), 400);
  assert.equal(await bad({ price: 20 }), 400);
  assert.equal(await bad({ pickup_end_time: inHours(3) }), 400);
  assert.equal(await bad({ pickup_start_time: inHours(-4), pickup_end_time: inHours(-2) }), 400);
  assert.equal(await bad({ image_url: 'javascript:alert(1)' }), 400);
  const other = await h.pool.execute("INSERT INTO vendors (business_name, email, is_verified) VALUES ('Other', ?, TRUE)", [`o${Date.now()}@test.local`]);
  const theirs = await h.createProduct(other[0].insertId);
  assert.equal(await bad({ product_ids: [{ id: theirs, quantity: 1 }] }), 400);
});

test('a vendor can pause a box but not someone else\'s', async () => {
  const mine = await h.createBox(vendor.id);
  assert.equal((await asVendor('PUT', `/vendor/mystery-boxes/${mine}`, { is_active: false })).status, 200);
  await assert.rejects(buy(mine), /no longer available/);
  const [other] = await h.pool.execute("INSERT INTO vendors (business_name, email, is_verified) VALUES ('Other', ?, TRUE)", [`p${Date.now()}@test.local`]);
  const theirs = await h.createBox(other.insertId);
  assert.equal((await asVendor('PUT', `/vendor/mystery-boxes/${theirs}`, { is_active: false })).status, 404);
});

test('the mystery box switch and store details are saved', async () => {
  await asVendor('PUT', '/vendor/mystery-boxes/status', { enabled: false });
  assert.equal((await asVendor('GET', '/vendor/mystery-boxes/status')).data.enabled, false);
  await asVendor('PUT', '/vendor/mystery-boxes/status', { enabled: true });
  const saved = await asVendor('PUT', '/vendor/account', {
    location: '5 Oak Ave, Austin, TX', business_contact: '512-555-0199', business_type: 'grocery', closing_time: '21:30', lat: '30.2672', lng: '-97.7431', logo_url: ''
  });
  assert.equal(saved.status, 200);
  const { vendor: details } = (await asVendor('GET', '/vendor/account/summary')).data.data;
  assert.equal(details.closing_time, '21:30:00');
  assert.equal(Number(details.lng), -97.7431);
});

test('customers cannot use vendor endpoints', async () => {
  const asCustomer = await h.login(customer.email);
  assert.equal((await asCustomer('GET', '/vendor/orders')).status, 403);
  assert.equal((await asCustomer('PUT', '/vendor/account', {})).status, 403);
});
