// Deleting a customer or vendor account. Orders and money records have to stay, so this removes who the person is.
const { pool } = require('../database');
const { AdminError } = require('./staff');

const TABLES = { customer: 'users', vendor: 'vendors' };

// Returns false if there is no such account (or it was already deleted). Throws if orders or refunds are still open.
async function deleteAccount(type, id) {
  const [[open]] = await pool.execute(
    `SELECT COUNT(*) AS n FROM orders WHERE ${type === 'customer' ? 'user_id' : 'vendor_id'} = ? AND (status = 'pending_payment' OR (status IN ('in_progress','ready') AND pickup_end_time > ?) OR refund_status IN ('pending','failed'))`, [id, new Date()]);
  if (open.n) throw new AdminError(409, 'This account still has open orders or refunds');
  const gone = `deleted-${id}@deleted.invalid`;
  const [[row]] = await pool.execute(`SELECT email FROM ${TABLES[type]} WHERE id = ?`, [id]);
  if (!row || row.email === gone) return false;
  await pool.execute(type === 'customer'
    ? `UPDATE users SET name = 'Deleted customer', email = ?, password = NULL, street = NULL, city = NULL, zip = NULL, phone = NULL, avatar_url = NULL, favorites = NULL, cart = NULL,
         reset_token = NULL, verification_token = NULL, deal_alerts = FALSE, suspended_at = ? WHERE id = ?`
    : `UPDATE vendors SET business_name = CONCAT('Closed store ', id), email = ?, password = NULL, business_contact = NULL, location = NULL, lat = NULL, lng = NULL, logo_url = NULL,
         reset_token = NULL, verification_token = NULL, suspended_at = ? WHERE id = ?`, [gone, new Date(), id]);
  await pool.execute('DELETE FROM contact_tags WHERE contact_type = ? AND contact_id = ?', [type, id]);
  await pool.execute('DELETE FROM contact_notes WHERE contact_type = ? AND contact_id = ?', [type, id]);
  await pool.execute('DELETE FROM support_threads WHERE contact_type = ? AND contact_id = ?', [type, id]);
  await pool.execute('DELETE FROM email_log WHERE to_email = ?', [row.email]);
  // Signs the account out everywhere, so no web cookie or app token keeps working.
  await pool.execute("DELETE FROM sessions WHERE JSON_UNQUOTE(JSON_EXTRACT(data, '$.userType')) = ? AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.userId')) = ?", [type, String(id)]);
  return true;
}

module.exports = { deleteAccount };
