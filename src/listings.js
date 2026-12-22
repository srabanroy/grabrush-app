// What customers can buy: vendors' real mystery boxes and products, priced on the server.
const { pool } = require('../database');

const toCents = value => Math.round(Number(value) * 100);

function savePercent(originalCents, priceCents) {
  if (!originalCents || originalCents <= priceCents) return 0;
  return Math.round((1 - priceCents / originalCents) * 100);
}

// A product's discount is a percentage off its price.
function productPriceCents(product) {
  const percent = Math.min(Math.max(Number(product.discount) || 0, 0), 100);
  return Math.round(toCents(product.price) * (1 - percent / 100));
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
  const originalCents = toCents(row.price);
  const priceCents = productPriceCents(row);
  return {
    type: 'product',
    id: row.id,
    name: row.name,
    description: row.description,
    image: row.image_url,
    category: row.category,
    isPremium: !!row.is_premium,
    today: !!row.enable_today,
    price: priceCents / 100,
    originalPrice: originalCents / 100,
    savePercent: savePercent(originalCents, priceCents),
    quantity: row.quantity,
    pickupStart: row.pickup_start_time,
    pickupEnd: row.pickup_end_time,
    ...vendorFields(row)
  };
}

const VENDOR_COLUMNS = `v.business_name, v.business_type, v.logo_url, v.location, v.closing_time, v.lat, v.lng`;
const BOX_SELECT = `SELECT mb.*, ${VENDOR_COLUMNS},
    (SELECT GROUP_CONCAT(p.name SEPARATOR '||') FROM mystery_box_items i JOIN products p ON p.id = i.product_id
     WHERE i.mystery_box_id = mb.id) AS contents
  FROM mystery_boxes mb JOIN vendors v ON v.id = mb.vendor_id`;
const PRODUCT_SELECT = `SELECT p.*, ${VENDOR_COLUMNS} FROM products p JOIN vendors v ON v.id = p.vendor_id`;
const BOX_LIVE = `v.is_verified = TRUE AND v.accepts_mystery_boxes = TRUE AND mb.is_active = TRUE
  AND mb.quantity > 0 AND mb.pickup_end_time > ?`;
const PRODUCT_LIVE = `v.is_verified = TRUE AND p.quantity > 0 AND (p.pickup_end_time IS NULL OR p.pickup_end_time > ?)`;

async function listBoxes({ vendorId } = {}) {
  const params = [new Date()];
  if (vendorId) params.push(vendorId);
  const [rows] = await pool.execute(
    `${BOX_SELECT} WHERE ${BOX_LIVE} ${vendorId ? 'AND v.id = ?' : ''} ORDER BY mb.pickup_end_time LIMIT 200`, params);
  return rows.map(toBox);
}

async function listProducts({ vendorId } = {}) {
  const params = [new Date()];
  if (vendorId) params.push(vendorId);
  const [rows] = await pool.execute(
    `${PRODUCT_SELECT} WHERE ${PRODUCT_LIVE} ${vendorId ? 'AND v.id = ?' : ''} ORDER BY p.created_at DESC LIMIT 200`, params);
  return rows.map(toProduct);
}

async function listStores({ vendorId } = {}) {
  const params = [new Date()];
  if (vendorId) params.push(vendorId);
  const [rows] = await pool.execute(
    `SELECT v.id AS vendor_id, ${VENDOR_COLUMNS}, v.business_contact, v.accepts_mystery_boxes,
       (SELECT COALESCE(SUM(mb.quantity), 0) FROM mystery_boxes mb
        WHERE mb.vendor_id = v.id AND v.accepts_mystery_boxes = TRUE AND mb.is_active = TRUE
          AND mb.quantity > 0 AND mb.pickup_end_time > ?) AS boxes_left
     FROM vendors v WHERE v.is_verified = TRUE AND v.business_name IS NOT NULL
     ${vendorId ? 'AND v.id = ?' : ''} ORDER BY v.business_name LIMIT 200`, params);
  return rows.map(row => {
    const v = vendorFields(row);
    return {
      id: v.vendorId, name: v.vendorName, type: v.vendorType, logo: v.vendorLogo, address: v.address,
      contact: row.business_contact, closingTime: v.closingTime, lat: v.lat, lng: v.lng,
      boxesLeft: Number(row.boxes_left)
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
      : `SELECT 1 FROM products p JOIN vendors v ON v.id = p.vendor_id WHERE p.id = ? AND ${PRODUCT_LIVE}`,
    [id, new Date()]);
  return { ...(isBox ? toBox(full[0]) : toProduct(full[0])), available: live.length === 1 };
}

module.exports = { listBoxes, listProducts, listStores, loadItem, toCents, productPriceCents, savePercent };
