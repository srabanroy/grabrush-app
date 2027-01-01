// What customers can buy: vendors' real mystery boxes and products, priced on the server.
const { pool } = require('../database');
const config = require('./config');
const { dateOnly, today, zonedTime, daysUntil } = require('./dates');
const { photosOf } = require('./productPhotos');

const toCents = value => Math.round(Number(value) * 100);

function savePercent(originalCents, priceCents) {
  if (!originalCents || originalCents <= priceCents) return 0;
  return Math.round((1 - priceCents / originalCents) * 100);
}

// A percentage off the price. A live offer replaces the product's everyday discount.
function productPriceCents(product) {
  const discount = product.offer_id ? product.offer_percent : product.discount;
  const percent = Math.min(Math.max(Number(discount) || 0, 0), 100);
  return Math.round(toCents(product.price) * (1 - percent / 100));
}

const clockTime = value => (value ? String(value).slice(0, 5) : null);
const isDineIn = product => !!product.dine_in_enabled && !!product.dine_in_start && !!product.dine_in_end;

// When the item is picked up or eaten in. Dine-in uses today's hours unless an offer sets a narrower slot.
function itemWindow(row) {
  // Groceries are picked up within a set time of ordering (defaultPickupHours).
  if (isGrocery(row)) return { start: null, end: null };
  if (row.offer_id) return { start: row.offer_start, end: row.offer_end };
  if (isDineIn(row)) {
    const date = today(row.time_zone);
    return { start: zonedTime(date, clockTime(row.dine_in_start), row.time_zone), end: zonedTime(date, clockTime(row.dine_in_end), row.time_zone) };
  }
  return { start: row.pickup_start_time, end: row.pickup_end_time };
}

const stillOpen = row => {
  const { end } = itemWindow(row);
  return !end || new Date(end) > new Date();
};

const isGrocery = product => product.category === 'grocery';

// Groceries are good until the end of their expiry day in the store's time zone, and stop selling minGroceryExpiryHours before that.
function freshEnough(product, timeZone = product.time_zone, now = new Date()) {
  return !isGrocery(product) ||
    (!!product.expiry_date && zonedTime(dateOnly(product.expiry_date), '23:59', timeZone) - now >= config.minGroceryExpiryHours * 3600000);
}

function vendorFields(row) {
  return {
    vendorId: row.vendor_id,
    vendorName: row.business_name,
    vendorType: row.business_type,
    vendorLogo: row.logo_url,
    address: row.location,
    closingTime: row.closing_time ? String(row.closing_time).slice(0, 5) : null,
    lat: row.lat === null ? null : Number(row.lat),
    lng: row.lng === null ? null : Number(row.lng)
  };
}

function toBox(row) {
  const priceCents = toCents(row.price);
  const originalCents = row.original_price === null ? priceCents : toCents(row.original_price);
  return {
    type: 'mystery_box',
    id: row.id,
    name: row.title || 'Mystery Box',
    description: row.description,
    image: row.image_url,
    contents: row.contents ? row.contents.split('||') : [],
    price: priceCents / 100,
    originalPrice: originalCents / 100,
    savePercent: savePercent(originalCents, priceCents),
    quantity: row.quantity,
    pickupStart: row.pickup_start_time,
    pickupEnd: row.pickup_end_time,
    ...vendorFields(row)
  };
}

function toProduct(row) {
  const servicePercent = isDineIn(row) ? Math.max(Number(row.service_charge_percent) || 0, config.minServicePercent) : 0;
  const withService = cents => cents + Math.round(cents * servicePercent / 100);
  const foodCents = productPriceCents(row);
  const originalCents = withService(toCents(row.price));
  // The price customers see includes the service charge, so nothing is added at checkout.
  const priceCents = withService(foodCents);
  const window = itemWindow(row);
  return {
    type: 'product',
    id: row.id,
    name: row.name,
    description: row.description,
    image: row.image_url,
    photos: photosOf(row),
    category: row.category,
    brand: row.brand,
    size: row.size,
    groceryType: row.grocery_type,
    freshUntil: isGrocery(row) ? dateOnly(row.expiry_date) : null,
    closeToExpiry: isGrocery(row) && !!row.expiry_date && daysUntil(row.expiry_date, row.time_zone) <= config.closeToExpiryDays,
    // How long the customer has after ordering when there is no pickup window.
    pickupHours: window.end ? null : config.defaultPickupHours,
    isPremium: !!row.is_premium,
    today: !!row.enable_today || !!row.offer_id,
    price: priceCents / 100,
    originalPrice: originalCents / 100,
    savePercent: savePercent(originalCents, priceCents),
    quantity: row.quantity,
    pickupStart: window.start,
    pickupEnd: window.end,
    dineIn: isDineIn(row),
    servicePercent,
    serviceCharge: (priceCents - foodCents) / 100,
    offerId: row.offer_id || null,
    offerEnds: row.offer_id ? row.offer_end : null,
    ...vendorFields(row)
  };
}

const VENDOR_COLUMNS = `v.business_name, v.business_type, v.logo_url, v.location, v.closing_time, v.lat, v.lng, v.time_zone`;
const BOX_SELECT = `SELECT mb.*, ${VENDOR_COLUMNS},
    (SELECT GROUP_CONCAT(p.name SEPARATOR '||') FROM mystery_box_items i JOIN products p ON p.id = i.product_id
     WHERE i.mystery_box_id = mb.id) AS contents
  FROM mystery_boxes mb JOIN vendors v ON v.id = mb.vendor_id`;
const PRODUCT_FROM = `FROM products p JOIN vendors v ON v.id = p.vendor_id
  LEFT JOIN offers f ON f.id = (SELECT o.id FROM offers o WHERE o.product_id = p.id AND o.cancelled_at IS NULL
    AND o.publish_at <= UTC_TIMESTAMP() AND o.ends_at > UTC_TIMESTAMP() ORDER BY o.publish_at DESC, o.id DESC LIMIT 1)`;
const PRODUCT_SELECT = `SELECT p.*, ${VENDOR_COLUMNS}, f.id AS offer_id, f.discount_percent AS offer_percent,
  f.starts_at AS offer_start, f.ends_at AS offer_end ${PRODUCT_FROM}`;
const BOX_LIVE = `v.is_verified = TRUE AND v.approved_at IS NOT NULL AND v.suspended_at IS NULL AND v.accepts_mystery_boxes = TRUE AND mb.is_active = TRUE
  AND mb.quantity > 0 AND mb.pickup_end_time > ?`;
// The expiry check here only drops old items early. freshEnough applies the real rule, in the store's time zone.
const PRODUCT_LIVE = `v.is_verified = TRUE AND v.approved_at IS NOT NULL AND v.suspended_at IS NULL AND p.quantity > 0 AND (p.pickup_end_time IS NULL OR p.pickup_end_time > ? OR p.category = 'grocery'
  OR p.dine_in_enabled = TRUE OR f.id IS NOT NULL)
  AND (p.category IS NULL OR p.category <> 'grocery' OR p.expiry_date >= CURDATE() - INTERVAL 1 DAY)`;

// Average stars by store, from every star given. Stores with too few rated orders are left out.
async function storeRatings(vendorId, minimum = config.minRatingsShown) {
  const topics = ['pickup', 'service', 'quality', 'quantity'];
  const [rows] = await pool.execute(
    `SELECT vendor_id, COUNT(*) AS n, ${topics.map(t => `SUM(${t}_stars) AS ${t}_sum, COUNT(${t}_stars) AS ${t}_n`).join(', ')}
     FROM ratings ${vendorId ? 'WHERE vendor_id = ?' : ''} GROUP BY vendor_id HAVING n >= ?`, [...(vendorId ? [vendorId] : []), minimum]);
  const oneDecimal = (sum, n) => (n ? Math.round(sum / n * 10) / 10 : null);
  return new Map(rows.map(row => {
    const total = suffix => topics.reduce((sum, t) => sum + Number(row[`${t}_${suffix}`] || 0), 0);
    return [row.vendor_id, {
      average: oneDecimal(total('sum'), total('n')), count: Number(row.n),
      ...Object.fromEntries(topics.map(t => [t, oneDecimal(Number(row[`${t}_sum`]), Number(row[`${t}_n`]))]))
    }];
  }));
}

const withRating = (items, ratings) => items.map(i => ({ ...i, vendorRating: ratings.get(i.vendorId) || null }));

async function listBoxes({ vendorId } = {}) {
  const params = [new Date()];
  if (vendorId) params.push(vendorId);
  const [rows] = await pool.execute(
    `${BOX_SELECT} WHERE ${BOX_LIVE} ${vendorId ? 'AND v.id = ?' : ''} ORDER BY mb.pickup_end_time LIMIT 200`, params);
  return withRating(rows.map(toBox), await storeRatings(vendorId));
}

async function listProducts({ vendorId } = {}) {
  const params = [new Date()];
  if (vendorId) params.push(vendorId);
  const [rows] = await pool.execute(
    `${PRODUCT_SELECT} WHERE ${PRODUCT_LIVE} ${vendorId ? 'AND v.id = ?' : ''} ORDER BY p.created_at DESC LIMIT 200`, params);
  return withRating(rows.filter(row => freshEnough(row) && stillOpen(row)).map(toProduct), await storeRatings(vendorId));
}

async function listStores({ vendorId } = {}) {
  const params = [new Date()];
  if (vendorId) params.push(vendorId);
  const [rows] = await pool.execute(
    `SELECT v.id AS vendor_id, ${VENDOR_COLUMNS}, v.business_contact, v.accepts_mystery_boxes,
       (SELECT COALESCE(SUM(mb.quantity), 0) FROM mystery_boxes mb
        WHERE mb.vendor_id = v.id AND v.accepts_mystery_boxes = TRUE AND mb.is_active = TRUE
          AND mb.quantity > 0 AND mb.pickup_end_time > ?) AS boxes_left
     FROM vendors v WHERE v.is_verified = TRUE AND v.approved_at IS NOT NULL AND v.suspended_at IS NULL AND v.business_name IS NOT NULL
     ${vendorId ? 'AND v.id = ?' : ''} ORDER BY v.business_name LIMIT 200`, params);
  const ratings = await storeRatings(vendorId);
  return rows.map(row => {
    const v = vendorFields(row);
    return {
      id: v.vendorId, name: v.vendorName, type: v.vendorType, logo: v.vendorLogo, address: v.address,
      contact: row.business_contact, closingTime: v.closingTime, lat: v.lat, lng: v.lng,
      boxesLeft: Number(row.boxes_left), rating: ratings.get(v.vendorId) || null
    };
  });
}

// Loads one item whether or not it is still on sale, and says if it can be bought now.
async function loadItem(db, type, id, { lock = false } = {}) {
  const isBox = type === 'mystery_box';
  const [rows] = await db.execute(
    isBox ? `SELECT mb.id FROM mystery_boxes mb WHERE mb.id = ? ${lock ? 'FOR UPDATE' : ''}`
      : `SELECT p.id FROM products p WHERE p.id = ? ${lock ? 'FOR UPDATE' : ''}`, [id]);
  if (!rows.length) return null;
  const [full] = await db.execute(isBox ? `${BOX_SELECT} WHERE mb.id = ?` : `${PRODUCT_SELECT} WHERE p.id = ?`, [id]);
  if (!full.length) return null;
  const [live] = await db.execute(
    isBox ? `SELECT 1 FROM mystery_boxes mb JOIN vendors v ON v.id = mb.vendor_id WHERE mb.id = ? AND ${BOX_LIVE}`
      : `SELECT 1 ${PRODUCT_FROM} WHERE p.id = ? AND ${PRODUCT_LIVE}`,
    [id, new Date()]);
  return { ...(isBox ? toBox(full[0]) : toProduct(full[0])), available: live.length === 1 && (isBox || (freshEnough(full[0]) && stillOpen(full[0]))) };
}

module.exports = { isDineIn, clockTime, isGrocery, freshEnough, listBoxes, listProducts, listStores, storeRatings, loadItem, toCents, productPriceCents, savePercent };
