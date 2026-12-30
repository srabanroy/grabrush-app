// Settings admins can change without a new release.
const { pool } = require('../database');
const config = require('./config');

const DEFAULTS = {
  // GrabRush's share of a vendor's sales, unless that vendor has a rate of its own.
  commission: { percent: config.commissionPercent, minimum: config.commissionMinimum },
  // A friend's first order earns the inviter `percent` off their next `orders` orders. creditDays is how long returned credit lasts.
  referrals: { enabled: true, percent: 10, orders: 3, maxRewards: 10, creditDays: 60 }
};

async function getSetting(name) {
  const [[row]] = await pool.execute('SELECT value FROM app_settings WHERE name = ?', [name]);
  return { ...DEFAULTS[name], ...(row ? JSON.parse(row.value) : {}) };
}

async function saveSetting(name, value) {
  await pool.execute('INSERT INTO app_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [name, JSON.stringify(value)]);
}

module.exports = { getSetting, saveSetting };
