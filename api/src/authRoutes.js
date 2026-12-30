const express = require('express');
const bcrypt = require('bcryptjs');
const logger = require('./logger');
const { executeQuery, pool } = require('../database');
const { baseUrl, donationCauses: DONATION_CAUSES } = require('./config');
const { hashToken, newToken } = require('./tokens');
const { recordSignup } = require('./referrals');
const { createTransporter, buildVerificationLink } = require('./email');

const router = express.Router();

const HOUR = 3600000;
const isText = value => typeof value === 'string' && value !== '';
// Accounts that finished signing up. Very old rows have no value here.
const ACTIVE = '(is_verified = TRUE OR is_verified IS NULL)';
const DAY = 24 * HOUR;
// How long the app stays signed in without being opened. Each request starts the count again.
const APP_SIGN_IN_DAYS = 90;

// The app asks for JSON. Web forms keep getting a redirect, with the message in the address.
const wantsJson = req => req.accepts(['html', 'json']) === 'json';
function answer(req, res, { status = 200, error, message, web, ...extra }) {
  if (wantsJson(req)) return res.status(status).json(error ? { success: false, error } : { success: true, message, ...extra });
  if (web) return res.redirect(web);
  res.status(status).send(error);
}
const withMessage = (page, key, text) => `${page}${page.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(text)}`;

// Email verification request
router.post('/send-verification', async (req, res) => {
  try {
    const { email, referralCode } = req.body;
    if (!isText(email)) return answer(req, res, { status: 400, error: 'Email is required' });

    for (const table of ['users', 'vendors']) {
      const [found] = await pool.execute(`SELECT id FROM ${table} WHERE email = ? AND ${ACTIVE}`, [email]);
      if (found.length) return answer(req, res, { status: 400, error: 'Email already registered' });
    }

    const { token, hash } = newToken();
    const expires = new Date(Date.now() + 24 * HOUR);
    for (const table of ['users', 'vendors']) {
      await pool.execute(`INSERT INTO ${table} (email, verification_token, verification_expires, is_verified) VALUES (?, ?, ?, FALSE)
        ON DUPLICATE KEY UPDATE verification_token = VALUES(verification_token), verification_expires = VALUES(verification_expires)`, [email, hash, expires]);
    }
    // The database can treat two spellings as one address, so the link only ever goes to the saved one.
    const [[saved]] = await pool.execute('SELECT email FROM users WHERE verification_token = ?', [hash]);

    // The web keeps the code from a /r/ link in the session. The app sends it with the email.
    const referral = typeof referralCode === 'string' && /^[0-9a-f]{10}$/.test(referralCode) ? referralCode : req.session.referralCode;
    if (referral) await executeQuery('UPDATE users SET referred_by_code = ? WHERE email = ?', [referral, saved.email]);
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
      answer(req, res, { message: 'Check your email for the sign-up link.', web: '/verify-email?sent=true' });
    } catch (emailError) {
      logger.error('Email sending failed', emailError);
      const error = 'Email sending failed. Please check config.';
      answer(req, res, { status: 502, error, web: withMessage('/verify-email', 'error', error) });
    }
  } catch (error) {
    logger.error('Email verification error', error);
    answer(req, res, { status: 500, error: 'Error sending verification email' });
  }
});

// Request password reset
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    if (!isText(email)) return answer(req, res, { status: 400, error: 'Email is required', web: withMessage('/forgot-password', 'error', 'Email is required') });
    // The same reply whether or not the address has an account.
    const sent = { message: 'If that email has an account, a reset link is on its way.', web: '/forgot-password?sent=true' };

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
    if (!saved) return answer(req, res, sent);

    const mailOptions = {
      from: process.env.EMAIL_USER || 'your-email@gmail.com',
      to: saved,
      subject: 'Reset your Grabrush password',
      html: `<p>Click the link below to reset your password:</p><a href="${baseUrl()}/reset-password?token=${token}">Reset Password</a>`
    };

    const transporter = createTransporter();
    await transporter.sendMail(mailOptions);
    answer(req, res, sent);
  } catch (error) {
    logger.error('Forgot password error', error);
    answer(req, res, { status: 500, error: 'Failed to send reset email', web: withMessage('/forgot-password', 'error', 'Failed to send reset email') });
  }
});

// Reset password submission
router.post('/reset-password', async (req, res) => {
  try {
    const { token, password, confirm } = req.body;
    if (![token, password, confirm].every(isText)) {
      return answer(req, res, { status: 400, error: 'All fields are required', web: withMessage('/reset-password', 'error', 'All fields are required') });
    }
    const again = `/reset-password?token=${encodeURIComponent(token)}`;
    if (password !== confirm) return answer(req, res, { status: 400, error: 'Passwords do not match', web: withMessage(again, 'error', 'Passwords do not match') });
    const hashedPassword = await bcrypt.hash(password, 10);
    for (const table of ['users', 'vendors']) {
      // One statement checks and clears the token, so a link works once.
      const [updated] = await pool.execute(
        `UPDATE ${table} SET password = ?, reset_token = NULL, reset_expires = NULL WHERE reset_token = ? AND reset_expires > ?`,
        [hashedPassword, hashToken(token), new Date()]);
      if (updated.affectedRows) return answer(req, res, { message: 'Password updated. Please sign in.', web: withMessage('/login', 'success', 'Password updated. Please sign in.') });
    }
    return answer(req, res, { status: 400, error: 'Invalid or expired token', web: withMessage(again, 'error', 'Invalid or expired token') });
  } catch (error) {
    logger.error('Reset password error', error);
    answer(req, res, { status: 500, error: 'Failed to reset password', web: withMessage('/reset-password', 'error', 'Failed to reset password') });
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
    const { userType, email, password, token, name, street, city, zip, phone, donationCause, businessName, businessType, location, businessContact } = req.body;
    const refuse = error => answer(req, res, { status: 400, error });
    if (!isText(token) || !isText(email)) return refuse('Token and email are required');
    const vendor = userType === 'vendor';
    if (vendor && ![businessName, password, location, businessContact].every(isText)) {
      return refuse('Business Name, Password, Location, and Business Contact No. are required');
    }
    if (vendor && !['restaurant', 'grocery'].includes(businessType)) return refuse('Choose restaurant or grocery store');
    if (!vendor && ![name, password].every(isText)) return refuse('Name, email, and password are required');
    if (!vendor && !DONATION_CAUSES.includes(donationCause)) return refuse('Choose where your share of our hunger donation goes');

    const hashedPassword = await bcrypt.hash(password, 10);
    const id = vendor
      ? await finishSignup('vendors', email, token, { business_name: businessName, business_type: businessType, password: hashedPassword, location, business_contact: businessContact })
      : await finishSignup('users', email, token, { name, password: hashedPassword, street: street || null, city: city || null, zip: zip || null, phone: phone || null, donation_cause: donationCause });
    if (!id) return refuse('This link has expired or was already used. Ask for a new one at /verify-email');

    if (!vendor) await recordSignup(id).catch(error => logger.error('Recording the referral failed', error));
    const message = vendor
      ? 'You are all set. Sign in to add your items. Customers see them once we approve your store.' : 'You are all set. Please sign in.';
    return answer(req, res, { message, web: withMessage('/login', 'success', message) });
  } catch (error) {
    logger.error('Registration error', error);
    const failed = 'We could not finish your sign-up. Please try again.';
    answer(req, res, { status: 500, error: failed, web: withMessage('/verify-email', 'error', failed) });
  }
});

// Login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!isText(email) || !isText(password)) return answer(req, res, { status: 400, error: 'Email and password are required' });
    const refuse = (status, error) => answer(req, res, { status, error, web: withMessage('/login', 'error', error) });

    const userResult = await executeQuery('SELECT * FROM users WHERE email = ? AND (is_verified = TRUE OR is_verified IS NULL)', [email]);
    let user = null; let userType = 'customer';
    if (userResult.success && userResult.data.length > 0) {
      user = userResult.data[0];
    } else {
      const vendorResult = await executeQuery('SELECT * FROM vendors WHERE email = ? AND (is_verified = TRUE OR is_verified IS NULL)', [email]);
      if (vendorResult.success && vendorResult.data.length > 0) { user = vendorResult.data[0]; userType = 'vendor'; }
    }
    if (!user) return refuse(401, 'Invalid email or password');
    if (!user.password) return refuse(401, 'Please complete your registration first');

    const isValidPassword = await bcrypt.compare(password, user.password);
    if (!isValidPassword) return refuse(401, 'Invalid email or password');

    if (user.suspended_at) return refuse(403, 'This account is suspended. Email us if you think this is a mistake.');

    req.session.userId = user.id; req.session.userEmail = user.email; req.session.userType = userType;
    req.session.userName = userType === 'vendor' ? user.business_name : user.name;
    // The app keeps the session id as its token and sends it back as "Authorization: Bearer <token>".
    if (wantsJson(req)) req.session.cookie.maxAge = APP_SIGN_IN_DAYS * DAY;

    // Browsers follow a redirect at once, so the sign-in has to be stored first.
    await new Promise((resolve, reject) => req.session.save(error => (error ? reject(error) : resolve())));
    answer(req, res, { token: req.sessionID, userType, userName: req.session.userName, web: userType === 'vendor' ? '/vendor/dashboard' : '/welcome' });
  } catch (error) {
    logger.error('Login error', error);
    answer(req, res, { status: 500, error: 'Login failed', web: withMessage('/login', 'error', 'Login failed') });
  }
});

// Logout
router.post('/logout', (req, res) => {
  req.session.destroy((err) => {
    if (err) return answer(req, res, { status: 500, error: 'Could not log out' });
    answer(req, res, { web: '/' });
  });
});

module.exports = { router, wantsJson };