const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { body, validationResult } = require('express-validator');
const logger = require('./logger');
const { executeQuery, pool } = require('../database');
const config = require('./config');
const { isGrocery, freshEnough } = require('./listings');
const { validTimeZone, isCalendarDate, dateOnly } = require('./dates');
const { notify, listNotifications, markAllRead } = require('./notifications');

const router = express.Router();

// Middleware to ensure vendor session
function requireVendor(req, res, next) {
  if (!req.session.userId || req.session.userType !== 'vendor') {
    return res.status(403).json({ success: false, error: 'Vendor authentication required' });
  }
  next();
}

function sendVendorPage(res, filename){
  res.sendFile(path.join(__dirname, '..', 'public', filename));
}

const productUploadsDir = path.join(__dirname, '..', 'public', 'uploads', 'products');
fs.mkdirSync(productUploadsDir, { recursive: true });

const allowedProductImageMimeTypes = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif'
]);

const productImageStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, productUploadsDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.jpg';
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, `${uniqueSuffix}${ext}`);
  }
});

const uploadProductImage = multer({
  storage: productImageStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (allowedProductImageMimeTypes.has(file.mimetype)) {
      return cb(null, true);
    }
    cb(new Error('Only JPG, PNG, WEBP, and GIF images are allowed'));
  }
});

function handleProductImageUpload(req, res, next) {
  uploadProductImage.single('image_file')(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ success: false, error: 'Image must be 5 MB or smaller' });
    }
    return res.status(400).json({ success: false, error: err.message || 'Invalid image upload' });
  });
}

// Browsers send pickup times as UTC. An empty value clears the time.
function toDate(value) {
  return value ? new Date(value) : null;
}

const isImageUrl = value => /^(https?:\/\/|\/uploads\/)/i.test(value);

function pickupWindowError(start, end) {
  if (start && end && new Date(end) <= new Date(start)) return 'Pickup must end after it starts';
  return null;
}

const groceryRules = [
  body('brand').optional({ nullable: true }).isString().trim().isLength({ max: 100 }).withMessage('Brand is too long'),
  body('size').optional({ nullable: true }).isString().trim().isLength({ max: 60 }).withMessage('Size is too long'),
  body('grocery_type').optional({ nullable: true }).isString().trim().isLength({ max: 60 }).withMessage('Aisle is too long'),
  body('expiry_date').optional({ checkFalsy: true }).custom(isCalendarDate).withMessage('Expiry date is not valid')
];

// Says what stops a grocery item from being listed, or null.
function groceryError(product, timeZone) {
  if (!isGrocery(product)) return null;
  if (!product.brand) return 'Brand is required for groceries';
  if (!product.expiry_date) return 'Expiry date is required for groceries';
  if (!freshEnough(product, timeZone)) return `Groceries must have at least ${config.minGroceryExpiryDays} days left before they expire`;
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

// Orders a vendor should see: paid ones, including those the customer later cancelled.
const VISIBLE_ORDER = "o.status <> 'pending_payment' AND NOT (o.status = 'cancelled' AND o.cancelled_at IS NULL)";
const EARNING_ORDER = "status IN ('in_progress','ready','completed')";

function normalizeBoolean(value) {
  return value === true || value === 'true' || value === '1' || value === 1;
}

function removeUploadedFile(file) {
  if (!file || !file.path) return;
  fs.promises.unlink(file.path).catch(() => {});
}

function removeLocalProductImage(imageUrl) {
  if (!imageUrl || typeof imageUrl !== 'string' || !imageUrl.startsWith('/uploads/products/')) return;
  const imagePath = path.join(__dirname, '..', 'public', imageUrl.replace(/^\//, ''));
  fs.promises.unlink(imagePath).catch(() => {});
}
router.get('/dashboard', requireVendor, (req, res) => sendVendorPage(res, 'vendor-dashboard.html'));
router.get('/orders-page', requireVendor, (req, res) => sendVendorPage(res, 'vendor-orders.html'));
router.get('/products-page', requireVendor, (req, res) => sendVendorPage(res, 'vendor-products.html'));
router.get('/product-edit', requireVendor, (req, res) => sendVendorPage(res, 'vendor-product-edit.html'));
router.get('/account', requireVendor, (req, res) => sendVendorPage(res, 'vendor-account.html'));
router.get('/products/new', requireVendor, (req, res) => sendVendorPage(res, 'vendor-product-new.html'));
router.get('/mystery-boxes/new', requireVendor, (req, res) => sendVendorPage(res, 'vendor-mystery-box-new.html'));
router.get('/schedule-offer', requireVendor, (req, res) => sendVendorPage(res, 'vendor-schedule-offer.html'));

// Create product
router.post('/products',
  requireVendor,
  handleProductImageUpload,
  [
    body('name').trim().notEmpty().withMessage('Name is required').bail().isLength({ min: 2 }).withMessage('Name must be at least 2 characters'),
    body('price').notEmpty().withMessage('Price is required').bail().isFloat({ gt: 0 }).withMessage('Price must be a positive number'),
    body('quantity').optional({ checkFalsy: true }).isInt({ min: 0 }).withMessage('Quantity must be a non-negative integer'),
    body('discount').optional({ checkFalsy: true }).isFloat({ min: 0, max: 95 }).withMessage('Discount must be between 0 and 95 percent'),
    body('is_premium').optional().isBoolean(),
    body('enable_today').optional().isBoolean(),
    body('pickup_start_time').optional({ checkFalsy: true }).isISO8601(),
    body('pickup_end_time').optional({ checkFalsy: true }).isISO8601(),
    ...groceryRules
  ],
  async (req, res) => {
    try {
      const vendorId = req.session.userId;
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        removeUploadedFile(req.file);
        return res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: errors.array().map(e => ({ field: e.path || e.param, message: e.msg }))
        });
      }

      const { image_url, name, description, category, quantity, price, discount, is_premium, pickup_start_time, pickup_end_time, enable_today } = req.body;
      const grocery = isGrocery(req.body);
      const { brand, size, grocery_type, expiry_date } = grocery ? req.body : {};
      const windowError = pickupWindowError(pickup_start_time, pickup_end_time)
        || groceryError(req.body, await storeTimeZone(vendorId, req.body.time_zone));
      if (windowError || (image_url && !isImageUrl(image_url))) {
        removeUploadedFile(req.file);
        return res.status(400).json({ success: false, error: windowError || 'Image URL must start with http:// or https://' });
      }
      const resolvedImageUrl = req.file ? `/uploads/products/${req.file.filename}` : (image_url || null);
      const insertQuery = `INSERT INTO products (vendor_id, image_url, name, description, category, quantity, price, discount, is_premium, pickup_start_time, pickup_end_time, enable_today, brand, size, grocery_type, expiry_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      const params = [vendorId, resolvedImageUrl, name, description || null, category || null, quantity !== undefined && quantity !== null && quantity !== '' ? quantity : 0, price, discount || 0, normalizeBoolean(is_premium) ? 1 : 0, toDate(pickup_start_time), toDate(pickup_end_time), normalizeBoolean(enable_today) ? 1 : 0,
        brand || null, size || null, grocery_type || null, expiry_date || null];
      const result = await executeQuery(insertQuery, params);
      if (!result.success) {
        removeUploadedFile(req.file);
        return res.status(500).json({ success: false, error: result.error });
      }
      const productResult = await executeQuery('SELECT * FROM products WHERE id = ?', [result.data.insertId]);
      res.status(201).json({ success: true, data: productResult.data[0] });
    } catch (error) {
      removeUploadedFile(req.file);
      logger.error('Create product error', error);
      res.status(500).json({ success: false, error: 'Failed to create product' });
    }
  }
);

// Update product
router.put('/products/:id', requireVendor, handleProductImageUpload, [
  body('image_url').optional({ nullable: true }).isString(),
  body('name').optional().isString().trim().isLength({ min: 2 }),
  body('price').optional().isFloat({ gt: 0 }),
  body('quantity').optional().isInt({ min: 0 }),
  body('discount').optional({ checkFalsy: true, nullable: true }).isFloat({ min: 0, max: 95 }).withMessage('Discount must be between 0 and 95 percent'),
  body('is_premium').optional().isBoolean(),
  body('enable_today').optional().isBoolean(),
  body('pickup_start_time').optional({ checkFalsy: true }).isISO8601(),
  body('pickup_end_time').optional({ checkFalsy: true }).isISO8601(),
  ...groceryRules
], async (req, res) => {
  try {
    const vendorId = req.session.userId; const productId = req.params.id;
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      removeUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array().map(e => ({ field: e.path || e.param, message: e.msg }))
      });
    }
    const verify = await executeQuery('SELECT id, image_url, category, brand, expiry_date FROM products WHERE id = ? AND vendor_id = ?', [productId, vendorId]);
    if(!verify.success || verify.data.length === 0) {
      removeUploadedFile(req.file);
      return res.status(404).json({ success:false, error:'Product not found' });
    }
    const existingProduct = verify.data[0];
    let windowError = pickupWindowError(req.body.pickup_start_time, req.body.pickup_end_time);
    if (!windowError && ['category', 'brand', 'expiry_date'].some(f => req.body[f] !== undefined)) {
      windowError = groceryError({ ...existingProduct, ...req.body }, await storeTimeZone(vendorId, req.body.time_zone));
    }
    if (windowError || (req.body.image_url && !isImageUrl(req.body.image_url))) {
      removeUploadedFile(req.file);
      return res.status(400).json({ success: false, error: windowError || 'Image URL must start with http:// or https://' });
    }
    const fields = ['name','description','category','quantity','price','discount','is_premium','pickup_start_time','pickup_end_time','enable_today','brand','size','grocery_type','expiry_date'];
    const updates = []; const params = [];
    fields.forEach(f => {
      if(req.body[f] !== undefined) {
        updates.push(`${f} = ?`);
        if (f === 'is_premium' || f === 'enable_today') params.push(normalizeBoolean(req.body[f]) ? 1 : 0);
        else if (f === 'pickup_start_time' || f === 'pickup_end_time') params.push(toDate(req.body[f]));
        else if (f === 'discount') params.push(req.body[f] || 0);
        else if (['brand','size','grocery_type','expiry_date'].includes(f)) params.push(req.body[f] || null);
        else params.push(req.body[f]);
      }
    });
    let nextImageUrl;
    if (req.file) nextImageUrl = `/uploads/products/${req.file.filename}`;
    else if (req.body.image_url !== undefined) nextImageUrl = req.body.image_url || null;
    if (nextImageUrl !== undefined) {
      updates.push('image_url = ?');
      params.push(nextImageUrl);
    }
    if(updates.length === 0) return res.json({ success:true, data:{ id: productId } });
    params.push(productId);
    const q = `UPDATE products SET ${updates.join(', ')} WHERE id = ?`;
    const upd = await executeQuery(q, params);
    if(!upd.success) {
      removeUploadedFile(req.file);
      return res.status(500).json({ success:false, error:upd.error });
    }
    const fresh = await executeQuery('SELECT * FROM products WHERE id = ?', [productId]);
    if (nextImageUrl !== undefined && nextImageUrl !== existingProduct.image_url) {
      removeLocalProductImage(existingProduct.image_url);
    }
    res.json({ success:true, data:fresh.data[0] });
  } catch(err){
    removeUploadedFile(req.file);
    logger.error('Update product error', err);
    res.status(500).json({ success:false, error:'Failed to update product' });
  }
});

// Delete product
router.delete('/products/:id', requireVendor, async (req, res) => {
  try {
    const vendorId = req.session.userId; const productId = req.params.id;
    const verify = await executeQuery('SELECT id, image_url FROM products WHERE id = ? AND vendor_id = ?', [productId, vendorId]);
    if(!verify.success || verify.data.length === 0) return res.status(404).json({ success:false, error:'Product not found' });
    const del = await executeQuery('DELETE FROM products WHERE id = ?', [productId]);
    if(!del.success) return res.status(500).json({ success:false, error:del.error });
    removeLocalProductImage(verify.data[0].image_url);
    res.json({ success:true, data:{ id: productId, deleted:true } });
  } catch(err){
    logger.error('Delete product error', err);
    res.status(500).json({ success:false, error:'Failed to delete product' });
  }
});

// List products
router.get('/products', requireVendor, async (req, res) => {
  try {
    const vendorId = req.session.userId;
    const result = await executeQuery('SELECT * FROM products WHERE vendor_id = ? ORDER BY created_at DESC', [vendorId]);
    if (!result.success) return res.status(500).json({ success: false, error: result.error });
    res.json({ success: true, data: result.data });
  } catch (error) {
    logger.error('List products error', error);
    res.status(500).json({ success: false, error: 'Failed to list products' });
  }
});

// Unified catalog (products + mystery boxes) with filters
router.get('/catalog', requireVendor, async (req, res) => {
  try {
    const vendorId = req.session.userId; const filter = (req.query.filter || 'all').toLowerCase();
    const productsResult = await executeQuery('SELECT id, image_url, name, description, category, brand, size, expiry_date, price, discount, quantity, is_premium, enable_today, created_at FROM products WHERE vendor_id = ? ORDER BY created_at DESC', [vendorId]);
    const boxesResult = await executeQuery('SELECT id, title, description, image_url, price, original_price, quantity, is_active, pickup_start_time, pickup_end_time, created_at FROM mystery_boxes WHERE vendor_id = ? ORDER BY created_at DESC', [vendorId]);
    if(!productsResult.success || !boxesResult.success) return res.status(500).json({ success:false, error:'Failed to load catalog' });
    const timeZone = await storeTimeZone(vendorId);
    let items = [];
    items.push(...productsResult.data.map(p => ({ id:p.id, image_url:p.image_url, name:p.name, description:p.description, price:p.price, discount:p.discount, quantity:p.quantity, is_premium: !!p.is_premium, enable_today: !!p.enable_today, brand:p.brand, size:p.size, fresh_until: isGrocery(p) ? dateOnly(p.expiry_date) : null, blocked: groceryError(p, timeZone), type:'product', created_at:p.created_at })));
    items.push(...boxesResult.data.map(b => ({ ...b, is_active: !!b.is_active, type:'mystery_box' })));
    if(filter === 'mystery') items = items.filter(i => i.type === 'mystery_box');
    else if(filter === 'premium') items = items.filter(i => i.type === 'product' && i.is_premium);
    else if(filter === 'discounted') items = items.filter(i => i.type === 'product' && Number(i.discount) > 0);
    res.json({ success:true, data: items });
  } catch(err){
    logger.error('Catalog load error', err);
    res.status(500).json({ success:false, error:'Failed to load catalog' });
  }
});

// Create mystery box
router.post('/mystery-boxes',
  requireVendor,
  [
    body('product_ids').isArray({ min: 1 }).withMessage('Choose at least one product for the box'),
    body('title').optional({ checkFalsy: true }).trim().isLength({ max: 200 }).withMessage('Title is too long'),
    body('description').trim().notEmpty().withMessage('Add a short description').bail().isLength({ max: 500 }).withMessage('Description is too long'),
    body('price').isFloat({ gt: 0 }).withMessage('Price must be more than 0'),
    body('original_price').isFloat({ gt: 0 }).withMessage('Original value must be more than 0'),
    body('quantity').isInt({ min: 1 }).withMessage('Quantity must be at least 1'),
    body('pickup_start_time').isISO8601().withMessage('Pickup start is required'),
    body('pickup_end_time').isISO8601().withMessage('Pickup end is required'),
    body('image_url').optional({ checkFalsy: true }).custom(isImageUrl).withMessage('Image URL must start with http:// or https://')
  ],
  async (req, res) => {
    try {
      const vendorId = req.session.userId;
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ success: false, error: errors.array()[0].msg, details: errors.array() });
      const { title, description, product_ids, price, original_price, quantity, pickup_start_time, pickup_end_time, image_url } = req.body;
      const windowError = pickupWindowError(pickup_start_time, pickup_end_time)
        || (new Date(pickup_end_time) <= new Date() ? 'Pickup end must be in the future' : null)
        || (Number(price) >= Number(original_price) ? 'Box price must be lower than its original value' : null);
      if (windowError) return res.status(400).json({ success: false, error: windowError });

      const items = product_ids.map(p => ({ id: Number(p && p.id !== undefined ? p.id : p), quantity: Number(p && p.quantity) || 1 }));
      const ids = [...new Set(items.map(i => i.id))];
      const owned = await executeQuery(`SELECT id FROM products WHERE vendor_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [vendorId, ...ids]);
      if (!owned.success || owned.data.length !== ids.length) return res.status(400).json({ success: false, error: 'Choose products from your own catalog' });

      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const [boxInsert] = await connection.execute(`INSERT INTO mystery_boxes (vendor_id, title, description, price, original_price, quantity, pickup_start_time, pickup_end_time, image_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [vendorId, title || null, description, price, original_price, quantity, toDate(pickup_start_time), toDate(pickup_end_time), image_url || null]);
        const boxId = boxInsert.insertId;
        if (!boxId) throw new Error('Failed to insert mystery box');
        const placeholders = items.map(() => '(?,?,?)').join(',');
        await connection.execute(`INSERT INTO mystery_box_items (mystery_box_id, product_id, quantity) VALUES ${placeholders}`, items.flatMap(i => [boxId, i.id, i.quantity]));
        const fetchQuery = `SELECT mb.*, GROUP_CONCAT(p.name) AS product_names FROM mystery_boxes mb LEFT JOIN mystery_box_items mbi ON mb.id = mbi.mystery_box_id LEFT JOIN products p ON mbi.product_id = p.id WHERE mb.id = ? GROUP BY mb.id`;
        const [rows] = await connection.execute(fetchQuery, [boxId]);
        await connection.commit();
        res.status(201).json({ success: true, data: rows[0] });
      } catch (txErr) {
        await connection.rollback();
        logger.error('Transaction error creating mystery box', txErr);
        res.status(500).json({ success: false, error: 'Failed to create mystery box' });
      } finally {
        connection.release();
      }
    } catch (error) {
      logger.error('Create mystery box error', error);
      res.status(500).json({ success: false, error: 'Failed to create mystery box' });
    }
  }
);

// Turn all of the vendor's mystery boxes on or off
router.get('/mystery-boxes/status', requireVendor, async (req, res) => {
  const result = await executeQuery('SELECT accepts_mystery_boxes FROM vendors WHERE id = ?', [req.session.userId]);
  if (!result.success || !result.data.length) return res.status(500).json({ success: false, error: 'Failed to load status' });
  res.json({ success: true, enabled: !!result.data[0].accepts_mystery_boxes });
});

router.put('/mystery-boxes/status', requireVendor, async (req, res) => {
  if (typeof req.body.enabled !== 'boolean') return res.status(400).json({ success: false, error: 'enabled must be true or false' });
  const result = await executeQuery('UPDATE vendors SET accepts_mystery_boxes = ? WHERE id = ?', [req.body.enabled ? 1 : 0, req.session.userId]);
  if (!result.success) return res.status(500).json({ success: false, error: 'Failed to update status' });
  res.json({ success: true, enabled: req.body.enabled });
});

// Pause, resume or restock one mystery box
router.put('/mystery-boxes/:id', requireVendor, [
  body('is_active').optional().isBoolean({ strict: true }),
  body('quantity').optional().isInt({ min: 0 })
], async (req, res) => {
  if (!validationResult(req).isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed' });
  const updates = []; const params = [];
  if (req.body.is_active !== undefined) { updates.push('is_active = ?'); params.push(req.body.is_active ? 1 : 0); }
  if (req.body.quantity !== undefined) { updates.push('quantity = ?'); params.push(Number(req.body.quantity)); }
  if (!updates.length) return res.status(400).json({ success: false, error: 'Nothing to update' });
  const result = await executeQuery(`UPDATE mystery_boxes SET ${updates.join(', ')} WHERE id = ? AND vendor_id = ?`, [...params, req.params.id, req.session.userId]);
  if (!result.success) return res.status(500).json({ success: false, error: 'Failed to update mystery box' });
  if (!result.data.affectedRows) return res.status(404).json({ success: false, error: 'Mystery box not found' });
  res.json({ success: true });
});

// Vendor notifications (new orders, cancellations, low stock)
router.get('/notifications', requireVendor, async (req, res) => {
  try {
    res.json({ success: true, notifications: await listNotifications('vendor', req.session.userId) });
  } catch (error) {
    logger.error('Vendor notifications error', error);
    res.status(500).json({ success: false, error: 'Failed to load notifications' });
  }
});

router.post('/notifications/read', requireVendor, async (req, res) => {
  await markAllRead('vendor', req.session.userId);
  res.json({ success: true });
});

// List mystery boxes
router.get('/mystery-boxes', requireVendor, async (req, res) => {
  try {
    const vendorId = req.session.userId;
    const query = `SELECT mb.*, COUNT(mbi.id) AS item_count FROM mystery_boxes mb LEFT JOIN mystery_box_items mbi ON mb.id = mbi.mystery_box_id WHERE mb.vendor_id = ? GROUP BY mb.id ORDER BY mb.created_at DESC`;
    const result = await executeQuery(query, [vendorId]);
    if (!result.success) return res.status(500).json({ success: false, error: result.error });
    res.json({ success: true, data: result.data });
  } catch (error) {
    logger.error('List mystery boxes error', error);
    res.status(500).json({ success: false, error: 'Failed to list mystery boxes' });
  }
});

// Dashboard metrics
router.get('/dashboard/metrics', requireVendor, async (req, res) => {
  try {
    const vendorId = req.session.userId;
    // "Today" starts at the vendor's own midnight, which the browser sends.
    const since = new Date(req.query.since);
    const startOfDay = Number.isNaN(since.getTime()) ? new Date(new Date().setUTCHours(0, 0, 0, 0)) : since;
    const [today, ready, completed] = await Promise.all([
      executeQuery(`SELECT COUNT(*) AS count FROM orders WHERE vendor_id = ? AND ${EARNING_ORDER} AND created_at >= ?`, [vendorId, startOfDay]),
      executeQuery("SELECT COUNT(*) AS count FROM orders WHERE vendor_id = ? AND status = 'ready'", [vendorId]),
      executeQuery("SELECT COUNT(*) AS count FROM orders WHERE vendor_id = ? AND status = 'completed'", [vendorId])
    ]);
    if (!today.success || !ready.success || !completed.success) return res.status(500).json({ success: false, error: 'Failed to compute metrics' });
    res.json({ success: true, data: { todaysOrders: today.data[0].count, readyOrders: ready.data[0].count, completedOrders: completed.data[0].count } });
  } catch (error) {
    logger.error('Dashboard metrics error', error);
    res.status(500).json({ success: false, error: 'Failed to load metrics' });
  }
});

// Recent orders
router.get('/orders', requireVendor, async (req, res) => {
  try {
    const vendorId = req.session.userId;
    const rawLimit = parseInt(req.query.limit, 10);
    const safeLimit = Number.isInteger(rawLimit) && rawLimit > 0 && rawLimit <= 200 ? rawLimit : 20;
    // Inline limit to avoid prepared statement issues with LIMIT ? on some MySQL versions
    const ordersQuery = `SELECT o.id, o.price, o.quantity, o.description, o.pickup_start_time, o.pickup_end_time, o.status, o.order_type, o.created_at,
      COALESCE(o.item_name, CASE WHEN o.order_type = 'mystery_box' THEN mb.title ELSE p.name END) AS item_title,
      CASE WHEN o.order_type = 'mystery_box' THEN (
        SELECT GROUP_CONCAT(DISTINCT prod.name SEPARATOR ', ')
        FROM mystery_box_items mbi2 JOIN products prod ON prod.id = mbi2.product_id
        WHERE mbi2.mystery_box_id = o.mystery_box_id
      ) ELSE NULL END AS mystery_box_product_names
      FROM orders o
      LEFT JOIN mystery_boxes mb ON o.mystery_box_id = mb.id
      LEFT JOIN products p ON o.product_id = p.id
      WHERE o.vendor_id = ? AND ${VISIBLE_ORDER}
      ORDER BY o.created_at DESC
      LIMIT ${safeLimit}`;
    const result = await executeQuery(ordersQuery, [vendorId]);
    if (!result.success) return res.status(500).json({ success: false, error: result.error });
    res.json({ success: true, data: result.data });
  } catch (error) {
    logger.error('List orders error', error);
    res.status(500).json({ success: false, error: 'Failed to list orders' });
  }
});

// Update order status
router.put('/orders/:id/status', requireVendor, async (req, res) => {
  try {
    const vendorId = req.session.userId; const orderId = req.params.id; const { status } = req.body;
    const allowed = ['in_progress', 'ready', 'completed'];
    if (!allowed.includes(status)) return res.status(400).json({ success: false, error: 'Invalid status value' });
    const verifyResult = await executeQuery('SELECT id, user_id, status FROM orders WHERE id = ? AND vendor_id = ?', [orderId, vendorId]);
    if (!verifyResult.success || verifyResult.data.length === 0) return res.status(404).json({ success: false, error: 'Order not found' });
    const updateResult = await executeQuery(`UPDATE orders SET status = ? WHERE id = ? AND ${EARNING_ORDER}`, [status, orderId]);
    if (!updateResult.success) return res.status(500).json({ success: false, error: updateResult.error });
    if (!updateResult.data.affectedRows) return res.status(409).json({ success: false, error: 'This order was cancelled' });
    if (status === 'ready' && verifyResult.data[0].user_id && verifyResult.data[0].status !== 'ready') {
      await notify('customer', verifyResult.data[0].user_id, { title: `Order #${orderId} is ready for pickup`, link: '/my-orders' });
    }
    res.json({ success: true, data: { id: orderId, status } });
  } catch (error) {
    logger.error('Update order status error', error);
    res.status(500).json({ success: false, error: 'Failed to update order status' });
  }
});

// Create scheduled offers
router.post('/scheduled-offers', requireVendor, [
  body('offers').isArray({ min: 1 }).withMessage('offers must be non-empty array'),
  body('offers.*.product_id').isInt().withMessage('product_id must be integer'),
  body('offers.*.offer_date').matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('offer_date must be in YYYY-MM-DD format'),
  body('offers.*.offer_start_time').matches(/^([0-1][0-9]|2[0-3]):[0-5][0-9]$/).withMessage('offer_start_time must be valid time'),
  body('offers.*.offer_end_time').matches(/^([0-1][0-9]|2[0-3]):[0-5][0-9]$/).withMessage('offer_end_time must be valid time'),
  body('offers.*.discount_enabled').optional({ nullable: true }).isBoolean(),
  body('offers.*.discount_type').optional({ nullable: true }).isIn(['fixed_price', 'percentage']),
  body('offers.*.new_price').optional({ nullable: true }).isFloat({ min: 0 }),
  body('offers.*.discount_percentage').optional({ nullable: true }).isFloat({ min: 0, max: 100 }),
  body('offers.*.is_recurring').optional({ nullable: true }).isBoolean()
], async (req, res) => {
  try {
    const vendorId = req.session.userId;
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });

    const { offers } = req.body;
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      for (const offer of offers) {
        // Verify product belongs to vendor
        const productCheck = await connection.execute('SELECT id FROM products WHERE id = ? AND vendor_id = ?', [offer.product_id, vendorId]);
        if (productCheck[0].length === 0) {
          await connection.rollback();
          return res.status(403).json({ success: false, error: `Product ${offer.product_id} not found or does not belong to vendor` });
        }

        // Normalize values (avoid undefined which breaks prepared statements)
        const discountType = offer.discount_type || 'fixed_price';
        const discountEnabled = offer.discount_enabled !== false;
        // Normalize numeric inputs (avoid empty string / undefined)
        const rawNewPrice = offer.new_price;
        const rawPct = offer.discount_percentage;
        const newPrice = discountType === 'fixed_price'
          ? (rawNewPrice === '' || rawNewPrice === undefined || rawNewPrice === null ? null : Number(rawNewPrice))
          : null;
        const discountPct = discountType === 'percentage'
          ? (rawPct === '' || rawPct === undefined || rawPct === null ? null : Number(rawPct))
          : null;
        const startTime = offer.offer_start_time || '00:00';
        const endTime = offer.offer_end_time || '23:59';

        // Additional guard: if discount enabled and fixed price chosen but no newPrice provided -> validation error
        if (discountEnabled && discountType === 'fixed_price' && newPrice === null) {
          await connection.rollback();
          return res.status(400).json({ success: false, error: `Missing new_price for product ${offer.product_id}` });
        }
        if (discountEnabled && discountType === 'percentage' && (discountPct === null || isNaN(discountPct))) {
          await connection.rollback();
          return res.status(400).json({ success: false, error: `Missing discount_percentage for product ${offer.product_id}` });
        }

        try {
        await connection.execute(
          `INSERT INTO scheduled_offers (vendor_id, product_id, offer_date, offer_start_time, offer_end_time, discount_enabled, discount_type, new_price, discount_percentage, is_recurring) 
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            vendorId,
            offer.product_id,
            offer.offer_date,
            startTime,
            endTime,
            discountEnabled ? 1 : 0,
            discountType,
            newPrice,
            discountPct,
            offer.is_recurring ? 1 : 0
          ]
        );
        } catch (innerErr) {
          logger.error('Scheduled offer insert failed', { message: innerErr.message, product_id: offer.product_id, params: { startTime, endTime, discountEnabled, discountType, newPrice, discountPct } });
          throw innerErr; // triggers outer catch for rollback
        }
      }

      await connection.commit();
      res.status(201).json({ success: true, message: `${offers.length} offer(s) scheduled successfully` });
    } catch (txErr) {
      await connection.rollback();
      logger.error('Transaction error creating scheduled offers', txErr);
      res.status(500).json({ success: false, error: 'Failed to create scheduled offers' });
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('Create scheduled offers error', error);
    res.status(500).json({ success: false, error: 'Failed to create scheduled offers' });
  }
});

// List scheduled offers
router.get('/scheduled-offers', requireVendor, async (req, res) => {
  try {
    const vendorId = req.session.userId;
    const query = `SELECT so.*, p.name AS product_name, p.price AS original_price 
                   FROM scheduled_offers so 
                   JOIN products p ON so.product_id = p.id 
                   WHERE so.vendor_id = ? 
                   ORDER BY so.offer_date DESC, so.offer_start_time ASC`;
    const result = await executeQuery(query, [vendorId]);
    if (!result.success) return res.status(500).json({ success: false, error: result.error });
    res.json({ success: true, data: result.data });
  } catch (error) {
    logger.error('List scheduled offers error', error);
    res.status(500).json({ success: false, error: 'Failed to list scheduled offers' });
  }
});

// Account summary (vendor info + stats)
router.get('/account/summary', requireVendor, async (req, res) => {
  try {
    const vendorId = req.session.userId;
    const vendorInfo = await executeQuery('SELECT id, business_name, email, location, business_contact, business_type, logo_url, lat, lng, closing_time FROM vendors WHERE id = ?', [vendorId]);
    if(!vendorInfo.success || vendorInfo.data.length === 0) return res.status(404).json({ success:false, error:'Vendor not found' });
    const [totalOrders, monthlyEarnings, pendingOrders] = await Promise.all([
      executeQuery(`SELECT COUNT(*) AS c FROM orders WHERE vendor_id = ? AND ${EARNING_ORDER}`, [vendorId]),
      executeQuery(`SELECT COALESCE(SUM(price),0) AS s FROM orders WHERE vendor_id = ? AND ${EARNING_ORDER} AND YEAR(created_at)=YEAR(CURDATE()) AND MONTH(created_at)=MONTH(CURDATE())`, [vendorId]),
      executeQuery("SELECT COUNT(*) AS c FROM orders WHERE vendor_id = ? AND status = 'in_progress'", [vendorId])
    ]);
    if(!totalOrders.success || !monthlyEarnings.success || !pendingOrders.success) return res.status(500).json({ success:false, error:'Failed to compute stats' });
    res.json({ success:true, data:{ vendor: vendorInfo.data[0], stats:{ totalOrders: totalOrders.data[0].c, monthlyEarnings: monthlyEarnings.data[0].s, pendingOrders: pendingOrders.data[0].c } } });
  } catch(err){
    logger.error('Account summary error', err);
    res.status(500).json({ success:false, error:'Failed to load account summary' });
  }
});

// Update what customers see about the store
router.put('/account', requireVendor, [
  body('location').trim().notEmpty().withMessage('Address is required').isLength({ max: 200 }),
  body('business_contact').trim().notEmpty().withMessage('Phone is required').isLength({ max: 20 }).withMessage('Phone is too long'),
  body('business_type').isIn(['restaurant', 'grocery']).withMessage('Choose restaurant or grocery'),
  body('closing_time').optional({ checkFalsy: true }).matches(/^([01]\d|2[0-3]):[0-5]\d$/).withMessage('Closing time is not valid'),
  body('logo_url').optional({ checkFalsy: true }).custom(isImageUrl).withMessage('Logo URL must start with http:// or https://'),
  body('lat').optional({ checkFalsy: true }).isFloat({ min: -90, max: 90 }).withMessage('Latitude is not valid'),
  body('lng').optional({ checkFalsy: true }).isFloat({ min: -180, max: 180 }).withMessage('Longitude is not valid')
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, error: errors.array()[0].msg });
  const { location, business_contact, business_type, closing_time, logo_url, lat, lng } = req.body;
  const hasPoint = lat !== undefined && lat !== null && lat !== '' && lng !== undefined && lng !== null && lng !== '';
  const result = await executeQuery(
    'UPDATE vendors SET location = ?, business_contact = ?, business_type = ?, closing_time = ?, logo_url = ?, lat = ?, lng = ? WHERE id = ?',
    [location, business_contact, business_type, closing_time || null, logo_url || null, hasPoint ? lat : null, hasPoint ? lng : null, req.session.userId]);
  if (!result.success) return res.status(500).json({ success: false, error: 'Failed to save' });
  res.json({ success: true });
});

module.exports = { router, requireVendor };