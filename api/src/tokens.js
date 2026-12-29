// One-time links sent by email. Only a hash is stored, so a leaked database can't be used to open them.
const crypto = require('crypto');

const hashToken = token => crypto.createHash('sha256').update(String(token)).digest('hex');

function newToken() {
  const token = crypto.randomBytes(32).toString('hex');
  return { token, hash: hashToken(token) };
}

module.exports = { hashToken, newToken };
