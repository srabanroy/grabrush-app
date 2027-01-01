// What a product may contain. The product form and the spreadsheet upload check items with the same rules.
const { body } = require('express-validator');
const { executeQuery } = require('../database');
const config = require('./config');
const { isGrocery, freshEnough } = require('./listings');
const { validTimeZone, isCalendarDate } = require('./dates');
const { removePhoto } = require('./uploads');

// Browsers send pickup times as UTC. An empty value clears the time.
function toDate(value) {
  return value ? new Date(value) : null;
}

const isImageUrl = value => /^https?:\/\//i.test(value);

function pickupWindowError(start, end) {
  if (start && end && new Date(end) <= new Date(start)) return 'Pickup must end after it starts';
  return null;
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

// A percentage between `low` and `high`. Either can be the name of a business rule, which is read on each request.
const percentBetween = (low, high, name) => value => {
  const [min, max] = [low, high].map(limit => (typeof limit === 'string' ? config[limit] : limit));
  const n = ['number', 'string'].includes(typeof value) && String(value).trim() !== '' ? Number(value) : NaN;
  if (!(n >= min && n <= max)) throw new Error(`${name} must be between ${min} and ${max} percent`);
  return true;
};

const extraRules = [
  body('brand').optional({ nullable: true }).isString().trim().isLength({ max: 100 }).withMessage('Brand is too long'),
  body('size').optional({ nullable: true }).isString().trim().isLength({ max: 60 }).withMessage('Size is too long'),
  body('grocery_type').optional({ nullable: true }).isString().trim().isLength({ max: 60 }).withMessage('Aisle is too long'),
  body('product_type').optional({ nullable: true }).isString().trim().isLength({ max: 60 }).withMessage('Product type is too long'),
  body('expiry_date').optional({ checkFalsy: true }).custom(isCalendarDate).withMessage('Expiry date is not valid'),
  body('dine_in_enabled').optional().isBoolean(),
  body('dine_in_start').optional({ checkFalsy: true }).matches(CLOCK).withMessage('Dine-in start time is not valid'),
  body('dine_in_end').optional({ checkFalsy: true }).matches(CLOCK).withMessage('Dine-in end time is not valid'),
  body('service_charge_percent').optional({ checkFalsy: true }).custom(percentBetween(0, 'maxServicePercent', 'Service charge'))
];

// Says what is wrong with the dine-in settings, or null. The product may mix saved and new values.
function dineInError(product) {
  if (!normalizeBoolean(product.dine_in_enabled)) return null;
  if (isGrocery(product)) return 'Groceries can\'t be dine-in';
  if (!product.dine_in_start || !product.dine_in_end) return 'Set the dine-in hours';
  if (String(product.dine_in_end).slice(0, 5) <= String(product.dine_in_start).slice(0, 5)) return 'Dine-in must end after it starts';
  if (Number(product.service_charge_percent ?? config.minServicePercent) < config.minServicePercent) return `Dine-in items need a service charge of at least ${config.minServicePercent}%`;
  return null;
}

const storeType = async vendorId => (await executeQuery('SELECT business_type FROM vendors WHERE id = ?', [vendorId])).data?.[0]?.business_type;

// Grocery stores list only groceries; restaurants list everything else. Says what is wrong, or null.
function kindError(product, businessType) {
  if (businessType === 'grocery' && !isGrocery(product)) return 'Grocery stores can only list groceries';
  if (businessType !== 'grocery' && isGrocery(product)) return 'Restaurants can\'t list groceries';
  return null;
}

// Says what stops a grocery item from being listed, or null.
function groceryError(product, timeZone) {
  if (!isGrocery(product)) return null;
  if (!product.brand) return 'Brand is required for groceries';
  if (!product.expiry_date) return 'Expiry date is required for groceries';
  if (!freshEnough(product, timeZone)) return `Groceries must have at least ${config.minGroceryExpiryHours} hours left before they expire`;
  return null;
}

// The browser tells us the store's time zone, which decides what "today" is there.
async function storeTimeZone(vendorId, sent) {
  const zone = validTimeZone(sent);
  if (zone) {
    await executeQuery('UPDATE vendors SET time_zone = ? WHERE id = ?', [zone, vendorId]);
    return zone;
  }
  const result = await executeQuery('SELECT time_zone FROM vendors WHERE id = ?', [vendorId]);
  return result.success && result.data.length ? result.data[0].time_zone : null;
}

function normalizeBoolean(value) {
  return value === true || value === 'true' || value === '1' || value === 1;
}

// Removes a product's old photo, unless something else still shows it.
async function removeUnusedPhoto(url) {
  if (!url) return;
  const used = await executeQuery(
    'SELECT 1 FROM products WHERE image_url = ? UNION ALL SELECT 1 FROM mystery_boxes WHERE image_url = ? UNION ALL SELECT 1 FROM vendors WHERE logo_url = ? LIMIT 1', [url, url, url]);
  if (used.success && !used.data.length) removePhoto(url);
}

// A new product.
const createRules = [
  body('name').trim().notEmpty().withMessage('Name is required').bail().isLength({ min: 2 }).withMessage('Name must be at least 2 characters'),
  body('price').notEmpty().withMessage('Price is required').bail().isFloat({ gt: 0 }).withMessage('Price must be a positive number'),
  body('quantity').optional({ checkFalsy: true }).isInt({ min: 0 }).withMessage('Quantity must be a non-negative integer'),
  body('discount').optional({ checkFalsy: true }).custom(percentBetween(0, 'maxDiscountPercent', 'Discount')),
  body('is_premium').optional().isBoolean(),
  body('enable_today').optional().isBoolean(),
  body('pickup_start_time').optional({ checkFalsy: true }).isISO8601(),
  body('pickup_end_time').optional({ checkFalsy: true }).isISO8601(),
  ...extraRules
];

module.exports = {
  toDate, isImageUrl, pickupWindowError, CLOCK, percentBetween, extraRules, createRules,
  dineInError, storeType, kindError, groceryError, storeTimeZone, normalizeBoolean, removeUnusedPhoto
};
