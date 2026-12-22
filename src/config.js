// Business rules and environment-driven settings in one place.
function cents(value, fallback) {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : fallback;
}

function baseUrl() {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  return process.env.NODE_ENV === 'production'
    ? 'https://grabrush.shop'
    : `http://localhost:${process.env.PORT || 9000}`;
}

module.exports = {
  baseUrl,
  // Orders are pickup only, so there is no delivery fee unless one is configured.
  deliveryFeeCents: cents(process.env.DELIVERY_FEE, 0),
  platformFeeCents: cents(process.env.PLATFORM_FEE, 100),
  cancelHoursBeforePickup: 3,
  // Items without a pickup window must be collected within this many hours.
  defaultPickupHours: 24,
  lowStockThreshold: 2,
  // How long stock stays reserved for an unpaid checkout. Stripe's minimum is 30 minutes.
  checkoutHoldMinutes: 31,
  latePickupPolicy: 'Late pickup will result in no food or refund.'
};
