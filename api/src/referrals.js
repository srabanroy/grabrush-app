// Referral links, the discount a referral earns, and limited-time credit codes.
const crypto = require('crypto');
const { pool } = require('../database');
const config = require('./config');
const logger = require('./logger');
const credits = require('./credits');
const { getSetting } = require('./settings');
const { notify } = require('./notifications');
const { AdminError } = require('./staff');

// created_by on the customer_promos a referral earns.
const REFERRAL = 'Referral';

async function referralCode(userId) {
  const [[user]] = await pool.execute('SELECT referral_code FROM users WHERE id = ?', [userId]);
  if (user.referral_code) return user.referral_code;
  const code = crypto.randomBytes(5).toString('hex');
  await pool.execute('UPDATE users SET referral_code = ? WHERE id = ? AND referral_code IS NULL', [code, userId]);
  return referralCode(userId);
}

// Called once a new customer has finished signing up.
async function recordSignup(userId) {
  const rules = await getSetting('referrals');
  if (!rules.enabled) return;
  const [[user]] = await pool.execute('SELECT referred_by_code FROM users WHERE id = ?', [userId]);
  const [[referrer]] = user && user.referred_by_code
    ? await pool.execute('SELECT id FROM users WHERE referral_code = ? AND id <> ? AND suspended_at IS NULL', [user.referred_by_code, userId]) : [[]];
  // The friend gets nothing. The inviter is rewarded once the friend orders, in rewardReferrals.
  if (referrer) await pool.execute('INSERT IGNORE INTO referrals (referrer_id, friend_id, created_at) VALUES (?, ?, ?)', [referrer.id, userId, new Date()]);
}

// Rewards the referrer once the friend has picked up a first order.
async function rewardReferrals(now = new Date()) {
  const rules = await getSetting('referrals');
  if (!rules.enabled) return;
  const [due] = await pool.execute(
    `SELECT r.id, r.referrer_id FROM referrals r WHERE r.status = 'joined' AND EXISTS (
       SELECT 1 FROM orders o WHERE o.user_id = r.friend_id
         AND (o.status = 'completed' OR (o.status IN ('in_progress','ready') AND o.dine_in = FALSE AND o.pickup_end_time < ?))) LIMIT 100`, [now]);
  for (const referral of due) {
    const db = await pool.getConnection();
    let rewarded = false;
    try {
      await db.beginTransaction();
      // Locking the referrer keeps two rewards from both slipping under the cap.
      await db.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [referral.referrer_id]);
      const [[{ count }]] = await db.execute("SELECT COUNT(*) AS count FROM referrals WHERE referrer_id = ? AND status = 'rewarded'", [referral.referrer_id]);
      const status = count >= rules.maxRewards ? 'capped' : 'rewarded';
      const [claimed] = await db.execute("UPDATE referrals SET status = ?, rewarded_at = ? WHERE id = ? AND status = 'joined'", [status, now, referral.id]);
      if (claimed.affectedRows && status === 'rewarded') {
        // The checkout applies this promo by itself (see findPromo in orders.js).
        await db.execute('INSERT INTO customer_promos (user_id, code, percent, max_uses, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          [referral.referrer_id, `FRIEND${referral.id}`, Number(rules.percent).toFixed(2), rules.orders, REFERRAL, now]);
        rewarded = true;
      }
      await db.commit();
    } catch (error) {
      await db.rollback();
      logger.error(`Rewarding referral ${referral.id} failed`, error);
    } finally {
      db.release();
    }
    if (rewarded) await notify('customer', referral.referrer_id, { title: `You earned ${rules.percent}% off your next ${rules.orders} orders`, body: 'A friend you invited picked up their first order.', link: '/rewards' });
  }
}

async function customerRewards(userId) {
  const rules = await getSetting('referrals');
  const [[counts]] = await pool.execute('SELECT COUNT(*) AS joined FROM referrals WHERE referrer_id = ?', [userId]);
  const [[left]] = await pool.execute('SELECT COALESCE(SUM(max_uses - uses), 0) AS n FROM customer_promos WHERE user_id = ? AND created_by = ?', [userId, REFERRAL]);
  return {
    enabled: rules.enabled, link: rules.enabled ? `${config.baseUrl()}/r/${await referralCode(userId)}` : null, rules,
    joined: counts.joined, discountedOrdersLeft: Number(left.n), balance: await credits.balance(pool, userId) / 100, credits: await credits.listCredits(userId)
  };
}

async function claimPromo(userId, text) {
  const code = String(text || '').trim().toUpperCase();
  const now = new Date();
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    const [[promo]] = await db.execute('SELECT * FROM promo_offers WHERE code = ? FOR UPDATE', [code]);
    if (!promo || promo.starts_at > now) throw new AdminError(404, 'That code isn\'t valid');
    if (promo.ended_at || promo.expires_at <= now) throw new AdminError(410, 'That code has expired');
    if (promo.claims >= promo.max_claims) throw new AdminError(410, 'That code has been fully claimed');
    const [claim] = await db.execute('INSERT IGNORE INTO promo_claims (promo_id, user_id, created_at) VALUES (?, ?, ?)', [promo.id, userId, now]);
    if (!claim.affectedRows) throw new AdminError(409, 'You have already used this code');
    await db.execute('UPDATE promo_offers SET claims = claims + 1 WHERE id = ?', [promo.id]);
    // The credit ends with the offer.
    await credits.grant(db, userId, Math.round(Number(promo.amount) * 100), `Code ${promo.code}`, promo.expires_at);
    await db.commit();
    return { amount: Number(promo.amount), expiresAt: promo.expires_at };
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
}

module.exports = { REFERRAL, recordSignup, rewardReferrals, customerRewards, claimPromo };
