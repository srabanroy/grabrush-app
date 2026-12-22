// Settings admins can change without a new release.
const { pool } = require('../database');

const DEFAULTS = {
  // Off until an admin turns it on, because rewards cost GrabRush money.
  referrals: { enabled: false, referrerReward: 5, friendReward: 5, maxRewards: 10, creditDays: 60 }
};

async function getSetting(name) {
  const [[row]] = await pool.execute('SELECT value FROM app_settings WHERE name = ?', [name]);
  return { ...DEFAULTS[name], ...(row ? JSON.parse(row.value) : {}) };
}

async function saveSetting(name, value) {
  await pool.execute('INSERT INTO app_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [name, JSON.stringify(value)]);
}

module.exports = { getSetting, saveSetting };
