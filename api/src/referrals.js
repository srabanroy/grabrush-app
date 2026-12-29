// Referral links and limited-time credit codes.
const crypto = require('crypto');
const { pool } = require('../database');
const config = require('./config');
const logger = require('./logger');
const credits = require('./credits');
const { getSetting } = require('./settings');
const { notify } = require('./notifications');
const { AdminError } = require('./staff');

const DAY = 24 * 3600000;
const expiry = days => new Date(Date.now() + days * DAY);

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
  const db = await pool.getConnection();
  try {
    // Count friends saved while waiting for the lock, not only those from before it.
    await db.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await db.beginTransaction();
    const [[user]] = await db.execute('SELECT referred_by_code FROM users WHERE id = ?', [userId]);
    // Locking the referrer keeps two friends from both slipping under the cap.
    const [[referrer]] = user && user.referred_by_code
      ? await db.execute('SELECT id FROM users WHERE referral_code = ? AND id <> ? AND suspended_at IS NULL FOR UPDATE', [user.referred_by_code, userId]) : [[]];
    if (referrer) {
      const [added] = await db.execute('INSERT IGNORE INTO referrals (referrer_id, friend_id, created_at) VALUES (?, ?, ?)', [referrer.id, userId, new Date()]);
      const [[{ friends }]] = await db.execute('SELECT COUNT(*) AS friends FROM referrals WHERE referrer_id = ?', [referrer.id]);
      if (added.affectedRows && friends <= rules.maxRewards) {
        await credits.grant(db, userId, Math.round(rules.friendReward * 100), 'Welcome credit from a friend\'s invite', expiry(rules.creditDays));
      }
    }
    await db.commit();
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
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
      const reward = status === 'rewarded' ? rules.referrerReward : 0;
      const [claimed] = await db.execute("UPDATE referrals SET status = ?, reward = ?, rewarded_at = ? WHERE id = ? AND status = 'joined'", [status, reward, now, referral.id]);
      if (claimed.affectedRows && reward > 0) {
        await credits.grant(db, referral.referrer_id, Math.round(reward * 100), 'A friend you invited picked up their first order', expiry(rules.creditDays));
        rewarded = true;
      }
      await db.commit();
    } catch (error) {
      await db.rollback();
      logger.error(`Rewarding referral ${referral.id} failed`, error);
    } finally {
      db.release();
    }
    if (rewarded) await notify('customer', referral.referrer_id, { title: `You earned $${rules.referrerReward.toFixed(2)} credit`, body: 'A friend you invited picked up their first order.', link: '/rewards' });
  }
}

async function customerRewards(userId) {
  const rules = await getSetting('referrals');
  const [[counts]] = await pool.execute("SELECT COUNT(*) AS joined, COALESCE(SUM(reward), 0) AS earned FROM referrals WHERE referrer_id = ?", [userId]);
  return {
    enabled: rules.enabled, link: rules.enabled ? `${config.baseUrl()}/r/${await referralCode(userId)}` : null, rules,
    joined: counts.joined, earned: Number(counts.earned), balance: await credits.balance(pool, userId) / 100, credits: await credits.listCredits(userId)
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

module.exports = { recordSignup, rewardReferrals, customerRewards, claimPromo };
