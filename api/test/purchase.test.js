const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const payments = require('../src/payments');
const orders = require('../src/orders');

let customer, vendor, asCustomer;

// Logging in is rate limited, so all tests share these two accounts.
before(async () => { await h.startApp(); await h.resetData(); 
  customer = await h.createCustomer(); vendor = await h.createVendor(); asCustomer = await h.login(customer.email); });
after(() => h.stopApp());
beforeEach(async () => {
  payments.setProvider(payments.createTestProvider());
  await h.pool.query('TRUNCATE transactions');
  for (const table of ['notifications', 'orders', 'checkouts', 'mystery_box_items', 'mystery_boxes', 'products']) await h.pool.query(`DELETE FROM ${table}`);
  await h.pool.query("UPDATE users SET cart = '[]'");
  await h.pool.query('UPDATE vendors SET accepts_mystery_boxes = TRUE');
});

const add = (id, quantity = 1, type = 'mystery_box', extra = {}) => asCustomer('POST', '/api/cart/add', { type, id, quantity, ...extra });
const confirm = (body = {}) => asCustomer('POST', '/api/order/confirm', { acceptedLatePolicy: true, timeZone: 'America/Chicago', ...body });
const boxQuantity = async id => (await h.one('SELECT quantity FROM mystery_boxes WHERE id = ?', [id])).quantity;

test('customers see real boxes with original price, price and savings', async () => {
  await h.createBox(vendor.id, { price: 10, original: 25 });
  await h.createBox(vendor.id, { title: 'Ended', startsIn: -3, endsIn: -1 });
  await h.createBox(vendor.id, { title: 'Sold out', quantity: 0 });
  const { data } = await asCustomer('GET', '/api/listings');
  assert.deepEqual(data.boxes.map(b => b.name), ['Bakery box']);
  assert.equal(data.boxes[0].price, 10);
  assert.equal(data.boxes[0].originalPrice, 25);
  assert.equal(data.boxes[0].savePercent, 60);
  assert.equal(data.stores[0].boxesLeft, 5);
  assert.ok(!JSON.stringify(data).includes('@test.local'), 'vendor emails stay private');
});

test('turning mystery boxes off hides them and blocks buying', async () => {
  const id = await h.createBox(vendor.id);
  await add(id);
  await h.pool.query('UPDATE vendors SET accepts_mystery_boxes = FALSE');
  assert.equal((await asCustomer('GET', '/api/listings')).data.boxes.length, 0);
  assert.equal((await confirm()).status, 409);
  assert.equal(await boxQuantity(id), 5);
});

test('a purchase saves the order, takes stock, logs money and tells both sides', async () => {
  const box = await h.createBox(vendor.id, { price: 10, quantity: 3 });
  const product = await h.createProduct(vendor.id, { price: 20, discount: 25 });
  await add(box, 2);
  await add(product, 1, 'product');
  const { status, data } = await confirm({ expectedTotal: 36 });
  assert.equal(status, 200);

  const checkout = (await asCustomer('GET', `/api/checkouts/${data.checkoutId}`)).data.checkout;
  assert.equal(checkout.status, 'paid');
  assert.equal(checkout.total, 36); // 2 x 10 + 15 + 1 platform fee
  assert.equal(checkout.deliveryFee, 0);
  assert.deepEqual(checkout.orders.map(o => o.price).sort((a, b) => a - b), [15, 20]);
  assert.equal(checkout.orders[0].pickupLocation, '12 Main St, Austin, TX');
  assert.equal(await boxQuantity(box), 1);
  assert.equal((await asCustomer('GET', '/api/cart')).data.cart.length, 0);

  const ledger = await h.one('SELECT COUNT(*) AS n, SUM(amount) AS total FROM transactions');
  assert.equal(ledger.n, 3);
  assert.equal(Number(ledger.total), 36);
  const vendorNotes = (await h.pool.query("SELECT title FROM notifications WHERE recipient_type = 'vendor'"))[0].map(n => n.title);
  assert.equal(vendorNotes.filter(t => t.startsWith('New order')).length, 2);
  assert.ok(vendorNotes.includes('Only 1 left: Bakery box'));
  assert.equal((await asCustomer('GET', '/api/notifications')).data.reminders.length, 2);
});

test('a price sent by the browser is ignored', async () => {
  const id = await h.createBox(vendor.id, { price: 10 });
  await add(id, 1, 'mystery_box', { price: 0.01 });
  const { data } = await asCustomer('GET', '/api/cart');
  assert.equal(data.cart[0].price, 10);
  assert.equal(data.totals.total, 11);
});

test('a changed price asks the customer to review the new total', async () => {
  const id = await h.createBox(vendor.id, { price: 10 });
  await add(id);
  await h.pool.query('UPDATE mystery_boxes SET price = 12 WHERE id = ?', [id]);
  assert.equal((await confirm({ expectedTotal: 11 })).status, 409);
  assert.equal((await confirm({ expectedTotal: 13 })).status, 200);
});

test('the late pickup rule must be accepted', async () => {
  await add(await h.createBox(vendor.id));
  assert.equal((await confirm({ acceptedLatePolicy: false })).status, 400);
  assert.equal((await confirm({ acceptedLatePolicy: 'true' })).status, 400);
  assert.equal((await h.one('SELECT COUNT(*) AS n FROM orders')).n, 0);
});

test('two people cannot both buy the last box', async () => {
  const id = await h.createBox(vendor.id, { quantity: 1 });
  const other = await h.createCustomer();
  const cart = JSON.stringify([{ type: 'mystery_box', id, quantity: 1 }]);
  await h.pool.query('UPDATE users SET cart = ?', [cart]);
  const results = await Promise.allSettled([customer.id, other.id].map(user => orders.placeOrder(user, { acceptedLatePolicy: true })));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(await boxQuantity(id), 0);
});

test('pressing confirm twice charges once', async () => {
  const id = await h.createBox(vendor.id);
  await add(id);
  const results = await Promise.all([confirm(), confirm()]);
  assert.ok(results.some(r => r.status === 200));
  assert.equal((await h.one("SELECT COUNT(*) AS n FROM checkouts WHERE status = 'paid'")).n, 1);
  assert.equal(await boxQuantity(id), 4);
});

test('cancelling 3 hours or more before pickup refunds everything and restocks', async () => {
  const id = await h.createBox(vendor.id, { startsIn: 3.1, price: 10 });
  await add(id, 2);
  await confirm();
  const [order] = (await asCustomer('GET', '/api/orders')).data.orders;
  assert.equal(order.canCancel, true);
  const { status, data } = await asCustomer('POST', `/api/orders/${order.id}/cancel`);
  assert.equal(status, 200);
  assert.equal(data.order.refundStatus, 'refunded');
  assert.equal(data.order.refundAmount, 21);
  assert.equal(await boxQuantity(id), 5);
  assert.equal(Number((await h.one('SELECT SUM(amount) AS s FROM transactions')).s), 0);
  assert.equal((await asCustomer('POST', `/api/orders/${order.id}/cancel`)).status, 409);
});

test('cancelling inside 3 hours is blocked', async () => {
  await add(await h.createBox(vendor.id, { startsIn: 2.9 }));
  await confirm();
  const [order] = (await asCustomer('GET', '/api/orders')).data.orders;
  assert.equal(order.canCancel, false);
  assert.equal((await asCustomer('POST', `/api/orders/${order.id}/cancel`)).status, 409);
});

test('the platform fee is refunded only with the last item', async () => {
  await add(await h.createBox(vendor.id, { price: 10 }));
  await add(await h.createBox(vendor.id, { price: 8, title: 'Second' }));
  await confirm();
  const list = (await asCustomer('GET', '/api/orders')).data.orders;
  const refunds = [];
  for (const order of list) refunds.push((await asCustomer('POST', `/api/orders/${order.id}/cancel`)).data.order.refundAmount);
  assert.deepEqual(refunds, [8, 11]);
});

test('customers cannot read or cancel each other\'s orders', async () => {
  const other = await h.createCustomer();
  const id = await h.createBox(vendor.id);
  await h.pool.query('UPDATE users SET cart = ? WHERE id = ?', [JSON.stringify([{ type: 'mystery_box', id, quantity: 1 }]), other.id]);
  const { checkoutId } = await orders.placeOrder(other.id, { acceptedLatePolicy: true });
  const order = await h.one('SELECT id FROM orders WHERE checkout_id = ?', [checkoutId]);
  assert.equal((await asCustomer('GET', `/api/checkouts/${checkoutId}`)).status, 404);
  assert.equal((await asCustomer('POST', `/api/orders/${order.id}/cancel`)).status, 404);
});

test('a failed refund is kept and retried', async () => {
  const provider = payments.createTestProvider();
  let fail = true;
  provider.refund = async () => { if (fail) throw new Error('bank is down'); return { ref: 're_1' }; };
  payments.setProvider(provider);
  await add(await h.createBox(vendor.id));
  await confirm();
  const [order] = (await asCustomer('GET', '/api/orders')).data.orders;
  assert.equal((await asCustomer('POST', `/api/orders/${order.id}/cancel`)).data.order.refundStatus, 'failed');
  fail = false;
  await orders.sweep();
  assert.equal((await h.one('SELECT refund_status AS s FROM orders WHERE id = ?', [order.id])).s, 'refunded');
  assert.equal((await h.one("SELECT COUNT(*) AS n FROM transactions WHERE kind = 'refund'")).n, 1);
});

/* ---------- Stripe, with a fake Stripe client ---------- */

function fakeStripe() {
  const sessions = new Map();
  const calls = { refunds: [], created: [], coupons: [] };
  const client = {
    checkout: { sessions: {
      create: async (params, options) => {
        const session = { id: `cs_${params.client_reference_id}`, url: 'https://checkout.stripe.test/pay', status: 'open', payment_status: 'unpaid', payment_intent: null };
        sessions.set(session.id, session);
        calls.created.push({ params, options });
        return session;
      },
      retrieve: async id => sessions.get(id),
      expire: async id => Object.assign(sessions.get(id), { status: 'expired' })
    } },
    coupons: { create: async params => { calls.coupons.push(params); return { id: `co_${calls.coupons.length}` }; } },
    refunds: { create: async (params, options) => { calls.refunds.push({ params, options }); return { id: `re_${calls.refunds.length}` }; } },
    webhooks: { constructEvent: (body, signature) => { if (signature !== 'good') throw new Error('bad'); return JSON.parse(body); } }
  };
  const pay = id => Object.assign(sessions.get(id), { status: 'complete', payment_status: 'paid', payment_intent: `pi_${id}` });
  return { client, calls, pay, sessions };
}

test('Stripe: stock is held, and the order exists only once paid', async () => {
  const stripe = fakeStripe();
  payments.setProvider(payments.createStripeProvider(stripe.client));
  const id = await h.createBox(vendor.id, { price: 10.10 });
  await add(id, 3);
  const { data } = await confirm();
  assert.equal(data.redirect, 'https://checkout.stripe.test/pay');
  const { params } = stripe.calls.created[0];
  assert.deepEqual(params.line_items.map(l => [l.quantity, l.price_data.unit_amount]), [[3, 1010], [1, 100]]);
  assert.equal(await boxQuantity(id), 2);
  assert.equal((await asCustomer('GET', '/api/orders')).data.orders.length, 0);
  assert.equal((await asCustomer('GET', '/api/cart')).data.cart.length, 1);

  // Coming back without paying does not confirm anything.
  await asCustomer('GET', `/checkout/return?checkout=${data.checkoutId}`);
  assert.equal((await asCustomer('GET', '/api/orders')).data.orders.length, 0);

  stripe.pay(`cs_${data.checkoutId}`);
  const back = await asCustomer('GET', `/checkout/return?checkout=${data.checkoutId}`);
  assert.equal(back.location, `/order-confirmation?checkout=${data.checkoutId}`);
  assert.equal((await asCustomer('GET', '/api/orders')).data.orders.length, 1);

  const [order] = (await asCustomer('GET', '/api/orders')).data.orders;
  await asCustomer('POST', `/api/orders/${order.id}/cancel`);
  assert.equal(stripe.calls.refunds[0].params.amount, 3130);
  assert.equal(stripe.calls.refunds[0].params.payment_intent, `pi_cs_${data.checkoutId}`);
});

test('Stripe: an abandoned payment gives the stock back', async () => {
  const stripe = fakeStripe();
  payments.setProvider(payments.createStripeProvider(stripe.client));
  const id = await h.createBox(vendor.id);
  await add(id, 2);
  await confirm();
  await confirm(); // Starting again must not hold the stock twice.
  assert.equal(await boxQuantity(id), 3);
  await h.pool.query('UPDATE checkouts SET created_at = ?', [new Date(Date.now() - h.HOUR)]);
  await orders.sweep();
  assert.equal(await boxQuantity(id), 5);
  assert.equal((await asCustomer('GET', '/api/orders')).data.orders.length, 0);
});

test('Stripe: webhook needs a valid signature and is safe to repeat', async () => {
  const stripe = fakeStripe();
  payments.setProvider(payments.createStripeProvider(stripe.client));
  await add(await h.createBox(vendor.id));
  const { data } = await confirm();
  const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: { metadata: { checkout_id: String(data.checkoutId) }, payment_status: 'paid', payment_intent: 'pi_1' } } });
  const send = signature => fetch(`${h.baseUrl()}/stripe/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'stripe-signature': signature }, body });
  assert.equal((await send('forged')).status, 400);
  assert.equal((await h.one('SELECT status FROM checkouts')).status, 'pending');
  assert.equal((await send('good')).status, 200);
  assert.equal((await send('good')).status, 200);
  assert.equal((await h.one("SELECT COUNT(*) AS n FROM transactions WHERE kind = 'charge'")).n, 1);
});

test('Stripe: money paid after the hold ran out is refunded in full', async () => {
  const stripe = fakeStripe();
  payments.setProvider(payments.createStripeProvider(stripe.client));
  const id = await h.createBox(vendor.id, { price: 10 });
  await add(id);
  const { data } = await confirm();
  await orders.releaseCheckout(data.checkoutId);
  await orders.finalizeCheckout(data.checkoutId, 'pi_late');
  await orders.finalizeCheckout(data.checkoutId, 'pi_late');
  assert.deepEqual(stripe.calls.refunds.map(r => r.params.amount), [1100]);
  assert.equal(await boxQuantity(id), 5);
  assert.equal(Number((await h.one('SELECT SUM(amount) AS s FROM transactions')).s), 0);
});

test('live Stripe keys are refused outside production', () => {
  payments.setProvider(null);
  process.env.STRIPE_SECRET_KEY = 'sk_live_example';
  assert.throws(() => payments.getProvider(), /live Stripe key/);
  delete process.env.STRIPE_SECRET_KEY;
});

/* Pickup PIN */

async function paidOrder(box) {
  await add(await h.createBox(vendor.id, box));
  assert.equal((await confirm()).status, 200);
  return (await h.one('SELECT id FROM orders ORDER BY id DESC LIMIT 1')).id;
}

const pinOf = async id => (await h.one('SELECT pickup_pin FROM orders WHERE id = ?', [id])).pickup_pin;
const collect = async (id, pin) => (await vendorLogin())('POST', `/vendor/orders/${id}/pickup`, { pin: pin ?? await pinOf(id) });
const wrongPin = async id => String((Number(await pinOf(id)) + 1) % 10000).padStart(4, '0');
const ended = (id, minutes = 1) => h.pool.query('UPDATE orders SET pickup_end_time = ? WHERE id = ?', [new Date(Date.now() - minutes * 60000), id]);
const mine = async id => (await asCustomer('GET', '/api/orders')).data.orders.find(o => o.id === id);
let vendorSession;
const vendorLogin = async () => (vendorSession ||= await h.login(vendor.email));

test('the customer sees a PIN, the store never does, and typing it completes the order', async () => {
  const id = await paidOrder({ startsIn: -1, endsIn: 1 });
  const { pickupPin } = await mine(id);
  assert.match(pickupPin, /^\d{4}$/);
  const asVendor = await vendorLogin();
  const list = await asVendor('GET', '/vendor/orders');
  assert.ok(!Object.keys(list.data.data[0]).some(key => /pin/.test(key)), 'the store can\'t read the PIN');
  assert.equal((await asVendor('PUT', `/vendor/orders/${id}/status`, { status: 'completed' })).status, 409, 'not without the PIN');
  assert.equal((await asCustomer('POST', `/api/orders/${id}/pickup`)).status, 410, 'the customer can\'t complete it alone');
  for (const bad of [Number(pickupPin), '12', 'abcd', null]) assert.equal((await asVendor('POST', `/vendor/orders/${id}/pickup`, { pin: bad })).status, 400);

  const { status, data } = await collect(id, pickupPin);
  assert.equal(status, 200);
  assert.equal(data.order.status, 'completed');
  const order = await mine(id);
  assert.ok(Math.abs(new Date(order.pickedUpAt) - Date.now()) < 5000);
  assert.equal(order.pickupPin, null);
  assert.equal(order.canRate, true);
  assert.equal((await h.one("SELECT COUNT(*) AS n FROM notifications WHERE recipient_type = 'customer' AND title LIKE '%was picked up'")).n, 1);
  assert.equal((await collect(id, pickupPin)).status, 409);
  assert.equal((await asCustomer('POST', `/api/orders/${id}/cancel`)).status, 409);
  assert.equal((await asVendor('PUT', `/vendor/orders/${id}/status`, { status: 'ready' })).status, 409, 'a completed order can\'t be reopened');
});

test('five wrong PINs pause the order for 15 minutes', async () => {
  const id = await paidOrder({ startsIn: -1, endsIn: 1 });
  const wrong = await wrongPin(id);
  // Sent together, so none of them slips past the count.
  const answers = await Promise.all(Array.from({ length: 5 }, () => collect(id, wrong)));
  assert.deepEqual(answers.map(a => a.status).sort(), [400, 400, 400, 400, 429]);
  assert.equal((await collect(id)).status, 429, 'even the right one waits');
  await h.pool.query('UPDATE orders SET pin_locked_until = ? WHERE id = ?', [new Date(Date.now() - 1000), id]);
  assert.equal((await collect(id)).status, 200);
});

test('a PIN only works in the pickup window, for that store, and never for dine-in', async () => {
  const early = await paidOrder({ startsIn: 5, endsIn: 7 });
  assert.match((await collect(early)).data.error, /hasn't opened/);
  await asCustomer('POST', `/api/orders/${early}/cancel`);
  assert.match((await collect(early)).data.error, /cancelled/);

  const late = await paidOrder({ startsIn: -1, endsIn: 1 });
  const other = await h.login((await h.createVendor('Other store')).email);
  assert.equal((await other('POST', `/vendor/orders/${late}/pickup`, { pin: await pinOf(late) })).status, 404);
  assert.equal((await asCustomer('POST', `/vendor/orders/${late}/pickup`, { pin: await pinOf(late) })).status, 403);
  await ended(late);
  assert.match((await collect(late)).data.error, /not collected/);
  assert.equal((await mine(late)).pickupPin, null);

  const dineIn = await paidOrder({ startsIn: -1, endsIn: 1 });
  await h.pool.query('UPDATE orders SET dine_in = TRUE WHERE id = ?', [dineIn]);
  assert.equal((await collect(dineIn)).status, 409);
  assert.equal((await mine(dineIn)).pickupPin, null);
});

test('orders from one store in one checkout share a PIN', async () => {
  await add(await h.createBox(vendor.id, { startsIn: -1, endsIn: 1 }));
  await add(await h.createBox(vendor.id, { startsIn: -1, endsIn: 1, title: 'Second box' }));
  await confirm();
  const [rows] = await h.pool.query('SELECT id, pickup_pin FROM orders');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].pickup_pin, rows[1].pickup_pin);
});

test('an order nobody confirmed is not collected: both sides hear once, nothing is refunded', async () => {
  const id = await paidOrder({ startsIn: -1, endsIn: 1 });
  await ended(id);
  await orders.noticeMissedPickups();
  await orders.noticeMissedPickups();
  const [told] = await h.pool.query("SELECT recipient_type FROM notifications WHERE title LIKE '%wasn''t collected' ORDER BY recipient_type");
  assert.deepEqual(told.map(n => n.recipient_type).sort(), ['customer', 'vendor']);
  const order = await mine(id);
  assert.equal(order.refundStatus, 'none');
  assert.equal(order.canReport, true);
  assert.equal((await (await vendorLogin())('PUT', `/vendor/orders/${id}/status`, { status: 'ready' })).status, 409);
});

test('a customer can report a problem once, from when pickup opens until 24 hours after', async () => {
  const report = (id, body = { kind: 'missing', details: 'The store was closed' }, as = asCustomer) => as('POST', `/api/orders/${id}/problem`, body);
  const early = await paidOrder({ startsIn: 5, endsIn: 7 });
  assert.match((await report(early)).data.error, /once pickup opens/);

  const id = await paidOrder({ startsIn: -1, endsIn: 1 });
  assert.equal((await report(id, { kind: 'toString' })).status, 400);
  const other = await h.login((await h.createCustomer()).email);
  assert.equal((await report(id, undefined, other)).status, 404);
  const answers = await Promise.all([report(id), report(id)]);
  assert.deepEqual(answers.map(a => a.status).sort(), [200, 409]);
  const order = await mine(id);
  const { thread } = (await asCustomer('GET', `/api/support/${order.problemThreadId}`)).data;
  assert.match(thread.subject, new RegExp(`Order #${id}: I didn't get my order`));
  assert.match(thread.messages[0].body, /The store was closed/);
  assert.equal(order.canReport, false);

  const old = await paidOrder({ startsIn: -1, endsIn: 1 });
  await ended(old, 23 * 60);
  assert.equal((await mine(old)).canReport, true);
  await ended(old, 25 * 60);
  assert.match((await report(old)).data.error, /up to 24 hours/);
});

test('the vendor payouts page opens', async () => {
  const asVendor = await h.login(vendor.email);
  const page = await asVendor('GET', '/vendor/payouts');
  assert.equal(page.status, 200);
  assert.match(page.text, /Payouts/);
});

/* Ratings */

test('a picked-up order can be rated once, each part on its own, and the store sees it', async () => {
  const id = await paidOrder({ startsIn: -1, endsIn: 1 });
  const rate = (body, as = asCustomer, order = id) => as('POST', `/api/orders/${order}/rating`, body);
  const saved = async () => (await asCustomer('GET', '/api/orders')).data.orders.find(o => o.id === id);
  assert.equal((await saved()).canRate, false);
  assert.equal((await rate({ pickup: 5 })).status, 409, 'not before pickup');
  await collect(id);
  assert.equal((await saved()).canRate, true);

  for (const bad of [{}, { pickup: 0 }, { quality: 6 }, { quantity: 4.5 }, { pickup: '5' }, { pickup: 5, quality: 9 }]) {
    assert.equal((await rate(bad)).status, 400, JSON.stringify(bad));
  }
  const other = await h.login((await h.createCustomer()).email);
  assert.equal((await rate({ pickup: 1 }, other)).status, 404);

  const results = await Promise.all([rate({ pickup: 5, quality: 4 }), rate({ pickup: 5, quality: 4 })]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const order = await saved();
  assert.deepEqual(order.rating, { pickup: 5, service: null, quality: 4, quantity: null });
  assert.equal(order.canRate, false);
  const asVendor = await h.login(vendor.email);
  const [seen] = (await asVendor('GET', '/vendor/orders')).data.data;
  assert.deepEqual([seen.pickup_stars, seen.quality_stars, seen.quantity_stars], [5, 4, null]);
});

test('an order the store marked as picked up can be rated, and dine-in is rated on service', async () => {
  const id = await paidOrder({ startsIn: -1, endsIn: 1 });
  await h.pool.query("UPDATE orders SET status = 'completed' WHERE id = ?", [id]);
  assert.equal((await asCustomer('POST', `/api/orders/${id}/rating`, { quantity: 3 })).status, 200);
  const dineIn = await paidOrder({ startsIn: -1, endsIn: 1 });
  await h.pool.query('UPDATE orders SET dine_in = TRUE WHERE id = ?', [dineIn]);
  assert.match((await asCustomer('POST', `/api/orders/${dineIn}/rating`, { service: 4 })).data.error, /served/);
  const asVendor = await h.login(vendor.email);
  for (let i = 0; i < 2; i++) await asVendor('PUT', `/vendor/orders/${dineIn}/status`, { status: 'completed' });
  assert.equal((await h.one("SELECT COUNT(*) AS n FROM notifications WHERE title = 'How was your meal?'")).n, 1);
  assert.equal((await asCustomer('POST', `/api/orders/${dineIn}/rating`, { pickup: 4 })).status, 400, 'pickup means nothing here');
  assert.deepEqual((await asCustomer('POST', `/api/orders/${dineIn}/rating`, { service: 4, quality: 5 })).data.order.rating,
    { pickup: null, service: 4, quality: 5, quantity: null });
});

test('customers see a store\'s average once 5 orders are rated, with no names', async () => {
  const box = await h.createBox(vendor.id, { quantity: 9, startsIn: -1, endsIn: 1 });
  const rated = async (pickup, quality) => {
    await add(box);
    await confirm();
    const { id } = await h.one('SELECT id FROM orders ORDER BY id DESC LIMIT 1');
    await collect(id);
    assert.equal((await asCustomer('POST', `/api/orders/${id}/rating`, { pickup, quality })).status, 200);
  };
  for (let i = 0; i < 4; i++) await rated(5, 4);
  let { data } = await asCustomer('GET', '/api/listings');
  assert.equal(data.stores[0].rating, null);
  assert.equal(data.boxes[0].vendorRating, null);
  await rated(4, null);
  ({ data } = await asCustomer('GET', '/api/listings'));
  // 5 x4, 4 x4 and 4 x1 make 40 stars over 9 answers.
  const expected = { average: 4.4, count: 5, pickup: 4.8, service: null, quality: 4, quantity: null };
  assert.deepEqual(data.stores[0].rating, expected);
  assert.deepEqual(data.boxes[0].vendorRating, expected);
  assert.deepEqual((await asCustomer('GET', `/api/stores/${vendor.id}`)).data.store.rating, expected);
});

test('a promo code takes a percent off the items, GrabRush pays it, and cancelling gives back only what was paid', async () => {
  await h.pool.query('DELETE FROM customer_promos');
  await h.pool.query('DELETE FROM credits');
  await h.pool.query("INSERT INTO customer_promos (user_id, code, percent, max_uses, created_by, created_at) VALUES (?, 'SAVE25', 25, 2, 'test', UTC_TIMESTAMP())", [customer.id]);
  const id = await h.createBox(vendor.id, { startsIn: 3.1, price: 10 });
  await add(id, 2);

  const cart = (await asCustomer('GET', '/api/cart?promo=save25')).data;
  assert.deepEqual(cart.promos, [{ code: 'SAVE25', percent: 25, usesLeft: 2, referral: false }]);
  assert.deepEqual(cart.totals.promo, { code: 'SAVE25', percent: 25, amount: 5, referral: false });
  assert.equal((await asCustomer('GET', '/api/cart')).data.totals.promo, null, 'an admin code is never applied by itself');
  assert.equal(cart.totals.total, 16); // 20 - 5 + 1 platform fee
  assert.equal((await asCustomer('GET', '/api/cart?promo=NOPE')).status, 404);

  const { status, data } = await confirm({ promo: 'save25', expectedTotal: 16 });
  assert.equal(status, 200);
  const checkout = (await asCustomer('GET', `/api/checkouts/${data.checkoutId}`)).data.checkout;
  assert.equal(checkout.discount, 5);
  assert.equal(checkout.total, 16);
  assert.equal(checkout.orders[0].price, 20, 'the store still sells at full price');
  assert.equal(Number((await h.one('SELECT SUM(amount) AS s FROM transactions')).s), 16);
  assert.equal((await h.one("SELECT uses FROM customer_promos WHERE code = 'SAVE25'")).uses, 1);

  const cancelled = (await asCustomer('POST', `/api/orders/${checkout.orders[0].id}/cancel`)).data.order;
  assert.equal(cancelled.refundAmount, 16);
  assert.equal(Number((await h.one('SELECT COALESCE(SUM(remaining), 0) AS s FROM credits WHERE user_id = ?', [customer.id])).s), 0, 'the discount is not turned into credit');
  assert.equal(Number((await h.one('SELECT SUM(amount) AS s FROM transactions')).s), 0);

  await h.pool.query("UPDATE customer_promos SET uses = max_uses WHERE code = 'SAVE25'");
  await add(id, 1);
  assert.equal((await confirm({ promo: 'SAVE25' })).status, 404);
});

test('a discount earned by a referral applies by itself for 3 orders, and "none" skips it', async () => {
  await h.pool.query('DELETE FROM customer_promos');
  await h.pool.query('DELETE FROM credits');
  await h.pool.query("INSERT INTO customer_promos (user_id, code, percent, max_uses, created_by, created_at) VALUES (?, 'FRIEND1', 10, 3, 'Referral', UTC_TIMESTAMP())", [customer.id]);
  const id = await h.createBox(vendor.id, { startsIn: 3.1, price: 10, quantity: 10 });

  await add(id, 1);
  assert.deepEqual((await asCustomer('GET', '/api/cart')).data.totals.promo, { code: 'FRIEND1', percent: 10, amount: 1, referral: true });
  assert.equal((await asCustomer('GET', '/api/cart?promo=none')).data.totals.promo, null);
  // Skipped orders don't use it up.
  assert.equal((await confirm({ promo: 'none', expectedTotal: 11 })).status, 200);
  for (let i = 0; i < 4; i++) {
    await add(id, 1);
    const { data } = await confirm();
    const checkout = (await asCustomer('GET', `/api/checkouts/${data.checkoutId}`)).data.checkout;
    assert.equal(checkout.discount, i < 3 ? 1 : 0, `order ${i + 1}`);
  }
  assert.equal((await h.one("SELECT uses FROM customer_promos WHERE code = 'FRIEND1'")).uses, 3);
});

test('customers can change where their share of the hunger donation goes', async () => {
  assert.equal((await asCustomer('PUT', '/api/donation-cause', { donationCause: 'nope' })).status, 400);
  assert.equal((await asCustomer('PUT', '/api/donation-cause', { donationCause: 'human' })).data.donationCause, 'human');
  assert.equal((await asCustomer('GET', '/api/dashboard')).data.donationCause, 'human');
});

test('Stripe: an abandoned payment gives the promo use back', async () => {
  await h.pool.query('DELETE FROM customer_promos');
  await h.pool.query("INSERT INTO customer_promos (user_id, code, percent, max_uses, created_by, created_at) VALUES (?, 'ONCE10', 10, 1, 'test', UTC_TIMESTAMP())", [customer.id]);
  const stripe = fakeStripe();
  payments.setProvider(payments.createStripeProvider(stripe.client));
  await add(await h.createBox(vendor.id, { price: 10 }), 1);
  assert.equal((await confirm({ promo: 'ONCE10' })).status, 200);
  assert.equal(stripe.calls.coupons[0].amount_off, 100);
  assert.deepEqual(stripe.calls.created[0].params.discounts, [{ coupon: 'co_1' }]);
  assert.equal((await h.one("SELECT uses FROM customer_promos WHERE code = 'ONCE10'")).uses, 1);
  await h.pool.query('UPDATE checkouts SET created_at = ?', [new Date(Date.now() - h.HOUR)]);
  await orders.sweep();
  assert.equal((await h.one("SELECT uses FROM customer_promos WHERE code = 'ONCE10'")).uses, 0);
});
