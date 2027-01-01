const express = require('express');
const { sharedRules } = require('./settings');

const router = express.Router();
const { executeQuery } = require('../database');
const { photoUpload, removePhoto } = require('./uploads');
const { currentStaff, AdminError } = require('./staff');
const { deleteAccount } = require('./accounts');
const { wantsJson } = require('./authRoutes');

const uploadAvatar = photoUpload('avatar', 'avatars', 2);

// Who is signed in. The web app uses this to decide which pages to show.
router.get('/api/session', async (req, res, next) => {
  try {
    const vendor = req.session.userId && req.session.userType === 'vendor'
      && (await executeQuery('SELECT business_type FROM vendors WHERE id = ?', [req.session.userId])).data?.[0];
    res.json({
      success: true, signedIn: !!req.session.userId, userType: req.session.userType || null,
      userName: req.session.userName || null, staff: !!(await currentStaff(req)),
      ...(vendor ? { businessType: vendor.business_type } : {})
    });
  } catch (error) { next(error); }
});

// The business rules the sign-up, customer and vendor pages mention or check.
router.get('/api/rules', (req, res) => res.json({ success: true, rules: sharedRules() }));

// Get user info (first name)
router.get('/api/user-info', (req, res) => {
  if (!req.session.userId) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  const fullName = req.session.userName || 'Food lover';
  const firstName = String(fullName).split(' ')[0] || 'Food lover';
  res.json({ success: true, firstName });
});

// Profile summary for home bubble
router.get('/api/profile-summary', async (req, res) => {
  if (!req.session.userId || req.session.userType !== 'customer') {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const userResult = await executeQuery(
      'SELECT id, name, street, city, zip, avatar_url FROM users WHERE id = ?',
      [req.session.userId]
    );
    const user = userResult.success && userResult.data.length ? userResult.data[0] : null;

    const ordersResult = await executeQuery(
      "SELECT id, price, created_at FROM orders WHERE user_id = ? AND status IN ('in_progress','ready','completed') ORDER BY created_at DESC LIMIT 2",
      [req.session.userId]
    );
    const orders = ordersResult.success ? ordersResult.data : [];

    const totalResult = await executeQuery(
      "SELECT COALESCE(SUM(price),0) AS total FROM orders WHERE user_id = ? AND status IN ('in_progress','ready','completed')",
      [req.session.userId]
    );
    const totalSpend = totalResult.success && totalResult.data.length ? totalResult.data[0].total : 0;

    res.json({
      success: true,
      user: user ? { name: user.name, street: user.street, city: user.city, zip: user.zip, avatar_url: user.avatar_url } : null,
      orders: orders.map(o => ({ id: o.id, price: o.price, created_at: o.created_at })),
      totalSpend
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get user's favorites
router.get('/api/favorites', async (req, res) => {
  if (!req.session.userId || req.session.userType !== 'customer') {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const result = await executeQuery('SELECT favorites FROM users WHERE id = ?', [req.session.userId]);
    if (result.success && result.data.length > 0) {
      const favorites = result.data[0].favorites ? JSON.parse(result.data[0].favorites) : [];
      res.json({ success: true, favorites });
    } else {
      res.json({ success: true, favorites: [] });
    }
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Add store to favorites
router.post('/api/favorites/add', async (req, res) => {
  if (!req.session.userId || req.session.userType !== 'customer') {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const { storeName, storeType, storeId, lat, lng } = req.body;
    if (!storeName) {
      return res.status(400).json({ success: false, error: 'Store name is required' });
    }
    
    // Get current favorites
    const result = await executeQuery('SELECT favorites FROM users WHERE id = ?', [req.session.userId]);
    let favorites = [];
    if (result.success && result.data.length > 0 && result.data[0].favorites) {
      favorites = JSON.parse(result.data[0].favorites);
    }
    
    // Check if already favorited
    const exists = favorites.find(fav => fav.name === storeName);
    if (exists) {
      return res.json({ success: true, message: 'Store already in favorites', favorites });
    }
    
    // Add new favorite
    favorites.push({ id: Number(storeId) || null, name: storeName, type: storeType, lat, lng });
    const favoritesJson = JSON.stringify(favorites);
    
    await executeQuery('UPDATE users SET favorites = ? WHERE id = ?', [favoritesJson, req.session.userId]);
    res.json({ success: true, message: 'Store added to favorites', favorites });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Remove store from favorites
router.post('/api/favorites/remove', async (req, res) => {
  if (!req.session.userId || req.session.userType !== 'customer') {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const { storeName } = req.body;
    if (!storeName) {
      return res.status(400).json({ success: false, error: 'Store name is required' });
    }
    
    // Get current favorites
    const result = await executeQuery('SELECT favorites FROM users WHERE id = ?', [req.session.userId]);
    let favorites = [];
    if (result.success && result.data.length > 0 && result.data[0].favorites) {
      favorites = JSON.parse(result.data[0].favorites);
    }
    
    // Remove favorite
    favorites = favorites.filter(fav => fav.name !== storeName);
    const favoritesJson = JSON.stringify(favorites);
    
    await executeQuery('UPDATE users SET favorites = ? WHERE id = ?', [favoritesJson, req.session.userId]);
    res.json({ success: true, message: 'Store removed from favorites', favorites });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Upload avatar
const requireSignIn = (req, res, next) => (req.session.userId ? next() : res.status(401).json({ success: false, error: 'Unauthorized' }));
// The web form gets plain text and a redirect, the app gets JSON.
const fail = (req, res, status, error) => (wantsJson(req) ? res.status(status).json({ success: false, error }) : res.status(status).send(error));
router.post('/api/profile/avatar', requireSignIn, uploadAvatar, async (req, res) => {
  if (!req.photoUrl) return fail(req, res, 400, 'No file uploaded');
  // Customers and vendors are numbered separately, so the same id can be two different people.
  const [table, column] = req.session.userType === 'vendor' ? ['vendors', 'logo_url'] : ['users', 'avatar_url'];
  const before = await executeQuery(`SELECT ${column} AS url FROM ${table} WHERE id = ?`, [req.session.userId]);
  const saved = await executeQuery(`UPDATE ${table} SET ${column} = ? WHERE id = ?`, [req.photoUrl, req.session.userId]);
  if (!saved.success) {
    removePhoto(req.photoUrl);
    return fail(req, res, 500, 'Failed to update avatar');
  }
  if (table === 'users' && before.success && before.data.length) removePhoto(before.data[0].url);
  if (wantsJson(req)) return res.json({ success: true, url: req.photoUrl });
  res.redirect('/account');
});

// "Delete my account", which Apple and Google require for apps with sign-up. Staff accounts are not deleted here.
router.delete('/api/account', requireSignIn, async (req, res, next) => {
  try {
    const type = req.session.userType === 'vendor' ? 'vendor' : 'customer';
    if (!await deleteAccount(type, req.session.userId)) return res.status(404).json({ success: false, error: 'Account not found' });
    req.session.destroy(() => res.json({ success: true }));
  } catch (error) {
    if (error instanceof AdminError) return res.status(error.status).json({ success: false, error: error.message });
    next(error);
  }
});

module.exports = router;
