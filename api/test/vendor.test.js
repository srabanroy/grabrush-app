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

test('the mystery box switch and store details are saved, but not the store type', async () => {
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
  assert.equal(details.business_type, 'restaurant', 'only admins change the store type');
});

test('restaurants list meals and dine-in, grocery stores list only groceries and no mystery boxes', async () => {
  const meal = { name: 'Lasagna', category: 'deals', price: 12, quantity: 3 };
  const milk = { name: 'Milk', category: 'grocery', brand: 'Hill Farm', price: 5, quantity: 3,
    expiry_date: new Date(Date.now() + 10 * 24 * h.HOUR).toISOString().slice(0, 10) };
  assert.match((await asVendor('POST', '/vendor/products', milk)).data.error, /Restaurants can't list groceries/);
  const { id } = (await asVendor('POST', '/vendor/products', meal)).data.data;
  assert.match((await asVendor('PUT', `/vendor/products/${id}`, { category: 'grocery' })).data.error, /Restaurants can't list groceries/);
  assert.equal((await asVendor('POST', '/vendor/mystery-boxes', boxForm(id))).status, 201);

  const grocer = await h.createVendor('Green Basket', 'grocery');
  const asGrocer = await h.login(grocer.email);
  assert.equal((await asGrocer('GET', '/api/session')).data.businessType, 'grocery');
  for (const category of ['deals', 'premium-dine-in', '']) {
    assert.match((await asGrocer('POST', '/vendor/products', { ...meal, category })).data.error, /only list groceries/);
  }
  const groceryId = (await asGrocer('POST', '/vendor/products', milk)).data.data.id;
  assert.match((await asGrocer('PUT', `/vendor/products/${groceryId}`, { category: 'deals' })).data.error, /only list groceries/);
  assert.equal((await asGrocer('PUT', `/vendor/products/${groceryId}`, { quantity: 1 })).status, 200);
  assert.equal((await asGrocer('POST', '/vendor/mystery-boxes', boxForm(groceryId))).status, 403);
  assert.equal((await asGrocer('PUT', '/vendor/mystery-boxes/status', { enabled: true })).status, 403);

  // Each store gets its own dashboard at the same address.
  assert.match((await asGrocer('GET', '/vendor/dashboard')).text, /Grocery dashboard/);
  assert.match((await asVendor('GET', '/vendor/dashboard')).text, /Set up a mystery box/);
  assert.equal((await asGrocer('GET', '/vendor/mystery-boxes/new')).location, '/vendor/dashboard');
  assert.equal((await asVendor('GET', '/vendor/mystery-boxes/new')).status, 200);
});

test('customers cannot use vendor endpoints', async () => {
  const asCustomer = await h.login(customer.email);
  assert.equal((await asCustomer('GET', '/vendor/orders')).status, 403);
  assert.equal((await asCustomer('PUT', '/vendor/account', {})).status, 403);
});

/* Dashboards */

const insights = require('../src/insights');

test('insights count sales by the store\'s day, after refunds and commission, for that store only', async () => {
  await h.pool.query("UPDATE vendors SET time_zone = 'America/New_York', commission_percent = 10 WHERE id = ?", [vendor.id]);
  const other = await h.createVendor('Elsewhere');
  const now = new Date('2026-03-10T16:00:00Z');
  const order = (at, price, { name = 'Bread', quantity = 1, status = 'completed', refund = null, store = vendor.id } = {}) => h.pool.query(
    `INSERT INTO orders (vendor_id, order_type, item_name, quantity, price, status, refund_amount, pickup_end_time, created_at) VALUES (?, 'product', ?, ?, ?, ?, ?, ?, ?)`,
    [store, name, quantity, price, status, refund, now, new Date(at)]);
  await order('2026-03-10T03:30:00Z', 20, { quantity: 2 }); // 11:30 PM on the 9th in New York
  await order('2026-03-10T15:00:00Z', 10, { name: 'Cake' });
  await order('2026-03-10T15:20:00Z', 10, { name: 'Cake', status: 'unfulfilled', refund: 4 });
  await order('2026-03-10T15:30:00Z', 99, { status: 'cancelled' });
  await order('2026-03-10T15:30:00Z', 99, { status: 'pending_payment' });
  await order('2026-03-10T15:30:00Z', 99, { store: other.id });
  await order('2026-03-04T04:59:00Z', 50); // a minute before the first of the 7 days
  const week = await insights.vendorInsights(vendor.id, 7, now);
  assert.deepEqual([week.orders, week.sales, week.earned, week.byDay.length], [3, 36, 32, 7], 'the $6 order pays the $1 minimum, not 60 cents');
  assert.deepEqual(week.byDay.slice(-2), [{ date: '2026-03-09', sales: 20, orders: 1 }, { date: '2026-03-10', sales: 16, orders: 2 }]);
  assert.deepEqual(week.bestSellers, [{ name: 'Bread', quantity: 2, sales: 20 }, { name: 'Cake', quantity: 2, sales: 16 }]);
  assert.deepEqual(week.busiestHours, [{ hour: 11, orders: 2 }, { hour: 23, orders: 1 }]);
  assert.equal((await insights.vendorInsights(vendor.id, 30, now)).sales, 86);

  assert.equal((await asVendor('GET', '/vendor/insights/data?days=30')).data.byDay.length, 30);
  assert.equal((await asVendor('GET', '/vendor/insights')).status, 200);
  await h.pool.query('UPDATE vendors SET commission_percent = NULL WHERE id = ?', [vendor.id]);
});

test('the customer dashboard shows real savings and the next pickup first', async () => {
  const asCustomer = await h.login(customer.email);
  assert.equal((await asVendor('GET', '/api/dashboard')).status, 401);
  let { data } = await asCustomer('GET', '/api/dashboard');
  assert.deepEqual([data.saved, data.orderCount, data.next], [0, 0, null]);
  const later = await h.createBox(vendor.id, { price: 10, original: 25, startsIn: 5, endsIn: 7, title: 'Later' });
  const sooner = await h.createBox(vendor.id, { price: 8, original: 20, startsIn: 4, endsIn: 9, title: 'Sooner' });
  await buy(later);
  await buy(sooner);
  ({ data } = await asCustomer('GET', '/api/dashboard'));
  assert.deepEqual([data.saved, data.deals, data.spentThisWeek], [27, 2, 18]);
  assert.deepEqual([data.next.name, data.moreWaiting, data.recent.map(o => o.name)], ['Sooner', 1, ['Later']]);
  assert.match(data.invite.link, /\/r\/[0-9a-f]{10}$/);
  await orders.cancelOrder(customer.id, data.next.id);
  ({ data } = await asCustomer('GET', '/api/dashboard'));
  assert.deepEqual([data.saved, data.next.name], [15, 'Later'], 'a cancelled deal saves nothing');
  assert.equal((await asCustomer('GET', '/profile')).location, '/account');
  assert.equal((await asCustomer('GET', '/account')).status, 200);
});
