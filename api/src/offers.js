// Vendor offers: a discount on one item for a time slot, published now or at midnight on a later date.
const crypto = require('crypto');
const { pool } = require('../database');
const logger = require('./logger');
const { notify } = require('./notifications');
const { today, zonedTime, addDays, dateOnly } = require('./dates');
const config = require('./config');
const { isDineIn, clockTime, isGrocery, freshEnough } = require('./listings');

class OfferError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// The slot is in the store's own time. Later offers go on sale at midnight on their date.
function schedule({ offer_date: date, slot_start: start, slot_end: end }, timeZone, publishNow, now = new Date()) {
  if (end <= start) throw new OfferError(400, 'The end time must be after the start time');
  const endsAt = zonedTime(date, end, timeZone);
  if (endsAt <= now) throw new OfferError(400, 'This time slot has already passed');
  return { publishAt: publishNow ? now : zonedTime(date, '00:00', timeZone), startsAt: zonedTime(date, start, timeZone), endsAt };
}

function checkDineInHours(product, { slot_start: start, slot_end: end }) {
  if (!isDineIn(product)) return;
  const from = clockTime(product.dine_in_start);
  const until = clockTime(product.dine_in_end);
  if (start < from || end > until) throw new OfferError(400, `${product.name} is dine-in from ${from} to ${until}. Choose a slot inside those hours.`);
}

async function checkOverlap(db, productId, { publishAt, endsAt }, ownId = 0) {
  const [rows] = await db.execute(
    `SELECT id, product_name FROM offers WHERE product_id = ? AND id <> ? AND cancelled_at IS NULL AND publish_at < ? AND ends_at > ? LIMIT 1`,
    [productId, ownId, endsAt, publishAt]);
  if (rows.length) throw new OfferError(409, `${rows[0].product_name} already has offer #${rows[0].id} at that time. Edit or unpublish it first.`);
}

async function insertOffer(db, offer) {
  const [result] = await db.execute(
    `INSERT INTO offers (vendor_id, product_id, product_name, original_price, discount_percent, random_min, random_max, offer_date,
       slot_start, slot_end, publish_at, starts_at, ends_at, repeats, repeat_day, series_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [offer.vendorId, offer.product.id, offer.product.name, offer.product.price, offer.percent, offer.randomMin, offer.randomMax, offer.date,
      offer.start, offer.end, offer.publishAt, offer.startsAt, offer.endsAt, offer.repeats, Number(offer.repeatDay), offer.seriesId, new Date()]);
  return result.insertId;
}

async function createOffers(vendorId, input, timeZone) {
  const publishNow = input.publish === 'now';
  if (publishNow && input.offer_date !== today(timeZone)) throw new OfferError(400, 'An offer published now has to end today');
  const times = schedule(input, timeZone, publishNow);
  const hasRange = input.random_min !== undefined && input.random_min !== null;
  const randomMin = hasRange ? Number(input.random_min) : null;
  const randomMax = hasRange ? Number(input.random_max) : null;
  if (hasRange && !(randomMin <= randomMax)) throw new OfferError(400, 'The lowest discount must not be above the highest');
  const byType = input.product_type || null;
  if (!byType && new Set(input.items.map(i => Number(i.product_id))).size !== input.items.length) throw new OfferError(400, 'Each item can only be chosen once');

  const db = await pool.getConnection();
  const ids = [];
  try {
    await db.beginTransaction();
    let items = input.items;
    if (byType) {
      const [rows] = await db.execute("SELECT id FROM products WHERE vendor_id = ? AND category = 'grocery' AND product_type = ? ORDER BY id", [vendorId, byType]);
      if (!rows.length) throw new OfferError(404, `You have no items of type ${byType}`);
      items = rows.map(r => ({ product_id: r.id, discount_percent: input.discount_percent }));
    }
    for (const item of items) {
      // Locking the product keeps two requests from both passing the overlap check.
      const [[product]] = await db.execute('SELECT * FROM products WHERE id = ? AND vendor_id = ? FOR UPDATE', [Number(item.product_id), vendorId]);
      if (!product) throw new OfferError(404, 'Choose items from your own catalog');
      // A type offer leaves out brands too close to expiry; a chosen grocery needs its expiry date confirmed.
      if (byType && !freshEnough(product, timeZone)) continue;
      if (!byType && isGrocery(product)) {
        if (!item.expiry_date) throw new OfferError(400, `Enter the expiry date of ${product.name}`);
        product.expiry_date = item.expiry_date;
        if (!freshEnough(product, timeZone)) throw new OfferError(400, `${product.name} has less than ${config.minGroceryExpiryHours} hours before it expires, so it can't be sold`);
        await db.execute('UPDATE products SET expiry_date = ? WHERE id = ?', [item.expiry_date, product.id]);
      }
      const percent = Number(item.discount_percent);
      if (hasRange && (percent < randomMin || percent > randomMax)) throw new OfferError(400, 'The discount is outside the random range');
      checkDineInHours(product, input);
      await checkOverlap(db, product.id, times);
      ids.push(await insertOffer(db, {
        vendorId, product, percent, randomMin, randomMax, date: input.offer_date, start: input.slot_start, end: input.slot_end,
        ...times, repeats: input.repeats || 'none', repeatDay: input.offer_date.slice(8), seriesId: null
      }));
    }
    if (!ids.length) throw new OfferError(409, `Every ${byType} item is too close to its expiry date`);
    await db.query('UPDATE offers SET series_id = id WHERE id IN (?)', [ids]);
    await db.commit();
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
  if (publishNow) await publishOffers();
  return (await listOffers(vendorId)).filter(o => ids.includes(o.id));
}

function toOffer(row, now = new Date()) {
  const state = row.cancelled_at ? 'unpublished' : row.ends_at <= now ? 'ended' : row.publish_at <= now ? 'live' : 'scheduled';
  return {
    id: row.id, productId: row.product_id, productName: row.product_name, originalPrice: Number(row.original_price),
    discountPercent: Number(row.discount_percent), randomMin: row.random_min, randomMax: row.random_max,
    date: dateOnly(row.offer_date), slotStart: clockTime(row.slot_start), slotEnd: clockTime(row.slot_end),
    publishAt: row.publish_at, startsAt: row.starts_at, endsAt: row.ends_at, repeats: row.repeats, state,
    sold: Number(row.sold), canEdit: ['live', 'scheduled'].includes(state) && Number(row.sold) === 0
  };
}

const SOLD = `(SELECT COALESCE(SUM(o.quantity), 0) FROM orders o WHERE o.offer_id = f.id AND o.status <> 'cancelled')`;

async function listOffers(vendorId) {
  const [rows] = await pool.execute(`SELECT f.*, ${SOLD} AS sold FROM offers f WHERE f.vendor_id = ? ORDER BY f.starts_at DESC, f.id DESC LIMIT 300`, [vendorId]);
  return rows.map(row => toOffer(row));
}

// Loads an offer for a change. The product is locked first, the same order checkout uses.
async function lockOffer(db, vendorId, id) {
  const [[found]] = await db.execute('SELECT product_id FROM offers WHERE id = ? AND vendor_id = ?', [id, vendorId]);
  if (!found) throw new OfferError(404, 'Offer not found');
  const [[product]] = await db.execute('SELECT * FROM products WHERE id = ? FOR UPDATE', [found.product_id]);
  const [[row]] = await db.execute(`SELECT f.*, ${SOLD} AS sold FROM offers f WHERE f.id = ?`, [id]);
  return { product, row, offer: toOffer(row) };
}

async function updateOffer(vendorId, id, input, timeZone) {
  const db = await pool.getConnection();
  try {
    await db.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await db.beginTransaction();
    const { product, offer } = await lockOffer(db, vendorId, id);
    if (offer.sold > 0) throw new OfferError(409, 'Customers have already bought this offer, so it can\'t be changed. You can still unpublish it.');
    if (!offer.canEdit || !product) throw new OfferError(409, 'This offer is over');
    const live = offer.state === 'live';
    if (live && input.offer_date !== offer.date) throw new OfferError(400, 'The date of a live offer can\'t change');
    const times = schedule(input, timeZone, false);
    if (live) times.publishAt = offer.publishAt;
    checkDineInHours(product, input);
    await checkOverlap(db, product.id, times, id);
    await db.execute(
      `UPDATE offers SET discount_percent = ?, random_min = NULL, random_max = NULL, offer_date = ?, slot_start = ?, slot_end = ?,
         publish_at = ?, starts_at = ?, ends_at = ?, repeat_day = ?, original_price = ? WHERE id = ?`,
      [Number(input.discount_percent), input.offer_date, input.slot_start, input.slot_end, times.publishAt, times.startsAt, times.endsAt,
        Number(input.offer_date.slice(8)), product.price, id]);
    await db.commit();
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
  return (await listOffers(vendorId)).find(o => o.id === id);
}

// Stops new sales and any repeats. Orders already placed keep their price.
async function unpublishOffer(vendorId, id) {
  const now = new Date();
  const [[offer]] = await pool.execute('SELECT series_id, ends_at, cancelled_at FROM offers WHERE id = ? AND vendor_id = ?', [id, vendorId]);
  if (!offer) throw new OfferError(404, 'Offer not found');
  if (offer.cancelled_at || offer.ends_at <= now) throw new OfferError(409, 'This offer is over');
  await pool.execute(
    'UPDATE offers SET cancelled_at = ? WHERE vendor_id = ? AND cancelled_at IS NULL AND ends_at > ? AND (id = ? OR (series_id = ? AND id > ?))',
    [now, vendorId, now, id, offer.series_id, id]);
}

function nextDate(date, repeats, repeatDay) {
  if (repeats === 'daily') return addDays(date, 1);
  if (repeats === 'weekly') return addDays(date, 7);
  const [year, month] = date.split('-').map(Number);
  // Offers on the 31st move to the last day of shorter months, then back.
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return dateOnly(new Date(Date.UTC(year, month, Math.min(repeatDay, lastDay))));
}

async function createNext(offer) {
  const [[product]] = await pool.execute('SELECT * FROM products WHERE id = ?', [offer.product_id]);
  if (!product) return;
  const currentDate = today(offer.time_zone);
  let date = dateOnly(offer.offer_date);
  do { date = nextDate(date, offer.repeats, offer.repeat_day); } while (date < currentDate);
  const slot = { offer_date: date, slot_start: clockTime(offer.slot_start), slot_end: clockTime(offer.slot_end) };
  const at = time => zonedTime(date, time, offer.time_zone);
  await insertOffer(pool, {
    vendorId: offer.vendor_id, product,
    percent: offer.random_min === null ? offer.discount_percent : crypto.randomInt(offer.random_min, offer.random_max + 1),
    randomMin: offer.random_min, randomMax: offer.random_max, date, start: slot.slot_start, end: slot.slot_end,
    publishAt: at('00:00'), startsAt: at(slot.slot_start), endsAt: at(slot.slot_end),
    repeats: offer.repeats, repeatDay: offer.repeat_day, seriesId: offer.series_id
  });
}

// Runs every minute. Being on sale depends only on the time, so this just plans repeats and tells customers.
async function publishOffers(now = new Date()) {
  const [due] = await pool.execute(
    `SELECT f.*, v.business_name, v.time_zone FROM offers f JOIN vendors v ON v.id = f.vendor_id
     WHERE f.announced_at IS NULL AND f.cancelled_at IS NULL AND f.publish_at <= ? ORDER BY f.publish_at LIMIT 100`, [now]);
  for (const offer of due) {
    const [claimed] = await pool.execute('UPDATE offers SET announced_at = ? WHERE id = ? AND announced_at IS NULL', [now, offer.id]);
    if (!claimed.affectedRows) continue;
    try {
      if (offer.repeats !== 'none') await createNext(offer);
      if (offer.ends_at > now && offer.product_id) {
        await announce(offer.vendor_id, {
          title: `${Math.round(offer.discount_percent)}% off ${offer.product_name} at ${offer.business_name}`,
          body: `Today until ${timeIn(offer.ends_at, offer.time_zone)}. Tap to order.`
        });
      }
    } catch (error) {
      logger.error(`Publishing offer ${offer.id} failed`, error);
    }
  }
}

function timeIn(date, timeZone) {
  return new Intl.DateTimeFormat('en-US', { timeZone: timeZone || undefined, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(date);
}

// Tells customers who asked for deal alerts, either about every store or only their favorites.
async function announce(vendorId, { title, body }) {
  const [[vendor]] = await pool.execute('SELECT business_name FROM vendors WHERE id = ? AND approved_at IS NOT NULL AND suspended_at IS NULL', [vendorId]);
  if (!vendor) return;
  const [users] = await pool.execute('SELECT id, favorites, deal_alerts_favorites_only FROM users WHERE deal_alerts = TRUE');
  for (const user of users) {
    if (user.deal_alerts_favorites_only && !isFavorite(user.favorites, vendorId, vendor.business_name)) continue;
    await notify('customer', user.id, { title: title.slice(0, 200), body, link: `/vendor-profile?id=${vendorId}` });
  }
}

function isFavorite(text, vendorId, name) {
  try {
    // Older favorites were saved without the store's id.
    return JSON.parse(text || '[]').some(f => (f.id ? f.id === vendorId : f.name === name));
  } catch { return false; }
}

async function announceBox(box) {
  const [[vendor]] = await pool.execute('SELECT business_name, time_zone, accepts_mystery_boxes FROM vendors WHERE id = ?', [box.vendor_id]);
  if (!vendor.accepts_mystery_boxes) return;
  await announce(box.vendor_id, {
    title: `New mystery box at ${vendor.business_name}`,
    body: `${box.title || 'Mystery Box'} for $${Number(box.price).toFixed(2)}. Tap to order.`
  });
}

module.exports = { OfferError, createOffers, listOffers, updateOffer, unpublishOffer, publishOffers, announceBox, nextDate };
