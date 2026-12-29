const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const orders = require('../src/orders');
const { today, daysUntil, isCalendarDate } = require('../src/dates');

const ZONE = 'America/Los_Angeles';
let customer, vendor, asCustomer, asVendor;
before(async () => {
  await h.startApp();
  await h.resetData();
  customer = await h.createCustomer();
  vendor = await h.createVendor('Green Basket');
  asCustomer = await h.login(customer.email);
  asVendor = await h.login(vendor.email);
});
after(() => h.stopApp());
beforeEach(async () => {
  await h.pool.query('TRUNCATE transactions');
  for (const table of ['notifications', 'orders', 'checkouts', 'products']) await h.pool.query(`DELETE FROM ${table}`);
  await h.pool.query("UPDATE users SET cart = '[]'");
});

function inDays(days) {
  const date = new Date(`${today(ZONE)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
const form = (change = {}) => ({
  name: 'Whole milk', category: 'grocery', brand: 'Hill Farm', size: '1 gal', grocery_type: 'Dairy & eggs',
  price: 5, discount: 20, quantity: 6, expiry_date: inDays(3), time_zone: ZONE, ...change
});
const publish = change => asVendor('POST', '/vendor/products', form(change));
const onSale = async () => (await asCustomer('GET', '/api/listings')).data.products;

test('the store\'s own calendar day decides how many days are left', () => {
  const evening = new Date('2026-07-02T03:00:00Z'); // Still July 1 in California.
  assert.equal(today(ZONE, evening), '2026-07-01');
  assert.equal(daysUntil('2026-07-04', ZONE, evening), 3);
  assert.equal(daysUntil('2026-07-04', 'UTC', evening), 2);
  assert.equal(isCalendarDate('2026-02-30'), false);
});

test('groceries need a brand and at least 3 days before they expire', async () => {
  assert.equal((await publish()).status, 201);
  for (const change of [{ expiry_date: inDays(2) }, { expiry_date: '' }, { expiry_date: '2026-02-30' }, { brand: '' }]) {
    const response = await publish(change);
    assert.equal(response.status, 400, JSON.stringify(change));
  }
  assert.equal((await publish({ category: 'deals', expiry_date: '', brand: '' })).status, 201, 'other products are unaffected');
});

test('editing cannot get around the expiry rule', async () => {
  const { id } = (await publish()).data.data;
  assert.equal((await asVendor('PUT', `/vendor/products/${id}`, { expiry_date: inDays(1) })).status, 400);
  assert.equal((await asVendor('PUT', `/vendor/products/${id}`, { quantity: 2 })).status, 200);
  const other = (await publish({ category: 'deals', expiry_date: '', brand: '' })).data.data.id;
  assert.equal((await asVendor('PUT', `/vendor/products/${other}`, { category: 'grocery' })).status, 400);
});

test('customers see brand, size and freshness, and items disappear when too close to expiry', async () => {
  const { id } = (await publish()).data.data;
  const [item] = await onSale();
  assert.equal(item.brand, 'Hill Farm');
  assert.equal(item.size, '1 gal');
  assert.equal(item.freshUntil, inDays(3));
  assert.equal(item.price, 4);
  await asCustomer('POST', '/api/cart/add', { type: 'product', id, quantity: 1 });

  await h.pool.query('UPDATE products SET expiry_date = ? WHERE id = ?', [inDays(2), id]);
  assert.equal((await onSale()).length, 0);
  assert.equal((await asCustomer('POST', '/api/order/confirm', { acceptedLatePolicy: true })).status, 409);
  const [listed] = (await asVendor('GET', '/vendor/catalog')).data.data;
  assert.match(listed.blocked, /at least 3 days/);
});

test('groceries are picked up within 24 hours, whatever pickup window was saved', async () => {
  const { id } = (await publish({ pickup_start_time: new Date(Date.now() + 90 * h.HOUR).toISOString(), pickup_end_time: new Date(Date.now() + 99 * h.HOUR).toISOString() })).data.data;
  await asCustomer('POST', '/api/cart/add', { type: 'product', id, quantity: 2 });
  assert.equal((await asCustomer('POST', '/api/order/confirm', { acceptedLatePolicy: true })).status, 200);
  const [order] = (await asCustomer('GET', '/api/orders')).data.orders;
  assert.equal(order.pickupStart, null);
  assert.ok(Math.abs(new Date(order.pickupEnd) - Date.now() - 24 * h.HOUR) < 60000);
});

test('pickup reminders go out once at each stage, and never for cancelled orders', async () => {
  const { id } = (await publish()).data.data;
  await asCustomer('POST', '/api/cart/add', { type: 'product', id, quantity: 1 });
  await asCustomer('POST', '/api/order/confirm', { acceptedLatePolicy: true });
  const reminders = async () => (await h.one("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE 'Pick up order%'")).n;
  const at = hours => new Date(Date.now() + hours * h.HOUR);

  await orders.sendPickupReminders(at(20));
  assert.equal(await reminders(), 0);
  await orders.sendPickupReminders(at(21.5));
  await orders.sendPickupReminders(at(21.6));
  assert.equal(await reminders(), 1);
  await orders.sendPickupReminders(at(23.5));
  await orders.sendPickupReminders(at(23.6));
  assert.equal(await reminders(), 2);

  await h.pool.query("UPDATE orders SET reminded_at = NULL, last_call_at = NULL, status = 'cancelled'");
  await orders.sendPickupReminders(at(23.5));
  assert.equal(await reminders(), 2);
});

test('a box ordered after its pickup opened gets only the last call', async () => {
  const box = await h.createBox(vendor.id, { startsIn: -1, endsIn: 3 });
  await asCustomer('POST', '/api/cart/add', { type: 'mystery_box', id: box, quantity: 1 });
  await asCustomer('POST', '/api/order/confirm', { acceptedLatePolicy: true });
  await orders.sendPickupReminders(new Date(Date.now() + h.HOUR));
  assert.equal((await h.one("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE 'Pick up order%'")).n, 0);
  await orders.sendPickupReminders(new Date(Date.now() + 2.5 * h.HOUR));
  assert.equal((await h.one("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE 'Pick up order%'")).n, 1);
});
