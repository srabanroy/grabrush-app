const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const orders = require('../src/orders');
const offers = require('../src/offers');
const { today, addDays, zonedTime } = require('../src/dates');

// A zone where it is around midday now, so "later today" always exists.
const offset = 12 - new Date().getUTCHours();
const ZONE = offset === 0 ? 'UTC' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
let customer, vendor, asCustomer, asVendor;
before(async () => {
  await h.startApp();
  await h.resetData();
  customer = await h.createCustomer();
  vendor = await h.createVendor();
  asCustomer = await h.login(customer.email);
  asVendor = await h.login(vendor.email);
});
after(() => h.stopApp());
beforeEach(async () => {
  await h.pool.query('TRUNCATE transactions');
  for (const table of ['notifications', 'orders', 'checkouts', 'offers', 'mystery_box_items', 'mystery_boxes', 'products']) await h.pool.query(`DELETE FROM ${table}`);
  await h.pool.query("UPDATE users SET cart = '[]', favorites = NULL, deal_alerts = FALSE, deal_alerts_favorites_only = TRUE");
  await h.pool.query('UPDATE vendors SET time_zone = ?, dine_in_refund_percent = 10', [ZONE]);
});

const form = (productId, change = {}) => ({
  items: [{ product_id: productId, discount_percent: 40 }], publish: 'now', offer_date: today(ZONE),
  slot_start: '16:00', slot_end: '20:00', time_zone: ZONE, ...change
});
const publish = (productId, change) => asVendor('POST', '/vendor/offers', form(productId, change));
const listed = async id => (await asCustomer('GET', '/api/listings')).data.products.find(p => p.id === id);
const alerts = async () => (await h.one("SELECT COUNT(*) AS n FROM notifications WHERE recipient_type = 'customer' AND title LIKE '%off%'")).n;
async function buy(id, quantity = 1) {
  await asCustomer('POST', '/api/cart/add', { type: 'product', id, quantity });
  const response = await asCustomer('POST', '/api/order/confirm', { acceptedLatePolicy: true });
  assert.equal(response.status, 200, response.text);
  return h.one('SELECT * FROM orders ORDER BY id DESC LIMIT 1');
}

test('an offer published now changes the price and pickup slot at once', async () => {
  const id = await h.createProduct(vendor.id, { price: 20, discount: 25 });
  const { status, data } = await publish(id);
  assert.equal(status, 201);
  assert.equal(data.offers[0].state, 'live');
  const item = await listed(id);
  assert.equal(item.price, 12);
  assert.equal(item.today, true);
  assert.equal(new Date(item.pickupEnd).getTime(), zonedTime(today(ZONE), '20:00', ZONE).getTime());
  const order = await buy(id);
  assert.equal(Number(order.price), 12);
  assert.equal(order.offer_id, data.offers[0].id);
});

test('a scheduled offer goes live at the store\'s midnight, not before', async () => {
  const id = await h.createProduct(vendor.id, { price: 20, discount: 0 });
  const date = addDays(today(ZONE), 1);
  const { data } = await publish(id, { publish: 'later', offer_date: date });
  assert.equal(data.offers[0].state, 'scheduled');
  assert.equal(new Date(data.offers[0].publishAt).getTime(), zonedTime(date, '00:00', ZONE).getTime());
  assert.equal((await listed(id)).price, 20);
  await h.pool.query('UPDATE offers SET publish_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE');
  assert.equal((await listed(id)).price, 12);
  await h.pool.query('UPDATE offers SET ends_at = UTC_TIMESTAMP() - INTERVAL 1 SECOND');
  assert.equal((await listed(id)).price, 20);
});

test('bad or clashing offers are refused', async () => {
  const id = await h.createProduct(vendor.id);
  assert.equal((await publish(id, { slot_end: '15:00' })).status, 400);
  assert.equal((await publish(id, { slot_start: '01:00', slot_end: '02:00' })).status, 400);
  assert.equal((await publish(id, { items: [{ product_id: id, discount_percent: 96 }] })).status, 400);
  assert.equal((await publish(id, { random_min: 10, random_max: 30 })).status, 400);
  const other = await h.createVendor('Other');
  assert.equal((await publish(await h.createProduct(other.id))).status, 404);
  assert.equal((await publish(id)).status, 201);
  assert.equal((await publish(id)).status, 409);
});

test('offers can be edited until someone buys, and unpublished any time', async () => {
  const id = await h.createProduct(vendor.id, { price: 20 });
  const [{ id: offerId }] = (await publish(id)).data.offers;
  const change = { offer_date: today(ZONE), slot_start: '16:00', slot_end: '21:00', discount_percent: 50, time_zone: ZONE };
  assert.equal((await asVendor('PUT', `/vendor/offers/${offerId}`, change)).data.offer.discountPercent, 50);
  await buy(id);
  assert.equal((await asVendor('PUT', `/vendor/offers/${offerId}`, change)).status, 409);
  assert.equal((await asVendor('DELETE', `/vendor/offers/${offerId}`)).status, 200);
  assert.equal((await listed(id)).price, 15);
  assert.equal((await asVendor('GET', '/vendor/offers')).data.offers[0].state, 'unpublished');
});

test('repeats are planned once, re-roll random discounts, and stop when unpublished', async () => {
  const id = await h.createProduct(vendor.id);
  const [first] = (await publish(id, { repeats: 'daily', random_min: 30, random_max: 45 })).data.offers;
  await offers.publishOffers();
  let list = (await asVendor('GET', '/vendor/offers')).data.offers;
  assert.equal(list.length, 2);
  const next = list.find(o => o.id !== first.id);
  assert.equal(next.date, addDays(today(ZONE), 1));
  assert.ok(next.discountPercent >= 30 && next.discountPercent <= 45);
  await asVendor('DELETE', `/vendor/offers/${first.id}`);
  list = (await asVendor('GET', '/vendor/offers')).data.offers;
  assert.ok(list.every(o => o.state === 'unpublished'));
  assert.equal(offers.nextDate('2026-01-31', 'monthly', 31), '2026-02-28');
  assert.equal(offers.nextDate('2026-02-28', 'monthly', 31), '2026-03-31');
  assert.equal(offers.nextDate('2026-12-15', 'monthly', 15), '2027-01-15');
});

test('deal alerts go only to people who asked, and to favorites only if they chose that', async () => {
  const id = await h.createProduct(vendor.id);
  const announce = async () => { await h.pool.query('DELETE FROM offers'); await publish(id); return alerts(); };
  assert.equal(await announce(), 0);
  await asCustomer('PUT', '/api/deal-alerts', { dealAlerts: true, favoritesOnly: true });
  assert.equal(await announce(), 0);
  await asCustomer('POST', '/api/favorites/add', { storeName: 'Corner Bakery', storeId: vendor.id, storeType: 'restaurant' });
  assert.equal(await announce(), 1);
  await asCustomer('POST', '/api/favorites/remove', { storeName: 'Corner Bakery' });
  await asCustomer('PUT', '/api/deal-alerts', { dealAlerts: true, favoritesOnly: false });
  assert.equal(await announce(), 2);
  await offers.publishOffers();
  assert.equal(await alerts(), 2, 'each offer is announced once');
});

/* ---------- Dine-in ---------- */

const dineIn = change => asVendor('POST', '/vendor/products', {
  name: 'Tasting menu', price: 50, discount: 20, quantity: 5, is_premium: true, time_zone: ZONE,
  dine_in_enabled: true, dine_in_start: '16:00', dine_in_end: '21:00', service_charge_percent: 18, ...change
});

test('dine-in price includes the service charge and the window is today\'s hours', async () => {
  const { id } = (await dineIn()).data.data;
  const item = await listed(id);
  assert.equal(item.price, 47.2);
  assert.equal(item.originalPrice, 59);
  assert.equal(item.savePercent, 20);
  assert.equal(new Date(item.pickupEnd).getTime(), zonedTime(today(ZONE), '21:00', ZONE).getTime());
  const order = await buy(id, 2);
  assert.equal(Number(order.price), 94.4);
  assert.equal(Number(order.service_charge), 14.4);
  assert.equal(order.dine_in, 1);
});

test('dine-in rules are checked and nothing is sold after the cutoff', async () => {
  assert.equal((await dineIn({ dine_in_end: '' })).status, 400);
  assert.equal((await dineIn({ dine_in_end: '15:00' })).status, 400);
  assert.equal((await dineIn({ category: 'grocery' })).status, 400);
  const { id } = (await dineIn()).data.data;
  assert.equal((await publish(id, { slot_start: '15:00' })).status, 400, 'offers stay inside dine-in hours');
  assert.equal((await publish(id)).status, 201);
  await h.pool.query('DELETE FROM offers');
  await h.pool.query("UPDATE products SET dine_in_start = '01:00', dine_in_end = '02:00'");
  assert.equal(await listed(id), undefined);
  assert.equal((await asCustomer('POST', '/api/cart/add', { type: 'product', id, quantity: 1 })).status, 409);
});

test('unserved dine-in orders get an automatic part refund, once, at the store\'s rate', async () => {
  const { id } = (await dineIn({ service_charge_percent: 10 })).data.data;
  const order = await buy(id);
  const served = await buy(id);
  await asVendor('PUT', `/vendor/orders/${served.id}/status`, { status: 'completed' });
  const end = new Date(order.pickup_end_time).getTime();
  await orders.refundUnfulfilledDineIn(new Date(end + 29 * 60000));
  assert.equal((await h.one('SELECT status FROM orders WHERE id = ?', [order.id])).status, 'in_progress');
  await orders.refundUnfulfilledDineIn(new Date(end + 31 * 60000));
  await orders.refundUnfulfilledDineIn(new Date(end + 32 * 60000));
  const after = await h.one('SELECT * FROM orders WHERE id = ?', [order.id]);
  assert.equal(after.status, 'unfulfilled');
  assert.equal(after.refund_status, 'refunded');
  assert.equal(Number(after.refund_amount), 4.4);
  assert.deepEqual((await h.pool.query("SELECT order_id, amount FROM transactions WHERE kind = 'refund'"))[0].map(t => [t.order_id, Number(t.amount)]), [[order.id, -4.4]]);
  assert.equal(Number((await asVendor('GET', '/vendor/account/summary')).data.data.stats.monthlyEarnings), 83.6);
  assert.equal((await asCustomer('POST', `/api/orders/${order.id}/cancel`)).status, 409);

  await h.pool.query('UPDATE vendors SET dine_in_refund_percent = 50');
  const second = await buy(id);
  await orders.refundUnfulfilledDineIn(new Date(end + 31 * 60000));
  assert.equal(Number((await h.one('SELECT refund_amount AS r FROM orders WHERE id = ?', [second.id])).r), 22);
});

test('every dine-in item carries at least a 10% service charge, shown separately', async () => {
  for (const low of [0, 9.99, '']) assert.equal((await dineIn({ service_charge_percent: low })).status, 400);
  const left = (await dineIn({ service_charge_percent: undefined })).data.data;
  assert.equal(Number(left.service_charge_percent), 10, 'left out means the minimum');
  const { id } = (await dineIn({ service_charge_percent: 10 })).data.data;
  assert.equal((await asVendor('PUT', `/vendor/products/${id}`, { service_charge_percent: 5 })).status, 400);
  assert.equal((await asVendor('PUT', `/vendor/products/${id}`, { service_charge_percent: 20 })).status, 200);

  // Pickup items never carry it, and one switched to dine-in has to meet the minimum.
  const pickup = (await dineIn({ dine_in_enabled: false, dine_in_start: '', dine_in_end: '', service_charge_percent: 0 })).data.data;
  assert.equal((await listed(pickup.id)).price, 40);
  const hours = { dine_in_enabled: true, dine_in_start: '16:00', dine_in_end: '21:00' };
  assert.equal((await asVendor('PUT', `/vendor/products/${pickup.id}`, hours)).status, 400);
  assert.equal((await asVendor('PUT', `/vendor/products/${pickup.id}`, { ...hours, service_charge_percent: 10 })).status, 200);

  // An item saved before the rule is charged the minimum, and raised when the API starts.
  await h.pool.query('UPDATE products SET service_charge_percent = 0 WHERE id = ?', [id]);
  assert.equal((await listed(id)).price, 44);
  const { data } = await asCustomer('POST', '/api/cart/add', { type: 'product', id, quantity: 2 });
  assert.equal(data.totals.subtotal, 88);
  assert.equal(data.totals.serviceCharge, 8);
  await require('../src/bootstrap').initDatabase();
  assert.equal(Number((await h.one('SELECT service_charge_percent AS p FROM products WHERE id = ?', [id])).p), 10);
});
