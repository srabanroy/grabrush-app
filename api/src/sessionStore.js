// Keeps sign-ins in the database, so they survive a restart and work with more than one server.
const session = require('express-session');
const { pool } = require('../database');
const { hashToken } = require('./tokens');

const DAY = 24 * 3600000;
const expiryOf = data => (data.cookie && data.cookie.expires ? new Date(data.cookie.expires) : new Date(Date.now() + DAY));

class DatabaseSessionStore extends session.Store {
  run(work, done = () => {}) {
    work().then(result => done(null, result), error => done(error));
  }

  get(id, done) {
    this.run(async () => {
      const [[row]] = await pool.execute('SELECT data FROM sessions WHERE id = ? AND expires_at > ?', [hashToken(id), new Date()]);
      return row ? JSON.parse(row.data) : null;
    }, done);
  }

  set(id, data, done) {
    this.run(() => pool.execute(
      'INSERT INTO sessions (id, data, expires_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data), expires_at = VALUES(expires_at)',
      [hashToken(id), JSON.stringify(data), expiryOf(data)]), error => done && done(error));
  }

  touch(id, data, done) {
    this.run(() => pool.execute('UPDATE sessions SET expires_at = ? WHERE id = ?', [expiryOf(data), hashToken(id)]), error => done && done(error));
  }

  destroy(id, done) {
    this.run(() => pool.execute('DELETE FROM sessions WHERE id = ?', [hashToken(id)]), error => done && done(error));
  }

  async removeExpired() {
    await pool.execute('DELETE FROM sessions WHERE expires_at <= ?', [new Date()]);
  }
}

module.exports = { DatabaseSessionStore };
