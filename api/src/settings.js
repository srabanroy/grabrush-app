// The business rules admins can change under Business rules in the back office, without a new release.
// The values in config.js are only where each rule starts.
const { pool } = require('../database');
const config = require('./config');
const { AdminError, audit } = require('./staff');

// Each rule's key is "<saved setting>.<name>". Rules under "rules." are copied onto config by loadRules.
// `shared` rules are also sent to the customer and vendor pages.
const GROUPS = [
  {
    title: 'Commission and fees',
    note: 'The commission applies to every payout created from now on, including for orders already placed. Payouts already created keep their terms. A store with its own rate keeps it.',
    rules: [
      { key: 'commission.percent', label: 'Commission', unit: '%', min: 0, max: 100, hint: 'GrabRush\'s share of what a store sells in one checkout.' },
      { key: 'commission.minimum', label: 'Minimum commission per order', unit: '$', min: 0, max: 100, hint: 'Charged when the percentage comes to less than this.' },
      { key: 'rules.platformFee', label: 'Platform fee', unit: '$', min: 0, max: 20, hint: 'Added once to every checkout. Customers pay it.' }
    ]
  },
  {
    title: 'Referrals',
    note: 'Discounts customers have already earned stay as they are.',
    rules: [
      { key: 'referrals.enabled', label: 'Referrals are on', type: 'check' },
      { key: 'referrals.percent', label: 'Discount for the customer who invites', unit: '%', min: 1, max: 100, hint: 'Earned when the friend picks up a first order.' },
      { key: 'referrals.orders', label: 'Orders the discount covers', unit: 'orders', whole: true, min: 1, max: 20 },
      { key: 'referrals.maxRewards', label: 'Most rewards per customer', unit: 'friends', whole: true, min: 1, max: 1000 },
      { key: 'referrals.creditDays', label: 'Returned credit lasts', unit: 'days', whole: true, min: 1, max: 365, hint: 'Credit a customer gets back from a cancelled or unpaid order.' }
    ]
  },
  {
    title: 'Pickup and cancelling',
    rules: [
      { key: 'rules.cancelHoursBeforePickup', label: 'Free cancellation ends', unit: 'hours before pickup', whole: true, min: 0, max: 72, hint: 'Orders already placed keep the limit they were bought with.' },
      { key: 'rules.defaultPickupHours', label: 'Time to pick up groceries', unit: 'hours after ordering', whole: true, min: 1, max: 72, shared: true, hint: 'Also used for items without a pickup window.' },
      { key: 'rules.problemReportHours', label: 'Time to report a problem', unit: 'hours after pickup', whole: true, min: 1, max: 168, shared: true, hint: 'For an order that wasn\'t collected, counted from the end of its pickup time.' },
      { key: 'rules.pickupReminderHours', label: 'Pickup reminder', unit: 'hours before the deadline', whole: true, min: 1, max: 23, hint: 'Items with a pickup window get it when the window opens instead.' },
      { key: 'rules.pickupLastCallHours', label: 'Last call', unit: 'hours before the deadline', whole: true, min: 1, max: 12 },
      { key: 'rules.checkoutHoldMinutes', label: 'Hold items while the customer pays', unit: 'minutes', whole: true, min: 31, max: 720, hint: 'Stripe needs more than 30 minutes.' }
    ]
  },
  {
    title: 'Groceries',
    rules: [
      { key: 'rules.minGroceryExpiryHours', label: 'Stop selling before expiry', unit: 'hours', whole: true, min: 1, max: 336, shared: true, hint: 'Counted back from the end of the expiry day. Can\'t be shorter than the time to pick up.' },
      { key: 'rules.closeToExpiryDays', label: 'Show "Close to expiry"', unit: 'days before', whole: true, min: 0, max: 60, shared: true }
    ]
  },
  {
    title: 'Dine-in',
    rules: [
      { key: 'rules.minServicePercent', label: 'Lowest service charge', unit: '%', min: 0, max: 100, shared: true, hint: 'Raising it raises the price of items with a lower charge right away.' },
      { key: 'rules.maxServicePercent', label: 'Highest service charge', unit: '%', min: 0, max: 100, shared: true, hint: 'Checked when a store saves an item.' },
      { key: 'rules.minDineInRefundPercent', label: 'Lowest refund when a table isn\'t served', unit: '%', whole: true, min: 0, max: 100, shared: true, hint: 'Stores can choose to refund more.' },
      // Payouts run at 2 AM, so a longer wait could pay a store before the refund.
      { key: 'rules.dineInGraceMinutes', label: 'Wait before that refund', unit: 'minutes after dine-in ends', whole: true, min: 0, max: 120, shared: true }
    ]
  },
  {
    title: 'Discounts, ratings and stock',
    rules: [
      { key: 'rules.maxDiscountPercent', label: 'Highest discount a store can give', unit: '%', whole: true, min: 1, max: 99, shared: true, hint: 'Checked when a store saves an item or offer. Saved ones keep their discount.' },
      { key: 'rules.minRatingsShown', label: 'Show a store\'s rating after', unit: 'rated orders', whole: true, min: 1, max: 1000 },
      { key: 'rules.lowRating', label: 'Flag stores rated below', unit: 'stars', min: 1, max: 5, hint: 'They show up on the dashboard here.' },
      { key: 'rules.lowStockThreshold', label: 'Warn a store when stock falls to', unit: 'left', whole: true, min: 0, max: 100 }
    ]
  },
  {
    title: 'Hunger donations',
    rules: [
      { key: 'rules.donationPercent', label: 'Share of commission given', unit: '%', min: 0.1, max: 100, shared: true, hint: 'Customers see this number when they sign up and on their account page.' }
    ]
  }
];
const RULES = GROUPS.flatMap(group => group.rules);
const split = key => key.split('.');

const DEFAULTS = {
  // GrabRush's share of a vendor's sales, unless that vendor has a rate of its own.
  commission: { percent: config.commissionPercent, minimum: config.commissionMinimum },
  // A friend's first order earns the inviter `percent` off their next `orders` orders. creditDays is how long returned credit lasts.
  referrals: { enabled: true, percent: 10, orders: 3, maxRewards: 10, creditDays: 60 },
  // Copied now, before loadRules writes saved values onto config.
  rules: {
    platformFee: config.platformFeeCents / 100,
    ...Object.fromEntries(RULES.map(r => split(r.key)).filter(([setting, name]) => setting === 'rules' && name !== 'platformFee').map(([, name]) => [name, config[name]]))
  }
};

async function getSetting(name, db = pool) {
  const [[row]] = await db.execute('SELECT value FROM app_settings WHERE name = ?', [name]);
  return { ...DEFAULTS[name], ...(row ? JSON.parse(row.value) : {}) };
}

async function saveSetting(name, value, db = pool) {
  await db.execute('INSERT INTO app_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [name, JSON.stringify(value)]);
}

// Puts the saved rules on config, which the rest of the app reads. Runs before each request and each
// round of upkeep, so a change also reaches other copies of the API.
async function loadRules() {
  const { platformFee, ...rules } = await getSetting('rules');
  Object.assign(config, rules, { platformFeeCents: Math.round(platformFee * 100) });
}

const allSettings = async db => Object.fromEntries(await Promise.all(Object.keys(DEFAULTS).map(async name => [name, await getSetting(name, db)])));

async function listRules() {
  const saved = await allSettings();
  return GROUPS.map(group => ({
    ...group,
    rules: group.rules.map(({ shared, ...rule }) => {
      const [setting, name] = split(rule.key);
      return { ...rule, value: saved[setting][name], start: DEFAULTS[setting][name] };
    })
  }));
}

const sharedRules = () => Object.fromEntries(RULES.filter(r => r.shared).map(r => split(r.key)[1]).map(name => [name, config[name]]));

function checked(rule, value) {
  if (rule.type === 'check') {
    if (typeof value !== 'boolean') throw new AdminError(400, `${rule.label}: choose on or off`);
    return value;
  }
  const n = ['number', 'string'].includes(typeof value) && String(value).trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < rule.min || n > rule.max) throw new AdminError(400, `${rule.label} must be between ${rule.min} and ${rule.max}`);
  if (rule.whole && !Number.isInteger(n)) throw new AdminError(400, `${rule.label} must be a whole number`);
  return Math.round(n * 100) / 100;
}

// Rules that only make sense together.
function checkTogether({ rules }) {
  if (rules.minGroceryExpiryHours < rules.defaultPickupHours) throw new AdminError(400, 'Groceries must stop selling at least as long before expiry as customers have to pick them up, so nobody collects expired food');
  if (rules.pickupLastCallHours >= rules.pickupReminderHours) throw new AdminError(400, 'The last call must come after the pickup reminder');
  if (rules.minServicePercent > rules.maxServicePercent) throw new AdminError(400, 'The lowest service charge can\'t be above the highest');
}

// Takes only the rules to change, as { key: value }, and logs each old and new value.
async function changeRules(staff, changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new AdminError(400, 'Nothing to change');
  const log = {};
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    // One change at a time, so two admins saving together don't undo each other.
    for (const name of Object.keys(DEFAULTS)) await db.execute('INSERT INTO app_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = value', [name, '{}']);
    const settings = await allSettings(db);
    const touched = new Set();
    for (const [key, value] of Object.entries(changes)) {
      const rule = RULES.find(r => r.key === key);
      if (!rule) throw new AdminError(400, 'Unknown rule');
      const [setting, name] = split(key);
      const before = settings[setting][name];
      const after = checked(rule, value);
      if (after === before) continue;
      settings[setting][name] = after;
      touched.add(setting);
      const show = v => (rule.type === 'check' ? (v ? 'on' : 'off') : rule.unit === '$' ? `$${Number(v).toFixed(2)}` : `${v}${rule.unit === '%' ? '%' : ` ${rule.unit}`}`);
      log[rule.label] = `${show(before)} to ${show(after)}`;
    }
    checkTogether(settings);
    for (const name of touched) await saveSetting(name, settings[name], db);
    await db.commit();
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
  if (Object.keys(log).length) await audit(staff, 'rules.change', null, null, log);
  await loadRules();
  return listRules();
}

module.exports = { getSetting, saveSetting, loadRules, listRules, sharedRules, changeRules };
