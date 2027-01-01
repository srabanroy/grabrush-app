// Environment-driven settings, and where each business rule starts. Admins change the rules in the back office:
// settings.js writes the saved values onto this object, so read them when needed (config.x) and never copy them on start-up.
const crypto = require('crypto');

function cents(value, fallback) {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : fallback;
}

function baseUrl() {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  return process.env.NODE_ENV === 'production'
    ? 'https://grabrush.shop'
    : 'http://localhost:9000';
}

// Signs the sign-in cookie. Without a set value, a local run makes one up and a restart signs everyone out.
function sessionSecret() {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (secret) throw new Error('SESSION_SECRET must be at least 32 characters');
  if (process.env.NODE_ENV === 'production') throw new Error('SESSION_SECRET is required in production');
  return crypto.randomBytes(32).toString('hex');
}

// How many proxies stand in front of the app. Hosts such as Railway and Render have one.
function trustProxy() {
  const value = process.env.TRUST_PROXY;
  if (!value) return process.env.NODE_ENV === 'production' ? 1 : 0;
  if (!/^\d$/.test(value)) throw new Error('TRUST_PROXY must be the number of proxies, such as 1');
  return Number(value);
}

// Where the phone app is opened after Stripe Checkout, e.g. its custom scheme or a universal link.
const appReturnUrl = () => process.env.APP_RETURN_URL || 'grabrush://checkout';

module.exports = {
  baseUrl,
  appReturnUrl,
  sessionSecret,
  trustProxy,
  // Orders are pickup only, so there is no delivery fee unless one is configured.
  deliveryFeeCents: cents(process.env.DELIVERY_FEE, 0),
  platformFeeCents: cents(process.env.PLATFORM_FEE, 100),
  // GrabRush's share of vendor sales, unless the vendor has its own rate.
  commissionPercent: Math.min(Math.max(Number(process.env.COMMISSION_PERCENT ?? 5) || 0, 0), 100),
  // The least GrabRush keeps from each order, in dollars.
  commissionMinimum: Math.max(Number(process.env.COMMISSION_MINIMUM ?? 1) || 0, 0),
  cancelHoursBeforePickup: 3,
  // Items without a pickup window must be collected within this many hours.
  defaultPickupHours: 24,
  // Groceries with less than this many hours before the end of their expiry day can't be listed or bought.
  minGroceryExpiryHours: 36,
  // How long after pickup (or after a missed pickup window) a customer can report a problem.
  problemReportHours: 24,
  // Reminders before the pickup deadline, and the last call.
  pickupReminderHours: 3,
  pickupLastCallHours: 1,
  // Dine-in orders the store never marks as served are partly refunded this long after dine-in ends.
  dineInGraceMinutes: 30,
  minDineInRefundPercent: 10,
  // Every dine-in item carries at least this service charge. Stores can set more.
  minServicePercent: 10,
  maxServicePercent: 50,
  // The highest discount a store can put on an item or offer.
  maxDiscountPercent: 95,
  // Groceries this close to their expiry day are tagged "Close to expiry".
  closeToExpiryDays: 7,
  // A store's average shows to customers once this many orders are rated, so one order can't define it.
  minRatingsShown: 5,
  // Stores averaging under this are listed on the admin dashboard.
  lowRating: 3.5,
  lowStockThreshold: 2,
  // How long stock stays reserved for an unpaid checkout. Stripe's minimum is 30 minutes.
  checkoutHoldMinutes: 31,
  latePickupPolicy: 'Late pickup will result in no food or refund.',
  // The share of its commission GrabRush gives to fight hunger, and where a customer can send theirs.
  donationPercent: 1,
  donationCauses: ['animal', 'human', 'both']
};
