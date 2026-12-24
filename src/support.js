// The shared inbox: messages from the help page and from email, in one thread per question.
const { pool } = require('../database');
const { notify } = require('./notifications');
const { sendSupportReply } = require('./email');
const { AdminError } = require('./staff');

const TAGS = ['Order', 'Refund', 'Payment', 'Account', 'Vendor', 'Other'];

async function addMessage(db, threadId, { fromStaff, author, body, externalId = null }) {
  const now = new Date();
  await db.execute('INSERT INTO support_messages (thread_id, from_staff, author, body, external_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [threadId, fromStaff, author.slice(0, 200), body, externalId, now]);
  if (fromStaff) {
    await db.execute("UPDATE support_threads SET status = 'waiting', updated_at = ?, first_reply_at = COALESCE(first_reply_at, ?) WHERE id = ?", [now, now, threadId]);
  } else {
    await db.execute("UPDATE support_threads SET status = 'open', closed_at = NULL, updated_at = ? WHERE id = ?", [now, threadId]);
  }
}

async function openThread({ contactType, contactId, email, author, subject, body, tag, externalId }) {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    const now = new Date();
    const [result] = await db.execute(
      'INSERT INTO support_threads (contact_type, contact_id, email, subject, tag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [contactType, contactId, email, subject.slice(0, 200), TAGS.includes(tag) ? tag : null, now, now]);
    await addMessage(db, result.insertId, { fromStaff: false, author, body, externalId });
    await db.commit();
    return result.insertId;
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
}

// A reply keeps "[#12]" in its subject. It joins that thread only when it comes from the thread's own address.
async function receiveEmail({ from, subject, text, messageId }) {
  const address = (String(from).match(/<([^<>]+)>/) || [null, String(from)])[1].trim().toLowerCase();
  if (messageId) {
    const [[seen]] = await pool.execute('SELECT thread_id FROM support_messages WHERE external_id = ?', [messageId]);
    if (seen) return seen.thread_id;
  }
  const number = (String(subject).match(/\[#(\d+)\]/) || [])[1];
  if (number) {
    const [[thread]] = await pool.execute('SELECT id FROM support_threads WHERE id = ? AND email = ?', [number, address]);
    if (thread) {
      await addMessage(pool, thread.id, { fromStaff: false, author: address, body: text, externalId: messageId });
      return thread.id;
    }
  }
  const [[user]] = await pool.execute('SELECT id FROM users WHERE email = ? AND is_verified = TRUE', [address]);
  const [[vendor]] = user ? [[null]] : await pool.execute('SELECT id FROM vendors WHERE email = ? AND is_verified = TRUE', [address]);
  return openThread({
    contactType: user ? 'customer' : vendor ? 'vendor' : 'guest', contactId: user ? user.id : vendor ? vendor.id : null,
    email: address, author: address, subject: String(subject || 'No subject'), body: text, externalId: messageId
  });
}

const toThread = r => ({
  id: r.id, contactType: r.contact_type, contactId: r.contact_id, email: r.email, name: r.name || r.email, subject: r.subject, tag: r.tag,
  status: r.status, assignedTo: r.assigned_to, assignee: r.assignee, createdAt: r.created_at, updatedAt: r.updated_at
});
const THREAD_SELECT = `SELECT t.*, s.name AS assignee, COALESCE(u.name, v.business_name) AS name FROM support_threads t
  LEFT JOIN staff s ON s.id = t.assigned_to
  LEFT JOIN users u ON t.contact_type = 'customer' AND u.id = t.contact_id
  LEFT JOIN vendors v ON t.contact_type = 'vendor' AND v.id = t.contact_id`;

async function listThreads({ status, tag, search } = {}) {
  const where = []; const params = [];
  if (status) { where.push('t.status = ?'); params.push(status); }
  if (tag) { where.push('t.tag = ?'); params.push(tag); }
  if (search) {
    const like = `%${search}%`;
    where.push('(t.subject LIKE ? OR t.email LIKE ? OR u.name LIKE ? OR v.business_name LIKE ? OR EXISTS (SELECT 1 FROM support_messages m WHERE m.thread_id = t.id AND m.body LIKE ?))');
    params.push(like, like, like, like, like);
  }
  const [rows] = await pool.execute(`${THREAD_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY t.updated_at DESC LIMIT 200`, params);
  return rows.map(toThread);
}

async function getThread(id, owner) {
  const [[row]] = await pool.execute(`${THREAD_SELECT} WHERE t.id = ?`, [id]);
  if (!row || (owner && (row.contact_type !== owner.type || row.contact_id !== owner.id))) throw new AdminError(404, 'Conversation not found');
  const [messages] = await pool.execute('SELECT from_staff, author, body, created_at FROM support_messages WHERE thread_id = ? ORDER BY id', [id]);
  return { ...toThread(row), messages: messages.map(m => ({ fromStaff: !!m.from_staff, author: owner && m.from_staff ? 'GrabRush support' : m.author, body: m.body, at: m.created_at })) };
}

async function listOwnThreads(owner) {
  const [rows] = await pool.execute(`${THREAD_SELECT} WHERE t.contact_type = ? AND t.contact_id = ? ORDER BY t.updated_at DESC LIMIT 50`, [owner.type, owner.id]);
  return rows.map(toThread);
}

async function reply(staff, id, body) {
  const thread = await getThread(id);
  await addMessage(pool, id, { fromStaff: true, author: staff.name, body });
  if (thread.contactId) await notify(thread.contactType, thread.contactId, { title: 'GrabRush support replied', body: thread.subject, link: '/support' });
  try {
    await sendSupportReply(thread.email, thread, body);
    return { emailed: true };
  } catch {
    return { emailed: false };
  }
}

async function updateThread(id, { status, tag, assignedTo }) {
  await getThread(id);
  if (tag && !TAGS.includes(tag)) throw new AdminError(400, 'Unknown tag');
  await pool.execute('UPDATE support_threads SET status = ?, tag = ?, assigned_to = ?, closed_at = CASE WHEN ? = \'closed\' THEN COALESCE(closed_at, ?) ELSE NULL END WHERE id = ?',
    [status, tag || null, assignedTo || null, status, new Date(), id]);
  return getThread(id);
}

async function stats(days = 30) {
  const since = new Date(Date.now() - days * 24 * 3600000);
  const [threads] = await pool.execute('SELECT status, tag, created_at, first_reply_at, closed_at FROM support_threads WHERE created_at >= ?', [since]);
  const [[open]] = await pool.query("SELECT COUNT(*) AS n FROM support_threads WHERE status = 'open'");
  const minutes = threads.filter(t => t.first_reply_at).map(t => (t.first_reply_at - t.created_at) / 60000).sort((a, b) => a - b);
  const middle = Math.floor(minutes.length / 2);
  const byTag = {};
  for (const t of threads) byTag[t.tag || 'No tag'] = (byTag[t.tag || 'No tag'] || 0) + 1;
  return {
    days, needReply: open.n, started: threads.length, closed: threads.filter(t => t.closed_at).length,
    medianFirstReplyMinutes: minutes.length ? Math.round(minutes.length % 2 ? minutes[middle] : (minutes[middle - 1] + minutes[middle]) / 2) : null, byTag
  };
}

module.exports = { TAGS, openThread, addMessage, receiveEmail, listThreads, getThread, listOwnThreads, reply, updateThread, stats };
