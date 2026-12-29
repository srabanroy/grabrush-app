// Store credit from referrals and limited offers. GrabRush pays for it: vendors still get the full price.
const { pool } = require('../database');
const { getSetting } = require('./settings');

const cents = value => Math.round(Number(value) * 100);
const money = value => (value / 100).toFixed(2);

async function balance(db, userId, now = new Date()) {
  const [[row]] = await db.execute('SELECT COALESCE(SUM(remaining), 0) AS total FROM credits WHERE user_id = ? AND expires_at > ?', [userId, now]);
  return cents(row.total);
}

async function grant(db, userId, amountCents, reason, expiresAt) {
  if (amountCents <= 0) return;
  await db.execute('INSERT INTO credits (user_id, amount, remaining, reason, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [userId, money(amountCents), money(amountCents), reason, expiresAt, new Date()]);
}

// Card payments need at least 50 cents, so credit covers the items and never the whole total.
function usable(balanceCents, subtotal, total) {
  return Math.max(0, Math.min(balanceCents, subtotal, total - 50));
}

async function spend(db, userId, amountCents) {
  let left = amountCents;
  const [rows] = await db.execute('SELECT id, remaining FROM credits WHERE user_id = ? AND remaining > 0 AND expires_at > ? ORDER BY expires_at, id FOR UPDATE', [userId, new Date()]);
  for (const row of rows) {
    if (left <= 0) break;
    const take = Math.min(left, cents(row.remaining));
    await db.execute('UPDATE credits SET remaining = remaining - ? WHERE id = ?', [money(take), row.id]);
    left -= take;
  }
  if (left > 0) throw new Error('Not enough credit');
}

async function giveBack(db, userId, amountCents, reason) {
  if (amountCents <= 0 || !userId) return;
  const { creditDays } = await getSetting('referrals');
  await grant(db, userId, amountCents, reason, new Date(Date.now() + creditDays * 24 * 3600000));
}

// Splits credit over the lines in proportion, to the cent.
function shares(lineTotals, creditCents) {
  const sum = lineTotals.reduce((a, b) => a + b, 0);
  const result = lineTotals.map(total => (sum ? Math.floor(creditCents * total / sum) : 0));
  let left = creditCents - result.reduce((a, b) => a + b, 0);
  for (let i = 0; left > 0; i = (i + 1) % result.length) {
    if (result[i] < lineTotals[i]) { result[i] += 1; left -= 1; }
  }
  return result;
}

async function listCredits(userId) {
  const [rows] = await pool.execute('SELECT amount, remaining, reason, expires_at FROM credits WHERE user_id = ? ORDER BY id DESC LIMIT 50', [userId]);
  return rows.map(r => ({ amount: Number(r.amount), remaining: Number(r.remaining), reason: r.reason, expiresAt: r.expires_at }));
}

module.exports = { balance, grant, usable, spend, giveBack, shares, listCredits };
