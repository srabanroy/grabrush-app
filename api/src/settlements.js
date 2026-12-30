// Daily payouts to vendors: work out what each is owed, pay it, retry, and keep a log.
const { pool } = require('../database');
const logger = require('./logger');
const { getProvider } = require('./payments');
const { notify } = require('./notifications');
const { sendInvoice } = require('./email');
const { commissionRule, orderCommission } = require('./commission');
const { AdminError, audit } = require('./staff');
const { today, addDays, zonedTime, dateOnly, DEFAULT_TIME_ZONE } = require('./dates');

const MINUTE = 60000;
const MAX_ATTEMPTS = 5;
const cents = value => Math.round(Number(value) * 100);
const money = value => (value / 100).toFixed(2);

const logEvent = (db, id, event, message, staff) => db.execute(
  'INSERT INTO settlement_events (settlement_id, event, message, staff_name, created_at) VALUES (?, ?, ?, ?, ?)',
  [id, event, message ? String(message).slice(0, 500) : null, staff ? staff.name : null, new Date()]);

// Why a vendor can't be paid now, or null.
const blockedReason = vendor => (vendor.suspended_at ? 'The vendor is suspended' : !vendor.approved_at ? 'The vendor is not approved yet' : null);

// The commission due now on each checkout, as [{ firstItem, commission }] in cents. Items picked up on different days
// can be settled apart, so this charges only what earlier payouts didn't, and a late refund gives some back.
async function commissionDue(db, vendorId, rows, rule) {
  const checkouts = new Map();
  for (const r of rows) {
    const due = checkouts.get(r.checkout_id) || { firstItem: r.id, net: 0 };
    due.net += cents(r.amount);
    checkouts.set(r.checkout_id, due);
  }
  const ids = [...checkouts.keys()];
  const [earlier] = await db.execute(
    `SELECT t.checkout_id, SUM(t.amount) AS net, SUM(i.commission) AS commission FROM settlement_items i JOIN transactions t ON t.id = i.transaction_id
     WHERE t.vendor_id = ? AND t.checkout_id IN (${ids.map(() => '?').join(',')}) GROUP BY t.checkout_id`, [vendorId, ...ids]);
  const before = new Map(earlier.map(e => [e.checkout_id, { net: cents(e.net), commission: cents(e.commission) }]));
  return [...checkouts].map(([id, { firstItem, net }]) => {
    const past = before.get(id) || { net: 0, commission: 0 };
    const change = orderCommission(past.net + net, rule) - orderCommission(past.net, rule);
    // Never give back more than was taken.
    return { firstItem, commission: Math.max(change, -past.commission) };
  });
}

// An order is settled once its pickup day is over and no refund is on its way.
async function createSettlements(periodDate) {
  const cutoff = zonedTime(addDays(periodDate, 1), '00:00', DEFAULT_TIME_ZONE);
  if (cutoff > new Date()) throw new AdminError(400, 'That day isn\'t over yet');
  const unsettled = `FROM transactions t JOIN orders o ON o.id = t.order_id
    LEFT JOIN settlement_items i ON i.transaction_id = t.id
    WHERE i.transaction_id IS NULL AND t.vendor_id IS NOT NULL AND t.kind IN ('charge','refund')
      AND o.pickup_end_time < ? AND o.refund_status NOT IN ('pending','failed')`;
  const [vendors] = await pool.execute(`SELECT DISTINCT t.vendor_id ${unsettled}`, [cutoff]);
  const created = [];
  for (const { vendor_id: vendorId } of vendors) {
    const db = await pool.getConnection();
    try {
      await db.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await db.beginTransaction();
      const [[vendor]] = await db.execute('SELECT * FROM vendors WHERE id = ? FOR UPDATE', [vendorId]);
      const [[existing]] = await db.execute('SELECT id FROM settlements WHERE vendor_id = ? AND period_date = ?', [vendorId, periodDate]);
      const [rows] = vendor && !existing ? await db.execute(`SELECT t.id, t.checkout_id, t.kind, t.amount ${unsettled} AND t.vendor_id = ?`, [cutoff, vendorId]) : [[]];
      const total = kind => rows.filter(r => r.kind === kind).reduce((sum, r) => sum + cents(r.amount), 0);
      const sales = total('charge');
      const refunds = -total('refund');
      const net = sales - refunds;
      // A negative total waits and is taken off the next day's sales.
      if (rows.length && net >= 0) {
        const rule = await commissionRule(vendor);
        const due = await commissionDue(db, vendorId, rows, rule);
        // After late refunds, the day's commission can't be more than what is left.
        let over = due.reduce((sum, d) => sum + d.commission, 0) - net;
        for (const d of due) {
          const cut = Math.max(0, Math.min(over, d.commission));
          d.commission -= cut;
          over -= cut;
        }
        const commission = due.reduce((sum, d) => sum + d.commission, 0);
        const charged = new Map(due.map(d => [d.firstItem, d.commission]));
        const payout = net - commission;
        const heldBecause = payout > 0 && blockedReason(vendor);
        const status = payout === 0 ? 'paid' : heldBecause ? 'held' : 'pending';
        const now = new Date();
        const [result] = await db.execute(
          `INSERT INTO settlements (vendor_id, period_date, sales, refunds, commission_percent, commission_minimum, commission, payout, status, next_attempt_at, created_at, paid_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [vendorId, periodDate, money(sales), money(refunds), rule.percent, rule.minimum, money(commission), money(payout), status, now, now, payout === 0 ? now : null]);
        await db.query('INSERT INTO settlement_items (transaction_id, settlement_id, commission) VALUES ?', [rows.map(r => [r.id, result.insertId, money(charged.get(r.id) || 0)])]);
        await logEvent(db, result.insertId, 'created', payout === 0 ? 'Nothing to pay out' : `$${money(payout)} to pay`);
        if (heldBecause) await logEvent(db, result.insertId, 'held', heldBecause);
        created.push(result.insertId);
      }
      await db.commit();
    } catch (error) {
      await db.rollback();
      logger.error(`Settlement for vendor ${vendorId} failed`, error);
    } finally {
      db.release();
    }
  }
  return created;
}

async function payOne(id, staff = null) {
  const now = new Date();
  // One worker claims it. A claim left over from a crash can be taken again after 15 minutes.
  const [claimed] = await pool.execute(
    `UPDATE settlements SET status = 'processing', attempts = attempts + 1, next_attempt_at = ? WHERE id = ?
       AND (status IN ('pending') OR (status = 'processing' AND next_attempt_at <= ?))`, [new Date(now.getTime() + 15 * MINUTE), id, now]);
  if (!claimed.affectedRows) return;
  const [[row]] = await pool.execute(
    `SELECT s.*, v.payout_account, v.email, v.business_name, v.suspended_at, v.approved_at FROM settlements s JOIN vendors v ON v.id = s.vendor_id WHERE s.id = ?`, [id]);
  const provider = getProvider();
  try {
    const blocked = blockedReason(row);
    if (blocked || (provider.needsPayoutAccount && !row.payout_account)) {
      const reason = blocked || 'The vendor has no payout account yet';
      await pool.execute("UPDATE settlements SET status = 'held', attempts = attempts - 1, last_error = ? WHERE id = ?", [reason, id]);
      await logEvent(pool, id, 'held', reason, staff);
      return;
    }
    const { ref } = await provider.payout({ account: row.payout_account, amountCents: cents(row.payout), settlementId: id });
    await pool.execute("UPDATE settlements SET status = 'paid', payout_ref = ?, paid_at = ?, last_error = NULL WHERE id = ?", [ref, new Date(), id]);
    await logEvent(pool, id, 'paid', `Reference ${ref}`, staff);
  } catch (error) {
    const giveUp = row.attempts >= MAX_ATTEMPTS;
    const wait = 15 * MINUTE * 2 ** (row.attempts - 1);
    await pool.execute('UPDATE settlements SET status = ?, next_attempt_at = ?, last_error = ? WHERE id = ?',
      [giveUp ? 'failed' : 'pending', new Date(Date.now() + wait), error.message.slice(0, 500), id]);
    await logEvent(pool, id, 'failed', `Attempt ${row.attempts}: ${error.message}${giveUp ? '. No more automatic tries.' : ''}`, staff);
    return;
  }
  await tellVendor(row);
}

async function tellVendor(row) {
  try {
    const amount = money(cents(row.payout));
    await notify('vendor', row.vendor_id, { title: `Payout of $${amount} sent`, body: `For orders up to ${dateOnly(row.period_date)}.`, link: '/vendor/payouts' });
    await sendInvoice(row.email, await getSettlement(row.id));
  } catch (error) {
    logger.error(`Payout ${row.id} was sent, but telling the vendor failed`, error);
  }
}

// Runs with the minute upkeep. Yesterday is settled from 2 AM, once the late dine-in refunds are in.
let lastSettledDay = null;
async function runSettlements(now = new Date()) {
  const current = today(DEFAULT_TIME_ZONE, now);
  if (lastSettledDay !== current && now >= zonedTime(current, '02:00', DEFAULT_TIME_ZONE)) {
    await createSettlements(addDays(current, -1));
    lastSettledDay = current;
  }
  const [due] = await pool.execute("SELECT id FROM settlements WHERE status IN ('pending','processing') AND next_attempt_at <= ? ORDER BY id LIMIT 50", [now]);
  for (const { id } of due) {
    try { await payOne(id); } catch (error) { logger.error(`Payout ${id} failed`, error); }
  }
}

const toSettlement = row => ({
  id: row.id, vendorId: row.vendor_id, vendorName: row.business_name, address: row.location, periodDate: dateOnly(row.period_date),
  sales: Number(row.sales), refunds: Number(row.refunds), commissionPercent: Number(row.commission_percent), commissionMinimum: Number(row.commission_minimum), commission: Number(row.commission),
  payout: Number(row.payout), status: row.status, attempts: row.attempts, payoutRef: row.payout_ref, error: row.last_error, paidAt: row.paid_at, createdAt: row.created_at
});

async function listSettlements({ status, vendorId } = {}) {
  const where = []; const params = [];
  if (status) { where.push('s.status = ?'); params.push(status); }
  if (vendorId) { where.push('s.vendor_id = ?'); params.push(vendorId); }
  const [rows] = await pool.execute(
    `SELECT s.*, v.business_name, v.location FROM settlements s JOIN vendors v ON v.id = s.vendor_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY s.period_date DESC, s.id DESC LIMIT 200`, params);
  return rows.map(toSettlement);
}

async function getSettlement(id, vendorId) {
  const [[row]] = await pool.execute('SELECT s.*, v.business_name, v.location FROM settlements s JOIN vendors v ON v.id = s.vendor_id WHERE s.id = ?', [id]);
  if (!row || (vendorId && row.vendor_id !== vendorId)) throw new AdminError(404, 'Payout not found');
  const [lines] = await pool.execute(
    'SELECT t.order_id, t.kind, t.description, t.amount, t.created_at FROM settlement_items i JOIN transactions t ON t.id = i.transaction_id WHERE i.settlement_id = ? ORDER BY t.id', [id]);
  const [events] = await pool.execute('SELECT event, message, staff_name, created_at FROM settlement_events WHERE settlement_id = ? ORDER BY id', [id]);
  return {
    ...toSettlement(row),
    lines: lines.map(l => ({ orderId: l.order_id, kind: l.kind, description: l.description, amount: Number(l.amount), at: l.created_at })),
    events: events.map(e => ({ event: e.event, message: e.message, staff: e.staff_name, at: e.created_at }))
  };
}

// What an admin can do by hand.
async function overrideSettlement(staff, id, action, note) {
  const text = String(note || '').trim().slice(0, 400);
  const change = async (from, sql, params = []) => {
    const [result] = await pool.execute(`UPDATE settlements SET ${sql} WHERE id = ? AND status IN (${from.map(() => '?').join(',')})`, [...params, id, ...from]);
    if (!result.affectedRows) throw new AdminError(409, 'This payout can\'t be changed that way now');
  };
  if (action === 'retry') {
    await change(['failed', 'held', 'pending'], "status = 'pending', attempts = 0, next_attempt_at = ?", [new Date()]);
    await logEvent(pool, id, 'retry', text || 'Tried again by hand', staff);
    await payOne(id, staff);
  } else if (action === 'hold') {
    if (!text) throw new AdminError(400, 'Say why you are holding this payout');
    await change(['pending', 'failed'], "status = 'held', last_error = ?", [text]);
    await logEvent(pool, id, 'held', text, staff);
  } else if (action === 'mark_paid') {
    if (!text) throw new AdminError(400, 'Add the payment reference');
    await change(['pending', 'failed', 'held'], "status = 'paid', paid_at = ?, payout_ref = ?, last_error = NULL", [new Date(), text.slice(0, 255)]);
    await logEvent(pool, id, 'marked paid', text, staff);
  } else throw new AdminError(400, 'Unknown action');
  await audit(staff, `settlement.${action}`, 'settlement', id, { note: text });
  return getSettlement(id);
}

module.exports = { createSettlements, runSettlements, payOne, listSettlements, getSettlement, overrideSettlement };
