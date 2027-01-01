// Product photos: every upload is opened, shrunk and saved again, and a product can have several, as files or links.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const sharp = require('sharp');
const { zipSync, strToU8 } = require('fflate');
const h = require('./helpers');
const { removeAbandonedUploads } = require('../src/productPhotos');
const { readXlsx } = require('../src/spreadsheet');

const folder = path.join(__dirname, '..', 'uploads', 'products');
let restaurant, asVendor, cookie, start;

before(async () => { await h.startApp(); });
after(() => h.stopApp());
beforeEach(async () => {
  await h.resetData();
  await h.pool.query('DELETE FROM photo_uploads');
  restaurant = await h.createVendor();
  asVendor = await h.login(restaurant.email);
  cookie = await cookieFor(restaurant.email);
  start = new Set(fs.readdirSync(folder));
});
// Only files these tests made.
after(() => { for (const name of fs.readdirSync(folder)) if (start && !start.has(name)) fs.rmSync(path.join(folder, name)); });

const cookieFor = async email => (await fetch(`${h.baseUrl()}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email, password: 'Test-pass-1' }) })).headers.get('set-cookie').split(';')[0];
const made = () => fs.readdirSync(folder).filter(name => !start.has(name));
const fileOf = url => path.join(folder, path.basename(url));
const settle = () => new Promise(resolve => setTimeout(resolve, 100));

async function send(bytes, name = 'a.jpg', as = cookie) {
  const body = new FormData();
  body.set('image_file', new Blob([bytes], { type: 'image/jpeg' }), name);
  const reply = await fetch(`${h.baseUrl()}/vendor/photos`, { method: 'POST', headers: as ? { cookie: as } : {}, body });
  return { status: reply.status, data: await reply.json() };
}
const noise = (width, height) => sharp(Buffer.from(Array.from({ length: 300 * 200 * 3 }, (_, i) => (i * 7919) % 251)), { raw: { width: 300, height: 200, channels: 3 } }).resize(width, height);

test('a phone photo is shrunk, turned upright, and loses its location and anything hidden in it', async () => {
  const photo = await noise(4000, 3000).jpeg({ quality: 95 }).withExif({ IFD0: { Copyright: 'SECRET-PLACE' } }).withMetadata({ orientation: 6 }).toBuffer();
  const hidden = Buffer.concat([photo, Buffer.from('<?php system($_GET[1]); ?><script>alert(1)</script>MZ-virus')]);
  const { status, data } = await send(hidden);
  assert.equal(status, 201);
  const saved = fs.readFileSync(fileOf(data.url));
  const size = await sharp(saved).metadata();
  assert.deepEqual([size.format, size.width, size.height, size.exif], ['webp', 900, 1200, undefined]);
  assert.ok(saved.length < hidden.length / 4, `${hidden.length} to ${saved.length} bytes`);
  assert.doesNotMatch(saved.toString('latin1'), /php|script|virus|SECRET/);
  const served = await fetch(h.baseUrl() + data.url);
  assert.match(served.headers.get('cache-control'), /immutable/);
});

test('files that are not real pictures are refused and never kept', async () => {
  const jpeg = await noise(300, 200).jpeg().toBuffer();
  const refused = [
    Buffer.from('MZ\x90\x00 a program'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'), Buffer.from('%PDF-1.7 something'),
    Buffer.concat([jpeg.subarray(0, 4), Buffer.from('<script>alert(1)</script>'.repeat(20))]),
    Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(200)])
  ];
  for (const bytes of refused) assert.equal((await send(bytes)).status, 400);
  assert.match((await send(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0mif1heic', 'latin1'))).data.error, /HEIC/);
  // 12,000 by 12,000 pixels of nothing is a tiny file, but would fill the server's memory.
  const bomb = await sharp({ create: { width: 12000, height: 12000, channels: 3, background: '#fff' }, limitInputPixels: false }).png().toBuffer();
  assert.ok(bomb.length < 1000000);
  assert.match((await send(bomb)).data.error, /too many pixels/);
  assert.deepEqual(made(), []);
  assert.equal((await send(jpeg, 'a.jpg', null)).status, 403);
});

test('a product keeps several photos, files and links, and customers see them in order', async () => {
  const jpeg = await noise(300, 200).jpeg().toBuffer();
  const one = (await send(jpeg)).data.url; const two = (await send(jpeg)).data.url;
  const link = 'https://pictures.test/a,b.jpg';
  const product = (await asVendor('POST', '/vendor/products', { name: 'Tart', price: 5, quantity: 2, category: 'deals', photos: [one, link] })).data.data;
  assert.deepEqual([product.image_url, product.more_photos], [one, JSON.stringify([link])]);

  assert.equal((await asVendor('PUT', `/vendor/products/${product.id}`, { photos: [two, one] })).status, 200);
  const mine = (await asVendor('GET', '/vendor/products')).data.data[0];
  assert.deepEqual([mine.image_url, mine.photos], [two, [two, one]]);
  const asCustomer = await h.login((await h.createCustomer()).email);
  assert.deepEqual((await asCustomer('GET', '/api/listings')).data.products[0].photos, [two, one]);

  await asVendor('PUT', `/vendor/products/${product.id}`, { price: 6 });
  await asVendor('PUT', `/vendor/products/${product.id}`, { photos: [one] });
  await settle();
  assert.deepEqual([fs.existsSync(fileOf(one)), fs.existsSync(fileOf(two))], [true, false], 'a photo taken off is deleted');
  await asVendor('DELETE', `/vendor/products/${product.id}`);
  await settle();
  assert.deepEqual(made(), []);
});

test('photo lists are checked: links, number, and other stores\' uploads', async () => {
  const jpeg = await noise(300, 200).jpeg().toBuffer();
  const other = await h.createVendor('Other');
  const theirs = (await send(jpeg, 'a.jpg', await cookieFor(other.email))).data.url;
  const id = await h.createProduct(restaurant.id);
  const save = async photos => (await asVendor('PUT', `/vendor/products/${id}`, { photos })).status;
  for (const bad of [[theirs], ['javascript:alert(1)'], ['https://x.test/"onerror=1'], ['/uploads/products/../../app.js'], 'nonsense', [{}], Array.from({ length: 9 }, (_, i) => `https://x.test/${i}.jpg`)]) {
    assert.equal(await save(bad), 400, JSON.stringify(bad));
  }
  assert.equal(await save([]), 200);
});

test('uploads left unused for a day are deleted, and used ones stay', async () => {
  const jpeg = await noise(300, 200).jpeg().toBuffer();
  const used = (await send(jpeg)).data.url; const second = (await send(jpeg)).data.url; const unused = (await send(jpeg)).data.url;
  await asVendor('PUT', `/vendor/products/${await h.createProduct(restaurant.id)}`, { photos: ['https://x.test/1.jpg', used] });
  await asVendor('PUT', `/vendor/products/${await h.createProduct(restaurant.id)}`, { photos: [second] });
  await removeAbandonedUploads();
  assert.equal(made().length, 3);
  await removeAbandonedUploads(new Date(Date.now() + 25 * h.HOUR));
  await settle();
  assert.deepEqual([used, second, unused].map(url => fs.existsSync(fileOf(url))), [true, true, false]);
});

// The parts of an Excel file this app reads.
function workbook(rows) {
  const letter = i => String.fromCharCode(65 + i);
  const cell = (value, ref) => (value === null ? '' : typeof value === 'string' ? `<c r="${ref}" t="inlineStr"><is><t>${value.replace(/&/g, '&amp;')}</t></is></c>` : typeof value === 'number' ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" s="${value.s}"><v>${value.v}</v></c>`);
  return Buffer.from(zipSync({
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Hidden" state="hidden" r:id="rId9"/><sheet name="Menu" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/styles.xml': strToU8('<styleSheet><numFmts><numFmt numFmtId="164" formatCode="m/d/yyyy h:mm"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="9"/></cellXfs></styleSheet>'),
    'xl/vbaProject.bin': strToU8('a macro, never opened'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${rows.map((row, i) => `<row r="${i + 1}">${row.map((v, j) => cell(v, `${letter(j)}${i + 1}`)).join('')}</row>`).join('')}</sheetData></worksheet>`)
  }));
}
async function importCall(step, fields) {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) { if (Buffer.isBuffer(value)) body.set(name, new Blob([value]), 'menu.xlsx'); else body.set(name, value); }
  return (await fetch(`${h.baseUrl()}/vendor/products/import/${step}`, { method: 'POST', headers: { cookie }, body })).json();
}

test('an Excel file works like a CSV file, with photo links in one cell or several columns', async () => {
  // 47514.708333 is January 31, 2030 at 5:00 PM.
  const file = workbook([['Product name', 'Quantity', 'Price', 'Discount %', 'Pickup ends', 'Photo links', 'Photo link 2'],
    ['Mac & cheese', 5, 12.3, { s: 2, v: 0.3 }, { s: 1, v: 47514.708333333336 }, 'https://x.test/1.jpg https://x.test/2.jpg', 'https://x.test/3.jpg'],
    ['Soup', 1, 4, null, null, 'ftp://x.test/1.jpg', null]]);
  const { rows } = await importCall('check', { file, time_zone: 'America/Chicago' });
  assert.deepEqual(rows.map(r => Object.keys(r.errors)), [[], ['photos']]);
  assert.deepEqual([rows[0].values.discount, rows[0].values.pickup_end_time], ['30', '1/31/2030 5:00 PM']);
  assert.equal((await importCall('publish', { rows: JSON.stringify([rows[0]]), time_zone: 'America/Chicago' })).added, 1);
  const saved = (await asVendor('GET', '/vendor/products')).data.data[0];
  assert.deepEqual([saved.name, saved.photos], ['Mac & cheese', [1, 2, 3].map(n => `https://x.test/${n}.jpg`)]);

  // Changing only the photos, as the review screen does with uploaded files.
  const url = (await send(await noise(300, 200).jpeg().toBuffer())).data.url;
  const row = { line: 2, values: { id: String(saved.id), photos: `${url} https://x.test/1.jpg` } };
  const [checked] = (await importCall('check', { rows: JSON.stringify([row]) })).rows;
  assert.deepEqual(checked.changes.map(c => [c.field, c.from, c.to]), [['photos', '3 photos', '2 photos']]);
  assert.equal((await importCall('publish', { rows: JSON.stringify([row]) })).updated, 1);
  assert.deepEqual((await asVendor('GET', '/vendor/products')).data.data[0].photos, [url, 'https://x.test/1.jpg']);
});

test('an Excel file that unpacks into something huge is refused before it is opened', () => {
  const bomb = Buffer.from(zipSync({ 'xl/worksheets/sheet1.xml': new Uint8Array(30000000) }, { level: 9 }));
  assert.ok(bomb.length < 100000);
  assert.throws(() => readXlsx(bomb), /holds too much/);
});

test('photos find their product by file name', () => {
  const context = vm.createContext({ GR: { esc: String } });
  vm.runInContext(`${fs.readFileSync(path.join(__dirname, '../../web/public/photos.js'), 'utf8')};this.match = Photos.match;`, context);
  const items = [{ name: 'Chicken burrito' }, { name: 'Burrito' }, { name: 'Crème brûlée' }, { name: 'Milk', brand: 'Hill Farm', size: '1 gal' }, { name: 'Milk', brand: 'Acme', size: '1 gal' }, { name: '7 Up' }, { name: 'Mac & Cheese' }];
  const find = name => { const item = context.match(name, items); return item && [item.brand, item.name].filter(Boolean).join(' '); };
  assert.deepEqual(['Chicken Burrito.jpg', 'chicken_burrito-2.PNG', 'burrito (1).jpeg', 'creme-brulee.webp', 'hill farm milk.jpg', 'IMG chicken burrito final.jpg', '7up.jpg', '7-up.jpg', 'mac and cheese.jpg'].map(find),
    ['Chicken burrito', 'Chicken burrito', 'Burrito', 'Crème brûlée', 'Hill Farm Milk', 'Chicken burrito', null, '7 Up', 'Mac & Cheese']);
  assert.deepEqual(['IMG_1234.jpg', 'milk.jpg', 'dsc.jpg'].map(find), [null, null, null], 'never a guess between two products');
});
