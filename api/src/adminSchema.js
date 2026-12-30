// Tables for the back office: staff, audit log, customer records, inbox, credits, referrals and settlements.
const { pool, executeQuery } = require('../database');
const logger = require('./logger');

const TABLES = [
  `staff (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    email VARCHAR(100) UNIQUE NOT NULL,
    password VARCHAR(255) NULL,
    role ENUM('admin','support') NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    invite_token VARCHAR(255) NULL,
    invite_expires DATETIME NULL,
    created_at DATETIME NOT NULL
  )`,
  `audit_log (
    id INT AUTO_INCREMENT PRIMARY KEY,
    staff_id INT NULL,
    staff_name VARCHAR(100) NOT NULL,
    action VARCHAR(60) NOT NULL,
    target_type VARCHAR(30) NULL,
    target_id INT NULL,
    details TEXT NULL,
    created_at DATETIME NOT NULL,
    INDEX (target_type, target_id), INDEX (created_at)
  )`,
  `contact_tags (
    contact_type ENUM('customer','vendor') NOT NULL,
    contact_id INT NOT NULL,
    tag VARCHAR(40) NOT NULL,
    PRIMARY KEY (contact_type, contact_id, tag), INDEX (tag)
  )`,
  `contact_notes (
    id INT AUTO_INCREMENT PRIMARY KEY,
    contact_type ENUM('customer','vendor') NOT NULL,
    contact_id INT NOT NULL,
    kind ENUM('note','call','meeting') NOT NULL DEFAULT 'note',
    body TEXT NOT NULL,
    staff_name VARCHAR(100) NOT NULL,
    created_at DATETIME NOT NULL,
    INDEX (contact_type, contact_id)
  )`,
  // What was sent and to whom. Bodies are left out because some hold sign-in links.
  `email_log (
    id INT AUTO_INCREMENT PRIMARY KEY,
    to_email VARCHAR(200) NOT NULL,
    subject VARCHAR(255) NOT NULL,
    sent BOOLEAN NOT NULL,
    created_at DATETIME NOT NULL,
    INDEX (to_email, created_at)
  )`,
  `support_threads (
    id INT AUTO_INCREMENT PRIMARY KEY,
    contact_type ENUM('customer','vendor','guest') NOT NULL,
    contact_id INT NULL,
    email VARCHAR(200) NOT NULL,
    subject VARCHAR(200) NOT NULL,
    tag VARCHAR(40) NULL,
    status ENUM('open','waiting','closed') NOT NULL DEFAULT 'open',
    assigned_to INT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    first_reply_at DATETIME NULL,
    closed_at DATETIME NULL,
    INDEX (status, updated_at), INDEX (contact_type, contact_id), INDEX (email)
  )`,
  `support_messages (
    id INT AUTO_INCREMENT PRIMARY KEY,
    thread_id INT NOT NULL,
    from_staff BOOLEAN NOT NULL,
    author VARCHAR(200) NOT NULL,
    body TEXT NOT NULL,
    external_id VARCHAR(255) NULL UNIQUE,
    created_at DATETIME NOT NULL,
    INDEX (thread_id),
    FOREIGN KEY (thread_id) REFERENCES support_threads(id) ON DELETE CASCADE
  )`,
  // Store credit. "remaining" goes down as it is spent, soonest to expire first.
  `credits (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    remaining DECIMAL(10,2) NOT NULL,
    reason VARCHAR(200) NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at DATETIME NOT NULL,
    INDEX (user_id, expires_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `referrals (
    id INT AUTO_INCREMENT PRIMARY KEY,
    referrer_id INT NOT NULL,
    friend_id INT NOT NULL UNIQUE,
    status ENUM('joined','rewarded','capped') NOT NULL DEFAULT 'joined',
    reward DECIMAL(10,2) NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL,
    rewarded_at DATETIME NULL,
    INDEX (referrer_id, status),
    FOREIGN KEY (referrer_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (friend_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `promo_offers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    code VARCHAR(30) NOT NULL UNIQUE,
    amount DECIMAL(10,2) NOT NULL,
    max_claims INT NOT NULL,
    claims INT NOT NULL DEFAULT 0,
    starts_at DATETIME NOT NULL,
    expires_at DATETIME NOT NULL,
    ended_at DATETIME NULL,
    created_at DATETIME NOT NULL
  )`,
  `promo_claims (
    promo_id INT NOT NULL,
    user_id INT NOT NULL,
    created_at DATETIME NOT NULL,
    PRIMARY KEY (promo_id, user_id)
  )`,
  // Percent-off codes an admin gives one customer. GrabRush pays the discount, like credit.
  `customer_promos (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    code VARCHAR(30) NOT NULL,
    percent DECIMAL(5,2) NOT NULL,
    max_uses INT NOT NULL,
    uses INT NOT NULL DEFAULT 0,
    created_by VARCHAR(100) NOT NULL,
    created_at DATETIME NOT NULL,
    UNIQUE (user_id, code),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `app_settings (
    name VARCHAR(50) PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `settlements (
    id INT AUTO_INCREMENT PRIMARY KEY,
    vendor_id INT NOT NULL,
    period_date DATE NOT NULL,
    sales DECIMAL(10,2) NOT NULL,
    refunds DECIMAL(10,2) NOT NULL,
    commission_percent DECIMAL(5,2) NOT NULL,
    commission DECIMAL(10,2) NOT NULL,
    payout DECIMAL(10,2) NOT NULL,
    status ENUM('pending','processing','paid','failed','held') NOT NULL DEFAULT 'pending',
    attempts INT NOT NULL DEFAULT 0,
    next_attempt_at DATETIME NOT NULL,
    payout_ref VARCHAR(255) NULL,
    last_error VARCHAR(500) NULL,
    created_at DATETIME NOT NULL,
    paid_at DATETIME NULL,
    UNIQUE (vendor_id, period_date), INDEX (status, next_attempt_at)
  )`,
  // Each ledger row can be settled only once.
  `settlement_items (
    transaction_id INT PRIMARY KEY,
    settlement_id INT NOT NULL,
    INDEX (settlement_id)
  )`,
  `settlement_events (
    id INT AUTO_INCREMENT PRIMARY KEY,
    settlement_id INT NOT NULL,
    event VARCHAR(30) NOT NULL,
    message VARCHAR(500) NULL,
    staff_name VARCHAR(100) NULL,
    created_at DATETIME NOT NULL,
    INDEX (settlement_id)
  )`
];

async function ensureAdminSchema(ensureColumn, columnExists) {
  for (const table of TABLES) {
    const result = await executeQuery(`CREATE TABLE IF NOT EXISTS ${table}`);
    if (!result.success) throw new Error(`Could not create ${table.split(' ')[0]}: ${result.error}`);
  }
  for (const table of ['users', 'vendors']) await ensureColumn(table, 'suspended_at', 'suspended_at DATETIME NULL');
  await ensureColumn('users', 'referral_code', 'referral_code VARCHAR(20) NULL UNIQUE');
  await ensureColumn('users', 'referred_by_code', 'referred_by_code VARCHAR(20) NULL');
  // Where the customer wants their share of the 1% hunger donation to go. Older accounts choose on their account page.
  await ensureColumn('users', 'donation_cause', "donation_cause ENUM('animal','human','both') NULL");
  await ensureColumn('settlement_items', 'commission', 'commission DECIMAL(10,2) NOT NULL DEFAULT 0');
  await ensureColumn('settlements', 'commission_minimum', 'commission_minimum DECIMAL(10,2) NOT NULL DEFAULT 0');
  await ensureColumn('vendors', 'commission_percent', 'commission_percent DECIMAL(5,2) NULL');
  await ensureColumn('vendors', 'payout_account', 'payout_account VARCHAR(255) NULL');
  if (!await columnExists('vendors', 'approved_at')) {
    await ensureColumn('vendors', 'approved_at', 'approved_at DATETIME NULL');
    // Stores that were already open stay open. New ones wait for an admin.
    await pool.execute('UPDATE vendors SET approved_at = ? WHERE is_verified = TRUE OR is_verified IS NULL', [new Date()]);
  }
  await ensureColumn('checkouts', 'credit', 'credit DECIMAL(10,2) NOT NULL DEFAULT 0');
  await ensureColumn('orders', 'credit_share', 'credit_share DECIMAL(10,2) NOT NULL DEFAULT 0');
  await ensureColumn('checkouts', 'discount', 'discount DECIMAL(10,2) NOT NULL DEFAULT 0');
  await ensureColumn('checkouts', 'promo_id', 'promo_id INT NULL');
  // The promo part of credit_share. It is never given back as store credit.
  await ensureColumn('orders', 'discount_share', 'discount_share DECIMAL(10,2) NOT NULL DEFAULT 0');
  await ensureColumn('orders', 'refund_credit', 'refund_credit DECIMAL(10,2) NOT NULL DEFAULT 0');
  await executeQuery("ALTER TABLE transactions MODIFY COLUMN kind ENUM('charge','platform_fee','delivery_fee','refund','credit') NOT NULL");

  // The database itself refuses to change or delete these rows. Some hosts don't allow triggers; the app still only adds rows.
  for (const table of ['transactions', 'audit_log']) {
    for (const action of ['UPDATE', 'DELETE']) {
      try {
        await pool.query(`CREATE TRIGGER IF NOT EXISTS ${table}_no_${action.toLowerCase()} BEFORE ${action} ON ${table}
          FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Rows in ${table} are permanent'`);
      } catch (error) {
        logger.warn(`Could not lock ${table} against ${action}: ${error.message}`);
      }
    }
  }
}

module.exports = { ensureAdminSchema };
