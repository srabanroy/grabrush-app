const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');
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
const { createSettlements } = require('../src/settlements');
const referrals = require('../src/referrals');
const { saveSetting } = require('../src/settings');

const dataDir = path.join(__dirname, '..');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const saved = [];

before(h.startApp);
after(async () => {
  for (const url of saved) fs.rmSync(path.join(dataDir, url), { force: true });
  await h.stopApp();
});
beforeEach(async () => { await h.resetData(); mails.length = 0; });

const post = (url, body, headers = {}) => fetch(h.baseUrl() + url, {
  method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
});
const goesTo = response => (response.headers.get('location') || '').split('?')[0];
const tokenIn = mail => mail.html.match(/token=([0-9a-f]+)/)[1];
const signIn = (email, password) => post('/login', { email, password });

async function cookieFor(email) {
  return (await signIn(email, 'Test-pass-1')).headers.get('set-cookie').split(';')[0];
}

function upload(url, field, bytes, name, cookie, method = 'POST', fields = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append(field, new Blob([bytes], { type: 'image/png' }), name);
  return fetch(h.baseUrl() + url, { method, redirect: 'manual', headers: cookie ? { cookie } : {}, body: form });
}

test('a reset link works once, and only with the exact token', async () => {
  const customer = await h.createCustomer();
  await post('/forgot-password', { email: customer.email });
  const token = tokenIn(mails[0]);
  assert.notEqual((await h.one('SELECT reset_token FROM users WHERE id = ?', [customer.id])).reset_token, token, 'only a hash is stored');

  // Whatever digit the stored value starts with, a number must not match it.
  for (let digit = 0; digit <= 9; digit++) {
    await h.pool.query('UPDATE users SET reset_token = ? WHERE id = ?', [`${digit}abc`, customer.id]);
    for (const guess of [digit, String(digit), true, [digit], { a: 1 }]) {
      assert.notEqual(goesTo(await post('/reset-password', { token: guess, password: 'Changed-1', confirm: 'Changed-1' })), '/login');
    }
  }
  await post('/forgot-password', { email: customer.email });
  const fresh = tokenIn(mails[1]);
  assert.equal(goesTo(await post('/reset-password', { token: fresh, password: 'Changed-1', confirm: 'Changed-1' })), '/login');
  assert.equal(goesTo(await post('/reset-password', { token: fresh, password: 'Changed-2', confirm: 'Changed-2' })), '/reset-password');
  assert.equal(goesTo(await signIn(customer.email, 'Changed-1')), '/welcome');
});

test('reset emails go to the saved address with the configured site address', async () => {
  const customer = await h.createCustomer();
  await new Promise((resolve, reject) => {
    const request = http.request(`${h.baseUrl()}/forgot-password`, { method: 'POST', headers: { host: 'other.example', 'Content-Type': 'application/json' } }, r => { r.resume(); r.on('end', resolve); });
    request.on('error', reject);
    request.end(JSON.stringify({ email: customer.email }));
  });
  assert.doesNotMatch(mails[0].html, /other\.example/);
  await post('/forgot-password', { email: customer.email.replace('test', 'tést') });
  assert.ok(mails.every(m => m.to === customer.email));
});

test('a store can reset its password after signing up by email', async () => {
  await post('/send-verification', { email: 'store@test.local' });
  const token = tokenIn(mails[0]);
  const form = { userType: 'vendor', email: 'store@test.local', token, password: 'First-pass-1', businessName: 'Store', businessType: 'grocery', location: '1 Main St', businessContact: '555' };
  assert.equal((await post('/register', { ...form, businessType: undefined })).status, 400, 'a store must choose');
  assert.equal((await post('/register', { ...form, businessType: 'cafe' })).status, 400);
  assert.equal(goesTo(await post('/register', form)), '/login');
  assert.equal((await h.one('SELECT business_type FROM vendors WHERE email = ?', ['store@test.local'])).business_type, 'grocery');
  await post('/forgot-password', { email: 'store@test.local' });
  assert.equal(goesTo(await post('/reset-password', { token: tokenIn(mails[1]), password: 'Second-pass-1', confirm: 'Second-pass-1' })), '/login');
  assert.equal(goesTo(await signIn('store@test.local', 'Second-pass-1')), '/vendor/dashboard');
});

test('signing up needs the emailed link, before it expires, and never changes an existing account', async () => {
  const vendor = await h.createVendor();
  const form = { userType: 'vendor', password: 'Other-pass-1', businessName: 'Taken', businessType: 'restaurant', location: '1 Main St', businessContact: '555' };
  assert.equal((await post('/register', { ...form, email: vendor.email, token: 'made-up' })).status, 400);
  assert.equal((await post('/register', { ...form, email: 'new@test.local', token: 'made-up' })).status, 400);
  assert.equal((await h.one('SELECT business_name FROM vendors WHERE id = ?', [vendor.id])).business_name, 'Corner Bakery');
  assert.equal((await h.one('SELECT COUNT(*) AS n FROM vendors')).n, 1);

  await post('/send-verification', { email: 'new@test.local' });
  await h.pool.query('UPDATE vendors SET verification_expires = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE email = ?', ['new@test.local']);
  assert.equal((await post('/register', { ...form, email: 'new@test.local', token: tokenIn(mails[0]) })).status, 400);

  // A new link can be asked for, and it opens one account only.
  await post('/send-verification', { email: 'new@test.local' });
  const token = tokenIn(mails[1]);
  assert.equal(goesTo(await post('/register', { ...form, email: 'new@test.local', token })), '/login');
  assert.equal((await post('/register', { email: 'new@test.local', token, name: 'Again', password: 'Other-pass-1' })).status, 400);
});

test('photos need a sign-in and must really be pictures', async () => {
  const folder = path.join(dataDir, 'uploads', 'avatars');
  const count = () => fs.readdirSync(folder).length;
  const start = count();
  assert.equal((await upload('/api/profile/avatar', 'avatar', PNG, 'a.png')).status, 401);
  const customer = await h.createCustomer();
  const cookie = await cookieFor(customer.email);
  assert.equal((await upload('/api/profile/avatar', 'avatar', Buffer.from('<script>1</script>'), 'a.png', cookie)).status, 400);
  assert.equal(count(), start, 'nothing refused is kept');

  assert.equal((await upload('/api/profile/avatar', 'avatar', PNG, 'page.html', cookie)).status, 302);
  const { avatar_url: url } = await h.one('SELECT avatar_url FROM users WHERE id = ?', [customer.id]);
  saved.push(url);
  assert.match(url, /\.webp$/);
  const served = await fetch(h.baseUrl() + url);
  assert.equal(served.headers.get('content-type'), 'image/webp');
  assert.equal(served.headers.get('x-content-type-options'), 'nosniff');

  const stray = path.join(folder, 'old-page.html');
  fs.writeFileSync(stray, 'x');
  try { assert.equal((await fetch(`${h.baseUrl()}/uploads/avatars/old-page.html`)).status, 404); } finally { fs.rmSync(stray); }
});

test('a store photo never lands on the customer with the same number', async () => {
  const customer = await h.createCustomer(); const vendor = await h.createVendor();
  await h.pool.query('UPDATE vendors SET id = ? WHERE id = ?', [customer.id + 100000, vendor.id]);
  await h.pool.query('UPDATE users SET id = ? WHERE id = ?', [customer.id + 100000, customer.id]);
  await upload('/api/profile/avatar', 'avatar', PNG, 'a.png', await cookieFor(vendor.email));
  assert.equal((await h.one('SELECT avatar_url FROM users')).avatar_url, null);
  const { logo_url: logo } = await h.one('SELECT logo_url FROM vendors');
  saved.push(logo);
  assert.ok(fs.existsSync(path.join(dataDir, logo)));
});

test('deleting a product removes its own photo and nothing else', async () => {
  const vendor = await h.createVendor(); const other = await h.createVendor('Other');
  const asVendor = await h.login(vendor.email);
  const canary = path.join(__dirname, 'canary.tmp');
  fs.writeFileSync(canary, 'keep');
  try {
    const traversal = '/uploads/products/../../../test/canary.tmp';
    assert.equal((await asVendor('POST', '/vendor/products', { name: 'Cake', price: 5, image_url: traversal })).status, 400);
    // Even a path saved before this rule existed.
    const id = await h.createProduct(vendor.id);
    await h.pool.query('UPDATE products SET image_url = ? WHERE id = ?', [traversal, id]);
    assert.equal((await asVendor('DELETE', `/vendor/products/${id}`)).status, 200);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(fs.existsSync(canary));
  } finally { fs.rmSync(canary); }

  const made = await (await upload('/vendor/products', 'image_file', PNG, 'a.png', await cookieFor(vendor.email), 'POST', { name: 'Tart', price: '5' })).json();
  const url = made.data.image_url;
  saved.push(url);
  const copy = await h.createProduct(other.id);
  await h.pool.query('UPDATE products SET image_url = ? WHERE id = ?', [url, copy]);
  await (await h.login(other.email))('DELETE', `/vendor/products/${copy}`);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(fs.existsSync(path.join(dataDir, url)), 'still used by the first store');
  assert.equal((await asVendor('PUT', `/vendor/products/${made.data.id}`, { image_url: url, name: 'Tart 2' })).status, 200, 'the current photo can be kept');
  await asVendor('DELETE', `/vendor/products/${made.data.id}`);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(!fs.existsSync(path.join(dataDir, url)));
});

test('a new store is hidden and unpaid until an admin approves it', async () => {
  const vendor = await h.createVendor(); const customer = await h.createCustomer();
  await h.pool.query('UPDATE vendors SET approved_at = NULL');
  const product = await h.createProduct(vendor.id); await h.createBox(vendor.id);
  await h.pool.query('INSERT INTO staff (name, email, password, role, created_at) SELECT ?, ?, password, ?, UTC_TIMESTAMP() FROM users', ['Ann', 'ann@test.local', 'admin']);
  await h.pool.query('INSERT INTO staff (name, email, password, role, created_at) SELECT ?, ?, password, ?, UTC_TIMESTAMP() FROM users', ['Sue', 'sue@test.local', 'support']);
  const asCustomer = await h.login(customer.email);
  let listed = (await asCustomer('GET', '/api/listings')).data;
  assert.deepEqual([listed.stores.length, listed.boxes.length, listed.products.length], [0, 0, 0]);
  assert.equal((await asCustomer('POST', '/api/cart/add', { type: 'product', id: product })).status, 409);

  const staff = async email => (await post('/admin/login', { email, password: 'Test-pass-1' })).headers.get('set-cookie').split(';')[0];
  const approve = cookie => post(`/admin/api/contacts/vendor/${vendor.id}/approve`, {}, { cookie });
  assert.equal((await approve(await staff('sue@test.local'))).status, 403);
  const admin = await staff('ann@test.local');
  const contact = async () => (await (await fetch(`${h.baseUrl()}/admin/api/contacts/vendor/${vendor.id}`, { headers: { cookie: admin } })).json()).contact;
  assert.equal((await contact()).approved, false);

  // Money already owed waits too.
  const [checkout] = await h.pool.query("INSERT INTO checkouts (user_id, status, subtotal, total, provider, late_policy_accepted_at, created_at) VALUES (?, 'paid', 5, 6, 'test', UTC_TIMESTAMP(), UTC_TIMESTAMP())", [customer.id]);
  const [order] = await h.pool.query("INSERT INTO orders (vendor_id, user_id, order_type, price, status, checkout_id, pickup_end_time) VALUES (?, ?, 'product', 5, 'completed', ?, UTC_TIMESTAMP() - INTERVAL 5 DAY)", [vendor.id, customer.id, checkout.insertId]);
  await h.pool.query("INSERT INTO transactions (kind, checkout_id, order_id, vendor_id, amount, provider, created_at) VALUES ('charge', ?, ?, ?, 5, 'test', UTC_TIMESTAMP())", [checkout.insertId, order.insertId, vendor.id]);
  await createSettlements(new Date(Date.now() - 48 * h.HOUR).toISOString().slice(0, 10));
  assert.equal((await h.one('SELECT status FROM settlements')).status, 'held');

  assert.equal((await approve(admin)).status, 200);
  assert.equal((await approve(admin)).status, 409);
  assert.equal((await contact()).approved, true);
  listed = (await asCustomer('GET', '/api/listings')).data;
  assert.deepEqual([listed.stores.length, listed.boxes.length, listed.products.length], [1, 1, 1]);
});

test('friends who sign up from an invite are recorded and get no credit', async () => {
  await saveSetting('referrals', { enabled: true, percent: 10, orders: 3, maxRewards: 2, creditDays: 30 });
  const host = await h.createCustomer();
  await h.pool.query("UPDATE users SET referral_code = 'abcdef0123' WHERE id = ?", [host.id]);
  const friends = [];
  for (let i = 0; i < 5; i++) friends.push(await h.createCustomer());
  await h.pool.query("UPDATE users SET referred_by_code = 'abcdef0123' WHERE id <> ?", [host.id]);
  await Promise.all(friends.map(f => referrals.recordSignup(f.id)));
  assert.equal((await h.one('SELECT COUNT(*) AS n FROM credits')).n, 0);
  assert.equal((await h.one('SELECT COUNT(*) AS n FROM referrals WHERE referrer_id = ?', [host.id])).n, 5);
});

test('sign-ins are kept in the database without the usable cookie value', async () => {
  const customer = await h.createCustomer();
  const cookie = await cookieFor(customer.email);
  const row = await h.one('SELECT * FROM sessions');
  assert.ok(!decodeURIComponent(cookie).includes(row.id));
  const cart = () => fetch(`${h.baseUrl()}/api/cart`, { headers: { cookie } });
  assert.equal((await cart()).status, 200);
  // The last request renews the sign-in just after it answers.
  await new Promise(resolve => setTimeout(resolve, 100));
  await h.pool.query('UPDATE sessions SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE');
  assert.equal((await cart()).status, 401);
});

test('behind a proxy, cookies are secure and visitors are told apart', () => {
  const run = env => JSON.parse(execFileSync(process.execPath, ['-e', `
    process.on('uncaughtException', e => { console.log(JSON.stringify({ error: e.message })); process.exit(); });
    const { app } = require('./app');
    app.get('/probe', (req, res) => { req.session.x = 1; res.json({ ip: req.ip }); });
    const server = app.listen(0, '127.0.0.1', async () => {
      const r = await fetch('http://127.0.0.1:' + server.address().port + '/probe', { headers: { 'x-forwarded-for': '203.0.113.7', 'x-forwarded-proto': 'https' } });
      console.log(JSON.stringify({ ...(await r.json()), cookie: r.headers.get('set-cookie') })); process.exit();
    });`], { cwd: path.join(__dirname, '..'), env: { ...process.env, SESSION_SECRET: '', TRUST_PROXY: '', ...env }, encoding: 'utf8' }).trim().split('\n').pop());
  const secret = 's'.repeat(32);
  const live = run({ NODE_ENV: 'production', SESSION_SECRET: secret });
  assert.equal(live.ip, '203.0.113.7');
  assert.match(live.cookie, /Secure/);
  assert.match(run({ NODE_ENV: 'development', TRUST_PROXY: '1' }).cookie, /Secure/);
  const local = run({ NODE_ENV: 'development' });
  assert.equal(local.ip, '127.0.0.1');
  assert.doesNotMatch(local.cookie, /Secure/);
  assert.match(run({ NODE_ENV: 'production' }).error, /SESSION_SECRET is required/);
});
