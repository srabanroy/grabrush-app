// GrabRush's share of each order: a percentage of what the store sold, or a minimum per order if that is more.
// An order here is everything a customer bought from one store in one checkout, however many items that was.
const { getSetting } = require('./settings');

// The rule for one vendor, from its row in the vendors table. A vendor's own rate replaces the standard percentage,
// and the minimum still applies, except that a rate of 0 means no commission at all.
async function commissionRule(vendor) {
  const standard = await getSetting('commission');
  const own = vendor && vendor.commission_percent !== null && vendor.commission_percent !== undefined;
  const percent = Number(own ? vendor.commission_percent : standard.percent);
  return { percent, minimum: own && percent === 0 ? 0 : Number(standard.minimum) };
}

// Cents for one order, from its total after refunds. Never more than the order itself, and nothing on a full refund.
function orderCommission(netCents, { percent, minimum }) {
  if (netCents <= 0) return 0;
  return Math.min(netCents, Math.max(Math.round(netCents * percent / 100), Math.round(minimum * 100)));
}

// Cents for many rows of the orders table, each with its price after refunds as `net`.
function totalCommission(rows, ruleFor) {
  const byOrder = new Map();
  for (const row of rows) {
    const key = `${row.checkout_id ? `checkout ${row.checkout_id}` : `item ${row.id}`}, store ${row.vendor_id}`;
    const order = byOrder.get(key) || { vendorId: row.vendor_id, net: 0 };
    order.net += Math.round(Number(row.net) * 100);
    byOrder.set(key, order);
  }
  return [...byOrder.values()].reduce((sum, order) => sum + orderCommission(order.net, ruleFor(order.vendorId)), 0);
}

module.exports = { commissionRule, orderCommission, totalCommission };
