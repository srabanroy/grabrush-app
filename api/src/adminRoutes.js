// The back office. Every endpoint names the permission it needs.
const express = require('express');
const { pool } = require('../database');
const logger = require('./logger');
const staffing = require('./staff');
const support = require('./support');
const settlements = require('./settlements');
const credits = require('./credits');
const { adminInsights } = require('./insights');
const { commissionRule } = require('./commission');
const { newToken } = require('./tokens');
const { notify } = require('./notifications');
const { getSetting, saveSetting } = require('./settings');
const { sendStaffInvite, sendAccountInvite } = require('./email');
const { DEFAULT_TIME_ZONE, today, addDays, zonedTime, isCalendarDate, dateOnly } = require('./dates');

const { AdminError, audit, can } = staffing;
const router = express.Router();
const DAY = 24 * 3600000;
const isEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 100;

/* ---------- Signing in ---------- */

function publicApi(handler) {
  return async (req, res) => {
    try {
      res.json({ success: true, ...(await handler(req)) });
    } catch (error) {
      if (error instanceof AdminError) return res.status(error.status).json({ success: false, error: error.message });
      logger.error(`${req.method} ${req.path} failed`, error);
      res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
    }
  };
}

router.post('/login', publicApi(async req => {
  const staff = await staffing.signIn(req.body.email, req.body.password);
  if (!staff) throw new AdminError(401, 'Wrong email or password');
  // A new session id, so one planted before sign-in is worthless.
  await new Promise((resolve, reject) => req.session.regenerate(error => (error ? reject(error) : resolve())));
  req.session.staffId = staff.id;
  await audit(staff, 'staff.login', 'staff', staff.id);
  return {};
}));

router.post('/invite', publicApi(async req => {
  await staffing.acceptInvite(req.body.token, req.body.password);
  return {};
}));

router.post('/logout', (req, res) => req.session.destroy(() => res.json({ success: true })));

function api(permission, handler) {
  return publicApi(async req => {
    const staff = await staffing.currentStaff(req);
    if (!staff) throw new AdminError(401, 'Please sign in again');
    if (permission && !can(staff, permission)) throw new AdminError(403, 'Your role can\'t do this');
    return handler(req, staff);
  });
}

// Spreadsheets run cells that start with these characters as formulas, so those cells become plain text.
function csvCell(value) {
  let text = value === null || value === undefined ? '' : value instanceof Date ? value.toISOString() : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csv(permission, name, build) {
  return async (req, res) => {
    try {
      const staff = await staffing.currentStaff(req);
      if (!staff || !can(staff, permission)) return res.status(403).send('Your role can\'t do this');
      const { headers, rows } = await build(req);
      await audit(staff, 'export', name, null, { rows: rows.length, filters: req.query });
      res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="grabrush-${name}-${today()}.csv"` });
      res.send([headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n'));
    } catch (error) {
      if (error instanceof AdminError) return res.status(error.status).send(error.message);
      logger.error(`Exporting ${name} failed`, error);
      res.status(500).send('The export failed. Please try again.');
    }
  };
}

const text = (value, name, max, { optional = false } = {}) => {
  const result = typeof value === 'string' ? value.trim() : '';
  if (!result && !optional) throw new AdminError(400, `${name} is required`);
  if (result.length > max) throw new AdminError(400, `${name} is too long`);
  return result || null;
};
const number = (value, name, min, max) => {
  const n = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(n) || n < min || n > max) throw new AdminError(400, `${name} must be between ${min} and ${max}`);
  return n;
};
const oneOf = (value, allowed, name) => {
  if (!allowed.includes(value)) throw new AdminError(400, `Choose a valid ${name}`);
  return value;
};
const idFrom = req => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw new AdminError(404, 'Not found');
  return id;
};

/* ---------- Overview ---------- */

router.get('/api/me', api(null, async (req, staff) => ({ staff, permissions: staffing.PERMISSIONS[staff.role], timeZone: DEFAULT_TIME_ZONE })));

router.get('/api/overview', api('dashboard', async (req, staff) => {
  const start = zonedTime(today(), '00:00');
  const one = async (sql, params = []) => (await pool.execute(sql, params))[0][0];
  const result = {
    ordersToday: (await one("SELECT COUNT(*) AS n FROM orders o JOIN checkouts c ON c.id = o.checkout_id WHERE c.paid_at >= ?", [start])).n,
    customers: (await one('SELECT COUNT(*) AS n FROM users WHERE is_verified = TRUE AND suspended_at IS NULL')).n,
    vendors: (await one('SELECT COUNT(*) AS n FROM vendors WHERE is_verified = TRUE AND suspended_at IS NULL')).n,
    storesWaiting: (await one('SELECT COUNT(*) AS n FROM vendors WHERE is_verified = TRUE AND approved_at IS NULL AND suspended_at IS NULL')).n,
    inbox: await support.stats(30)
  };
  if (can(staff, 'ledger')) {
    result.salesToday = Number((await one("SELECT COALESCE(SUM(amount), 0) AS n FROM transactions WHERE kind = 'charge' AND created_at >= ?", [start])).n);
    result.payoutsWaiting = (await one("SELECT COUNT(*) AS n FROM settlements WHERE status IN ('failed','held')")).n;
  }
  return result;
}));

router.get('/api/insights', api('dashboard', async (req, staff) => ({
  insights: await adminInsights([1, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7, { withMoney: can(staff, 'ledger') })
})));

/* ---------- Staff ---------- */

router.get('/api/staff', api('staff', async () => {
  const [rows] = await pool.query('SELECT id, name, email, role, is_active, password IS NULL AS invited, created_at FROM staff ORDER BY name');
  return { staff: rows.map(r => ({ id: r.id, name: r.name, email: r.email, role: r.role, isActive: !!r.is_active, invited: !!r.invited })) };
}));

router.post('/api/staff', api('staff', async (req, staff) => {
  const name = text(req.body.name, 'Name', 100);
  const email = text(req.body.email, 'Email', 100);
  if (!isEmail(email)) throw new AdminError(400, 'Enter a valid email');
  const role = oneOf(req.body.role, ['admin', 'support'], 'role');
  const { id, token } = await staffing.createStaff({ name, email, role });
  await audit(staff, 'staff.create', 'staff', id, { email, role });
  let emailed = true;
  try { await sendStaffInvite(email, name, token); } catch (error) { emailed = false; logger.error('Sending the staff invite failed', error); }
  return { id, emailed };
}));

router.put('/api/staff/:id', api('staff', async (req, staff) => {
  if (typeof req.body.isActive !== 'boolean') throw new AdminError(400, 'Choose active or not');
  await staffing.updateStaff(staff, idFrom(req), { role: oneOf(req.body.role, ['admin', 'support'], 'role'), isActive: req.body.isActive });
  return {};
}));

router.get('/api/audit', api('audit', async req => {
  const like = `%${String(req.query.search || '').slice(0, 100)}%`;
  const [rows] = await pool.execute(
    'SELECT * FROM audit_log WHERE staff_name LIKE ? OR action LIKE ? OR details LIKE ? ORDER BY id DESC LIMIT 300', [like, like, like]);
  return { entries: rows.map(r => ({ id: r.id, staff: r.staff_name, action: r.action, targetType: r.target_type, targetId: r.target_id, details: r.details, at: r.created_at })) };
}));

/* ---------- Accounts and customer records ---------- */

const KINDS = {
  customer: { table: 'users', name: 'name', phone: 'phone', address: "CONCAT_WS(', ', c.street, c.city, c.zip)" },
  vendor: { table: 'vendors', name: 'business_name', phone: 'business_contact', address: 'c.location' }
};
const kindFrom = value => {
  oneOf(value, ['customer', 'vendor'], 'account type');
  return { type: value, ...KINDS[value] };
};

async function listContacts(query, limit = 200) {
  const search = String(query.search || '').trim().slice(0, 100);
  const tag = String(query.tag || '').slice(0, 40);
  const contacts = [];
  for (const type of query.type ? [query.type] : ['customer', 'vendor']) {
    const kind = kindFrom(type);
    const orderColumn = type === 'customer' ? 'user_id' : 'vendor_id';
    const where = ['(c.is_verified = TRUE OR c.suspended_at IS NOT NULL)']; const params = [type];
    if (search) { where.push(`(c.${kind.name} LIKE ? OR c.email LIKE ? OR c.${kind.phone} LIKE ?)`); params.push(...Array(3).fill(`%${search}%`)); }
    if (tag) { where.push('EXISTS (SELECT 1 FROM contact_tags t WHERE t.contact_type = ? AND t.contact_id = c.id AND t.tag = ?)'); params.push(type, tag); }
    const [rows] = await pool.execute(
      `SELECT c.id, c.${kind.name} AS name, c.email, c.${kind.phone} AS phone, ${kind.address} AS address, c.suspended_at, ${type === 'vendor' ? 'c.approved_at IS NULL' : 'FALSE'} AS waiting, c.created_at,
         (SELECT GROUP_CONCAT(t.tag ORDER BY t.tag SEPARATOR '||') FROM contact_tags t WHERE t.contact_type = ? AND t.contact_id = c.id) AS tags,
         (SELECT COUNT(*) FROM orders o WHERE o.${orderColumn} = c.id AND o.status IN ('in_progress','ready','completed','unfulfilled')) AS orders,
         (SELECT COALESCE(SUM(o.price - COALESCE(o.refund_amount, 0) - o.refund_credit), 0) FROM orders o WHERE o.${orderColumn} = c.id AND o.status IN ('in_progress','ready','completed','unfulfilled')) AS total
       FROM ${kind.table} c WHERE ${where.join(' AND ')} ORDER BY c.id DESC LIMIT ${Number(limit)}`, params);
    contacts.push(...rows.map(r => ({
      type, id: r.id, name: r.name, email: r.email, phone: r.phone, address: r.address, suspended: !!r.suspended_at, waiting: !!r.waiting,
      tags: r.tags ? r.tags.split('||') : [], orders: r.orders, total: Number(r.total), createdAt: r.created_at
    })));
  }
  return contacts;
}

router.get('/api/contacts', api('accounts.view', async req => {
  const [tags] = await pool.query('SELECT DISTINCT tag FROM contact_tags ORDER BY tag');
  return { contacts: await listContacts(req.query), tags: tags.map(t => t.tag) };
}));

router.get('/api/contacts.csv', csv('accounts.manage', 'contacts', async req => ({
  headers: ['Type', 'ID', 'Name', 'Email', 'Phone', 'Address', 'Tags', 'Orders', 'Total (USD)', 'Suspended', 'Joined'],
  rows: (await listContacts(req.query, 100000)).map(c => [c.type, c.id, c.name, c.email, c.phone, c.address, c.tags.join('; '), c.orders, c.total, c.suspended ? 'yes' : 'no', c.createdAt])
})));

// Everything that happened with this person, newest first. Orders, emails and messages are picked up on their own.
async function timeline(type, id, email) {
  const column = type === 'customer' ? 'user_id' : 'vendor_id';
  const [orders] = await pool.execute(
    `SELECT id, item_name, quantity, price, status, created_at FROM orders WHERE ${column} = ? AND status <> 'pending_payment' ORDER BY id DESC LIMIT 100`, [id]);
  const [emails] = await pool.execute('SELECT subject, sent, created_at FROM email_log WHERE to_email = ? ORDER BY id DESC LIMIT 100', [email]);
  const [messages] = await pool.execute(
    `SELECT t.id, t.subject, m.author, m.from_staff, m.body, m.created_at FROM support_messages m JOIN support_threads t ON t.id = m.thread_id
     WHERE t.contact_type = ? AND t.contact_id = ? ORDER BY m.id DESC LIMIT 100`, [type, id]);
  const [notes] = await pool.execute('SELECT kind, body, staff_name, created_at FROM contact_notes WHERE contact_type = ? AND contact_id = ? ORDER BY id DESC LIMIT 100', [type, id]);
  return [
    ...orders.map(o => ({ kind: 'order', title: `Order #${o.id}: ${o.quantity} × ${o.item_name}`, body: `$${Number(o.price).toFixed(2)}, ${o.status.replace(/_/g, ' ')}`, at: o.created_at })),
    ...emails.map(e => ({ kind: 'email', title: `${e.sent ? 'Email sent' : 'Email failed'}: ${e.subject}`, body: '', at: e.created_at })),
    ...messages.map(m => ({ kind: 'message', title: `${m.from_staff ? 'Reply from' : 'Message from'} ${m.author}: ${m.subject}`, body: m.body.slice(0, 500), threadId: m.id, at: m.created_at })),
    ...notes.map(n => ({ kind: n.kind, title: `${n.kind[0].toUpperCase()}${n.kind.slice(1)} by ${n.staff_name}`, body: n.body, at: n.created_at }))
  ].sort((a, b) => b.at - a.at).slice(0, 200);
}

router.get('/api/contacts/:type/:id', api('accounts.view', async (req, staff) => {
  const kind = kindFrom(req.params.type); const id = idFrom(req);
  const [[row]] = await pool.execute(`SELECT * FROM ${kind.table} WHERE id = ?`, [id]);
  if (!row) throw new AdminError(404, 'Account not found');
  const [tags] = await pool.execute('SELECT tag FROM contact_tags WHERE contact_type = ? AND contact_id = ? ORDER BY tag', [kind.type, id]);
  const contact = {
    type: kind.type, id, name: row[kind.name], email: row.email, phone: row[kind.phone], suspended: !!row.suspended_at, createdAt: row.created_at, tags: tags.map(t => t.tag),
    ...(kind.type === 'customer'
      ? { street: row.street, city: row.city, zip: row.zip, credit: await credits.balance(pool, id) / 100 }
      : { location: row.location, businessType: row.business_type, approved: !!row.approved_at })
  };
  if (kind.type === 'customer' && can(staff, 'rewards')) {
    const [promos] = await pool.execute('SELECT code, percent, uses, max_uses FROM customer_promos WHERE user_id = ? ORDER BY id DESC', [id]);
    contact.promos = promos.map(p => ({ code: p.code, percent: Number(p.percent), uses: p.uses, maxUses: p.max_uses }));
  }
  if (kind.type === 'vendor' && can(staff, 'settlements')) {
    Object.assign(contact, { commissionPercent: row.commission_percent === null ? null : Number(row.commission_percent), defaultCommission: (await getSetting('commission')).percent, commissionMinimum: (await commissionRule(row)).minimum, payoutAccount: row.payout_account });
  }
  return { contact, timeline: await timeline(kind.type, id, row.email) };
}));

function contactFields(type, body) {
  const email = text(body.email, 'Email', 100);
  if (!isEmail(email)) throw new AdminError(400, 'Enter a valid email');
  if (type === 'customer') {
    return {
      name: text(body.name, 'Name', 100), email, phone: text(body.phone, 'Phone', 20, { optional: true }), street: text(body.street, 'Street', 200, { optional: true }),
      city: text(body.city, 'City', 100, { optional: true }), zip: text(body.zip, 'ZIP code', 20, { optional: true })
    };
  }
  const commission = body.commissionPercent;
  const account = text(body.payoutAccount, 'Payout account', 255, { optional: true });
  if (account && !/^acct_\w+$/.test(account)) throw new AdminError(400, 'A Stripe account ID starts with acct_');
  return {
    business_name: text(body.name, 'Name', 200), email, business_contact: text(body.phone, 'Phone', 20), location: text(body.location, 'Address', 200),
    business_type: oneOf(body.businessType, ['restaurant', 'grocery'], 'business type'),
    commission_percent: commission === null || commission === undefined || commission === '' ? null : number(commission, 'Commission', 0, 100), payout_account: account
  };
}

async function emailInUse(email, type, id = 0) {
  const [users] = await pool.execute('SELECT id FROM users WHERE email = ? AND is_verified = TRUE AND NOT (? = \'customer\' AND id = ?)', [email, type, id]);
  const [vendors] = await pool.execute('SELECT id FROM vendors WHERE email = ? AND is_verified = TRUE AND NOT (? = \'vendor\' AND id = ?)', [email, type, id]);
  if (users.length || vendors.length) throw new AdminError(409, 'That email already has an account');
}

router.post('/api/contacts/:type', api('accounts.manage', async (req, staff) => {
  const kind = kindFrom(req.params.type);
  const fields = contactFields(kind.type, req.body);
  await emailInUse(fields.email, kind.type);
  const { token, hash } = newToken();
  const values = { ...fields, is_verified: 1, verification_token: null, reset_token: hash, reset_expires: new Date(Date.now() + 3 * DAY), ...(kind.type === 'vendor' ? { approved_at: new Date() } : {}) };
  const names = Object.keys(values);
  // Someone who started signing up and never finished already has an unverified row.
  await pool.execute(`INSERT INTO ${kind.table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})
    ON DUPLICATE KEY UPDATE ${names.map(n => `${n} = VALUES(${n})`).join(', ')}`, Object.values(values));
  const [[{ id }]] = await pool.execute(`SELECT id FROM ${kind.table} WHERE email = ?`, [fields.email]);
  await audit(staff, 'account.create', kind.type, id);
  let emailed = true;
  try { await sendAccountInvite(fields.email, token); } catch (error) { emailed = false; logger.error('Sending the account invite failed', error); }
  return { id, emailed };
}));

router.put('/api/contacts/:type/:id', api('accounts.manage', async (req, staff) => {
  const kind = kindFrom(req.params.type); const id = idFrom(req);
  const [[before]] = await pool.execute(`SELECT * FROM ${kind.table} WHERE id = ?`, [id]);
  if (!before) throw new AdminError(404, 'Account not found');
  const fields = contactFields(kind.type, req.body);
  if (fields.email !== before.email) await emailInUse(fields.email, kind.type, id);
  await pool.execute(`UPDATE ${kind.table} SET ${Object.keys(fields).map(n => `${n} = ?`).join(', ')} WHERE id = ?`, [...Object.values(fields), id]);
  // Names what changed. Old personal details aren't copied into a log that can never be cleaned.
  await audit(staff, 'account.update', kind.type, id, { changed: Object.keys(fields).filter(n => String(fields[n] ?? '') !== String(before[n] ?? '')) });
  return {};
}));

router.put('/api/contacts/:type/:id/suspended', api('accounts.manage', async (req, staff) => {
  const kind = kindFrom(req.params.type); const id = idFrom(req);
  if (typeof req.body.suspended !== 'boolean') throw new AdminError(400, 'Choose suspend or restore');
  const [result] = await pool.execute(`UPDATE ${kind.table} SET suspended_at = ? WHERE id = ? AND email NOT LIKE 'deleted-%@deleted.invalid'`, [req.body.suspended ? new Date() : null, id]);
  if (!result.affectedRows) throw new AdminError(404, 'Account not found');
  await audit(staff, req.body.suspended ? 'account.suspend' : 'account.restore', kind.type, id, { reason: text(req.body.reason, 'Reason', 300, { optional: true }) });
  return {};
}));

router.post('/api/contacts/vendor/:id/approve', api('accounts.manage', async (req, staff) => {
  const id = idFrom(req);
  const [result] = await pool.execute('UPDATE vendors SET approved_at = ? WHERE id = ? AND approved_at IS NULL AND is_verified = TRUE', [new Date(), id]);
  if (!result.affectedRows) throw new AdminError(409, 'This store is already approved or hasn\'t finished signing up');
  await audit(staff, 'account.approve', 'vendor', id);
  await notify('vendor', id, { title: 'Your store is approved', body: 'Customers can now see and buy your items.', link: '/vendor/products-page' });
  return {};
}));

router.post('/api/contacts/customer/:id/promos', api('rewards', async (req, staff) => {
  const id = idFrom(req);
  const code = text(req.body.code, 'Code', 30).toUpperCase();
  if (!/^[A-Z0-9-]{4,30}$/.test(code)) throw new AdminError(400, 'Codes use 4 to 30 letters, numbers and dashes');
  const percent = number(req.body.percent, 'Discount', 1, 100);
  const maxUses = Math.round(number(req.body.maxUses, 'Number of uses', 1, 1000));
  const [[customer]] = await pool.execute("SELECT id FROM users WHERE id = ? AND email NOT LIKE 'deleted-%@deleted.invalid'", [id]);
  if (!customer) throw new AdminError(404, 'Account not found');
  try {
    await pool.execute('INSERT INTO customer_promos (user_id, code, percent, max_uses, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', [id, code, percent.toFixed(2), maxUses, staff.name, new Date()]);
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') throw new AdminError(409, 'This customer already has that code');
    throw error;
  }
  await audit(staff, 'promo.grant', 'customer', id, { code, percent, maxUses });
  await notify('customer', id, { title: 'You have a promo code', body: `Use ${code} for ${percent}% off at checkout.`, link: '/cart' });
  return {};
}));

// Orders and money records have to stay, so deleting removes who the person is.
router.delete('/api/contacts/:type/:id', api('accounts.manage', async (req, staff) => {
  const kind = kindFrom(req.params.type); const id = idFrom(req);
  const [[open]] = await pool.execute(
    `SELECT COUNT(*) AS n FROM orders WHERE ${kind.type === 'customer' ? 'user_id' : 'vendor_id'} = ? AND (status = 'pending_payment' OR (status IN ('in_progress','ready') AND pickup_end_time > ?) OR refund_status IN ('pending','failed'))`, [id, new Date()]);
  if (open.n) throw new AdminError(409, 'This account still has open orders or refunds');
  const gone = `deleted-${id}@deleted.invalid`;
  const [[row]] = await pool.execute(`SELECT email FROM ${kind.table} WHERE id = ?`, [id]);
  if (!row || row.email === gone) throw new AdminError(404, 'Account not found');
  await pool.execute(kind.type === 'customer'
    ? `UPDATE users SET name = 'Deleted customer', email = ?, password = NULL, street = NULL, city = NULL, zip = NULL, phone = NULL, avatar_url = NULL, favorites = NULL, cart = NULL,
         reset_token = NULL, verification_token = NULL, deal_alerts = FALSE, suspended_at = ? WHERE id = ?`
    : `UPDATE vendors SET business_name = CONCAT('Closed store ', id), email = ?, password = NULL, business_contact = NULL, location = NULL, lat = NULL, lng = NULL, logo_url = NULL,
         reset_token = NULL, verification_token = NULL, suspended_at = ? WHERE id = ?`, [gone, new Date(), id]);
  await pool.execute('DELETE FROM contact_tags WHERE contact_type = ? AND contact_id = ?', [kind.type, id]);
  await pool.execute('DELETE FROM contact_notes WHERE contact_type = ? AND contact_id = ?', [kind.type, id]);
  await pool.execute('DELETE FROM support_threads WHERE contact_type = ? AND contact_id = ?', [kind.type, id]);
  await pool.execute('DELETE FROM email_log WHERE to_email = ?', [row.email]);
  await audit(staff, 'account.delete', kind.type, id);
  return {};
}));

router.post('/api/contacts/:type/:id/notes', api('crm', async (req, staff) => {
  const kind = kindFrom(req.params.type); const id = idFrom(req);
  await pool.execute('INSERT INTO contact_notes (contact_type, contact_id, kind, body, staff_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [kind.type, id, oneOf(req.body.kind, ['note', 'call', 'meeting'], 'kind'), text(req.body.body, 'Note', 5000), staff.name, new Date()]);
  return {};
}));

router.put('/api/contacts/:type/:id/tags', api('crm', async (req, staff) => {
  const kind = kindFrom(req.params.type); const id = idFrom(req);
  if (!Array.isArray(req.body.tags) || req.body.tags.length > 20) throw new AdminError(400, 'Use up to 20 tags');
  const tags = [...new Set(req.body.tags.map(t => text(t, 'Tag', 40)))];
  if (tags.some(t => t.includes('||'))) throw new AdminError(400, 'Tags can\'t contain ||');
  await pool.execute('DELETE FROM contact_tags WHERE contact_type = ? AND contact_id = ?', [kind.type, id]);
  for (const tag of tags) await pool.execute('INSERT IGNORE INTO contact_tags (contact_type, contact_id, tag) VALUES (?, ?, ?)', [kind.type, id, tag]);
  await audit(staff, 'contact.tags', kind.type, id, { tags });
  return { tags };
}));

/* ---------- Ledger ---------- */

function ledgerFilter(query) {
  const from = query.from || addDays(today(), -30);
  const to = query.to || today();
  if (!isCalendarDate(from) || !isCalendarDate(to) || from > to) throw new AdminError(400, 'Choose a valid date range');
  const where = ['t.created_at >= ? AND t.created_at < ?'];
  const params = [zonedTime(from, '00:00'), zonedTime(addDays(to, 1), '00:00')];
  if (query.kind) { where.push('t.kind = ?'); params.push(oneOf(query.kind, ['charge', 'platform_fee', 'delivery_fee', 'refund', 'credit'], 'type')); }
  if (query.search) {
    const search = String(query.search).trim().replace(/^#/, '').slice(0, 100);
    where.push('(t.order_id = ? OR t.checkout_id = ? OR u.name LIKE ? OR u.email LIKE ? OR v.business_name LIKE ? OR t.description LIKE ? OR t.provider_ref = ?)');
    const id = /^\d{1,9}$/.test(search) ? Number(search) : 0;
    params.push(id, id, ...Array(4).fill(`%${search}%`), search);
  }
  return { from, to, sql: `FROM transactions t LEFT JOIN users u ON u.id = t.user_id LEFT JOIN vendors v ON v.id = t.vendor_id WHERE ${where.join(' AND ')}`, params };
}

const LEDGER_COLUMNS = `t.id, t.created_at, t.kind, t.order_id, t.checkout_id, t.description, t.amount, t.provider, t.provider_ref, t.user_id, u.name AS customer, t.vendor_id, v.business_name AS vendor`;

router.get('/api/ledger', api('ledger', async req => {
  const { from, to, sql, params } = ledgerFilter(req.query);
  const [rows] = await pool.execute(`SELECT ${LEDGER_COLUMNS} ${sql} ORDER BY t.id DESC LIMIT 300`, params);
  const [totals] = await pool.execute(`SELECT t.kind, COUNT(*) AS count, SUM(t.amount) AS amount ${sql} GROUP BY t.kind`, params);
  const [byPeriod] = await pool.execute(`SELECT DATE_FORMAT(t.created_at, '%Y-%m') AS month, SUM(t.amount) AS amount ${sql} GROUP BY month ORDER BY month`, params);
  return {
    from, to, rows: rows.map(r => ({ ...r, amount: Number(r.amount) })),
    totals: totals.map(t => ({ kind: t.kind, count: t.count, amount: Number(t.amount) })),
    net: totals.reduce((sum, t) => sum + Math.round(Number(t.amount) * 100), 0) / 100, months: byPeriod.map(m => ({ month: m.month, amount: Number(m.amount) }))
  };
}));

router.get('/api/ledger.csv', csv('ledger', 'ledger', async req => {
  const { sql, params } = ledgerFilter(req.query);
  const [rows] = await pool.execute(`SELECT ${LEDGER_COLUMNS} ${sql} ORDER BY t.id`, params);
  return {
    headers: ['ID', 'Time (UTC)', 'Type', 'Order', 'Payment', 'Description', 'Amount (USD)', 'Customer ID', 'Customer', 'Vendor ID', 'Vendor', 'Provider', 'Reference'],
    rows: rows.map(r => [r.id, r.created_at, r.kind, r.order_id, r.checkout_id, r.description, Number(r.amount), r.user_id, r.customer, r.vendor_id, r.vendor, r.provider, r.provider_ref])
  };
}));

/* ---------- Payouts ---------- */

router.get('/api/settlements', api('settlements', async req => ({
  settlements: await settlements.listSettlements({ status: req.query.status ? oneOf(req.query.status, ['pending', 'processing', 'paid', 'failed', 'held'], 'status') : undefined }),
  commissionPercent: (await getSetting('commission')).percent, commissionMinimum: (await getSetting('commission')).minimum
})));
router.put('/api/commission', api('settlements', async (req, staff) => {
  const percent = Math.round(number(req.body.percent, 'Commission', 0, 100) * 100) / 100;
  const before = await getSetting('commission');
  const minimum = req.body.minimum === undefined ? before.minimum : Math.round(number(req.body.minimum, 'Minimum per order', 0, 100) * 100) / 100;
  await saveSetting('commission', { percent, minimum });
  await audit(staff, 'commission.change', null, null, { from: before.percent, to: percent, minimumFrom: before.minimum, minimumTo: minimum });
  return { percent, minimum };
}));
router.get('/api/settlements/:id', api('settlements', async req => ({ settlement: await settlements.getSettlement(idFrom(req)) })));
router.post('/api/settlements/run', api('settlements', async (req, staff) => {
  const created = await settlements.createSettlements(addDays(today(), -1));
  await settlements.runSettlements();
  await audit(staff, 'settlement.run', null, null, { created: created.length });
  return { created: created.length };
}));
router.post('/api/settlements/:id/:action', api('settlements', async (req, staff) =>
  ({ settlement: await settlements.overrideSettlement(staff, idFrom(req), req.params.action, req.body.note) })));

/* ---------- Inbox ---------- */

router.get('/api/inbox', api('inbox', async req => {
  const [staff] = await pool.query('SELECT id, name FROM staff WHERE is_active = TRUE ORDER BY name');
  return {
    threads: await support.listThreads({ status: req.query.status ? oneOf(req.query.status, ['open', 'waiting', 'closed'], 'status') : null, tag: req.query.tag || null, search: String(req.query.search || '').slice(0, 100) || null }),
    stats: await support.stats(30), tags: support.TAGS, staff
  };
}));
router.get('/api/inbox/:id', api('inbox', async req => ({ thread: await support.getThread(idFrom(req)) })));
router.post('/api/inbox/:id/reply', api('inbox', async (req, staff) => {
  const { emailed } = await support.reply(staff, idFrom(req), text(req.body.body, 'Reply', 5000));
  return { emailed, thread: await support.getThread(idFrom(req)) };
}));
router.put('/api/inbox/:id', api('inbox', async req => {
  const assignedTo = req.body.assignedTo ? Number(req.body.assignedTo) : null;
  if (assignedTo) {
    const [[person]] = await pool.execute('SELECT id FROM staff WHERE id = ? AND is_active = TRUE', [assignedTo]);
    if (!person) throw new AdminError(400, 'Choose someone on the team');
  }
  return { thread: await support.updateThread(idFrom(req), { status: oneOf(req.body.status, ['open', 'waiting', 'closed'], 'status'), tag: req.body.tag, assignedTo }) };
}));

/* ---------- Referrals and limited offers ---------- */

router.get('/api/rewards', api('rewards', async () => {
  const [[totals]] = await pool.query("SELECT COUNT(*) AS joined, COALESCE(SUM(status = 'rewarded'), 0) AS rewarded, COALESCE(SUM(status = 'capped'), 0) AS capped, COALESCE(SUM(reward), 0) AS paid FROM referrals");
  const [top] = await pool.query("SELECT u.id, u.name, COUNT(*) AS joined, SUM(r.status = 'rewarded') AS rewarded, SUM(r.reward) AS earned FROM referrals r JOIN users u ON u.id = r.referrer_id GROUP BY u.id, u.name ORDER BY rewarded DESC, joined DESC LIMIT 20");
  const [promos] = await pool.query('SELECT * FROM promo_offers ORDER BY id DESC LIMIT 100');
  const now = new Date();
  const [[outstanding]] = await pool.execute('SELECT COALESCE(SUM(remaining), 0) AS n FROM credits WHERE expires_at > ?', [now]);
  return {
    rules: await getSetting('referrals'), totals: { joined: totals.joined, rewarded: Number(totals.rewarded), capped: Number(totals.capped), paid: Number(totals.paid), outstanding: Number(outstanding.n) },
    top: top.map(t => ({ id: t.id, name: t.name, joined: t.joined, rewarded: Number(t.rewarded), earned: Number(t.earned) })),
    promos: promos.map(p => ({
      id: p.id, code: p.code, amount: Number(p.amount), claims: p.claims, maxClaims: p.max_claims, startsAt: p.starts_at, expiresAt: p.expires_at,
      state: p.ended_at ? 'ended' : p.expires_at <= now ? 'expired' : p.claims >= p.max_claims ? 'fully claimed' : p.starts_at > now ? 'scheduled' : 'live'
    }))
  };
}));

router.put('/api/rewards/rules', api('rewards', async (req, staff) => {
  if (typeof req.body.enabled !== 'boolean') throw new AdminError(400, 'Choose on or off');
  const rules = {
    enabled: req.body.enabled, referrerReward: number(req.body.referrerReward, 'Reward', 0, 100), friendReward: number(req.body.friendReward, 'Friend\'s credit', 0, 100),
    maxRewards: Math.round(number(req.body.maxRewards, 'Most rewards per person', 1, 1000)), creditDays: Math.round(number(req.body.creditDays, 'Days until credit expires', 1, 365))
  };
  await saveSetting('referrals', rules);
  await audit(staff, 'referrals.rules', null, null, rules);
  return { rules };
}));

router.post('/api/rewards/promos', api('rewards', async (req, staff) => {
  const code = text(req.body.code, 'Code', 30).toUpperCase();
  if (!/^[A-Z0-9-]{4,30}$/.test(code)) throw new AdminError(400, 'Codes use 4 to 30 letters, numbers and dashes');
  const amount = number(req.body.amount, 'Credit', 0.5, 100);
  const maxClaims = Math.round(number(req.body.maxClaims, 'Number of claims', 1, 100000));
  const startsAt = req.body.startsAt ? new Date(req.body.startsAt) : new Date();
  const expiresAt = new Date(req.body.expiresAt);
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(expiresAt.getTime()) || expiresAt <= startsAt || expiresAt <= new Date()) throw new AdminError(400, 'The offer must end after it starts, in the future');
  try {
    const [result] = await pool.execute('INSERT INTO promo_offers (code, amount, max_claims, starts_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)', [code, amount.toFixed(2), maxClaims, startsAt, expiresAt, new Date()]);
    await audit(staff, 'promo.create', 'promo', result.insertId, { code, amount, maxClaims });
    return { id: result.insertId };
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') throw new AdminError(409, 'That code already exists');
    throw error;
  }
}));

router.delete('/api/rewards/promos/:id', api('rewards', async (req, staff) => {
  const [result] = await pool.execute('UPDATE promo_offers SET ended_at = ? WHERE id = ? AND ended_at IS NULL', [new Date(), idFrom(req)]);
  if (!result.affectedRows) throw new AdminError(404, 'Offer not found');
  await audit(staff, 'promo.end', 'promo', idFrom(req));
  return {};
}));

module.exports = { router, csvCell };
