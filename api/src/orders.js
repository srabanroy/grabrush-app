// Checkout, payment confirmation, cancellation and refunds.
const crypto = require('crypto');
const { pool } = require('../database');
const logger = require('./logger');
const config = require('./config');
const { getProvider } = require('./payments');
const { loadItem, toCents } = require('./listings');
const { notify } = require('./notifications');
const { sendOrderConfirmation, sendCancellation, sendPickupReminder, sendDineInRefund } = require('./email');
const { publishOffers } = require('./offers');
const credits = require('./credits');
const { rewardReferrals, REFERRAL } = require('./referrals');
const { runSettlements } = require('./settlements');
const { validTimeZone } = require('./dates');
const { loadRules } = require('./settings');
const { openThread } = require('./support');

const HOUR = 60 * 60 * 1000;

class OrderError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function inTransaction(work) {
  const db = await pool.getConnection();
  try {
    // Read the latest committed stock after waiting for a lock, not the stock from when we started.
    await db.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await db.beginTransaction();
    const result = await work(db);
    await db.commit();
    return result;
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
}

function money(cents) {
  return (cents / 100).toFixed(2);
}

/* ---------- Cart ---------- */

// The cart stores only what and how many. Names, prices and stock always come from the listing.
function parseCart(text) {
  let raw = [];
  try { raw = JSON.parse(text || '[]'); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(i => i && ['mystery_box', 'product'].includes(i.type) && Number.isInteger(i.id) && Number.isInteger(i.quantity) && i.quantity > 0)
    .map(({ type, id, quantity }) => ({ type, id, quantity }));
}

/* ---------- Promo codes ---------- */

async function listPromos(db, userId) {
  const [rows] = await db.execute('SELECT code, percent, max_uses - uses AS usesLeft, created_by FROM customer_promos WHERE user_id = ? AND uses < max_uses ORDER BY id', [userId]);
  return rows.map(r => ({ code: r.code, percent: Number(r.percent), usesLeft: Number(r.usesLeft), referral: r.created_by === REFERRAL }));
}

// With no code, a discount earned by a referral applies by itself. The code "none" turns that off for one order.
async function findPromo(db, userId, code, lock = false) {
  if (String(code || '').trim().toLowerCase() === 'none') return null;
  if (!code) {
    const [[earned]] = await db.execute(`SELECT * FROM customer_promos WHERE user_id = ? AND created_by = ? AND uses < max_uses ORDER BY id LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [userId, REFERRAL]);
    return earned || null;
  }
  const [[promo]] = await db.execute(`SELECT * FROM customer_promos WHERE user_id = ? AND code = ? AND uses < max_uses${lock ? ' FOR UPDATE' : ''}`,
    [userId, String(code).trim().toUpperCase().slice(0, 30)]);
  if (!promo) throw new OrderError(404, 'That promo code isn\'t valid or is used up');
  return promo;
}

// Percent off the items, never the fees. Like credit, it leaves at least 50 cents for the card.
function promoDiscount(promo, subtotal, gross) {
  return promo ? Math.max(0, Math.min(Math.round(subtotal * Number(promo.percent) / 100), subtotal, gross - 50)) : 0;
}

async function readCart(userId, promoCode) {
  const [rows] = await pool.execute('SELECT cart FROM users WHERE id = ?', [userId]);
  const items = [];
  for (const entry of parseCart(rows.length ? rows[0].cart : null)) {
    const listing = await loadItem(pool, entry.type, entry.id);
    if (!listing) continue;
    const problem = !listing.available ? 'No longer available'
      : listing.quantity < entry.quantity ? `Only ${listing.quantity} left` : null;
    items.push({ ...listing, stock: listing.quantity, quantity: entry.quantity, problem });
  }
  const subtotal = items.reduce((sum, i) => sum + toCents(i.price) * i.quantity, 0);
  const fees = items.length ? { delivery: config.deliveryFeeCents, platform: config.platformFeeCents } : { delivery: 0, platform: 0 };
  const gross = subtotal + fees.delivery + fees.platform;
  const promo = items.length ? await findPromo(pool, userId, promoCode) : null;
  const discount = promoDiscount(promo, subtotal, gross);
  const credit = items.length ? credits.usable(await credits.balance(pool, userId), subtotal - discount, gross - discount) : 0;
  return {
    cart: items,
    promos: await listPromos(pool, userId),
    totals: {
      subtotal: subtotal / 100,
      // Already part of the subtotal, so it is shown but never added again.
      serviceCharge: items.reduce((sum, i) => sum + toCents(i.serviceCharge || 0) * i.quantity, 0) / 100,
      deliveryFee: fees.delivery / 100,
      platformFee: fees.platform / 100,
      promo: promo ? { code: promo.code, percent: Number(promo.percent), amount: discount / 100, referral: promo.created_by === REFERRAL } : null,
      credit: credit / 100,
      total: (gross - discount - credit) / 100
    },
    latePickupPolicy: config.latePickupPolicy
  };
}

async function setCartItem(userId, { type, id, quantity, add = false, promoCode }) {
  await inTransaction(async db => {
    const [rows] = await db.execute('SELECT cart FROM users WHERE id = ? FOR UPDATE', [userId]);
    if (!rows.length) throw new OrderError(404, 'Account not found');
    let cart = parseCart(rows[0].cart);
    const current = cart.find(i => i.type === type && i.id === id);
    const wanted = add ? (current ? current.quantity : 0) + quantity : quantity;

    if (wanted > 0) {
      const listing = await loadItem(db, type, id);
      if (!listing || !listing.available) throw new OrderError(409, 'This item is no longer available');
      if (wanted > listing.quantity) throw new OrderError(409, `Only ${listing.quantity} left`);
    }
    if (wanted <= 0) cart = cart.filter(i => i !== current);
    else if (current) current.quantity = wanted;
    else cart.push({ type, id, quantity: wanted });

    await db.execute('UPDATE users SET cart = ? WHERE id = ?', [JSON.stringify(cart), userId]);
  });
  return readCart(userId, promoCode);
}

/* ---------- Checkout ---------- */

const stockTable = type => (type === 'mystery_box' ? 'mystery_boxes' : 'products');

async function restock(db, order) {
  const id = order.order_type === 'mystery_box' ? order.mystery_box_id : order.product_id;
  if (id) await db.execute(`UPDATE ${stockTable(order.order_type)} SET quantity = quantity + ? WHERE id = ?`, [order.quantity, id]);
}

async function placeOrder(userId, { acceptedLatePolicy, timeZone, expectedTotal, promoCode, app = false }) {
  if (acceptedLatePolicy !== true) {
    throw new OrderError(400, 'Please confirm that you understand the late pickup rule');
  }
  const alreadyPaid = await settleUnfinishedCheckouts(userId);
  if (alreadyPaid) return { checkoutId: alreadyPaid, redirect: `/order-confirmation?checkout=${alreadyPaid}` };

  const provider = getProvider();
  const now = new Date();
  // Read once, so an admin changing the fee right now can't make the order and the payment differ.
  const { deliveryFeeCents, platformFeeCents } = config;
  const created = await inTransaction(async db => {
    const [users] = await db.execute('SELECT email, cart FROM users WHERE id = ? FOR UPDATE', [userId]);
    const [open] = await db.execute("SELECT id FROM checkouts WHERE user_id = ? AND status = 'pending' LIMIT 1", [userId]);
    if (open.length) throw new OrderError(409, 'Your order is already being processed.');
    // A fixed order avoids two checkouts waiting on each other's locks.
    const entries = parseCart(users.length ? users[0].cart : null)
      .sort((a, b) => a.type.localeCompare(b.type) || a.id - b.id);
    if (!entries.length) throw new OrderError(400, 'Your cart is empty');

    const lines = [];
    for (const entry of entries) {
      const item = await loadItem(db, entry.type, entry.id, { lock: true });
      if (!item || !item.available) throw new OrderError(409, `${item ? item.name : 'An item'} is no longer available. Remove it to continue.`);
      if (item.quantity < entry.quantity) throw new OrderError(409, `Only ${item.quantity} of ${item.name} left. Update the quantity to continue.`);
      lines.push({ ...item, quantity: entry.quantity, unitCents: toCents(item.price) });
    }

    const subtotal = lines.reduce((sum, l) => sum + l.unitCents * l.quantity, 0);
    const gross = subtotal + deliveryFeeCents + platformFeeCents;
    const promo = await findPromo(db, userId, promoCode, true);
    const discount = promoDiscount(promo, subtotal, gross);
    const credit = credits.usable(await credits.balance(db, userId, now), subtotal - discount, gross - discount);
    const total = gross - discount - credit;
    const lineTotals = lines.map(l => l.unitCents * l.quantity);
    const discountShares = credits.shares(lineTotals, discount);
    const creditShares = credits.shares(lineTotals.map((t, i) => t - discountShares[i]), credit);
    if (expectedTotal !== undefined && toCents(expectedTotal) !== total) {
      throw new OrderError(409, 'A price in your cart just changed. Please review the new total.');
    }

    const [checkout] = await db.execute(
      `INSERT INTO checkouts (user_id, subtotal, delivery_fee, platform_fee, credit, discount, promo_id, total, provider, time_zone, late_policy_accepted_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId, money(subtotal), money(deliveryFeeCents), money(platformFeeCents), money(credit), money(discount), promo ? promo.id : null, money(total), provider.name, validTimeZone(timeZone), now, now]);

    if (credit) await credits.spend(db, userId, credit);
    // Held while the payment is open. releaseCheckout gives the use back if it is never paid.
    if (promo) await db.execute('UPDATE customer_promos SET uses = uses + 1 WHERE id = ?', [promo.id]);

    // One PIN per store in this checkout, so the customer doesn't juggle several at the same counter.
    const pins = new Map();
    for (const [index, line] of lines.entries()) {
      if (!pins.has(line.vendorId)) pins.set(line.vendorId, newPin());
      const [taken] = await db.execute(
        `UPDATE ${stockTable(line.type)} SET quantity = quantity - ? WHERE id = ? AND quantity >= ?`, [line.quantity, line.id, line.quantity]);
      if (!taken.affectedRows) throw new OrderError(409, `${line.name} just sold out.`);
      await db.execute(
        `INSERT INTO orders (vendor_id, user_id, mystery_box_id, product_id, order_type, price, unit_price, quantity, item_name,
           description, pickup_start_time, pickup_end_time, offer_id, dine_in, service_charge, original_price, credit_share, discount_share, cancel_hours, pickup_pin, status, checkout_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_payment', ?)`,
        [line.vendorId, userId, line.type === 'mystery_box' ? line.id : null, line.type === 'product' ? line.id : null,
          line.type, money(line.unitCents * line.quantity), money(line.unitCents), line.quantity, line.name,
          line.description || null, line.pickupStart || null,
          line.pickupEnd || new Date(now.getTime() + config.defaultPickupHours * HOUR),
          line.offerId || null, line.dineIn ? 1 : 0, money(toCents(line.serviceCharge || 0) * line.quantity), money(toCents(line.originalPrice) * line.quantity), money(creditShares[index] + discountShares[index]), money(discountShares[index]), config.cancelHoursBeforePickup, line.dineIn ? null : pins.get(line.vendorId), checkout.insertId]);
    }
    return { id: checkout.insertId, lines, credit: credit + discount, email: users[0].email };
  });

  const payable = created.lines.map(l => ({ name: `${l.name} (${l.vendorName})`, quantity: l.quantity, unitCents: l.unitCents }));
  if (deliveryFeeCents) payable.push({ name: 'Delivery fee', quantity: 1, unitCents: deliveryFeeCents });
  if (platformFeeCents) payable.push({ name: 'Platform fee', quantity: 1, unitCents: platformFeeCents });

  let payment;
  try {
    payment = await provider.createPayment({ checkoutId: created.id, email: created.email, lines: payable, creditCents: created.credit, app });
    await pool.execute('UPDATE checkouts SET provider_ref = ? WHERE id = ?', [payment.ref, created.id]);
  } catch (error) {
    logger.error('Could not start payment', error);
    await releaseCheckout(created.id);
    throw new OrderError(502, 'We could not start the payment. You have not been charged. Please try again.');
  }

  if (payment.paid) {
    await finalizeCheckout(created.id, payment.paymentRef);
    return { checkoutId: created.id, paid: true, redirect: `/order-confirmation?checkout=${created.id}` };
  }
  return { checkoutId: created.id, paid: false, redirect: payment.redirect };
}

// Marks a checkout paid. Safe to call more than once for the same payment.
async function finalizeCheckout(checkoutId, paymentRef) {
  const outcome = await inTransaction(async db => {
    const [checkouts] = await db.execute('SELECT * FROM checkouts WHERE id = ? FOR UPDATE', [checkoutId]);
    if (!checkouts.length) throw new OrderError(404, 'Order not found');
    const checkout = checkouts[0];
    if (checkout.status === 'paid') return { already: true };
    const now = new Date();

    const [orders] = await db.execute('SELECT * FROM orders WHERE checkout_id = ? ORDER BY id', [checkoutId]);
    const record = (kind, amount, order) => db.execute(
      `INSERT INTO transactions (kind, checkout_id, order_id, user_id, vendor_id, order_type, description, amount, provider, provider_ref, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [kind, checkoutId, order ? order.id : null, checkout.user_id, order ? order.vendor_id : null, order ? order.order_type : null,
        order ? `${order.quantity} x ${order.item_name}`.slice(0, 255) : null, amount, checkout.provider, paymentRef, now]);
    const recordPayment = async () => {
      for (const order of orders) await record('charge', order.price, order);
      if (Number(checkout.platform_fee) > 0) await record('platform_fee', checkout.platform_fee);
      if (Number(checkout.delivery_fee) > 0) await record('delivery_fee', checkout.delivery_fee);
      const paidByUs = toCents(checkout.credit) + toCents(checkout.discount);
      if (paidByUs > 0) await record('credit', money(-paidByUs));
    };

    if (checkout.status === 'expired') {
      // Paid after the hold was released, so the stock may be gone. The money goes back.
      if (checkout.payment_ref) return { already: true };
      await db.execute('UPDATE checkouts SET payment_ref = ? WHERE id = ?', [paymentRef, checkoutId]);
      await db.execute("UPDATE orders SET refund_status = 'pending', refund_amount = price - credit_share, refund_credit = credit_share, cancelled_at = ? WHERE checkout_id = ?", [now, checkoutId]);
      await recordPayment();
      return { refundLate: true, checkout };
    }

    await db.execute("UPDATE checkouts SET status = 'paid', payment_ref = ?, paid_at = ? WHERE id = ?", [paymentRef, now, checkoutId]);
    await db.execute("UPDATE orders SET status = 'in_progress' WHERE checkout_id = ?", [checkoutId]);
    await db.execute("UPDATE users SET cart = '[]' WHERE id = ?", [checkout.user_id]);

    await recordPayment();
    return { orders, checkout };
  });

  if (outcome.already) return;
  if (outcome.refundLate) {
    logger.error(`Checkout ${checkoutId} was paid after it expired. Refunding it.`);
    await refundCheckout(checkoutId);
    return;
  }

  // The order is saved. A failed notification must never undo it.
  try {
    await notify('customer', outcome.checkout.user_id, {
      title: 'Order confirmed',
      body: outcome.orders.map(o => `${o.quantity} x ${o.item_name}`).join(', ').slice(0, 500),
      link: `/order-confirmation?checkout=${checkoutId}`
    });
    for (const order of outcome.orders) {
      await notify('vendor', order.vendor_id, {
        title: `New order #${order.id}`, body: `${order.quantity} x ${order.item_name}`, link: '/vendor/orders-page'
      });
      await warnIfLowStock(order);
    }
    const summary = await getCheckout(checkoutId);
    if (summary) await sendOrderConfirmation(summary);
  } catch (error) {
    logger.error('Order saved, but a notification failed', error);
  }
}

async function warnIfLowStock(order) {
  const id = order.order_type === 'mystery_box' ? order.mystery_box_id : order.product_id;
  const [rows] = await pool.execute(`SELECT quantity FROM ${stockTable(order.order_type)} WHERE id = ?`, [id]);
  if (!rows.length) return;
  const left = rows[0].quantity;
  // Only when this order crossed the line, so vendors get one warning and one sold-out notice.
  if (left === 0) await notify('vendor', order.vendor_id, { title: `${order.item_name} is sold out`, link: '/vendor/products-page' });
  else if (left <= config.lowStockThreshold && left + order.quantity > config.lowStockThreshold) {
    await notify('vendor', order.vendor_id, { title: `Only ${left} left: ${order.item_name}`, link: '/vendor/products-page' });
  }
}

// Gives reserved stock back when a checkout was never paid.
async function releaseCheckout(checkoutId) {
  await inTransaction(async db => {
    const [rows] = await db.execute('SELECT status, user_id, credit, promo_id FROM checkouts WHERE id = ? FOR UPDATE', [checkoutId]);
    if (!rows.length || rows[0].status !== 'pending') return;
    const [orders] = await db.execute('SELECT * FROM orders WHERE checkout_id = ?', [checkoutId]);
    for (const order of orders) await restock(db, order);
    await credits.giveBack(db, rows[0].user_id, toCents(rows[0].credit), 'Returned from an unpaid order');
    if (rows[0].promo_id) await db.execute('UPDATE customer_promos SET uses = GREATEST(uses - 1, 0) WHERE id = ?', [rows[0].promo_id]);
    await db.execute("UPDATE orders SET status = 'cancelled' WHERE checkout_id = ?", [checkoutId]);
    await db.execute("UPDATE checkouts SET status = 'expired' WHERE id = ?", [checkoutId]);
  });
}

// Asks the payment provider what happened and brings our records in line with it.
async function syncCheckout(checkout, { cancelIfUnpaid = false } = {}) {
  if (checkout.status !== 'pending') return checkout.status;
  // No reference yet: the payment is still being created, so leave it to the sweep.
  if (!checkout.provider_ref) {
    const stale = Date.now() - new Date(checkout.created_at).getTime() > config.checkoutHoldMinutes * 60000;
    if (!stale) return 'pending';
    await releaseCheckout(checkout.id);
    return 'expired';
  }
  const provider = getProvider();
  const result = cancelIfUnpaid ? await provider.cancelPayment(checkout.provider_ref) : await provider.getStatus(checkout.provider_ref);
  if (result.status === 'paid') await finalizeCheckout(checkout.id, result.paymentRef);
  else if (result.status === 'expired') await releaseCheckout(checkout.id);
  return result.status;
}

// Before a new checkout, close any earlier one so the same stock isn't held twice.
async function settleUnfinishedCheckouts(userId) {
  const [rows] = await pool.execute("SELECT * FROM checkouts WHERE user_id = ? AND status = 'pending'", [userId]);
  for (const checkout of rows) {
    const status = await syncCheckout(checkout, { cancelIfUnpaid: true });
    if (status === 'paid') return checkout.id;
    if (status === 'pending') throw new OrderError(409, 'Your last payment is still being processed. Please wait a moment and try again.');
  }
  return null;
}

/* ---------- Reading orders ---------- */

const ORDER_SELECT = `SELECT o.*, v.business_name, v.location, v.closing_time, v.logo_url, v.business_contact,
    r.order_id AS rated, r.pickup_stars, r.service_stars, r.quality_stars, r.quantity_stars
  FROM orders o JOIN vendors v ON v.id = o.vendor_id LEFT JOIN ratings r ON r.order_id = o.id`;

function cancelDeadline(order) {
  const pickup = order.pickup_start_time || order.pickup_end_time;
  return pickup ? new Date(new Date(pickup).getTime() - order.cancel_hours * HOUR) : null;
}

function toOrder(row) {
  const deadline = cancelDeadline(row);
  return {
    id: row.id,
    checkoutId: row.checkout_id,
    type: row.order_type,
    name: row.item_name || (row.order_type === 'mystery_box' ? 'Mystery Box' : 'Item'),
    quantity: row.quantity,
    price: Number(row.price),
    status: row.status,
    vendorName: row.business_name,
    vendorLogo: row.logo_url,
    vendorContact: row.business_contact,
    pickupLocation: row.location,
    closingTime: row.closing_time ? String(row.closing_time).slice(0, 5) : null,
    dineIn: !!row.dine_in,
    serviceCharge: Number(row.service_charge),
    pickupStart: row.pickup_start_time,
    pickupEnd: row.pickup_end_time,
    cancelBy: deadline,
    cancelHours: row.cancel_hours,
    // Shown to the customer until the order is picked up or its time is over.
    pickupPin: !row.dine_in && OPEN.includes(row.status) && new Date(row.pickup_end_time).getTime() >= Date.now() ? row.pickup_pin : null,
    pickedUpAt: row.picked_up_at,
    canReport: canReport(row),
    reportBy: reportDeadline(row),
    problemThreadId: row.problem_thread_id,
    rating: row.rated ? { pickup: row.pickup_stars, service: row.service_stars, quality: row.quality_stars, quantity: row.quantity_stars } : null,
    canRate: row.status === 'completed' && !row.rated,
    canCancel: ['in_progress', 'ready'].includes(row.status) && !!deadline && deadline.getTime() >= Date.now(),
    refundStatus: row.refund_status,
    refundAmount: row.refund_amount === null ? null : Number(row.refund_amount),
    refundCredit: Number(row.refund_credit),
    createdAt: row.created_at
  };
}

async function listOrders(userId) {
  const [rows] = await pool.execute(
    `${ORDER_SELECT} WHERE o.user_id = ? AND o.status <> 'pending_payment'
     AND NOT (o.status = 'cancelled' AND o.cancelled_at IS NULL) ORDER BY o.id DESC LIMIT 100`, [userId]);
  return rows.map(toOrder);
}

async function getCheckout(checkoutId, userId) {
  const [rows] = await pool.execute(
    `SELECT c.*, u.email, u.name FROM checkouts c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ? ${userId ? 'AND c.user_id = ?' : ''}`,
    userId ? [checkoutId, userId] : [checkoutId]);
  if (!rows.length) return null;
  const c = rows[0];
  const [orders] = await pool.execute(`${ORDER_SELECT} WHERE o.checkout_id = ? ORDER BY o.id`, [checkoutId]);
  return {
    id: c.id, status: c.status, email: c.email, customerName: c.name, timeZone: c.time_zone, providerRef: c.provider_ref,
    testPayment: c.provider === 'test',
    subtotal: Number(c.subtotal), deliveryFee: Number(c.delivery_fee), platformFee: Number(c.platform_fee), credit: Number(c.credit), discount: Number(c.discount), total: Number(c.total),
    latePickupPolicy: config.latePickupPolicy, orders: orders.map(toOrder)
  };
}

// The customer came back from the payment page.
async function confirmReturn(userId, checkoutId) {
  const [rows] = await pool.execute('SELECT * FROM checkouts WHERE id = ? AND user_id = ?', [checkoutId, userId]);
  if (!rows.length) return null;
  return syncCheckout(rows[0]);
}

/* ---------- Pickup ---------- */

const PIN_TRIES = 5;
const PIN_WAIT_MINUTES = 15;
const OPEN = ['in_progress', 'ready'];
const newPin = () => String(crypto.randomInt(10000)).padStart(4, '0');

// The store's staff type the PIN the customer tells them. Only counts during the pickup window.
async function collectOrder(vendorId, orderId, pin, now = new Date()) {
  if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) throw new OrderError(400, 'Type the customer\'s 4-digit PIN');
  // Nothing in here throws on a wrong PIN: that would undo the count of tries.
  const outcome = await inTransaction(async db => {
    const [[order]] = await db.execute('SELECT * FROM orders WHERE id = ? AND vendor_id = ? FOR UPDATE', [orderId, vendorId]);
    if (!order || order.status === 'pending_payment') return { status: 404, message: 'Order not found' };
    if (order.dine_in) return { status: 409, message: 'Dine-in orders don\'t use a PIN. Mark them as served.' };
    if (order.status === 'completed') return { status: 409, message: 'This order was already picked up' };
    if (!OPEN.includes(order.status)) return { status: 409, message: 'This order was cancelled' };
    if (order.pickup_start_time && new Date(order.pickup_start_time) > now) return { status: 409, message: 'Pickup hasn\'t opened yet' };
    if (new Date(order.pickup_end_time) < now) return { status: 409, message: 'The pickup time has ended, so this order counts as not collected' };
    if (order.pin_locked_until && new Date(order.pin_locked_until) > now) {
      return { status: 429, message: `Too many wrong PINs. Try again in ${Math.ceil((new Date(order.pin_locked_until) - now) / 60000)} minutes.` };
    }
    if (pin !== order.pickup_pin) {
      const tries = order.pin_tries + 1;
      const locked = tries >= PIN_TRIES;
      await db.execute('UPDATE orders SET pin_tries = ?, pin_locked_until = ? WHERE id = ?',
        [locked ? 0 : tries, locked ? new Date(now.getTime() + PIN_WAIT_MINUTES * 60000) : null, orderId]);
      return locked ? { status: 429, message: `Too many wrong PINs. Try again in ${PIN_WAIT_MINUTES} minutes.` }
        : { status: 400, message: `That PIN doesn't match order #${orderId}. Check the order number with the customer.` };
    }
    await db.execute("UPDATE orders SET status = 'completed', picked_up_at = ?, pin_tries = 0, pin_locked_until = NULL WHERE id = ?", [now, orderId]);
    return { order };
  });
  if (!outcome.order) throw new OrderError(outcome.status, outcome.message);
  const { order } = outcome;
  if (order.user_id) {
    try {
      await notify('customer', order.user_id, { title: `Order #${orderId} was picked up`, body: `${order.quantity} x ${order.item_name}. Rate it, or report a problem, from My orders.`.slice(0, 500), link: '/my-orders' });
    } catch (error) {
      logger.error('Order picked up, but the notification failed', error);
    }
  }
  return { id: order.id, status: 'completed', pickedUpAt: now };
}

// An order whose PIN wasn't typed in time counts as not collected: no refund, and the store is still paid.
// Nothing about the order changes. Both sides are told once, so either can speak up.
async function noticeMissedPickups(now = new Date()) {
  const [due] = await pool.execute(
    `SELECT o.id, o.user_id, o.vendor_id, o.item_name, o.quantity, o.problem_at, v.business_name FROM orders o JOIN vendors v ON v.id = o.vendor_id
     WHERE o.dine_in = FALSE AND o.status IN ('in_progress','ready') AND o.checkout_id IS NOT NULL AND o.missed_at IS NULL
       AND o.pickup_end_time < ? AND o.pickup_end_time > ? LIMIT 100`, [now, new Date(now.getTime() - 24 * HOUR)]);
  for (const order of due) {
    const [claimed] = await pool.execute("UPDATE orders SET missed_at = ? WHERE id = ? AND missed_at IS NULL AND status IN ('in_progress','ready')", [now, order.id]);
    if (!claimed.affectedRows) continue;
    try {
      if (order.user_id && !order.problem_at) {
        await notify('customer', order.user_id, {
          title: `Order #${order.id} wasn't collected`,
          body: `${order.item_name} from ${order.business_name}. ${config.latePickupPolicy} If something went wrong, report it within ${config.problemReportHours} hours.`.slice(0, 500), link: '/my-orders'
        });
      }
      await notify('vendor', order.vendor_id, { title: `Order #${order.id} wasn't collected`, body: `${order.quantity} x ${order.item_name}. No PIN was entered in time. You are still paid for it.`.slice(0, 500), link: '/vendor/orders-page' });
    } catch (error) {
      logger.error(`Missed pickup notice for order ${order.id} failed`, error);
    }
  }
}

/* ---------- Problems with a pickup ---------- */

const PROBLEMS = { missing: 'I didn\'t get my order', wrong: 'Something was wrong or missing', quality: 'The food wasn\'t good' };

// From the moment pickup opens until some hours after the pickup, or after the end of a missed window.
function reportDeadline(row) {
  if (row.dine_in || ![...OPEN, 'completed'].includes(row.status)) return null;
  const from = row.status === 'completed' && row.picked_up_at ? row.picked_up_at : row.pickup_end_time;
  return from ? new Date(new Date(from).getTime() + config.problemReportHours * HOUR) : null;
}

function canReport(row, now = new Date()) {
  const deadline = reportDeadline(row);
  return !!deadline && !row.problem_at && deadline >= now
    && (row.status === 'completed' || !row.pickup_start_time || new Date(row.pickup_start_time) <= now);
}

// Opens a conversation with support, who decide about a refund.
async function reportProblem(userId, orderId, { kind, details } = {}, now = new Date()) {
  const [[row]] = await pool.execute(`${ORDER_SELECT} WHERE o.id = ? AND o.user_id = ?`, [orderId, userId]);
  if (!row || row.status === 'pending_payment') throw new OrderError(404, 'Order not found');
  if (!Object.hasOwn(PROBLEMS, kind)) throw new OrderError(400, 'Choose what went wrong');
  const text = typeof details === 'string' ? details.trim() : '';
  if (text.length > 2000) throw new OrderError(400, 'That message is too long');
  if (row.problem_at) throw new OrderError(409, 'You already reported a problem with this order');
  if (!canReport(row, now)) {
    const deadline = reportDeadline(row);
    throw new OrderError(409, deadline && deadline < now ? `Problems can be reported up to ${config.problemReportHours} hours after pickup. You can still write to us from the Help page.`
      : 'You can report a problem once pickup opens');
  }
  const [claimed] = await pool.execute('UPDATE orders SET problem_at = ? WHERE id = ? AND problem_at IS NULL', [now, orderId]);
  if (!claimed.affectedRows) throw new OrderError(409, 'You already reported a problem with this order');
  try {
    const [[user]] = await pool.execute('SELECT name, email FROM users WHERE id = ?', [userId]);
    const threadId = await openThread({
      contactType: 'customer', contactId: userId, email: user.email, author: user.name || user.email, tag: 'Order',
      subject: `Order #${orderId}: ${PROBLEMS[kind]}`, body: `${PROBLEMS[kind]}.${text ? `\n\n${text}` : ''}`
    });
    await pool.execute('UPDATE orders SET problem_thread_id = ? WHERE id = ?', [threadId, orderId]);
    return { threadId };
  } catch (error) {
    await pool.execute('UPDATE orders SET problem_at = NULL WHERE id = ?', [orderId]);
    throw error;
  }
}

// The order a support conversation is about, as the team sees it.
async function orderOfThread(threadId, now = new Date()) {
  const [[row]] = await pool.execute(`${ORDER_SELECT} WHERE o.problem_thread_id = ?`, [threadId]);
  if (!row) return null;
  const { id, name, quantity, price, status, vendorName, pickupStart, pickupEnd, pickedUpAt, refundStatus, refundAmount, refundCredit } = toOrder(row);
  const missed = OPEN.includes(status) && new Date(pickupEnd) < now;
  return { id, name, quantity, price, status, missed, vendorId: row.vendor_id, vendorName, pickupStart, pickupEnd, pickedUpAt, refundStatus, refundAmount, refundCredit,
    canRefund: refundStatus === 'none' && !!row.checkout_id && (status === 'completed' || missed) };
}

// The team pays back part or all of a reported order. It comes off the store's sales. Each order is refunded once.
async function refundReportedOrder(threadId, percent, now = new Date()) {
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw new OrderError(400, 'Refund must be a whole percent from 1 to 100');
  const [[order]] = await pool.execute('SELECT * FROM orders WHERE problem_thread_id = ?', [threadId]);
  if (!order) throw new OrderError(404, 'This conversation isn\'t about a reported order');
  const total = Math.round(toCents(order.price) * percent / 100);
  // Whatever part was paid with credit comes back as credit.
  const creditBack = Math.round(total * toCents(order.credit_share) / Math.max(toCents(order.price), 1));
  const [claimed] = await pool.execute(
    `UPDATE orders SET refund_status = 'pending', refund_amount = ?, refund_credit = ? WHERE id = ? AND refund_status = 'none' AND checkout_id IS NOT NULL
     AND (status = 'completed' OR (status IN ('in_progress','ready') AND pickup_end_time < ?))`, [money(total - creditBack), money(creditBack), order.id, now]);
  if (!claimed.affectedRows) throw new OrderError(409, order.refund_status === 'none' ? 'This order can be refunded once its pickup time has ended' : 'This order already has a refund');
  await refundOrder(order.id);
  const refund = money(total);
  try {
    if (order.user_id) await notify('customer', order.user_id, { title: `$${refund} back for order #${order.id}`, body: `Support refunded ${percent}% of ${order.item_name}.`.slice(0, 500), link: '/my-orders' });
    await notify('vendor', order.vendor_id, { title: `Order #${order.id} was refunded`, body: `The customer reported a problem. Support refunded ${percent}% ($${refund}), which comes off your payout.`, link: '/vendor/orders-page' });
  } catch (error) {
    logger.error(`Refund notice for order ${order.id} failed`, error);
  }
  return { orderId: order.id, refund };
}

// Stars out of 5 for pickup (service for dine-in), quality and quantity, once per finished order. Any of them can be left out.
async function rateOrder(userId, orderId, body) {
  const [[order]] = await pool.execute('SELECT vendor_id, status, dine_in FROM orders WHERE id = ? AND user_id = ?', [orderId, userId]);
  if (!order) throw new OrderError(404, 'Order not found');
  if (order.status !== 'completed') throw new OrderError(409, `You can rate an order once ${order.dine_in ? 'it has been served' : 'you have picked it up'}`);
  const stars = [order.dine_in ? 'service' : 'pickup', 'quality', 'quantity'].map(name => body[name] ?? null);
  if (stars.some(s => s !== null && !(Number.isInteger(s) && s >= 1 && s <= 5))) throw new OrderError(400, 'Stars must be from 1 to 5');
  if (stars.every(s => s === null)) throw new OrderError(400, 'Choose stars for at least one');
  try {
    await pool.execute(`INSERT INTO ratings (order_id, vendor_id, ${order.dine_in ? 'service_stars' : 'pickup_stars'}, quality_stars, quantity_stars, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [orderId, order.vendor_id, ...stars, new Date()]);
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') throw new OrderError(409, 'You already rated this order');
    throw error;
  }
  const [rows] = await pool.execute(`${ORDER_SELECT} WHERE o.id = ?`, [orderId]);
  return toOrder(rows[0]);
}

/* ---------- Cancelling and refunds ---------- */

async function cancelOrder(userId, orderId) {
  await inTransaction(async db => {
    const [found] = await db.execute('SELECT checkout_id FROM orders WHERE id = ? AND user_id = ?', [orderId, userId]);
    if (!found.length) throw new OrderError(404, 'Order not found');
    const checkoutId = found[0].checkout_id;
    if (!checkoutId) throw new OrderError(409, 'This order can no longer be cancelled');
    // Locking the checkout first keeps two cancellations from both refunding the fee.
    const [[checkout]] = await db.execute('SELECT * FROM checkouts WHERE id = ? FOR UPDATE', [checkoutId]);
    const [[order]] = await db.execute('SELECT * FROM orders WHERE id = ? FOR UPDATE', [orderId]);

    if (order.status === 'cancelled') throw new OrderError(409, 'This order is already cancelled');
    if (!['in_progress', 'ready'].includes(order.status)) throw new OrderError(409, 'This order can no longer be cancelled');
    const deadline = cancelDeadline(order);
    if (!deadline || deadline.getTime() < Date.now()) {
      throw new OrderError(409, `This order could only be cancelled up to ${order.cancel_hours} hours before pickup`);
    }

    const [[others]] = await db.execute(
      "SELECT COUNT(*) AS active FROM orders WHERE checkout_id = ? AND id <> ? AND status <> 'cancelled'", [checkoutId, orderId]);
    let refund = toCents(order.price) - toCents(order.credit_share);
    // Fees come back once nothing from the payment is left to pick up.
    if (Number(others.active) === 0) refund += toCents(checkout.platform_fee) + toCents(checkout.delivery_fee);

    await db.execute(
      "UPDATE orders SET status = 'cancelled', cancelled_at = ?, refund_status = 'pending', refund_amount = ?, refund_credit = ? WHERE id = ?",
      [new Date(), money(refund), order.credit_share, orderId]);
    await restock(db, order);
  });

  await refundOrder(orderId);
  const [rows] = await pool.execute(`${ORDER_SELECT} WHERE o.id = ?`, [orderId]);
  const order = toOrder(rows[0]);
  try {
    await notify('customer', userId, {
      title: `Order #${orderId} cancelled`,
      body: order.refundStatus === 'refunded' ? `Your refund of $${order.refundAmount.toFixed(2)} is on its way.` : 'Your refund is being processed.',
      link: '/my-orders'
    });
    await notify('vendor', rows[0].vendor_id, { title: `Order #${orderId} was cancelled`, body: `${order.quantity} x ${order.name}`, link: '/vendor/orders-page' });
    const [users] = await pool.execute('SELECT email FROM users WHERE id = ?', [userId]);
    await sendCancellation(users[0].email, order);
  } catch (error) {
    logger.error('Order cancelled, but a notification failed', error);
  }
  return order;
}

// Sends one order's refund. The provider key makes a retry safe: it can't pay out twice.
async function refundOrder(orderId) {
  const [rows] = await pool.execute(
    `SELECT o.*, c.payment_ref, c.provider, c.delivery_fee, c.status AS checkout_status FROM orders o JOIN checkouts c ON c.id = o.checkout_id
     WHERE o.id = ? AND o.refund_status IN ('pending','failed')`, [orderId]);
  if (!rows.length) return;
  const order = rows[0];
  let result;
  try {
    result = toCents(order.refund_amount) === 0 ? { ref: null } : await getProvider().refund({
      paymentRef: order.payment_ref, amountCents: toCents(order.refund_amount), key: `order-${order.id}`, orderId: order.id
    });
  } catch (error) {
    logger.error(`Refund for order ${orderId} failed. It will be retried.`, error);
    await pool.execute("UPDATE orders SET refund_status = 'failed' WHERE id = ? AND refund_status = 'pending'", [orderId]);
    return;
  }
  await inTransaction(async db => {
    const [updated] = await db.execute(
      "UPDATE orders SET refund_status = 'refunded' WHERE id = ? AND refund_status IN ('pending','failed')", [orderId]);
    if (!updated.affectedRows) return;
    const creditBack = toCents(order.refund_credit);
    const total = toCents(order.refund_amount) + creditBack;
    // Fees are GrabRush's, so they are booked apart from the part that comes off the vendor's sales.
    const fees = Math.max(0, total - toCents(order.price));
    const deliveryFee = Math.min(fees, toCents(order.delivery_fee));
    const record = (kind, cents, vendorId) => cents !== 0 && db.execute(
      `INSERT INTO transactions (kind, checkout_id, order_id, user_id, vendor_id, order_type, description, amount, provider, provider_ref, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [kind, order.checkout_id, order.id, order.user_id, vendorId, order.order_type, `Refund: ${order.quantity} x ${order.item_name}`.slice(0, 255),
        money(cents), order.provider, result.ref, new Date()]);
    await record('refund', -(total - fees), order.vendor_id);
    await record('delivery_fee', -deliveryFee, null);
    await record('platform_fee', -(fees - deliveryFee), null);
    await record('credit', creditBack, null);
    // An expired checkout already gave its credit back. The promo part of it is never turned into store credit.
    const promoPart = toCents(order.credit_share) ? Math.round(creditBack * toCents(order.discount_share) / toCents(order.credit_share)) : 0;
    if (order.checkout_status === 'paid') await credits.giveBack(db, order.user_id, creditBack - promoPart, `Returned from order #${order.id}`);
  });
}

async function refundCheckout(checkoutId) {
  const [[checkout]] = await pool.execute('SELECT * FROM checkouts WHERE id = ?', [checkoutId]);
  const [orders] = await pool.execute('SELECT id, price, credit_share FROM orders WHERE checkout_id = ? ORDER BY id', [checkoutId]);
  const fees = toCents(checkout.platform_fee) + toCents(checkout.delivery_fee);
  if (orders.length && fees) {
    await pool.execute('UPDATE orders SET refund_amount = ? WHERE id = ?', [money(toCents(orders[0].price) - toCents(orders[0].credit_share) + fees), orders[0].id]);
  }
  for (const order of orders) await refundOrder(order.id);
}

/* ---------- Background upkeep ---------- */

// Reminds customers once when pickup opens (or a few hours before a deadline), and once before it closes.
async function sendPickupReminders(now = new Date()) {
  const stages = [
    { column: 'reminded_at', due: 'COALESCE(o.pickup_start_time, o.pickup_end_time - INTERVAL ? HOUR)', hours: config.pickupReminderHours },
    { column: 'last_call_at', due: 'o.pickup_end_time - INTERVAL ? HOUR', hours: config.pickupLastCallHours }
  ];
  for (const { column, due, hours } of stages) {
    // Someone who ordered after the reminder was due has just seen the pickup time, so skip it.
    const [rows] = await pool.execute(
      `SELECT o.*, v.business_name, v.location, u.email, c.time_zone FROM orders o
       JOIN vendors v ON v.id = o.vendor_id JOIN users u ON u.id = o.user_id JOIN checkouts c ON c.id = o.checkout_id
       WHERE o.status IN ('in_progress','ready') AND o.${column} IS NULL AND o.pickup_end_time > ?
         AND ${due} <= ? AND ${due} > c.created_at LIMIT 100`, [now, hours, now, hours]);
    for (const row of rows) {
      const [claimed] = await pool.execute(`UPDATE orders SET ${column} = ? WHERE id = ? AND ${column} IS NULL`, [now, row.id]);
      if (!claimed.affectedRows) continue;
      const minutes = Math.ceil((new Date(row.pickup_end_time) - now) / 60000);
      const left = minutes < 60 ? `${minutes} minutes` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
      try {
        await notify('customer', row.user_id, {
          title: row.dine_in ? `Dine in within ${left}: order #${row.id}` : `Pick up order #${row.id} within ${left}`,
          body: `${row.item_name} from ${row.business_name}. ${config.latePickupPolicy}`.slice(0, 500),
          link: `/order-confirmation?checkout=${row.checkout_id}`
        });
        await sendPickupReminder(row.email, row, left);
      } catch (error) {
        logger.error(`Pickup reminder for order ${row.id} failed`, error);
      }
    }
  }
}

// Dine-in orders the store never marked as served get part of the price back automatically.
async function refundUnfulfilledDineIn(now = new Date()) {
  const cutoff = new Date(now.getTime() - config.dineInGraceMinutes * 60000);
  const [due] = await pool.execute(
    `SELECT o.id, o.user_id, o.vendor_id, o.price, o.credit_share, o.item_name, o.checkout_id, v.business_name, v.dine_in_refund_percent, u.email
     FROM orders o JOIN vendors v ON v.id = o.vendor_id LEFT JOIN users u ON u.id = o.user_id
     WHERE o.dine_in = TRUE AND o.status IN ('in_progress','ready') AND o.checkout_id IS NOT NULL AND o.pickup_end_time < ? LIMIT 100`, [cutoff]);
  for (const order of due) {
    const percent = Math.min(Math.max(order.dine_in_refund_percent, config.minDineInRefundPercent), 100);
    const total = Math.round(toCents(order.price) * percent / 100);
    // Whatever part was paid with credit comes back as credit.
    const creditBack = Math.round(total * toCents(order.credit_share) / Math.max(toCents(order.price), 1));
    const refund = money(total);
    const [claimed] = await pool.execute(
      "UPDATE orders SET status = 'unfulfilled', refund_status = 'pending', refund_amount = ?, refund_credit = ? WHERE id = ? AND status IN ('in_progress','ready')",
      [money(total - creditBack), money(creditBack), order.id]);
    if (!claimed.affectedRows) continue;
    await refundOrder(order.id);
    try {
      if (order.user_id) {
        await notify('customer', order.user_id, {
          title: `$${refund} back for order #${order.id}`,
          body: `Your dine-in at ${order.business_name} wasn't fulfilled, so ${percent}% is being refunded.`, link: '/my-orders'
        });
        await sendDineInRefund(order.email, order, refund, percent);
      }
      await notify('vendor', order.vendor_id, {
        title: `Order #${order.id} was not marked as served`, body: `${percent}% ($${refund}) was refunded to the customer.`, link: '/vendor/orders-page'
      });
    } catch (error) {
      logger.error(`Dine-in refund notice for order ${order.id} failed`, error);
    }
  }
}

let sweeping = false;
async function sweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    await loadRules();
    const cutoff = new Date(Date.now() - config.checkoutHoldMinutes * 60000);
    const [unpaid] = await pool.execute("SELECT * FROM checkouts WHERE status = 'pending' AND created_at < ? LIMIT 50", [cutoff]);
    for (const checkout of unpaid) {
      try { await syncCheckout(checkout, { cancelIfUnpaid: true }); }
      catch (error) { logger.error(`Could not settle checkout ${checkout.id}`, error); }
    }
    const [refunds] = await pool.execute(
      `SELECT id FROM orders WHERE refund_status = 'failed'
       OR (refund_status = 'pending' AND COALESCE(cancelled_at, pickup_end_time) < ?) LIMIT 50`, [new Date(Date.now() - 2 * 60000)]);
    for (const order of refunds) await refundOrder(order.id);
    // One failing job must not hold up the others. Payouts go last, after refunds are in.
    for (const job of [sendPickupReminders, noticeMissedPickups, refundUnfulfilledDineIn, publishOffers, rewardReferrals, runSettlements]) {
      try { await job(); } catch (error) { logger.error(`Upkeep job ${job.name} failed`, error); }
    }
  } catch (error) {
    logger.error('Order upkeep failed', error);
  } finally {
    sweeping = false;
  }
}

module.exports = {
  OrderError, readCart, setCartItem, placeOrder, finalizeCheckout, releaseCheckout, syncCheckout,
  confirmReturn, listOrders, getCheckout, collectOrder, noticeMissedPickups, reportProblem, orderOfThread, refundReportedOrder, rateOrder, cancelOrder, sendPickupReminders, refundUnfulfilledDineIn, sweep
};
