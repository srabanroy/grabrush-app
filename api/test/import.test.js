// Many products from one spreadsheet: reading the file, checking every row, and saving all or nothing.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { parseCsv } = require('../src/productImport');
const { today, addDays } = require('../src/dates');

const ZONE = 'America/Chicago';
let restaurant, grocer, cookies;
const inDays = n => { const [y, m, d] = addDays(today(ZONE), n).split('-').map(Number); return `${m}/${d}/${y}`; };

before(async () => { await h.startApp(); });
after(() => h.stopApp());
beforeEach(async () => {
  await h.resetData();
  restaurant = await h.createVendor();
  grocer = await h.createVendor('Green Basket', 'grocery');
  cookies = {};
});

async function call(vendor, path, fields) {
  cookies[vendor.email] ||= (await fetch(`${h.baseUrl()}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: vendor.email, password: 'Test-pass-1' }) })).headers.get('set-cookie').split(';')[0];
  const body = fields && new FormData();
  for (const [name, value] of Object.entries(fields || {})) name === 'file' ? body.set(name, new Blob([value]), 'items.csv') : body.set(name, value);
  if (body) body.set('time_zone', ZONE);
  const reply = await fetch(`${h.baseUrl()}/vendor/products/import/${path}`, { method: body ? 'POST' : 'GET', headers: { cookie: cookies[vendor.email] }, body });
  const content = await reply.text();
  return { status: reply.status, text: content, data: reply.headers.get('content-type').includes('json') ? JSON.parse(content) : null };
}
const check = (vendor, file) => call(vendor, 'check', { file });
const send = (vendor, path, rows) => call(vendor, path, { rows: JSON.stringify(rows) });
const count = async () => (await h.one('SELECT COUNT(*) AS n FROM products')).n;

test('CSV files are read with quotes, line breaks and the separators Excel uses', () => {
  const cells = content => parseCsv(content).map(r => r.cells);
  assert.deepEqual(cells('\uFEFFa,b\r\n"x, ""y""","two\nlines"\r\n,\r\nlast,1'), [['a', 'b'], ['x, "y"', 'two\nlines'], ['last', '1']]);
  assert.deepEqual(cells('a;b\n1,5;2'), [['a', 'b'], ['1,5', '2']]);
  assert.equal(parseCsv('a\n"1\n2"\n3')[2].line, 4);
  assert.throws(() => parseCsv('a\n"open'), /never closed/);
});

test('a restaurant uploads a file, sees what it will do, and publishes it', async () => {
  const file = `Item Name,Qty,Price,Discount %,Category,Pickup starts,Pickup ends,Dine-in only,Dine-in from,Dine-in until,Notes
"Lasagna, large",5,$12.50,30%,everyday deals,${inDays(2)} 5:00 PM,${inDays(2)} 18:30,,,,x
Ramen,3,"1,018",,Premium Dine-in,,,Yes,11:00 AM,9 PM,`;
  const { data } = await check(restaurant, file);
  assert.deepEqual(data.ignored, ['Notes']);
  assert.deepEqual(data.rows.map(r => [r.action, r.errors, r.skip]), [['add', {}, false], ['add', {}, false]]);
  assert.equal(await count(), 0, 'checking saves nothing');

  const done = await send(restaurant, 'publish', data.rows);
  assert.deepEqual([done.data.added, done.data.updated], [2, 0]);
  const lasagna = await h.one("SELECT * FROM products WHERE name = 'Lasagna, large'");
  assert.deepEqual([lasagna.vendor_id, lasagna.price, lasagna.discount, lasagna.quantity, lasagna.category], [restaurant.id, '12.50', '30.00', 5, 'deals']);
  const clock = value => new Date(value).toLocaleTimeString('en-US', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' }).replace(/\s/, ' ');
  assert.deepEqual([clock(lasagna.pickup_start_time), clock(lasagna.pickup_end_time)], ['5:00 PM', '6:30 PM']);
  const ramen = await h.one("SELECT * FROM products WHERE name = 'Ramen'");
  assert.deepEqual([ramen.price, ramen.dine_in_start, ramen.dine_in_end, ramen.service_charge_percent], ['1018.00', '11:00:00', '21:00:00', '10.00']);

  const again = (await check(restaurant, file)).data.rows;
  assert.ok(again.every(r => r.skip && /already list/.test(r.warnings[0])), 'the same file twice is not ticked');
});

test('every mistake is named in its own column, and publishing one saves nothing', async () => {
  const { data } = await check(restaurant, `Product name,Quantity,Price,Discount %,Category,Pickup starts,Pickup ends,Dine-in only,Photo link
,1,5,,,,,,
Soup,1.5,free,500,Lunch,tomorrow,13/45/2027 5 PM,maybe,ftp://x
Stew,2,0,,,${inDays(2)} 6 PM,${inDays(2)} 5 PM,Yes,
Bread,2,4,,,,,,`);
  const fields = data.rows.map(r => Object.keys(r.errors).sort());
  assert.deepEqual(fields, [['name'],
    ['category', 'dine_in_enabled', 'discount', 'photos', 'pickup_end_time', 'pickup_start_time', 'price', 'quantity'],
    ['dine_in_start', 'pickup_end_time', 'price'], []]);
  const refused = await send(restaurant, 'publish', data.rows);
  assert.equal(refused.status, 400);
  assert.equal(refused.data.rows.length, 4);
  assert.equal(await count(), 0);

  const fixed = data.rows[2];
  Object.assign(fixed.values, { price: '6', dine_in_enabled: 'No', pickup_end_time: `${inDays(2)} 7 PM` });
  assert.deepEqual((await send(restaurant, 'check', [fixed])).data.rows[0].errors, {});
});

test('groceries need a brand and enough days left, and land in the grocery store', async () => {
  const { data } = await check(grocer, `Name,Brand,Size,Aisle,Qty,Price,Best by
Milk,Hill Farm,1 gal,dairy & eggs,4,5,${inDays(10)}
Eggs,,12,Dairy & eggs,4,5,${inDays(10)}
Ham,Acme,1 lb,Deli,4,5,${inDays(0)}`);
  assert.deepEqual(data.rows.map(r => Object.keys(r.errors)), [[], ['brand'], ['grocery_type', 'expiry_date']]);
  assert.equal((await send(grocer, 'publish', [data.rows[0]])).data.added, 1);
  const milk = await h.one('SELECT * FROM products');
  assert.deepEqual([milk.category, milk.grocery_type, milk.expiry_date.toISOString().slice(0, 10)], ['grocery', 'Dairy & eggs', addDays(today(ZONE), 10)]);
});

test('downloaded products come back unchanged, and only edited cells are updated', async () => {
  const id = await h.createProduct(restaurant.id);
  const other = await h.createProduct(restaurant.id);
  await h.pool.query("UPDATE products SET name = '=HYPERLINK(1)', description = 'Line 1\nLine \"2\"', pickup_start_time = '2030-01-05 23:00:00', pickup_end_time = '2030-01-06 01:00:00', image_url = '/uploads/products/a.png', more_photos = '[\"https://x.test/b.jpg\"]', dine_in_start = '11:00', dine_in_end = '21:30', is_premium = 1 WHERE id = ?", [id]);
  const { text } = await call(restaurant, `template?products=1&time_zone=${ZONE}`);
  assert.match(text, /,'=HYPERLINK\(1\),/, 'never a formula');
  const { data } = await check(restaurant, text);
  assert.deepEqual(data.rows.map(r => r.action), ['same', 'same']);

  const row = data.rows.find(r => r.values.id === String(id));
  row.values.quantity = '9';
  const checked = (await send(restaurant, 'check', [row])).data.rows[0];
  assert.deepEqual(checked.changes, [{ field: 'quantity', label: 'Quantity', from: '5', to: '9' }]);
  const saved = await h.one('SELECT * FROM products WHERE id = ?', [id]);
  assert.equal((await send(restaurant, 'publish', [checked])).data.updated, 1);
  const { updated_at: _, ...now } = await h.one('SELECT * FROM products WHERE id = ?', [id]);
  delete saved.updated_at;
  assert.deepEqual(now, { ...saved, quantity: 9 });

  // A file with only some columns leaves the rest alone.
  const partial = (await check(restaurant, `Product ID,Price\n${other},7`)).data.rows[0];
  assert.deepEqual(partial.changes.map(c => c.field), ['price']);
  await send(restaurant, 'publish', [partial]);
  assert.deepEqual(Object.values(await h.one('SELECT name, price, quantity FROM products WHERE id = ?', [other])), ['Pasta', '7.00', 5]);
});

test('a store cannot change another store\'s products', async () => {
  const id = await h.createProduct(restaurant.id);
  const other = await h.createVendor('Other');
  const { data } = await check(other, `Product ID,Product name,Quantity,Price\n${id},Mine now,1,1`);
  assert.ok(data.rows[0].errors.id);
  assert.equal((await send(other, 'publish', data.rows)).status, 400);
  assert.equal((await h.one('SELECT name FROM products WHERE id = ?', [id])).name, 'Pasta');
  const customer = await h.login((await h.createCustomer()).email);
  assert.equal((await customer('POST', '/vendor/products/import/check')).status, 403);
  assert.equal((await customer('GET', '/vendor/products/import/template')).status, 403);
});

test('the template uploads as it is, and files we cannot use say why', async () => {
  for (const vendor of [restaurant, grocer]) {
    const { text } = await call(vendor, 'template');
    assert.match((await check(vendor, text)).data.error, /no products in this file yet/, 'the example row is skipped');
    const own = (await check(vendor, text.replace('EXAMPLE: ', ''))).data.rows[0];
    assert.deepEqual([own.action, own.errors], ['add', {}], 'the example is a valid product');
  }
  const error = async file => (await check(restaurant, file)).data.error;
  assert.match(await error('PK\x03\x04rest'), /read this Excel file/);
  assert.match(await error(''), /empty/);
  assert.match(await error('Colour,Weight\nred,1'), /Product name/);
  assert.match(await error(`Name,Price\n${'Pie,1\n'.repeat(501)}`), /at most 500/);
  assert.match(await error(`Name\n${'x'.repeat(2200000)}`), /2 MB/);
  // Excel's own encoding on Windows.
  assert.equal((await check(restaurant, Buffer.from('Name,Price,Quantity\nCr\xe8me,4,1', 'latin1'))).data.rows[0].values.name, 'Crème');
});
