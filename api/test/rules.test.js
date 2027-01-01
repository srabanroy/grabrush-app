// Business rules changed in the back office take effect in the running app.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const h = require('./helpers');
const orders = require('../src/orders');
const payments = require('../src/payments');
const { loadRules, changeRules } = require('../src/settings');
const { today, addDays } = require('../src/dates');

const ZONE = 'America/New_York';
let customer, vendor, asCustomer, asVendor, staff;

before(async () => { await h.startApp(); });
after(() => h.stopApp());
beforeEach(async () => {
  payments.setProvider(payments.createTestProvider());
  await h.resetData();
  customer = await h.createCustomer();
  vendor = await h.createVendor();
  asCustomer = await h.login(customer.email);
  asVendor = await h.login(vendor.email);
  const [result] = await h.pool.execute("INSERT INTO staff (name, email, password, role, created_at) VALUES ('Ada', 'ada@staff.test', ?, 'admin', ?)", [bcrypt.hashSync('x', 4), new Date()]);
  staff = { id: result.insertId, name: 'Ada', role: 'admin' };
});

// Each change that alters something is logged once.
async function change(changes) {
  const before = await h.one("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'rules.change'");
  await changeRules(staff, changes);
  assert.equal((await h.one("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'rules.change'")).n, before.n + 1);
}
async function buyBox(options) {
  const id = await h.createBox(vendor.id, options);
  const { data } = await asCustomer('POST', '/api/cart/add', { type: 'mystery_box', id });
  const placed = await asCustomer('POST', '/api/order/confirm', { acceptedLatePolicy: true, timeZone: ZONE, expectedTotal: data.totals.total });
  assert.equal(placed.status, 200, placed.text);
  return { totals: data.totals, order: await h.one('SELECT * FROM orders WHERE checkout_id = ?', [placed.data.checkoutId]) };
}

test('bad values are refused, nothing is half saved, and every change is logged', async () => {
  const refused = async (changes, message) => assert.rejects(changeRules(staff, changes), message);
  await refused({ 'rules.platformFee': 2, 'commission.percent': 101 }, /between 0 and 100/);
  for (const bad of ['', null, 'abc', -1, [5], true]) await refused({ 'rules.platformFee': bad }, /between/);
  await refused({ 'rules.cancelHoursBeforePickup': 1.5 }, /whole number/);
  await refused({ 'referrals.enabled': 'false' }, /on or off/);
  await refused({ 'rules.sessionSecret': 1 }, /Unknown/);
  await refused({ 'rules.minGroceryExpiryHours': 12 }, /expired food/);
  await refused({ 'rules.pickupLastCallHours': 3 }, /last call/);
  await refused({ 'rules.minServicePercent': 60 }, /lowest service charge/);
  assert.equal((await h.one('SELECT COUNT(*) AS n FROM audit_log')).n, 0);
  assert.equal((await asCustomer('GET', '/api/rules')).data.rules.minGroceryExpiryHours, 36);

  await change({ 'rules.platformFee': '1.5', 'referrals.enabled': false });
  const { details } = await h.one('SELECT details FROM audit_log');
  assert.deepEqual(typeof details === 'string' ? JSON.parse(details) : details, { 'Platform fee': '$1.00 to $1.50', 'Referrals are on': 'on to off' });
});

test('two admins saving different rules at once both keep their change', async () => {
  await Promise.all([changeRules(staff, { 'rules.platformFee': 2 }), changeRules(staff, { 'rules.lowStockThreshold': 9 }), changeRules(staff, { 'commission.minimum': 3 })]);
  const rules = JSON.parse((await h.one("SELECT value FROM app_settings WHERE name = 'rules'")).value);
  assert.deepEqual([rules.platformFee, rules.lowStockThreshold], [2, 9]);
});

test('the platform fee applies to new checkouts, also when another copy of the API saved it', async () => {
  await h.pool.query(`INSERT INTO app_settings (name, value) VALUES ('rules', '{"platformFee":2.5}')`);
  const { totals, order } = await buyBox({ price: 10 });
  assert.deepEqual([totals.platformFee, totals.total], [2.5, 12.5]);
  const fee = await h.one("SELECT amount FROM transactions WHERE kind = 'platform_fee' AND checkout_id = ?", [order.checkout_id]);
  assert.equal(Number(fee.amount), 2.5);
  await change({ 'rules.platformFee': 0 });
  assert.equal((await buyBox({ price: 10 })).totals.total, 10);
});

test('a fee change while Stripe is being asked cannot split the order from the payment', async () => {
  let charged;
  const provider = payments.createTestProvider();
  payments.setProvider({ ...provider, createPayment: async input => { charged = input.lines.reduce((sum, l) => sum + l.unitCents * l.quantity, 0); return provider.createPayment(input); } });
  const id = await h.createBox(vendor.id, { price: 10 });
  await asCustomer('POST', '/api/cart/add', { type: 'mystery_box', id });
  const placing = orders.placeOrder(customer.id, { acceptedLatePolicy: true });
  await changeRules(staff, { 'rules.platformFee': 7 });
  const { checkoutId } = await placing;
  assert.equal(Number((await h.one('SELECT total FROM checkouts WHERE id = ?', [checkoutId])).total) * 100, charged);
});

test('a new cancellation limit counts for new orders, and earlier ones keep theirs', async () => {
  const { order: earlier } = await buyBox({ startsIn: 5, endsIn: 7 });
  await change({ 'rules.cancelHoursBeforePickup': 6 });
  const { order: later } = await buyBox({ startsIn: 5, endsIn: 7 });
  const refused = await asCustomer('POST', `/api/orders/${later.id}/cancel`);
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /6 hours/);
  assert.equal((await asCustomer('POST', `/api/orders/${earlier.id}/cancel`)).status, 200);
});

test('grocery times and tags follow the rules', async () => {
  const grocer = await h.createVendor('Green Market', 'grocery');
  const asGrocer = await h.login(grocer.email);
  const add = days => asGrocer('POST', '/vendor/products', { name: 'Whole milk', brand: 'Farm', category: 'grocery', price: 5, quantity: 5, expiry_date: addDays(today(ZONE), days), time_zone: ZONE });
  const listed = async () => (await asCustomer('GET', '/api/listings')).data.products;
  const { id } = (await add(4)).data.data;
  assert.deepEqual((await listed()).map(p => [p.id, p.closeToExpiry, p.pickupHours]), [[id, true, 24]]);

  await change({ 'rules.closeToExpiryDays': 2, 'rules.defaultPickupHours': 10 });
  assert.deepEqual((await listed()).map(p => [p.closeToExpiry, p.pickupHours]), [[false, 10]]);
  await asCustomer('POST', '/api/cart/add', { type: 'product', id });
  const { data } = await asCustomer('POST', '/api/order/confirm', { acceptedLatePolicy: true });
  const order = await h.one('SELECT pickup_end_time, created_at FROM orders WHERE checkout_id = ?', [data.checkoutId]);
  assert.ok(Math.abs(new Date(order.pickup_end_time) - Date.now() - 10 * h.HOUR) < 60000);

  await change({ 'rules.minGroceryExpiryHours': 24 * 6 });
  assert.deepEqual(await listed(), []);
  assert.match((await add(4)).data.error, /at least 144 hours/);
  assert.equal((await add(8)).status, 201);
});

test('dine-in charges and refunds follow the rules', async () => {
  const add = percent => asVendor('POST', '/vendor/products', { name: 'Tasting menu', category: 'premium-dine-in', price: 100, quantity: 5, dine_in_enabled: true, dine_in_start: '00:00', dine_in_end: '23:59', service_charge_percent: percent, time_zone: ZONE });
  const { id } = (await add(10)).data.data;
  const price = async () => (await asCustomer('GET', '/api/listings')).data.products.find(p => p.id === id).price;
  assert.equal(await price(), 110);
  await change({ 'rules.minServicePercent': 15, 'rules.maxServicePercent': 20 });
  assert.equal(await price(), 115);
  assert.match((await add(12)).data.error + JSON.stringify((await add(21)).data), /at least 15%.*between 0 and 20/);
  await change({ 'rules.minServicePercent': 5 });
  assert.equal(await price(), 110, 'lowering it again brings back the store\'s own charge');

  const account = percent => asVendor('PUT', '/vendor/account', { location: '12 Main St', business_contact: '512-555-0100', dine_in_refund_percent: percent });
  await change({ 'rules.minDineInRefundPercent': 30, 'rules.dineInGraceMinutes': 60 });
  assert.match((await account(20)).data.error, /between 30 and 100/);
  assert.equal((await account(40)).status, 200);
  await h.pool.query('UPDATE vendors SET dine_in_refund_percent = 10');
  await asCustomer('POST', '/api/cart/add', { type: 'product', id });
  const { data } = await asCustomer('POST', '/api/order/confirm', { acceptedLatePolicy: true });
  const load = () => h.one('SELECT * FROM orders WHERE checkout_id = ?', [data.checkoutId]);
  const end = new Date((await load()).pickup_end_time).getTime();
  await orders.refundUnfulfilledDineIn(new Date(end + 45 * 60000));
  assert.equal((await load()).status, 'in_progress');
  await orders.refundUnfulfilledDineIn(new Date(end + 61 * 60000));
  assert.equal(Number((await load()).refund_amount), 33);
});

test('the highest discount covers items and offers', async () => {
  await change({ 'rules.maxDiscountPercent': 40 });
  const item = discount => asVendor('POST', '/vendor/products', { name: 'Soup', category: 'deals', price: 10, quantity: 5, discount });
  assert.match(JSON.stringify((await item(41)).data), /between 0 and 40/);
  const { id } = (await item(40)).data.data;
  const offer = percent => asVendor('POST', '/vendor/offers', { publish: 'later', offer_date: addDays(today(ZONE), 1), slot_start: '10:00', slot_end: '12:00', time_zone: ZONE, items: [{ product_id: id, discount_percent: percent }] });
  assert.match((await offer(41)).data.error, /between 1 and 40/);
  assert.equal((await offer(40)).status, 201);
});

test('customers and vendors see the shared rules, and not the others', async () => {
  await change({ 'rules.donationPercent': 2.5 });
  const { rules } = (await asCustomer('GET', '/api/rules')).data;
  assert.equal(rules.donationPercent, 2.5);
  assert.equal(rules.platformFee, undefined);
  assert.equal((await asCustomer('GET', '/api/dashboard')).data.donationPercent, 2.5);
  await h.pool.query("DELETE FROM app_settings");
  await loadRules();
  assert.equal((await asCustomer('GET', '/api/rules')).data.rules.donationPercent, 1, 'without saved rules the starting values count');
});
