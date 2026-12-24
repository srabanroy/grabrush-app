const express = require('express');
const bcrypt = require('bcryptjs');
const logger = require('./logger');
const { executeQuery, pool } = require('../database');
const { baseUrl } = require('./config');
const { hashToken, newToken } = require('./tokens');
const { recordSignup } = require('./referrals');
const { createTransporter, buildVerificationLink } = require('./email');

const router = express.Router();

const HOUR = 3600000;
const isText = value => typeof value === 'string' && value !== '';
// Accounts that finished signing up. Very old rows have no value here.
const ACTIVE = '(is_verified = TRUE OR is_verified IS NULL)';

// Email verification request
router.post('/send-verification', async (req, res) => {
  try {
    const { email } = req.body;
    if (!isText(email)) return res.status(400).send('Email is required');

    for (const table of ['users', 'vendors']) {
      const [found] = await pool.execute(`SELECT id FROM ${table} WHERE email = ? AND ${ACTIVE}`, [email]);
      if (found.length) return res.status(400).send('Email already registered');
    }

    const { token, hash } = newToken();
    const expires = new Date(Date.now() + 24 * HOUR);
    for (const table of ['users', 'vendors']) {
      await pool.execute(`INSERT INTO ${table} (email, verification_token, verification_expires, is_verified) VALUES (?, ?, ?, FALSE)
        ON DUPLICATE KEY UPDATE verification_token = VALUES(verification_token), verification_expires = VALUES(verification_expires)`, [email, hash, expires]);
    }
    // The database can treat two spellings as one address, so the link only ever goes to the saved one.
    const [[saved]] = await pool.execute('SELECT email FROM users WHERE verification_token = ?', [hash]);

    if (req.session.referralCode) await executeQuery('UPDATE users SET referred_by_code = ? WHERE email = ?', [req.session.referralCode, saved.email]);
    const verificationLink = buildVerificationLink(token, saved.email);

    const mailOptions = {
      from: process.env.EMAIL_USER || 'your-email@gmail.com',
      to: saved.email,
      subject: 'Verify your email for Grabrush',
      html: `<h2>Welcome to Grabrush!</h2><p>Please click the link below within 24 hours to verify your email and complete your registration:</p><a href="${verificationLink}">Verify Email</a>`
    };

    try {
      const transporter = createTransporter();
      await transporter.sendMail(mailOptions);
      res.redirect('/verify-email?sent=true');
    } catch (emailError) {
      logger.error('Email sending failed', emailError);
      res.redirect(`/verify-email?error=${encodeURIComponent('Email sending failed. Please check config.')}`);
    }
  } catch (error) {
    logger.error('Email verification error', error);
    res.status(500).send('Error sending verification email');
  }
});

// Forgot password page
router.get('/forgot-password', (req, res) => {
  res.sendFile(require('path').join(__dirname, '..', 'public', 'forgot-password.html'));
});

// Reset password page
router.get('/reset-password', (req, res) => {
  res.sendFile(require('path').join(__dirname, '..', 'public', 'reset-password.html'));
});

// Request password reset
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    if (!isText(email)) return res.redirect('/forgot-password?error=' + encodeURIComponent('Email is required'));

    const { token, hash } = newToken();
    const expires = new Date(Date.now() + HOUR / 2);
    let saved = null;
    for (const table of ['users', 'vendors']) {
      if (saved) break;
      const [[account]] = await pool.execute(`SELECT id, email FROM ${table} WHERE email = ? AND ${ACTIVE}`, [email]);
      if (!account) continue;
      await pool.execute(`UPDATE ${table} SET reset_token = ?, reset_expires = ? WHERE id = ?`, [hash, expires, account.id]);
      saved = account.email;
    }
    if (!saved) return res.redirect('/forgot-password?sent=true');

    const mailOptions = {
      from: process.env.EMAIL_USER || 'your-email@gmail.com',
      to: saved,
      subject: 'Reset your Grabrush password',
      html: `<p>Click the link below to reset your password:</p><a href="${baseUrl()}/reset-password?token=${token}">Reset Password</a>`
    };

    const transporter = createTransporter();
    await transporter.sendMail(mailOptions);
    res.redirect('/forgot-password?sent=true');
  } catch (error) {
    logger.error('Forgot password error', error);
    res.redirect('/forgot-password?error=' + encodeURIComponent('Failed to send reset email'));
  }
});

// Reset password submission
router.post('/reset-password', async (req, res) => {
  try {
    const { token, password, confirm } = req.body;
    if (![token, password, confirm].every(isText)) {
      return res.redirect('/reset-password?error=' + encodeURIComponent('All fields are required'));
    }
    if (password !== confirm) {
      return res.redirect(`/reset-password?token=${encodeURIComponent(token)}&error=${encodeURIComponent('Passwords do not match')}`);
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    for (const table of ['users', 'vendors']) {
      // One statement checks and clears the token, so a link works once.
      const [updated] = await pool.execute(
        `UPDATE ${table} SET password = ?, reset_token = NULL, reset_expires = NULL WHERE reset_token = ? AND reset_expires > ?`,
        [hashedPassword, hashToken(token), new Date()]);
      if (updated.affectedRows) return res.redirect('/login?success=' + encodeURIComponent('Password updated. Please sign in.'));
    }
    return res.redirect(`/reset-password?token=${encodeURIComponent(token)}&error=${encodeURIComponent('Invalid or expired token')}`);
  } catch (error) {
    logger.error('Reset password error', error);
    res.redirect('/reset-password?error=' + encodeURIComponent('Failed to reset password'));
  }
});

// Finishes a sign-up with the emailed token. The token stops working for both account types. Returns the account's id, or null.
async function finishSignup(table, email, token, fields) {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    const names = Object.keys(fields);
    const [updated] = await db.execute(
      `UPDATE ${table} SET ${names.map(n => `${n} = ?`).join(', ')}, is_verified = TRUE
       WHERE email = ? AND verification_token = ? AND verification_expires > ? AND is_verified = FALSE`,
      [...Object.values(fields), email, hashToken(token), new Date()]);
    let account = null;
    if (updated.affectedRows) {
      [[account]] = await db.execute(`SELECT id FROM ${table} WHERE verification_token = ?`, [hashToken(token)]);
      for (const each of ['users', 'vendors']) {
        await db.execute(`UPDATE ${each} SET verification_token = NULL, verification_expires = NULL WHERE verification_token = ?`, [hashToken(token)]);
      }
    }
    await db.commit();
    return account && account.id;
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
}

// Registration (user & vendor)
router.post('/register', async (req, res) => {
  try {
    const { userType, email, password, token, name, street, city, zip, phone, businessName, location, businessContact } = req.body;
    if (!isText(token) || !isText(email)) return res.status(400).send('Token and email are required');
    const vendor = userType === 'vendor';
    if (vendor && ![businessName, password, location, businessContact].every(isText)) {
      return res.status(400).send('Business Name, Password, Location, and Business Contact No. are required');
    }
    if (!vendor && ![name, password].every(isText)) return res.status(400).send('Name, email, and password are required');

    const hashedPassword = await bcrypt.hash(password, 10);
    const id = vendor
      ? await finishSignup('vendors', email, token, { business_name: businessName, password: hashedPassword, location, business_contact: businessContact })
      : await finishSignup('users', email, token, { name, password: hashedPassword, street: street || null, city: city || null, zip: zip || null, phone: phone || null });
    if (!id) return res.status(400).send('This link has expired or was already used. Ask for a new one at /verify-email');

    if (!vendor) await recordSignup(id).catch(error => logger.error('Recording the referral failed', error));
    return res.redirect('/login?success=' + encodeURIComponent(vendor
      ? 'You are all set. Sign in to add your items. Customers see them once we approve your store.' : 'You are all set. Please sign in.'));
  } catch (error) {
    logger.error('Registration error', error);
    res.redirect('/verify-email?error=' + encodeURIComponent('We could not finish your sign-up. Please try again.'));
  }
});

// Login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!isText(email) || !isText(password)) return res.status(400).send('Email and password are required');

    const userResult = await executeQuery('SELECT * FROM users WHERE email = ? AND (is_verified = TRUE OR is_verified IS NULL)', [email]);
    let user = null; let userType = 'customer';
    if (userResult.success && userResult.data.length > 0) {
      user = userResult.data[0];
    } else {
      const vendorResult = await executeQuery('SELECT * FROM vendors WHERE email = ? AND (is_verified = TRUE OR is_verified IS NULL)', [email]);
      if (vendorResult.success && vendorResult.data.length > 0) { user = vendorResult.data[0]; userType = 'vendor'; }
    }
    if (!user) return res.redirect('/login?error=' + encodeURIComponent('Invalid email or password'));
    if (!user.password) return res.redirect('/login?error=' + encodeURIComponent('Please complete your registration first'));

    const isValidPassword = await bcrypt.compare(password, user.password);
    if (!isValidPassword) return res.redirect('/login?error=' + encodeURIComponent('Invalid email or password'));

    if (user.suspended_at) return res.redirect('/login?error=' + encodeURIComponent('This account is suspended. Email us if you think this is a mistake.'));

    req.session.userId = user.id; req.session.userEmail = user.email; req.session.userType = userType;
    req.session.userName = userType === 'vendor' ? user.business_name : user.name;

    // Browsers follow a redirect at once, so the sign-in has to be stored first.
    await new Promise((resolve, reject) => req.session.save(error => (error ? reject(error) : resolve())));
    if (userType === 'vendor') return res.redirect('/vendor/dashboard');
    res.redirect('/welcome');
  } catch (error) {
    logger.error('Login error', error);
    res.redirect('/login?error=' + encodeURIComponent('Login failed'));
  }
});

// Logout
router.post('/logout', (req, res) => {
  req.session.destroy((err) => {
    if (err) return res.status(500).send('Could not log out');
    res.redirect('/');
  });
});

module.exports = router;