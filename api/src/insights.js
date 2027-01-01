// Numbers for the customer's account page and the vendor's insights page.
const { pool } = require('../database');
const orders = require('./orders');
const referrals = require('./referrals');
const { storeRatings } = require('./listings');
const { commissionRule, totalCommission } = require('./commission');
const { today, addDays, zonedTime, validTimeZone, DEFAULT_TIME_ZONE } = require('./dates');
const config = require('./config');

const cents = value => Math.round(Number(value) * 100);
const PAID = "status IN ('in_progress','ready','completed')";

async function customerDashboard(userId, now = new Date()) {
  const [[totals]] = await pool.execute(
    `SELECT COALESCE(SUM(GREATEST(original_price - price, 0)), 0) AS saved, COALESCE(SUM(original_price > price), 0) AS deals, COUNT(*) AS orders,
       COALESCE(SUM(CASE WHEN created_at >= ? THEN price - credit_share END), 0) AS week
     FROM orders WHERE user_id = ? AND ${PAID}`, [new Date(now.getTime() - 7 * 24 * 3600000), userId]);
  const all = await orders.listOrders(userId);
  const waiting = all.filter(o => ['in_progress', 'ready'].includes(o.status) && new Date(o.pickupEnd) >= now)
    .sort((a, b) => new Date(a.pickupStart || 0) - new Date(b.pickupStart || 0) || new Date(a.pickupEnd) - new Date(b.pickupEnd));
  const [next = null] = waiting;
  const { enabled, link, rules, joined, discountedOrdersLeft, balance } = await referrals.customerRewards(userId);
  const [[user]] = await pool.execute('SELECT donation_cause FROM users WHERE id = ?', [userId]);
  return {
    saved: Number(totals.saved), deals: Number(totals.deals), orderCount: totals.orders, spentThisWeek: Number(totals.week),
    next, moreWaiting: Math.max(0, waiting.length - 1), recent: all.filter(o => o !== next).slice(0, 3),
    credit: balance, donationCause: user.donation_cause, donationPercent: config.donationPercent,
    invite: enabled ? { link, joined, discountedOrdersLeft, percent: rules.percent, orders: rules.orders, maxRewards: rules.maxRewards } : null
  };
}

// What a vendor keeps from this month's orders.
async function monthlyPayout(vendorId) {
  const [[vendor]] = await pool.execute('SELECT commission_percent FROM vendors WHERE id = ?', [vendorId]);
  const rule = await commissionRule(vendor);
  const [rows] = await pool.execute(
    `SELECT id, checkout_id, vendor_id, price - COALESCE(refund_amount, 0) - refund_credit AS net FROM orders WHERE vendor_id = ? AND status IN ('in_progress','ready','completed','unfulfilled')
       AND YEAR(created_at) = YEAR(CURDATE()) AND MONTH(created_at) = MONTH(CURDATE())`, [vendorId]);
  return (rows.reduce((sum, row) => sum + cents(row.net), 0) - totalCommission(rows, () => rule)) / 100;
}

// Sales by the day they were ordered, in the store's own time zone. Refunds are already taken off.
async function vendorInsights(vendorId, days, now = new Date()) {
  const [[vendor]] = await pool.execute('SELECT time_zone, commission_percent FROM vendors WHERE id = ?', [vendorId]);
  const zone = validTimeZone(vendor && vendor.time_zone) || DEFAULT_TIME_ZONE;
  const last = today(zone, now);
  const dates = Array.from({ length: days }, (_, i) => addDays(last, i - days + 1));
  const [rows] = await pool.execute(
    `SELECT o.id, o.checkout_id, o.vendor_id, o.created_at, o.quantity, o.price - COALESCE(o.refund_amount, 0) - o.refund_credit AS net,
       COALESCE(o.item_name, mb.title, p.name, 'Item') AS name
     FROM orders o LEFT JOIN mystery_boxes mb ON mb.id = o.mystery_box_id LEFT JOIN products p ON p.id = o.product_id
     WHERE o.vendor_id = ? AND o.status IN ('in_progress','ready','completed','unfulfilled') AND o.created_at >= ? AND o.created_at <= ?`,
    [vendorId, zonedTime(dates[0], '00:00', zone), now]);

  const byDay = new Map(dates.map(date => [date, { date, sales: 0, orders: 0 }]));
  const byItem = new Map();
  const byHour = new Map();
  const rule = await commissionRule(vendor);
  const hourOf = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' });
  const commission = totalCommission(rows, () => rule);
  let sales = 0;
  for (const row of rows) {
    const net = cents(row.net);
    sales += net;
    const day = byDay.get(today(zone, new Date(row.created_at)));
    if (day) { day.sales += net; day.orders += 1; }
    const item = byItem.get(row.name) || { name: row.name, quantity: 0, sales: 0 };
    item.quantity += row.quantity;
    item.sales += net;
    byItem.set(row.name, item);
    const hour = Number(hourOf.format(new Date(row.created_at)));
    byHour.set(hour, (byHour.get(hour) || 0) + 1);
  }
  return {
    days, orders: rows.length, sales: sales / 100, commissionPercent: rule.percent, commissionMinimum: rule.minimum, commission: commission / 100, earned: (sales - commission) / 100,
    byDay: [...byDay.values()].map(d => ({ ...d, sales: d.sales / 100 })),
    bestSellers: [...byItem.values()].sort((a, b) => b.quantity - a.quantity || b.sales - a.sales).slice(0, 5).map(i => ({ ...i, sales: i.sales / 100 })),
    busiestHours: [...byHour].map(([hour, count]) => ({ hour, orders: count })).sort((a, b) => b.orders - a.orders || a.hour - b.hour).slice(0, 3),
    rating: (await storeRatings(vendorId, 1)).get(vendorId) || null, minRatingsShown: config.minRatingsShown
  };
}

/* ---------- The back office ---------- */

const NET = 'o.price - COALESCE(o.refund_amount, 0) - o.refund_credit';
// Orders that were paid for, including ones cancelled later.
const BOUGHT = "o.status <> 'pending_payment' AND NOT (o.status = 'cancelled' AND o.cancelled_at IS NULL)";

// Everything for the last 1, 7 or 30 days, next to the same stretch of time just before it.
// Money is left out for staff who can't see the ledger.
// GrabRush gives a share of its commission (donationPercent) to fight hunger, to the cause each customer chose. "both" splits it in half.
async function donationTally(rows, ruleFor) {
  const ids = [...new Set(rows.map(row => row.user_id).filter(Boolean))];
  const [users] = ids.length ? await pool.query('SELECT id, donation_cause FROM users WHERE id IN (?)', [ids]) : [[]];
  const causeOf = new Map(users.map(u => [u.id, u.donation_cause]));
  // A checkout belongs to one customer, so grouping by customer keeps each order whole for the commission minimum.
  const share = cause => totalCommission(rows.filter(row => (causeOf.get(row.user_id) || null) === cause), ruleFor) * config.donationPercent / 100;
  const both = share('both') / 2;
  const dollars = value => Math.round(value) / 100;
  return { percent: config.donationPercent, animal: dollars(share('animal') + both), human: dollars(share('human') + both), notChosen: dollars(share(null)) };
}

async function adminInsights(days, { withMoney }, now = new Date()) {
  const last = today(DEFAULT_TIME_ZONE, now);
  const dates = Array.from({ length: days }, (_, i) => addDays(last, i - days + 1));
  const start = zonedTime(dates[0], '00:00', DEFAULT_TIME_ZONE);
  const before = [zonedTime(addDays(dates[0], -days), '00:00', DEFAULT_TIME_ZONE), new Date(now.getTime() - days * 24 * 3600000)];
  const one = async (sql, params = []) => (await pool.execute(sql, params))[0][0];

  const [rows] = await pool.execute(
    `SELECT o.id, o.checkout_id, o.vendor_id, o.user_id, o.status, o.dine_in, o.created_at, o.pickup_end_time, ${NET} AS net FROM orders o WHERE ${BOUGHT} AND o.created_at BETWEEN ? AND ?`, [start, now]);
  const previous = await one(`SELECT COUNT(*) AS n, COALESCE(SUM(${NET}), 0) AS sales FROM orders o WHERE ${BOUGHT} AND o.status <> 'cancelled' AND o.created_at BETWEEN ? AND ?`, before);
  const newCustomers = range => one('SELECT COUNT(*) AS n FROM users WHERE is_verified = TRUE AND created_at BETWEEN ? AND ?', range);
  const [joined, joinedBefore] = [await newCustomers([start, now]), await newCustomers(before)];

  const byDay = new Map(dates.map(date => [date, { date, sales: 0, orders: 0 }]));
  const byStore = new Map();
  const [vendors] = await pool.query('SELECT id, business_name, commission_percent FROM vendors');
  const vendorOf = new Map(vendors.map(v => [v.id, v]));
  const rules = new Map();
  for (const v of vendors) rules.set(v.id, await commissionRule(v));
  const commission = totalCommission(rows.filter(row => row.status !== 'cancelled'), id => rules.get(id));
  const outcomes = { done: 0, waiting: 0, missed: 0, notServed: 0, cancelled: 0 };
  const buyers = new Set();
  let sales = 0;
  let count = 0;
  for (const row of rows) {
    if (row.status === 'completed') outcomes.done += 1;
    else if (row.status === 'cancelled') outcomes.cancelled += 1;
    else if (row.status === 'unfulfilled') outcomes.notServed += 1;
    else if (new Date(row.pickup_end_time) < now) outcomes.missed += 1;
    else outcomes.waiting += 1;
    // A cancelled order was refunded in full, so it isn't a sale.
    if (row.status === 'cancelled') continue;
    const net = cents(row.net);
    count += 1;
    sales += net;
    if (row.user_id) buyers.add(row.user_id);
    const day = byDay.get(today(DEFAULT_TIME_ZONE, new Date(row.created_at)));
    if (day) { day.sales += net; day.orders += 1; }
    const store = byStore.get(row.vendor_id) || { id: row.vendor_id, sales: 0, orders: 0 };
    store.sales += net;
    store.orders += 1;
    byStore.set(row.vendor_id, store);
  }

  const ratings = await storeRatings(undefined, 1);
  const rated = [...ratings].map(([id, r]) => ({ id, name: vendorOf.get(id)?.business_name, average: r.average, count: r.count }));
  const returning = buyers.size ? await one(
    `SELECT COUNT(*) AS n FROM (SELECT o.user_id FROM orders o WHERE ${BOUGHT} AND o.status <> 'cancelled' AND o.user_id IN (${[...buyers].map(() => '?').join(',')})
       GROUP BY o.user_id HAVING COUNT(*) > 1) again`, [...buyers]) : { n: 0 };
  const topStores = [...byStore.values()].sort((a, b) => (withMoney ? b.sales - a.sales : 0) || b.orders - a.orders).slice(0, 5)
    .map(({ id, sales: storeSales, orders: n }) => ({ id, name: vendorOf.get(id)?.business_name, orders: n, ...(withMoney ? { sales: storeSales / 100 } : {}), rating: ratings.get(id)?.average ?? null }));

  const result = {
    days, orders: count, ordersBefore: Number(previous.n), newCustomers: joined.n, newCustomersBefore: joinedBefore.n,
    buyers: buyers.size, returningBuyers: Number(returning.n), activeStores: byStore.size, outcomes, topStores,
    // Enough ratings to be shown to customers, and not good ones.
    lowRated: rated.filter(r => r.count >= config.minRatingsShown && r.average < config.lowRating).sort((a, b) => a.average - b.average)
  };
  if (!withMoney) return result;

  const ledger = await one(
    `SELECT COALESCE(SUM(CASE WHEN kind IN ('platform_fee','delivery_fee') THEN amount END), 0) AS fees, COALESCE(-SUM(CASE WHEN kind = 'credit' THEN amount END), 0) AS credit
     FROM transactions WHERE created_at BETWEEN ? AND ?`, [start, now]);
  const [fees, credit] = [cents(ledger.fees), cents(ledger.credit)];
  return {
    donations: await donationTally(rows.filter(row => row.status !== 'cancelled'), id => rules.get(id)),
    ...result, sales: sales / 100, salesBefore: Number(previous.sales), averageOrder: count ? Math.round(sales / count) / 100 : 0,
    income: { fees: fees / 100, commission: commission / 100, credit: credit / 100, total: (fees + commission - credit) / 100 },
    failedRefunds: (await one("SELECT COUNT(*) AS n FROM orders WHERE refund_status = 'failed'")).n,
    byDay: [...byDay.values()].map(d => ({ ...d, sales: d.sales / 100 }))
  };
}

module.exports = { customerDashboard, vendorInsights, adminInsights, monthlyPayout };
