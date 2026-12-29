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
  const calls = { refunds: [], created: [] };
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
