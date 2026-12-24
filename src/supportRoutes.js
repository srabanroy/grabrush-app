// Help page for customers and vendors, and the address an email service posts incoming mail to.
const crypto = require('crypto');
const express = require('express');
const path = require('path');
const { pool } = require('../database');
const logger = require('./logger');
const support = require('./support');
const { AdminError } = require('./staff');

const router = express.Router();

const owner = req => (req.session.userId ? { type: req.session.userType === 'vendor' ? 'vendor' : 'customer', id: req.session.userId } : null);

function api(handler) {
  return async (req, res) => {
    if (!owner(req)) return res.status(401).json({ success: false, error: 'Please sign in' });
    try {
      res.json({ success: true, ...(await handler(req)) });
    } catch (error) {
      if (error instanceof AdminError) return res.status(error.status).json({ success: false, error: error.message });
      logger.error(`${req.method} ${req.path} failed`, error);
      res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
    }
  };
}

function required(value, name, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new AdminError(400, `${name} is required`);
  if (text.length > max) throw new AdminError(400, `${name} is too long`);
  return text;
}

router.get('/support', (req, res) => {
  if (!owner(req)) return res.redirect('/login');
  res.sendFile(path.join(__dirname, '..', 'public', 'support.html'));
});

router.get('/api/support', api(async req => ({ threads: await support.listOwnThreads(owner(req)), tags: support.TAGS })));
router.get('/api/support/:id', api(async req => ({ thread: await support.getThread(Number(req.params.id) || 0, owner(req)) })));

router.post('/api/support', api(async req => {
  const { type, id } = owner(req);
  const [[contact]] = await pool.execute(`SELECT email, ${type === 'vendor' ? 'business_name' : 'name'} AS name FROM ${type === 'vendor' ? 'vendors' : 'users'} WHERE id = ?`, [id]);
  const threadId = await support.openThread({
    contactType: type, contactId: id, email: contact.email, author: contact.name || contact.email,
    subject: required(req.body.subject, 'Subject', 200), body: required(req.body.body, 'Message', 5000), tag: req.body.tag
  });
  return { threadId };
}));

router.post('/api/support/:id', api(async req => {
  const thread = await support.getThread(Number(req.params.id) || 0, owner(req));
  await support.addMessage(pool, thread.id, { fromStaff: false, author: thread.name, body: required(req.body.body, 'Message', 5000) });
  return { thread: await support.getThread(thread.id, owner(req)) };
}));

// Off until INBOUND_EMAIL_SECRET is set. Expects { from, subject, text, messageId }.
router.post('/inbound/email', async (req, res) => {
  const secret = process.env.INBOUND_EMAIL_SECRET;
  if (!secret) return res.status(404).end();
  const hash = value => crypto.createHash('sha256').update(String(value || '')).digest();
  if (!crypto.timingSafeEqual(hash(req.get('x-inbound-secret')), hash(secret))) return res.status(403).end();
  try {
    const text = required(req.body.text, 'Text', 1000000).slice(0, 20000);
    const threadId = await support.receiveEmail({ from: required(req.body.from, 'From', 300), subject: req.body.subject, text, messageId: req.body.messageId ? String(req.body.messageId).slice(0, 255) : null });
    res.json({ success: true, threadId });
  } catch (error) {
    if (error instanceof AdminError) return res.status(error.status).json({ success: false, error: error.message });
    logger.error('Saving an incoming email failed', error);
    res.status(500).end();
  }
});

module.exports = router;
