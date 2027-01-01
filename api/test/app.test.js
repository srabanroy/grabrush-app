// The phone app's path: JSON replies, a Bearer token, account deletion and the Stripe return.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');

// Keeps every email, so the tests can open the links in them.
const mails = [];
const realTransport = nodemailer.createTransport;
nodemailer.createTransport = options => {
  const transport = realTransport(options);
  const send = transport.sendMail.bind(transport);
  transport.sendMail = mail => { mails.push(mail); return send(mail); };
  return transport;
};

const h = require('./helpers');
const payments = require('../src/payments');

const PASSWORD = 'Test-pass-1';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

before(h.startApp);
after(h.stopApp);
beforeEach(async () => { await h.resetData(); mails.length = 0; payments.setProvider(payments.createTestProvider()); });

// What the app sends: JSON in, JSON out, and the token once it has one.
async function call(method, url, { body, token } = {}) {
  const response = await fetch(h.baseUrl() + url, {
    method, redirect: 'manual',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body && JSON.stringify(body)
  });
  return { status: response.status, location: response.headers.get('location'), data: await response.json().catch(() => null) };
}
const signIn = async email => (await call('POST', '/login', { body: { email, password: PASSWORD } })).data.token;

test('the app signs in with JSON and uses the token for 90 days', async () => {
  const customer = await h.createCustomer();
  const wrong = await call('POST', '/login', { body: { email: customer.email, password: 'nope' } });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.data, { success: false, error: 'Invalid email or password' });

  const { status, data } = await call('POST', '/login', { body: { email: customer.email, password: PASSWORD } });
  assert.equal(status, 200);
  assert.equal(data.userType, 'customer');
  assert.ok(data.token);

  const session = await call('GET', '/api/session', { token: data.token });
  assert.equal(session.data.signedIn, true);
  assert.equal((await call('GET', '/api/cart', { token: data.token })).status, 200);
  assert.equal((await call('GET', '/api/cart', { token: 'made-up' })).status, 401);

  const { expires_at: expires } = await h.one('SELECT expires_at FROM sessions');
  assert.ok(new Date(expires) - Date.now() > 89 * 24 * h.HOUR, 'app sign-ins last about 90 days');
});

test('the web form still gets a redirect and a one-day cookie', async () => {
  const customer = await h.createCustomer();
  const response = await fetch(h.baseUrl() + '/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: customer.email, password: PASSWORD }) });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/welcome');
  const { expires_at: expires } = await h.one('SELECT expires_at FROM sessions');
  assert.ok(new Date(expires) - Date.now() < 25 * h.HOUR);
});

test('signing out cancels the token', async () => {
  const customer = await h.createCustomer();
  const token = await signIn(customer.email);
  assert.deepEqual((await call('POST', '/logout', { token })).data, { success: true });
  assert.equal((await call('GET', '/api/cart', { token })).status, 401);
});

test('a suspended account gets a JSON refusal, not a redirect', async () => {
  const customer = await h.createCustomer();
  const token = await signIn(customer.email);
  await h.pool.execute('UPDATE users SET suspended_at = NOW() WHERE id = ?', [customer.id]);
  const { status, data } = await call('GET', '/api/cart', { token });
  assert.equal(status, 401);
  assert.equal(data.error, 'This account is suspended.');
  assert.equal((await call('POST', '/login', { body: { email: customer.email, password: PASSWORD } })).status, 403);
});

test('signing up from the app answers in JSON and keeps the referral code', async () => {
  const sent = await call('POST', '/send-verification', { body: { email: 'new@test.local', referralCode: 'abcdef0123' } });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.success, true);
  const token = mails[0].html.match(/token=([0-9a-f]+)/)[1];
  assert.equal((await h.one("SELECT referred_by_code FROM users WHERE email = 'new@test.local'")).referred_by_code, 'abcdef0123');

  assert.equal((await call('POST', '/send-verification', { body: {} })).status, 400);
  const missing = await call('POST', '/register', { body: { email: 'new@test.local', token } });
  assert.deepEqual(missing.data, { success: false, error: 'Name, email, and password are required' });

  const noCause = await call('POST', '/register', { body: { email: 'new@test.local', token, name: 'Nia', password: PASSWORD, donationCause: 'cats' } });
  assert.deepEqual(noCause.data, { success: false, error: 'Choose where your share of our hunger donation goes' });

  const done = await call('POST', '/register', { body: { email: 'new@test.local', token, name: 'Nia', password: PASSWORD, donationCause: 'animal' } });
  assert.equal(done.status, 200);
  assert.equal((await h.one("SELECT donation_cause FROM users WHERE email = 'new@test.local'")).donation_cause, 'animal');
  assert.equal(done.data.message, 'You are all set. Please sign in.');
  assert.ok(await signIn('new@test.local'));
});

test('a password reset answers in JSON', async () => {
  const customer = await h.createCustomer();
  assert.equal((await call('POST', '/forgot-password', { body: { email: customer.email } })).data.success, true);
  const token = mails[0].html.match(/token=([0-9a-f]+)/)[1];
  const mismatch = await call('POST', '/reset-password', { body: { token, password: 'New-pass-1', confirm: 'other' } });
  assert.deepEqual([mismatch.status, mismatch.data.error], [400, 'Passwords do not match']);
  assert.equal((await call('POST', '/reset-password', { body: { token, password: 'New-pass-1', confirm: 'New-pass-1' } })).data.success, true);
});

test('customers and vendors can delete their own account, but not with an open order', async () => {
  const customer = await h.createCustomer();
  const vendor = await h.createVendor();
  const token = await signIn(customer.email);
  const otherDevice = await signIn(customer.email);

  await call('POST', '/api/cart/add', { token, body: { type: 'mystery_box', id: await h.createBox(vendor.id), quantity: 1 } });
  assert.equal((await call('POST', '/api/order/confirm', { token, body: { acceptedLatePolicy: true, timeZone: 'America/Chicago' } })).data.paid, true);
  const refused = await call('DELETE', '/api/account', { token });
  assert.deepEqual([refused.status, refused.data.error], [409, 'This account still has open orders or refunds']);

  await h.pool.execute("UPDATE orders SET status = 'completed'");
  assert.deepEqual((await call('DELETE', '/api/account', { token })).data, { success: true });
  const row = await h.one('SELECT name, email, password FROM users WHERE id = ?', [customer.id]);
  assert.deepEqual(row, { name: 'Deleted customer', email: `deleted-${customer.id}@deleted.invalid`, password: null });
  assert.equal((await call('GET', '/api/session', { token: otherDevice })).data.signedIn, false, 'every device is signed out');
  assert.equal((await call('DELETE', '/api/account', { token })).status, 401);

  const vendorToken = await signIn(vendor.email);
  assert.equal((await call('DELETE', '/api/account', { token: vendorToken })).data.success, true);
  assert.match((await h.one('SELECT business_name FROM vendors WHERE id = ?', [vendor.id])).business_name, /^Closed store/);
});

test('an app checkout comes back to the app through our site', async () => {
  let sent;
  const fakeStripe = { checkout: { sessions: {
    create: async params => { sent = params; return { id: `cs_test_${params.client_reference_id}`, url: 'https://checkout.stripe.test/1' }; },
    retrieve: async () => ({ payment_status: 'unpaid', status: 'open' }),
    expire: async () => ({})
  } } };
  payments.setProvider(payments.createStripeProvider(fakeStripe));
  const customer = await h.createCustomer();
  const vendor = await h.createVendor();
  const token = await signIn(customer.email);
  await call('POST', '/api/cart/add', { token, body: { type: 'mystery_box', id: await h.createBox(vendor.id), quantity: 1 } });
  const { data } = await call('POST', '/api/order/confirm', { token, body: { acceptedLatePolicy: true, timeZone: 'America/Chicago', returnTo: 'app' } });
  assert.deepEqual([data.paid, data.redirect], [false, 'https://checkout.stripe.test/1']);
  assert.match(sent.success_url, new RegExp(`/checkout/return\\?checkout=${data.checkoutId}&app=1$`));
  assert.match(sent.cancel_url, /&app=1&payment=cancelled$/);

  // The phone's browser is not signed in, and still gets sent to the app.
  const back = await call('GET', `/checkout/return?checkout=${data.checkoutId}&app=1`);
  assert.equal(back.location, `grabrush://checkout?checkout=${data.checkoutId}`);
  const cancelled = await call('GET', `/checkout/return?checkout=${data.checkoutId}&app=1&payment=cancelled`);
  assert.equal(cancelled.location, `grabrush://checkout?checkout=${data.checkoutId}&payment=cancelled`);

  // A web checkout still returns to the website.
  await call('POST', '/api/cart/add', { token, body: { type: 'mystery_box', id: await h.createBox(vendor.id), quantity: 1 } });
  const web = await call('POST', '/api/order/confirm', { token, body: { acceptedLatePolicy: true, timeZone: 'America/Chicago' } });
  assert.match(sent.success_url, new RegExp(`/checkout/return\\?checkout=${web.data.checkoutId}$`));
  assert.match(sent.cancel_url, /\/cart\?payment=cancelled$/);
});

test('an avatar upload from the app answers with the photo address', async () => {
  const customer = await h.createCustomer();
  const token = await signIn(customer.email);
  const form = new FormData();
  form.append('avatar', new Blob([PNG], { type: 'image/png' }), 'me.png');
  const response = await fetch(h.baseUrl() + '/api/profile/avatar', { method: 'POST', headers: { Accept: 'application/json', Authorization: `Bearer ${token}` }, body: form });
  const data = await response.json();
  assert.equal(data.success, true);
  assert.match(data.url, /^\/uploads\/avatars\/[\w-]+\.webp$/);
  fs.rmSync(path.join(__dirname, '..', data.url), { force: true });
});
