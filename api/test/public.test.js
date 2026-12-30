const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const helpers = require('./helpers');

let base;
before(async () => { base = await helpers.startApp(); });
after(helpers.stopApp);
beforeEach(helpers.resetData);

const get = path => fetch(base + path, { redirect: 'manual' });

test('visitors get the home page, a sign-in page and the restaurants page', async () => {
  assert.match(await (await get('/')).text(), /Great food, before it's gone/);
  assert.match(await (await get('/login')).text(), /action="\/login"/);
  assert.match(await (await get('/for-restaurants')).text(), /Sign up your store/);
});

test('pages that need an account send visitors to sign in, and old message links still work', async () => {
  for (const path of ['/welcome', '/cart', '/account', '/support']) assert.equal((await get(path)).headers.get('location'), '/login');
  assert.equal((await get('/?error=Try%20again')).headers.get('location'), '/login?error=Try+again');
});

test('live deals are public, without addresses, map points or ids', async () => {
  const vendor = await helpers.createVendor();
  await helpers.createBox(vendor.id, { title: 'Bakery box', price: 10, original: 25 });
  const { deals } = await (await get('/api/public/deals')).json();
  assert.equal(deals.length, 1);
  assert.equal(deals[0].name, 'Bakery box');
  assert.equal(deals[0].savePercent, 60);
  for (const field of ['id', 'vendorId', 'address', 'lat', 'lng', 'quantity']) assert.equal(field in deals[0], false);
});

test('the API says who is signed in', async () => {
  const signedOut = await (await get('/api/session')).json();
  assert.deepEqual(signedOut, { success: true, signedIn: false, userType: null, userName: null, staff: false });
  const vendor = await helpers.createVendor('Corner Bakery');
  const { data } = await (await helpers.login(vendor.email))('GET', '/api/session');
  assert.deepEqual(data, { success: true, signedIn: true, userType: 'vendor', userName: 'Corner Bakery', staff: false, businessType: 'restaurant' });
});

test('the web app answers clearly when the API is down', async () => {
  const web = require('../../web/server').createWeb('http://127.0.0.1:1').listen(0, '127.0.0.1');
  await new Promise(resolve => web.once('listening', resolve));
  try {
    const reply = await fetch(`http://127.0.0.1:${web.address().port}/api/listings`);
    assert.equal(reply.status, 502);
    assert.equal((await reply.json()).success, false);
  } finally { web.close(); web.closeAllConnections(); }
});
