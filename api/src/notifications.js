const { executeQuery } = require('../database');

async function notify(recipientType, recipientId, { title, body, link }) {
  return executeQuery(
    'INSERT INTO notifications (recipient_type, recipient_id, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [recipientType, recipientId, title, body || null, link || null, new Date()]
  );
}

async function listNotifications(recipientType, recipientId) {
  const result = await executeQuery(
    `SELECT id, title, body, link, created_at, read_at FROM notifications
     WHERE recipient_type = ? AND recipient_id = ? ORDER BY id DESC LIMIT 30`,
    [recipientType, recipientId]
  );
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function markAllRead(recipientType, recipientId) {
  return executeQuery(
    'UPDATE notifications SET read_at = ? WHERE recipient_type = ? AND recipient_id = ? AND read_at IS NULL',
    [new Date(), recipientType, recipientId]
  );
}

module.exports = { notify, listNotifications, markAllRead };
