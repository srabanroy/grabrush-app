// Payment provider. With STRIPE_SECRET_KEY set, customers pay on Stripe Checkout.
// Without it, a built-in "test" provider marks orders paid and never moves money.
const Stripe = require('stripe');
const config = require('./config');

function createTestProvider() {
  return {
    name: 'test',
    async createPayment({ checkoutId }) {
      return { ref: `test_${checkoutId}`, paid: true, paymentRef: `test_pay_${checkoutId}` };
    },
    async getStatus() { return { status: 'paid' }; },
    async cancelPayment() { return { status: 'expired' }; },
    async refund({ key }) { return { ref: `test_refund_${key}` }; },
    async payout({ settlementId }) { return { ref: `test_payout_${settlementId}` }; }
  };
}

function createStripeProvider(stripe) {
  const paymentIntentId = session =>
    typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent && session.payment_intent.id;

  function toStatus(session) {
    if (session.payment_status === 'paid') return { status: 'paid', paymentRef: paymentIntentId(session) };
    return { status: session.status === 'expired' ? 'expired' : 'pending' };
  }

  return {
    name: 'stripe',
    needsPayoutAccount: true,
    async createPayment({ checkoutId, email, lines, creditCents = 0, app = false }) {
      const coupon = creditCents > 0 && await stripe.coupons.create(
        { amount_off: creditCents, currency: 'usd', duration: 'once', max_redemptions: 1, name: 'GrabRush discount' },
        { idempotencyKey: `credit-${checkoutId}` });
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        // "card" also covers Apple Pay and Google Pay on Stripe Checkout.
        payment_method_types: ['card'],
        client_reference_id: String(checkoutId),
        metadata: { checkout_id: String(checkoutId) },
        customer_email: email || undefined,
        line_items: lines.map(line => ({
          quantity: line.quantity,
          price_data: { currency: 'usd', unit_amount: line.unitCents, product_data: { name: line.name } }
        })),
        ...(coupon ? { discounts: [{ coupon: coupon.id }] } : {}),
        expires_at: Math.floor(Date.now() / 1000) + config.checkoutHoldMinutes * 60,
        // An app checkout comes back through our site, which opens the app. The phone's browser need not be signed in.
        success_url: `${config.baseUrl()}/checkout/return?checkout=${checkoutId}${app ? '&app=1' : ''}`,
        cancel_url: app ? `${config.baseUrl()}/checkout/return?checkout=${checkoutId}&app=1&payment=cancelled` : `${config.baseUrl()}/cart?payment=cancelled`
      }, { idempotencyKey: `checkout-${checkoutId}` });
      return { ref: session.id, paid: false, redirect: session.url };
    },
    async getStatus(ref) {
      return toStatus(await stripe.checkout.sessions.retrieve(ref));
    },
    // Stops an unpaid payment. If the customer paid in the meantime, reports that instead.
    async cancelPayment(ref) {
      const current = toStatus(await stripe.checkout.sessions.retrieve(ref));
      if (current.status !== 'pending') return current;
      try {
        await stripe.checkout.sessions.expire(ref);
        return { status: 'expired' };
      } catch (error) {
        const latest = toStatus(await stripe.checkout.sessions.retrieve(ref));
        if (latest.status === 'pending') throw error;
        return latest;
      }
    },
    async refund({ paymentRef, amountCents, key, orderId }) {
      const refund = await stripe.refunds.create({
        payment_intent: paymentRef,
        amount: amountCents,
        reason: 'requested_by_customer',
        metadata: { order_id: String(orderId || '') }
      }, { idempotencyKey: `refund-${key}` });
      return { ref: refund.id };
    },
    // Sends money to a vendor's connected Stripe account.
    async payout({ account, amountCents, settlementId }) {
      // Stripe forgets idempotency keys after a while, so look for an earlier transfer first.
      const group = `settlement-${settlementId}`;
      const { data } = await stripe.transfers.list({ transfer_group: group, limit: 1 });
      if (data.length) return { ref: data[0].id };
      const transfer = await stripe.transfers.create(
        { amount: amountCents, currency: 'usd', destination: account, transfer_group: group }, { idempotencyKey: group });
      return { ref: transfer.id };
    },
    parseWebhook(rawBody, signature) {
      return stripe.webhooks.constructEvent(rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET);
    }
  };
}

let provider;

function getProvider() {
  if (provider) return provider;
  const key = process.env.STRIPE_SECRET_KEY;
  if (key) {
    if (/^(sk|rk)_live_/.test(key) && process.env.NODE_ENV !== 'production') {
      throw new Error('Refusing to use a live Stripe key outside production');
    }
    provider = createStripeProvider(new Stripe(key));
  } else {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('STRIPE_SECRET_KEY is required in production');
    }
    provider = createTestProvider();
  }
  return provider;
}

function setProvider(next) { provider = next; }

module.exports = { getProvider, setProvider, createStripeProvider, createTestProvider };
