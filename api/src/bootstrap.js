const { executeQuery } = require('../database');
const logger = require('./logger');
const { ensureAdminSchema } = require('./adminSchema');

async function initDatabase() {
  logger.info('Initializing database schema...');

  // Users table
  await executeQuery(`CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100),
    email VARCHAR(100) UNIQUE NOT NULL,
    password VARCHAR(255),
    street VARCHAR(200),
    city VARCHAR(100),
    zip VARCHAR(20),
    phone VARCHAR(20),
    is_verified BOOLEAN DEFAULT FALSE,
    verification_token VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  logger.info('Users table ensured');

  // Idempotent column additions (MySQL pre-8 lacks IF NOT EXISTS for MODIFY ADD multiple times)
  // Use INFORMATION_SCHEMA to avoid parameter placeholder issues with SHOW COLUMNS
  async function columnExists(table, column) {
    const q = `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`;
    const check = await executeQuery(q, [table, column]);
    return check.success && check.data.length === 1;
  }
  async function getIsNullable(table, column) {
    const q = `SELECT IS_NULLABLE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`;
    const check = await executeQuery(q, [table, column]);
    if(check.success && check.data.length === 1) return check.data[0].IS_NULLABLE; // 'YES' | 'NO'
    return null;
  }
  async function ensureColumn(table, column, definition){
    const exists = await columnExists(table, column);
    if(!exists){
      await executeQuery(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
      logger.info(`Added column ${table}.${column}`);
    }
  }
  async function ensureModifyNullable(table, column, type){
    const exists = await columnExists(table, column);
    if(!exists) return; // nothing to modify yet
    const nullable = await getIsNullable(table, column);
    if(nullable === 'NO'){
      await executeQuery(`ALTER TABLE ${table} MODIFY COLUMN ${column} ${type} NULL`);
      logger.info(`Modified column ${table}.${column} to NULLABLE`);
    }
  }
  await ensureModifyNullable('users','name','VARCHAR(100)');
  await ensureModifyNullable('users','password','VARCHAR(255)');
  await ensureColumn('users','is_verified','is_verified BOOLEAN DEFAULT FALSE');
  await ensureColumn('users','verification_token','verification_token VARCHAR(255)');
  await ensureColumn('users','verification_expires','verification_expires DATETIME NULL');
  await ensureColumn('users','favorites','favorites TEXT NULL');
  await ensureColumn('users','cart','cart TEXT NULL');
  await ensureColumn('users','avatar_url','avatar_url VARCHAR(500) NULL');
  await ensureColumn('users','reset_token','reset_token VARCHAR(255) NULL');
  await ensureColumn('users','reset_expires','reset_expires DATETIME NULL');

  // Vendors table
  await executeQuery(`CREATE TABLE IF NOT EXISTS vendors (
    id INT AUTO_INCREMENT PRIMARY KEY,
    business_name VARCHAR(200),
    email VARCHAR(100) UNIQUE NOT NULL,
    password VARCHAR(255),
    location VARCHAR(200),
    business_contact VARCHAR(20),
    is_verified BOOLEAN DEFAULT FALSE,
    verification_token VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  logger.info('Vendors table ensured');

  await ensureModifyNullable('vendors','business_name','VARCHAR(200)');
  await ensureModifyNullable('vendors','password','VARCHAR(255)');
  await ensureModifyNullable('vendors','location','VARCHAR(200)');
  await ensureModifyNullable('vendors','business_contact','VARCHAR(20)');
  await ensureColumn('vendors','is_verified','is_verified BOOLEAN DEFAULT FALSE');
  await ensureColumn('vendors','verification_token','verification_token VARCHAR(255)');
  await ensureColumn('vendors','verification_expires','verification_expires DATETIME NULL');
  await ensureColumn('vendors','reset_token','reset_token VARCHAR(255) NULL');
  await ensureColumn('vendors','reset_expires','reset_expires DATETIME NULL');

  // Products table
  await executeQuery(`CREATE TABLE IF NOT EXISTS products (
    id INT AUTO_INCREMENT PRIMARY KEY,
    vendor_id INT NOT NULL,
    image_url VARCHAR(500),
    name VARCHAR(200) NOT NULL,
    description TEXT,
    category VARCHAR(100),
    quantity INT DEFAULT 0,
    price DECIMAL(10,2) NOT NULL,
    discount DECIMAL(5,2) DEFAULT 0.00,
    is_premium BOOLEAN DEFAULT FALSE,
    pickup_start_time DATETIME NULL,
    pickup_end_time DATETIME NULL,
    enable_today BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE CASCADE
  )`);
  logger.info('Products table ensured');

  // Mystery boxes table
  await executeQuery(`CREATE TABLE IF NOT EXISTS mystery_boxes (
    id INT AUTO_INCREMENT PRIMARY KEY,
    vendor_id INT NOT NULL,
    title VARCHAR(200) NULL,
    price DECIMAL(10,2) NOT NULL,
    quantity INT DEFAULT 0,
    pickup_start_time DATETIME NULL,
    pickup_end_time DATETIME NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE CASCADE
  )`);
  logger.info('Mystery Boxes table ensured');

  // Mystery box items table
  await executeQuery(`CREATE TABLE IF NOT EXISTS mystery_box_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    mystery_box_id INT NOT NULL,
    product_id INT NOT NULL,
    quantity INT DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (mystery_box_id) REFERENCES mystery_boxes(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
  )`);
  logger.info('Mystery Box Items table ensured');

  // Orders table
  await executeQuery(`CREATE TABLE IF NOT EXISTS orders (
    id INT AUTO_INCREMENT PRIMARY KEY,
    vendor_id INT NOT NULL,
    user_id INT NULL,
    mystery_box_id INT NULL,
    product_id INT NULL,
    order_type ENUM('product','mystery_box') NOT NULL,
    price DECIMAL(10,2) NOT NULL,
    description TEXT NULL,
    pickup_start_time DATETIME NULL,
    pickup_end_time DATETIME NULL,
    status ENUM('in_progress','ready','completed') DEFAULT 'in_progress',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (mystery_box_id) REFERENCES mystery_boxes(id) ON DELETE SET NULL,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
  )`);
  logger.info('Orders table ensured');

  // Scheduled offers table
  await executeQuery(`CREATE TABLE IF NOT EXISTS scheduled_offers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    vendor_id INT NOT NULL,
    product_id INT NOT NULL,
    offer_date DATE NOT NULL,
    offer_start_time TIME NOT NULL,
    offer_end_time TIME NOT NULL,
    discount_enabled BOOLEAN DEFAULT TRUE,
    discount_type ENUM('fixed_price','percentage') DEFAULT 'fixed_price',
    new_price DECIMAL(10,2) NULL,
    discount_percentage DECIMAL(5,2) NULL,
    is_recurring BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
  )`);
  logger.info('Scheduled offers table ensured');

  // Vendor details customers see
  // Chosen at sign-up, so no default. Older databases had NOT NULL DEFAULT 'restaurant'; existing values stay.
  await ensureColumn('vendors','business_type',"business_type ENUM('restaurant','grocery') NULL");
  await ensureModifyNullable('vendors','business_type',"ENUM('restaurant','grocery')");
  await ensureColumn('vendors','logo_url','logo_url VARCHAR(500) NULL');
  await ensureColumn('vendors','lat','lat DECIMAL(9,6) NULL');
  await ensureColumn('vendors','lng','lng DECIMAL(9,6) NULL');
  await ensureColumn('vendors','closing_time','closing_time TIME NULL');
  await ensureColumn('vendors','accepts_mystery_boxes','accepts_mystery_boxes BOOLEAN NOT NULL DEFAULT TRUE');

  await ensureColumn('vendors','time_zone','time_zone VARCHAR(64) NULL');

  // Groceries
  await ensureColumn('products','brand','brand VARCHAR(100) NULL');
  await ensureColumn('products','size','size VARCHAR(60) NULL');
  await ensureColumn('products','grocery_type','grocery_type VARCHAR(60) NULL');
  // What the item is, whatever the brand ("Whole milk"). Offers can discount every item of a type.
  await ensureColumn('products','product_type','product_type VARCHAR(60) NULL');
  await ensureColumn('products','expiry_date','expiry_date DATE NULL');

  // Dine-in: hours are the store's local time, every day
  // Photos after the main one (image_url), as a JSON list.
  await ensureColumn('products','more_photos','more_photos TEXT NULL');
  // Who uploaded which photo. Photos that are not put on a product are deleted after a day.
  await executeQuery(`CREATE TABLE IF NOT EXISTS photo_uploads (
    url VARCHAR(120) PRIMARY KEY,
    vendor_id INT NOT NULL,
    created_at DATETIME NOT NULL,
    INDEX (vendor_id), INDEX (created_at)
  )`);
  await ensureColumn('products','dine_in_enabled','dine_in_enabled BOOLEAN NOT NULL DEFAULT FALSE');
  await ensureColumn('products','dine_in_start','dine_in_start TIME NULL');
  await ensureColumn('products','dine_in_end','dine_in_end TIME NULL');
  await ensureColumn('products','service_charge_percent','service_charge_percent DECIMAL(5,2) NOT NULL DEFAULT 0');
  await ensureColumn('vendors','dine_in_refund_percent','dine_in_refund_percent INT NOT NULL DEFAULT 10');

  // Deal alerts are off until the customer turns them on
  await ensureColumn('users','deal_alerts','deal_alerts BOOLEAN NOT NULL DEFAULT FALSE');
  await ensureColumn('users','deal_alerts_favorites_only','deal_alerts_favorites_only BOOLEAN NOT NULL DEFAULT TRUE');

  // Timed discounts. An offer is on sale from publish_at until ends_at; past rows are the offer history.
  await executeQuery(`CREATE TABLE IF NOT EXISTS offers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    vendor_id INT NOT NULL,
    product_id INT NULL,
    product_name VARCHAR(200) NOT NULL,
    original_price DECIMAL(10,2) NOT NULL,
    discount_percent DECIMAL(5,2) NOT NULL,
    random_min INT NULL,
    random_max INT NULL,
    offer_date DATE NOT NULL,
    slot_start TIME NOT NULL,
    slot_end TIME NOT NULL,
    publish_at DATETIME NOT NULL,
    starts_at DATETIME NOT NULL,
    ends_at DATETIME NOT NULL,
    repeats ENUM('none','daily','weekly','monthly') NOT NULL DEFAULT 'none',
    repeat_day INT NULL,
    series_id INT NULL,
    announced_at DATETIME NULL,
    cancelled_at DATETIME NULL,
    created_at DATETIME NOT NULL,
    INDEX (product_id, publish_at), INDEX (vendor_id, publish_at), INDEX (announced_at, publish_at),
    FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
  )`);

  await ensureColumn('mystery_boxes','description','description VARCHAR(500) NULL');
  await ensureColumn('mystery_boxes','original_price','original_price DECIMAL(10,2) NULL');
  await ensureColumn('mystery_boxes','image_url','image_url VARCHAR(500) NULL');
  await ensureColumn('mystery_boxes','is_active','is_active BOOLEAN NOT NULL DEFAULT TRUE');

  // One checkout is one payment. It holds one order per item, each with its own pickup window.
  await executeQuery(`CREATE TABLE IF NOT EXISTS checkouts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    status ENUM('pending','paid','expired') NOT NULL DEFAULT 'pending',
    subtotal DECIMAL(10,2) NOT NULL,
    delivery_fee DECIMAL(10,2) NOT NULL DEFAULT 0,
    platform_fee DECIMAL(10,2) NOT NULL DEFAULT 0,
    total DECIMAL(10,2) NOT NULL,
    provider VARCHAR(20) NOT NULL,
    provider_ref VARCHAR(255) NULL,
    payment_ref VARCHAR(255) NULL,
    time_zone VARCHAR(64) NULL,
    late_policy_accepted_at DATETIME NOT NULL,
    created_at DATETIME NOT NULL,
    paid_at DATETIME NULL,
    INDEX (status, created_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
  )`);

  await executeQuery(`ALTER TABLE orders MODIFY COLUMN status
    ENUM('in_progress','ready','completed','pending_payment','cancelled','unfulfilled') DEFAULT 'in_progress'`);
  await ensureColumn('orders','checkout_id','checkout_id INT NULL, ADD INDEX (checkout_id)');
  await ensureColumn('orders','item_name','item_name VARCHAR(200) NULL');
  await ensureColumn('orders','quantity','quantity INT NOT NULL DEFAULT 1');
  await ensureColumn('orders','unit_price','unit_price DECIMAL(10,2) NULL');
  await ensureColumn('orders','cancelled_at','cancelled_at DATETIME NULL');
  await ensureColumn('orders','refund_status',"refund_status ENUM('none','pending','refunded','failed') NOT NULL DEFAULT 'none'");
  await ensureColumn('orders','refund_amount','refund_amount DECIMAL(10,2) NULL');
  await ensureColumn('orders','offer_id','offer_id INT NULL, ADD INDEX (offer_id)');
  await ensureColumn('orders','dine_in','dine_in BOOLEAN NOT NULL DEFAULT FALSE');
  await ensureColumn('orders','service_charge','service_charge DECIMAL(10,2) NOT NULL DEFAULT 0');
  // The cancellation limit the customer bought with. Orders from before this was saved had 3 hours.
  await ensureColumn('orders','cancel_hours','cancel_hours SMALLINT NOT NULL DEFAULT 3');
  await ensureColumn('orders','reminded_at','reminded_at DATETIME NULL');
  await ensureColumn('orders','last_call_at','last_call_at DATETIME NULL');
  // What the items would have cost without the deal. Empty on orders from before this was saved.
  await ensureColumn('orders','original_price','original_price DECIMAL(10,2) NULL');
  // When the store typed the customer's PIN. Empty on older orders the store marked without one.
  await ensureColumn('orders','picked_up_at','picked_up_at DATETIME NULL');
  // The customer tells the store this PIN. It is never sent to the store's screens. Wrong tries are counted.
  await ensureColumn('orders','pickup_pin','pickup_pin CHAR(4) NULL');
  await ensureColumn('orders','pin_tries','pin_tries TINYINT NOT NULL DEFAULT 0');
  await ensureColumn('orders','pin_locked_until','pin_locked_until DATETIME NULL');
  // When both sides were told that the order wasn't collected.
  await ensureColumn('orders','missed_at','missed_at DATETIME NULL');
  await ensureColumn('orders','problem_at','problem_at DATETIME NULL');
  await ensureColumn('orders','problem_thread_id','problem_thread_id INT NULL, ADD INDEX (problem_thread_id)');
  // Open orders from before PINs get one too.
  await executeQuery(`UPDATE orders SET pickup_pin = LPAD(FLOOR(RAND() * 10000), 4, '0')
    WHERE pickup_pin IS NULL AND dine_in = FALSE AND status IN ('in_progress','ready','pending_payment')`);

  // One rating per picked-up order. A category the customer left out stays empty.
  await executeQuery(`CREATE TABLE IF NOT EXISTS ratings (
    order_id INT PRIMARY KEY,
    vendor_id INT NOT NULL,
    pickup_stars TINYINT NULL,
    quality_stars TINYINT NULL,
    quantity_stars TINYINT NULL,
    created_at DATETIME NOT NULL,
    INDEX (vendor_id),
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
  )`);
  // Dine-in orders are rated on service instead of pickup.
  await ensureColumn('ratings','service_stars','service_stars TINYINT NULL');

  // Sign-ins. The id is a hash of the one in the visitor's cookie.
  await executeQuery(`CREATE TABLE IF NOT EXISTS sessions (
    id CHAR(64) PRIMARY KEY,
    data TEXT NOT NULL,
    expires_at DATETIME NOT NULL,
    INDEX (expires_at)
  )`);

  // Money movements. Rows are only ever added.
  await executeQuery(`CREATE TABLE IF NOT EXISTS transactions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    kind ENUM('charge','platform_fee','delivery_fee','refund') NOT NULL,
    checkout_id INT NOT NULL,
    order_id INT NULL,
    user_id INT NULL,
    vendor_id INT NULL,
    order_type VARCHAR(20) NULL,
    description VARCHAR(255) NULL,
    amount DECIMAL(10,2) NOT NULL,
    provider VARCHAR(20) NOT NULL,
    provider_ref VARCHAR(255) NULL,
    created_at DATETIME NOT NULL,
    INDEX (checkout_id), INDEX (vendor_id, created_at)
  )`);

  await executeQuery(`CREATE TABLE IF NOT EXISTS notifications (
    id INT AUTO_INCREMENT PRIMARY KEY,
    recipient_type ENUM('customer','vendor') NOT NULL,
    recipient_id INT NOT NULL,
    title VARCHAR(200) NOT NULL,
    body VARCHAR(500) NULL,
    link VARCHAR(300) NULL,
    created_at DATETIME NOT NULL,
    read_at DATETIME NULL,
    INDEX (recipient_type, recipient_id, id)
  )`);
  await ensureAdminSchema(ensureColumn, columnExists);
  logger.info('Order, payment, notification and back-office tables ensured');
}

module.exports = { initDatabase };