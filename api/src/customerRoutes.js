// Customer browsing, cart, checkout and orders.
const express = require('express');
const logger = require('./logger');
const listings = require('./listings');
const orders = require('./orders');
const referrals = require('./referrals');
const { AdminError } = require('./staff');
const { getProvider } = require('./payments');
const { pool } = require('../database');
const { customerDashboard } = require('./insights');
const { listNotifications, markAllRead } = require('./notifications');
const { appReturnUrl, donationCauses } = require('./config');

const router = express.Router();

const isCustomer = req => req.session.userId && req.session.userType === 'customer';

// Wraps a customer-only JSON endpoint: checks the login and turns errors into clear answers.
function api(handler) {
  return async (req, res) => {
    if (!isCustomer(req)) return res.status(401).json({ success: false, error: 'Unauthorized' });
    try {
      res.json({ success: true, ...(await handler(req)) });
    } catch (error) {
      if (error instanceof orders.OrderError || error instanceof AdminError) return res.status(error.status).json({ success: false, error: error.message });
      logger.error(`${req.method} ${req.path} failed`, error);
      res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
    }
  };
}

function positiveInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function itemFrom(body) {
  const id = positiveInt(body.id);
  if (!['mystery_box', 'product'].includes(body.type) || !id) throw new orders.OrderError(400, 'Unknown item');
  return { type: body.type, id };
}

// A few live deals for the public home page. No addresses, map points or ids.
router.get('/api/public/deals', async (req, res) => {
  try {
    const [boxes, products] = await Promise.all([listings.listBoxes(), listings.listProducts()]);
    const deals = [...boxes.slice(0, 5), ...products.filter(p => p.savePercent > 0)].slice(0, 8).map(d => ({
      type: d.type, name: d.name, vendorName: d.vendorName, image: d.image, category: d.category, brand: d.brand, groceryType: d.groceryType,
      price: d.price, originalPrice: d.originalPrice, savePercent: d.savePercent, dineIn: !!d.dineIn, pickupStart: d.pickupStart, pickupEnd: d.pickupEnd, pickupHours: d.pickupHours
    }));
    res.set('Cache-Control', 'public, max-age=60').json({ success: true, deals });
  } catch (error) {
    logger.error('Public deals failed', error);
    res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  }
});

router.get('/api/listings', api(async () => {
  const [stores, boxes, products] = await Promise.all([listings.listStores(), listings.listBoxes(), listings.listProducts()]);
  return { stores, boxes, products };
}));

router.get('/api/stores/:id', api(async req => {
  const vendorId = positiveInt(req.params.id);
  const [store] = vendorId ? await listings.listStores({ vendorId }) : [];
  if (!store) throw new orders.OrderError(404, 'Store not found');
  const [boxes, products] = await Promise.all([listings.listBoxes({ vendorId }), listings.listProducts({ vendorId })]);
  return { store, boxes, products };
}));

router.get('/api/cart', api(req => orders.readCart(req.session.userId, req.query.promo)));

router.post('/api/cart/add', api(req => {
  const quantity = positiveInt(req.body.quantity === undefined ? 1 : req.body.quantity);
  if (!quantity) throw new orders.OrderError(400, 'Quantity must be at least 1');
  return orders.setCartItem(req.session.userId, { ...itemFrom(req.body), quantity, add: true, promoCode: req.body.promo });
}));

router.post('/api/cart/update', api(req => {
  const quantity = Number(req.body.quantity);
  if (!Number.isInteger(quantity) || quantity < 0) throw new orders.OrderError(400, 'Quantity must be a whole number');
  return orders.setCartItem(req.session.userId, { ...itemFrom(req.body), quantity, promoCode: req.body.promo });
}));

router.post('/api/cart/remove', api(req =>
  orders.setCartItem(req.session.userId, { ...itemFrom(req.body), quantity: 0, promoCode: req.body.promo })));

router.post('/api/order/confirm', api(req => orders.placeOrder(req.session.userId, {
  acceptedLatePolicy: req.body.acceptedLatePolicy,
  timeZone: req.body.timeZone,
  expectedTotal: req.body.expectedTotal,
  promoCode: req.body.promo,
  // The app sends returnTo: 'app' so Stripe sends the customer back to the app, not the website.
  app: req.body.returnTo === 'app'
})));

// Stripe sends the customer back here after paying.
router.get('/checkout/return', async (req, res) => {
  const checkoutId = positiveInt(req.query.checkout);
  // Opens the app, which then asks GET /api/checkouts/:id. Nothing is read or changed here, so no sign-in is needed.
  if (req.query.app === '1') {
    const url = new URL(appReturnUrl());
    url.searchParams.set('checkout', String(checkoutId || ''));
    if (req.query.payment === 'cancelled') url.searchParams.set('payment', 'cancelled');
    return res.redirect(url.href);
  }
  if (!isCustomer(req)) return res.redirect('/login');
  try {
    const status = checkoutId && await orders.confirmReturn(req.session.userId, checkoutId);
    if (status === 'expired' || !status) return res.redirect('/cart?payment=cancelled');
  } catch (error) {
    logger.error('Checking the returned payment failed', error);
  }
  res.redirect(`/order-confirmation?checkout=${checkoutId}`);
});

router.get('/api/checkouts/:id', api(async req => {
  const id = positiveInt(req.params.id);
  if (id) await orders.confirmReturn(req.session.userId, id);
  const checkout = id && await orders.getCheckout(id, req.session.userId);
  if (!checkout) throw new orders.OrderError(404, 'Order not found');
  const { providerRef, ...visible } = checkout;
  return { checkout: visible };
}));

router.get('/api/orders', api(async req => ({ orders: await orders.listOrders(req.session.userId) })));

router.post('/api/orders/:id/cancel', api(async req => {
  const id = positiveInt(req.params.id);
  if (!id) throw new orders.OrderError(404, 'Order not found');
  return { order: await orders.cancelOrder(req.session.userId, id) };
}));

// The customer used to confirm pickup here. Older phone apps get told what to do instead.
router.post('/api/orders/:id/pickup', api(async () => {
  throw new orders.OrderError(410, 'Tell the staff the PIN shown on your order. They confirm the pickup.');
}));

router.post('/api/orders/:id/problem', api(async req => {
  const id = positiveInt(req.params.id);
  if (!id) throw new orders.OrderError(404, 'Order not found');
  return orders.reportProblem(req.session.userId, id, req.body);
}));

router.post('/api/orders/:id/rating', api(async req => {
  const id = positiveInt(req.params.id);
  if (!id) throw new orders.OrderError(404, 'Order not found');
  return { order: await orders.rateOrder(req.session.userId, id, req.body) };
}));

// Saved notifications plus live pickup reminders for open orders.
router.get('/api/notifications', api(async req => {
  const saved = await listNotifications('customer', req.session.userId);
  const now = Date.now();
  const reminders = (await orders.listOrders(req.session.userId))
    .filter(o => ['in_progress', 'ready'].includes(o.status) && o.pickupEnd && new Date(o.pickupEnd).getTime() > now)
    .map(({ id, checkoutId, name, vendorName, pickupStart, pickupEnd, closingTime }) => ({ id, checkoutId, name, vendorName, pickupStart, pickupEnd, closingTime }));
  return { notifications: saved, reminders };
}));

router.post('/api/notifications/read', api(async req => {
  await markAllRead('customer', req.session.userId);
  return {};
}));

// Deal alerts: off unless the customer turns them on.
async function alertSettings(userId) {
  const [[user]] = await pool.execute('SELECT deal_alerts, deal_alerts_favorites_only FROM users WHERE id = ?', [userId]);
  return { dealAlerts: !!user.deal_alerts, favoritesOnly: !!user.deal_alerts_favorites_only };
}

router.get('/api/deal-alerts', api(req => alertSettings(req.session.userId)));

router.put('/api/deal-alerts', api(async req => {
  const { dealAlerts, favoritesOnly } = req.body;
  if (typeof dealAlerts !== 'boolean' || typeof favoritesOnly !== 'boolean') throw new orders.OrderError(400, 'Choose on or off');
  await pool.execute('UPDATE users SET deal_alerts = ?, deal_alerts_favorites_only = ? WHERE id = ?', [dealAlerts, favoritesOnly, req.session.userId]);
  return alertSettings(req.session.userId);
}));

router.get('/api/dashboard', api(req => customerDashboard(req.session.userId)));

router.put('/api/donation-cause', api(async req => {
  const { donationCause } = req.body;
  if (!donationCauses.includes(donationCause)) throw new orders.OrderError(400, 'Choose animal hunger, human hunger or both');
  await pool.execute('UPDATE users SET donation_cause = ? WHERE id = ?', [donationCause, req.session.userId]);
  return { donationCause };
}));

/* Credit, referrals and codes */
router.get('/api/rewards', api(req => referrals.customerRewards(req.session.userId)));
router.post('/api/rewards/claim', api(req => referrals.claimPromo(req.session.userId, req.body.code)));

router.get('/r/:code', (req, res) => {
  if (!/^[0-9a-f]{10}$/.test(req.params.code)) return res.redirect('/verify-email');
  req.session.referralCode = req.params.code;
  req.session.save(error => {
    if (error) logger.error('Saving the referral link failed', error);
    res.redirect('/verify-email');
  });
});

// Mounted before the JSON body parser, because the signature covers the raw body.
async function stripeWebhook(req, res) {
  const provider = getProvider();
  if (!provider.parseWebhook || !process.env.STRIPE_WEBHOOK_SECRET) return res.status(404).end();
  let event;
  try {
    event = provider.parseWebhook(req.body, req.headers['stripe-signature']);
  } catch {
    return res.status(400).send('Invalid signature');
  }
  try {
    const checkoutId = positiveInt(event.data.object.metadata && event.data.object.metadata.checkout_id);
    if (checkoutId && event.type.startsWith('checkout.session.')) {
      const session = event.data.object;
      if (session.payment_status === 'paid') await orders.finalizeCheckout(checkoutId, session.payment_intent);
      else if (event.type === 'checkout.session.expired') await orders.releaseCheckout(checkoutId);
    }
    res.json({ received: true });
  } catch (error) {
    logger.error('Handling the Stripe event failed', error);
    res.status(500).end();
  }
}

module.exports = { router, stripeWebhook };
