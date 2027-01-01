// Spreadsheet upload: many products from one Excel or CSV file. Every row is checked with the same rules as the product form,
// shown to the vendor for fixes, and saved only when they publish.
const express = require('express');
const multer = require('multer');
const { executeQuery, pool } = require('../database');
const config = require('./config');
const logger = require('./logger');
const { isGrocery } = require('./listings');
const { dateOnly, isCalendarDate, today, addDays, zonedTime, validTimeZone, DEFAULT_TIME_ZONE } = require('./dates');
const {
  createRules, toDate, pickupWindowError, dineInError, kindError, groceryError, storeType, storeTimeZone
} = require('./productRules');
const { photosOf, photoColumns, ownPhotos, photosError, removeUnusedPhotos } = require('./productPhotos');
const { readXlsx, SpreadsheetError } = require('./spreadsheet');

const MAX_ROWS = 500;
const MAX_MEGABYTES = 2;
const AISLES = ['Produce', 'Dairy & eggs', 'Bakery', 'Meat & seafood', 'Pantry', 'Frozen', 'Drinks', 'Snacks', 'Other'];
const CATEGORIES = { 'premium-dine-in': 'Premium Dine-in', deals: 'Everyday deals' };

/* Cells. `parse` turns what a person typed into what is saved, or throws. `show` turns it back. Blank is null. */

const text = max => ({
  parse: raw => { if (raw.length > max) throw new Error(`Use at most ${max} characters`); return raw; },
  show: value => value
});

// "$1,200.50" and "30%" are fine.
const number = ({ max, whole, decimals = 0, message }) => ({
  parse: raw => {
    const clean = raw.replace(/^\$\s*/, '').replace(/\s*%$/, '').replace(/,(?=\d{3}(\D|$))/g, '');
    if (!/^\d+(\.\d+)?$/.test(clean) || (whole && !Number.isInteger(Number(clean))) || Number(clean) > max) throw new Error(message);
    return Number(Number(clean).toFixed(whole ? 0 : 2));
  },
  show: value => (decimals ? Number(value).toFixed(decimals) : String(Number(value)))
});

const yesNo = {
  options: ['Yes', 'No'],
  parse: raw => {
    if (/^(yes|y|true|1)$/i.test(raw)) return true;
    if (/^(no|n|false|0)$/i.test(raw)) return false;
    throw new Error('Write Yes or No');
  },
  show: value => (value ? 'Yes' : 'No')
};

const choice = labels => ({
  options: Object.values(labels),
  parse: raw => {
    const plain = value => value.toLowerCase().replace(/[^a-z]/g, '');
    const found = Object.entries(labels).find(([value, label]) => [value, label].some(v => plain(v) === plain(raw)));
    if (!found) throw new Error(`Choose one of: ${Object.values(labels).join(', ')}`);
    return found[0];
  },
  show: value => labels[value] || value
});

const two = n => String(n).padStart(2, '0');

function parseDate(raw) {
  const us = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})$/.exec(raw);
  const date = us ? `${us[3].length === 2 ? `20${us[3]}` : us[3]}-${two(us[1])}-${two(us[2])}` : raw;
  if (!isCalendarDate(date)) throw new Error('Write the date as month/day/year, such as 1/31/2027');
  return date;
}
const showDate = value => { const [y, m, d] = dateOnly(value).split('-').map(Number); return `${m}/${d}/${y}`; };

function parseClock(raw) {
  const parts = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(?:([ap])\.?m\.?)?$/i.exec(raw);
  let hour = parts ? Number(parts[1]) : NaN;
  const minute = parts ? Number(parts[2] || 0) : NaN;
  const half = parts && parts[3] && parts[3].toLowerCase();
  const valid = parts && minute < 60 && (half ? hour >= 1 && hour <= 12 : parts[2] && hour < 24);
  if (!valid) throw new Error('Write the time like 5:00 PM');
  if (half) hour = (hour % 12) + (half === 'p' ? 12 : 0);
  return `${two(hour)}:${two(minute)}`;
}
const showClock = value => { const [h, m] = String(value).split(':').map(Number); return `${h % 12 || 12}:${two(m)} ${h >= 12 ? 'PM' : 'AM'}`; };

const date = { parse: parseDate, show: showDate };
const clock = { parse: parseClock, show: showClock };
// Pickup times are on the store's clock, and saved in UTC.
const moment = {
  parse: (raw, zone) => {
    const parts = /^(\S+)[ T]+(.+)$/.exec(raw);
    if (!parts) throw new Error('Write the date and time, such as 1/31/2027 5:00 PM');
    return zonedTime(parseDate(parts[1]), parseClock(parts[2]), zone).toISOString();
  },
  show: (value, zone) => {
    const at = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: validTimeZone(zone) || DEFAULT_TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'
    }).formatToParts(new Date(value)).map(p => [p.type, p.value]));
    return `${at.month}/${at.day}/${at.year} ${showClock(`${at.hour}:${at.minute}`)}`;
  }
};

// Several links in one cell, apart by a space, a new line, or a comma before the next link.
const links = {
  parse: raw => [...new Set(raw.split(/[\s;|]+|,(?=\s*(?:https?:|\/uploads))/i).map(link => link.replace(/,$/, '')).filter(Boolean))],
  show: value => value.join(' '),
  brief: value => `${value.length} photo${value.length === 1 ? '' : 's'}`
};

/* Columns, in the order of the template. `also` lists other headings vendors' own files use. */
const COLUMNS = [
  { field: 'id', label: 'Product ID', also: ['id'], ...text(20), hint: 'Leave blank for a new product. Filled in when you download your products, so we know which one to update.' },
  { field: 'name', label: 'Product name', required: true, also: ['name', 'item name', 'item', 'product', 'title'], ...text(200), example: { restaurant: 'EXAMPLE: Chicken burrito', grocery: 'EXAMPLE: Whole milk' }, hint: 'What customers see.' },
  { field: 'brand', label: 'Brand', required: true, store: 'grocery', also: ['brand name'], ...text(100), example: 'Hill Farm' },
  { field: 'size', label: 'Size or weight', store: 'grocery', also: ['size', 'weight', 'item size'], ...text(60), example: '1 gal' },
  { field: 'description', label: 'Description', also: ['details'], ...text(2000), example: 'Made fresh this morning' },
  { field: 'category', label: 'Category', store: 'restaurant', ...choice(CATEGORIES), example: 'Everyday deals' },
  { field: 'grocery_type', label: 'Aisle', store: 'grocery', also: ['category', 'department', 'l1 category'], ...choice(Object.fromEntries(AISLES.map(a => [a, a]))), example: 'Dairy & eggs' },
  { field: 'product_type', label: 'Product type', store: 'grocery', also: ['type'], ...text(60), example: 'Whole milk', hint: 'What the item is, whatever the brand. One offer can then discount every brand of it.' },
  { field: 'quantity', label: 'Quantity', required: true, also: ['qty', 'stock', 'count'], ...number({ max: 1000000, whole: true, message: 'Quantity must be a whole number, 0 or more' }), example: '10' },
  { field: 'price', label: 'Price', required: true, also: ['price usd', 'item price', 'original price'], ...number({ max: 100000, decimals: 2, message: 'Price must be a number, such as 9.99' }), example: '12.50', hint: 'In US dollars, before any discount.' },
  { field: 'discount', label: 'Discount %', also: ['discount', 'discount percent', 'off'], empty: 0, ...number({ max: 100, message: 'Discount must be a percentage, such as 30' }), example: '30', hint: 'Write 30 for 30% off.' },
  { field: 'expiry_date', label: 'Expiry date', required: true, store: 'grocery', also: ['expiry', 'expiration date', 'expiration', 'expires', 'best by'], ...date },
  { field: 'pickup_start_time', label: 'Pickup starts', store: 'restaurant', also: ['pickup start'], ...moment, hint: 'Date and time on your store\'s clock, such as 1/31/2027 5:00 PM.' },
  { field: 'pickup_end_time', label: 'Pickup ends', store: 'restaurant', also: ['pickup end'], ...moment },
  { field: 'dine_in_enabled', label: 'Dine-in only', store: 'restaurant', also: ['dine in'], empty: false, ...yesNo, example: 'No', hint: 'Yes means customers eat at your place.' },
  { field: 'dine_in_start', label: 'Dine-in from', store: 'restaurant', ...clock, hint: 'Needed when Dine-in only is Yes, such as 11:00 AM.' },
  { field: 'dine_in_end', label: 'Dine-in until', store: 'restaurant', ...clock },
  { field: 'service_charge_percent', label: 'Service charge %', store: 'restaurant', also: ['service charge'], ...number({ max: 100, message: 'Service charge must be a percentage, such as 18' }), hint: 'For dine-in. Blank means the lowest we allow.' },
  { field: 'is_premium', label: 'Premium', empty: false, ...yesNo, example: 'No' },
  { field: 'enable_today', label: 'Dish of the day', store: 'restaurant', empty: false, ...yesNo, example: 'No' },
  { field: 'photos', label: 'Photo links', repeats: true, also: ['photo', 'photos', 'photo link', 'photo url', 'image', 'images', 'image link', 'image url', 'picture', 'item image url link'], empty: [], ...links, hint: 'Web addresses starting with https://, the main photo first. Put a space between several, or use more columns named Photo link 2, Photo link 3. To upload photo files instead, leave this blank and add them on the next step.' }
];

const columnsFor = type => COLUMNS.filter(c => !c.store || c.store === (type === 'grocery' ? 'grocery' : 'restaurant'));
const show = (column, value, zone) => {
  const filled = value === null || value === undefined || value === '' ? column.empty : value;
  return filled === undefined ? '' : column.show(filled, zone);
};

/* CSV */

// Rows of cells, each with its line in the file. Quoted cells may hold commas, quotes and line breaks.
function parseCsv(content) {
  const source = content.replace(/^\uFEFF/, '');
  const heading = source.split(/\r?\n/, 1)[0];
  const separator = [',', ';', '\t'].sort((a, b) => heading.split(b).length - heading.split(a).length)[0];
  const rows = [];
  let cells = []; let cell = ''; let quoted = false; let line = 1; let started = 1;
  const endRow = () => {
    cells.push(cell);
    if (cells.some(c => c.trim())) rows.push({ line: started, cells });
    cells = []; cell = '';
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\n') line++;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (source[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (c === separator) { cells.push(cell); cell = ''; }
    else if (c === '\n') { endRow(); started = line; }
    else if (c !== '\r' || source[i + 1] !== '\n') cell += c;
  }
  if (quoted) throw new ImportError(`The quotation mark opened on line ${started} is never closed. Check that row and upload again.`);
  endRow();
  return rows;
}

// A cell starting with one of these would run as a formula in Excel. The apostrophe stops it, and is taken off on upload.
const toCsv = rows => `\uFEFF${rows.map(row => row.map(value => {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n;\t]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}).join(',')).join('\r\n')}\r\n`;
const cleanCell = value => String(value ?? '').trim().replace(/^'(?=[=+\-@])/, '');

class ImportError extends Error {}

// Excel on Windows often saves CSV files in its own encoding instead of UTF-8.
function decode(bytes) {
  if (bytes.subarray(0, 4).toString('hex') === 'd0cf11e0') {
    throw new ImportError('This is an old or password-protected Excel file. Save it as .xlsx without a password, and upload that file.');
  }
  let content;
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { content = new TextDecoder('windows-1252').decode(bytes); }
  if (content.includes('\0')) throw new ImportError('We can\'t read this file. Save your spreadsheet as .xlsx or CSV and upload it again.');
  return content;
}

// The file as { line, values: { field: text } }, plus the headings we don't know.
function readFile(bytes, type) {
  // Excel files are zip files, which start with PK.
  const [heading, ...lines] = bytes.subarray(0, 2).toString('latin1') === 'PK' ? readXlsx(bytes) : parseCsv(decode(bytes));
  if (!heading) throw new ImportError('This file is empty.');
  const plain = value => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const columns = columnsFor(type);
  const taken = new Set();
  const find = test => name => { const c = columns.find(column => (column.repeats || !taken.has(column.field)) && test(column, column.repeats ? plain(name).replace(/ ?\d+$/, '') : plain(name))); if (c) taken.add(c.field); return c; };
  // Our own headings win over similar ones.
  const exact = heading.cells.map(find((c, name) => plain(c.label) === name));
  const fields = heading.cells.map((name, i) => exact[i] || find((c, n) => (c.also || []).includes(n))(name));
  if (!fields.some(c => c && ['name', 'id'].includes(c.field))) throw new ImportError('We can\'t find a "Product name" column. The first row must hold the column names, as in our template.');
  const rows = lines
    .map(({ line, cells }) => {
      const values = {};
      fields.forEach((c, i) => { if (c) values[c.field] = c.repeats && values[c.field] ? `${values[c.field]} ${cleanCell(cells[i])}`.trim() : cleanCell(cells[i]); });
      return { line, values };
    })
    .filter(({ values }) => !/^example:/i.test(values.name || ''))
    .filter(({ values }) => Object.values(values).some(Boolean));
  if (!rows.length) throw new ImportError('There are no products in this file yet. Add one per row, below the column names.');
  if (rows.length > MAX_ROWS) throw new ImportError(`This file has ${rows.length} products. Upload at most ${MAX_ROWS} at a time.`);
  return { rows, ignored: heading.cells.filter((name, i) => name.trim() && !fields[i]).map(name => name.trim().slice(0, 60)) };
}

/* Checking */

async function formErrors(product) {
  const req = { body: { ...product } };
  const found = {};
  for (const rule of createRules) {
    for (const error of (await rule.run(req, { dryRun: true })).array()) found[error.path] ||= error.msg;
  }
  return found;
}

const sameItem = product => ['name', 'brand', 'size'].map(f => String(product[f] || '').trim().toLowerCase()).join('|');

// Says for each row whether it adds, updates or changes nothing, and what is wrong with it. Saves nothing.
async function checkRows(rows, { vendorId, type, zone }) {
  const columns = columnsFor(type);
  const owned = await executeQuery('SELECT * FROM products WHERE vendor_id = ?', [vendorId]);
  if (!owned.success) throw new Error(owned.error);
  const own = await ownPhotos(vendorId);
  const byId = new Map(owned.data.map(p => [String(p.id), { ...p, photos: photosOf(p) }]));
  const listed = new Set(owned.data.map(sameItem));
  const inFile = new Set(); const usedIds = new Set();

  const checked = [];
  for (const { line, values } of rows) {
    const errors = {}; const warnings = [];
    const existing = values.id ? byId.get(values.id) : null;
    if (values.id && !existing) errors.id = 'None of your products has this ID. Clear it to add a new product.';
    else if (values.id && usedIds.has(values.id)) errors.id = 'Another row already changes this product.';
    usedIds.add(values.id);

    const product = {}; const shown = {}; const changes = [];
    for (const column of columns.filter(c => c.field !== 'id')) {
      const { field, label } = column;
      const now = existing ? show(column, existing[field], zone) : null;
      let raw = values[field];
      // A column missing from the file leaves the product as it is.
      if (raw === undefined) { if (existing) { product[field] = existing[field]; continue; } raw = ''; }
      shown[field] = raw;
      if (existing && raw === now) { product[field] = existing[field]; continue; }
      try { product[field] = raw ? column.parse(raw, zone) : column.empty ?? null; } catch (error) { errors[field] = error.message; continue; }
      if (!raw && column.required) errors[field] = `${label} is required`;
      const next = show(column, product[field], zone);
      if (!errors[field]) shown[field] = next;
      if (existing && next === now) product[field] = existing[field];
      else if (existing) changes.push({ field, label, from: column.brief ? column.brief(existing[field]) : now, to: column.brief ? column.brief(product[field]) : next });
    }

    if (existing) product.category = product.category === undefined ? existing.category : product.category;
    else if (type === 'grocery') product.category = 'grocery';
    if (product.dine_in_enabled) product.service_charge_percent = product.service_charge_percent ?? config.minServicePercent;
    // Customers already pay at least the lowest charge, so an item saved with less can still be updated.
    if (existing && !changes.some(c => c.field === 'service_charge_percent')) product.service_charge_percent = Math.max(Number(product.service_charge_percent) || 0, product.dine_in_enabled ? config.minServicePercent : 0);

    const touched = field => !existing || changes.some(c => c.field === field);
    const flag = (field, message) => { if (message && !errors[field]) errors[field] = message; };
    const found = await formErrors({ ...product, expiry_date: dateOnly(product.expiry_date),
      dine_in_start: product.dine_in_start && String(product.dine_in_start).slice(0, 5), dine_in_end: product.dine_in_end && String(product.dine_in_end).slice(0, 5),
      pickup_start_time: product.pickup_start_time && new Date(product.pickup_start_time).toISOString(), pickup_end_time: product.pickup_end_time && new Date(product.pickup_end_time).toISOString() });
    for (const [field, message] of Object.entries(found)) if (touched(field)) flag(field, message);
    if (touched('category')) flag('category', kindError(product, type));
    if (touched('photos')) flag('photos', photosError(product.photos, own));
    if (touched('pickup_start_time') || touched('pickup_end_time')) {
      flag('pickup_end_time', pickupWindowError(product.pickup_start_time, product.pickup_end_time));
      if (product.pickup_end_time && new Date(product.pickup_end_time) <= new Date()) warnings.push('Pickup has already ended, so customers won\'t see this item.');
    }
    if (!errors.dine_in_start && !errors.dine_in_end && !errors.service_charge_percent) {
      const problem = dineInError(product);
      flag(problem && /service charge/.test(problem) ? 'service_charge_percent' : product.dine_in_start ? 'dine_in_end' : 'dine_in_start', problem);
    }
    if (!errors.brand && !errors.expiry_date && (touched('brand') || touched('expiry_date'))) flag(product.brand ? 'expiry_date' : 'brand', groceryError(product, zone));

    const key = sameItem(product);
    const repeated = !existing && !!product.name && (listed.has(key) || inFile.has(key));
    if (repeated) warnings.unshift(listed.has(key) ? 'You already list this item. Tick it only to add a second one.' : 'This item is in the file twice. Tick it only to add both.');
    if (!existing) inFile.add(key);

    const action = existing ? (changes.length || Object.keys(errors).length ? 'update' : 'same') : 'add';
    checked.push({ line, values: { ...(values.id !== undefined && { id: values.id }), ...shown }, errors, warnings, action, changes, skip: repeated, product, existing });
  }
  return checked;
}

const forBrowser = ({ product, existing, ...row }) => ({ ...row, name: product.name || existing?.name || '' });

/* Saving. All of it or none of it. */

const SAVED = COLUMNS.map(c => c.field).filter(f => !['id', 'photos'].includes(f)).concat('image_url', 'more_photos');
const stored = (product, field) => (['pickup_start_time', 'pickup_end_time'].includes(field) ? toDate(product[field]) : product[field] ?? null);

async function saveRows(checked, vendorId) {
  const connection = await pool.getConnection();
  const dropped = [];
  try {
    await connection.beginTransaction();
    for (const { action, product, existing, changes } of checked) {
      Object.assign(product, photoColumns(product.photos));
      if (action === 'add') {
        if (!product.dine_in_enabled) Object.assign(product, { dine_in_start: null, dine_in_end: null, service_charge_percent: 0 });
        const values = SAVED.map(f => (['discount', 'service_charge_percent', 'is_premium', 'enable_today', 'dine_in_enabled'].includes(f) ? Number(product[f] || 0) : stored(product, f)));
        await connection.execute(`INSERT INTO products (vendor_id, ${SAVED.join(', ')}) VALUES (?, ${SAVED.map(() => '?').join(', ')})`, [vendorId, ...values]);
      } else if (action === 'update') {
        const fields = changes.flatMap(c => (c.field === 'photos' ? ['image_url', 'more_photos'] : [c.field]));
        // Turning dine-in on may also have filled in the lowest service charge.
        if (fields.includes('dine_in_enabled') && !fields.includes('service_charge_percent')) fields.push('service_charge_percent');
        await connection.execute(`UPDATE products SET ${fields.map(f => `${f} = ?`).join(', ')} WHERE id = ? AND vendor_id = ?`,
          [...fields.map(f => (f === 'service_charge_percent' ? Number(product[f] || 0) : stored(product, f))), existing.id, vendorId]);
        dropped.push(...existing.photos.filter(url => !product.photos.includes(url)));
      }
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }
  await removeUnusedPhotos(dropped);
}

/* Routes, under /vendor/products/import. The caller has checked that this is a vendor. */

const router = express.Router();
const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_MEGABYTES * 1024 * 1024, fieldSize: 4 * 1024 * 1024, files: 1 } }).single('file');

const upload = (req, res, next) => receive(req, res, error => {
  if (!error) return next();
  res.status(400).json({ success: false, error: error.code === 'LIMIT_FILE_SIZE' ? `The file must be ${MAX_MEGABYTES} MB or smaller` : 'We could not read this upload. Please try again.' });
});

const route = handler => async (req, res) => {
  try {
    const vendorId = req.session.userId;
    const store = { vendorId, type: await storeType(vendorId), zone: validTimeZone(req.query.time_zone) || await storeTimeZone(vendorId, req.body?.time_zone) };
    await handler(req, res, store);
  } catch (error) {
    if (error instanceof ImportError || error instanceof SpreadsheetError) return res.status(400).json({ success: false, error: error.message });
    logger.error('Product import error', error);
    res.status(500).json({ success: false, error: 'Something went wrong, and nothing was saved. Please try again.' });
  }
};

// Rows as the review screen sends them back, after the vendor's fixes.
function sentRows(body, type) {
  let rows;
  try { rows = JSON.parse(body?.rows); } catch { /* answered below */ }
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_ROWS) throw new ImportError('Choose an Excel or CSV file to upload.');
  const known = columnsFor(type).map(c => c.field);
  return rows.map(row => ({
    line: Number(row?.line) || 0,
    values: Object.fromEntries(known.filter(f => typeof row?.values?.[f] === 'string').map(f => [f, cleanCell(row.values[f])]))
  }));
}

router.get('/columns', route(async (req, res, { type }) => {
  res.json({ success: true, maxRows: MAX_ROWS, columns: columnsFor(type).map(({ field, label, required, options, hint }) => ({ field, label, required: !!required, options, hint })) });
}));

// The blank template, or with ?products=1 everything the store lists now, ready to edit and upload again.
router.get('/template', route(async (req, res, { vendorId, type, zone }) => {
  const columns = columnsFor(type);
  const rows = [columns.map(c => c.label)];
  if (req.query.products) {
    const owned = await executeQuery('SELECT * FROM products WHERE vendor_id = ? ORDER BY name, id', [vendorId]);
    if (!owned.success) throw new Error(owned.error);
    for (const product of owned.data.filter(p => isGrocery(p) === (type === 'grocery'))) rows.push(columns.map(c => show(c, c.field === 'photos' ? photosOf(product) : product[c.field], zone)));
  } else {
    const examples = { expiry_date: showDate(addDays(today(zone), 14)) };
    rows.push(columns.map(c => examples[c.field] || c.example?.[type === 'grocery' ? 'grocery' : 'restaurant'] || (typeof c.example === 'string' ? c.example : '')));
  }
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="grabrush-${req.query.products ? 'my-products' : 'template'}.csv"`, 'Cache-Control': 'no-store' });
  res.send(toCsv(rows));
}));

// A new file, or the rows again after a fix.
router.post('/check', upload, route(async (req, res, store) => {
  const { rows, ignored } = req.file ? readFile(req.file.buffer, store.type) : { rows: sentRows(req.body, store.type), ignored: [] };
  res.json({ success: true, ignored, rows: (await checkRows(rows, store)).map(forBrowser) });
}));

// Saves the rows sent. If any of them still has a mistake, nothing is saved and the rows come back marked.
router.post('/publish', upload, route(async (req, res, store) => {
  const checked = await checkRows(sentRows(req.body, store.type), store);
  if (checked.some(row => Object.keys(row.errors).length)) {
    return res.status(400).json({ success: false, error: 'Some rows still need a fix, so nothing was published.', rows: checked.map(forBrowser) });
  }
  await saveRows(checked, store.vendorId);
  const count = action => checked.filter(row => row.action === action).length;
  res.json({ success: true, added: count('add'), updated: count('update') });
}));

module.exports = { router, parseCsv };
