// Back-office accounts, what each role may do, and the audit log.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../database');

const PERMISSIONS = {
  support: ['dashboard', 'accounts.view', 'crm', 'inbox'],
  admin: ['dashboard', 'accounts.view', 'accounts.manage', 'staff', 'crm', 'inbox', 'ledger', 'settlements', 'rewards', 'audit']
};
const can = (staff, permission) => (PERMISSIONS[staff.role] || []).includes(permission);

class AdminError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function audit(staff, action, targetType = null, targetId = null, details = null) {
  await pool.execute(
    'INSERT INTO audit_log (staff_id, staff_name, action, target_type, target_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [staff ? staff.id : null, staff ? staff.name : 'System', action, targetType, targetId, details && JSON.stringify(details), new Date()]);
}

// Reads the account on every request, so a removed or changed role takes effect at once.
async function currentStaff(req) {
  if (!req.session.staffId) return null;
  const [[staff]] = await pool.execute('SELECT id, name, email, role FROM staff WHERE id = ? AND is_active = TRUE', [req.session.staffId]);
  return staff || null;
}

const fakeHash = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

async function signIn(email, password) {
  const [[staff]] = await pool.execute('SELECT * FROM staff WHERE email = ? AND is_active = TRUE', [String(email || '').trim().toLowerCase()]);
  // Always compare, so the response time doesn't show which emails exist.
  const matches = await bcrypt.compare(String(password || ''), (staff && staff.password) || fakeHash);
  return staff && staff.password && matches ? staff : null;
}

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 10) throw new AdminError(400, 'Use at least 10 characters');
  if (Buffer.byteLength(password) > 72) throw new AdminError(400, 'Use a shorter password');
}

async function createStaff({ name, email, role }) {
  const token = crypto.randomBytes(32).toString('hex');
  try {
    const [result] = await pool.execute(
      'INSERT INTO staff (name, email, role, invite_token, invite_expires, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [name, email.toLowerCase(), role, hashToken(token), new Date(Date.now() + 3 * 24 * 3600000), new Date()]);
    return { id: result.insertId, token };
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') throw new AdminError(409, 'That email already has a staff account');
    throw error;
  }
}

const hashToken = token => crypto.createHash('sha256').update(String(token)).digest('hex');

async function acceptInvite(token, password) {
  checkPassword(password);
  const [result] = await pool.execute(
    'UPDATE staff SET password = ?, invite_token = NULL, invite_expires = NULL WHERE invite_token = ? AND invite_expires > ? AND is_active = TRUE',
    [await bcrypt.hash(password, 10), hashToken(token), new Date()]);
  if (!result.affectedRows) throw new AdminError(400, 'This invitation has expired. Ask an admin for a new one.');
}

async function updateStaff(actor, id, { role, isActive }) {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    const [admins] = await db.query("SELECT id FROM staff WHERE role = 'admin' AND is_active = TRUE FOR UPDATE");
    const [[target]] = await db.execute('SELECT * FROM staff WHERE id = ? FOR UPDATE', [id]);
    if (!target) throw new AdminError(404, 'Staff account not found');
    const stillAdmin = role === 'admin' && isActive;
    if (!stillAdmin && admins.length === 1 && admins[0].id === id) throw new AdminError(409, 'There must be at least one active admin');
    await db.execute('UPDATE staff SET role = ?, is_active = ? WHERE id = ?', [role, isActive, id]);
    await db.commit();
    await audit(actor, 'staff.update', 'staff', id, { role: [target.role, role], active: [!!target.is_active, isActive] });
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
}

module.exports = { AdminError, PERMISSIONS, can, audit, currentStaff, signIn, checkPassword, createStaff, acceptInvite, updateStaff };
