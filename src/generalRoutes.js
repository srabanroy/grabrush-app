const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const router = express.Router();
const { executeQuery } = require('../database');

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const avatarDir = path.join(__dirname, '..', 'public', 'uploads', 'avatars');
if (!fs.existsSync(avatarDir)) {
  fs.mkdirSync(avatarDir, { recursive: true });
}

const avatarStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, avatarDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.png';
    cb(null, `avatar-${req.session.userId}-${Date.now()}${ext}`);
  }
});

const uploadAvatar = multer({
  storage: avatarStorage,
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) return cb(new Error('Invalid file type'));
    cb(null, true);
  },
  limits: { fileSize: 2 * 1024 * 1024 }
});

// Welcome page after successful login
router.get('/welcome', (req, res) => {
  if (!req.session.userId) return res.redirect('/');
  const fullName = req.session.userName || 'Food lover';
  const firstName = String(fullName).split(' ')[0] || 'Food lover';
  const userType = req.session.userType || 'customer';

  if (userType === 'vendor') return res.redirect('/vendor/dashboard');

  // New customer welcome page matching Figma design
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Grabrush - Home</title>
  <link rel="stylesheet" href="/style.css" />
  <style>
    body { max-width: 100% !important; margin: 0 !important; padding: 0 !important; background: #fff !important; }
  </style>
</head>
<body>
  <div class="app-container">
    <!-- Top Header -->
    <header class="app-header">
      <div class="header-top">
        <a href="/location" class="location-selector">
          <svg class="location-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/>
            <circle cx="12" cy="10" r="3"/>
          </svg>
          <span class="location-text">Set your location</span>
          <svg class="chevron-icon" width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </a>
        <a href="/profile" class="profile-bubble" id="profileBubble" aria-label="Profile">
          <div class="profile-avatar" id="profileAvatar">${escapeHtml(firstName.charAt(0).toUpperCase())}</div>
        </a>
        <div class="notification-icon" id="notificationIcon" role="button" aria-label="Notifications" tabindex="0">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path d="M10 2C6.69 2 4 4.69 4 8v4.59l-1.71 1.7a1 1 0 00-.29.7v1a1 1 0 001 1h14a1 1 0 001-1v-1a1 1 0 00-.29-.7L16 12.59V8c0-3.31-2.69-6-6-6z" fill="currentColor"/>
          </svg>
          <span class="notification-badge" id="notificationBadge"></span>
        </div>
        <div class="notification-panel" id="notificationPanel" aria-hidden="true">
          <div class="notification-title">Notifications</div>
          <div class="notification-list" id="notificationList"></div>
        </div>
      </div>
      <div class="search-bar">
        <svg class="search-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
          <circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5"/>
          <path d="m13 13 3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
        <input type="text" placeholder="Search for food or restaurants" class="search-input" />
        <button type="button" class="search-clear" aria-label="Clear search">×</button>
      </div>
    </header>

    <!-- Category Filter Bar -->
    <div class="category-bar">
      <div class="category-item active" data-category="all">
        <div class="category-icon">□</div>
        <span>All</span>
      </div>
          <a href="/mystery-box" class="category-item" data-category="mystery-box">
            <div class="category-icon">🎁</div>
            <span>Mystery Box</span>
          </a>
      <div class="category-item" data-category="premium-dine-in">
        <div class="category-icon">⭐</div>
        <span>Premium Dine-in</span>
      </div>
      <div class="category-item" data-category="grocery">
        <div class="category-icon">🛒</div>
        <span>Grocery</span>
      </div>
      <div class="category-item" data-category="deals">
        <div class="category-icon">🏷️</div>
        <span>Deals</span>
      </div>
    </div>

    <!-- Main Content -->
    <main class="main-content">
      <div class="sort-bar">
        <label class="sort-label" for="sortSelect">Sort by</label>
        <select id="sortSelect" class="sort-select">
          <option value="distance">Nearest</option>
          <option value="savings">Biggest savings</option>
          <option value="price">Lowest price</option>
          <option value="name">Name (A–Z)</option>
          <option value="expiry">Expiring soonest</option>
        </select>
        <label class="favorites-only"><input type="checkbox" id="favoritesOnly"> Favorites only</label>
      </div>
      <div id="groceryFilters" hidden>
        <div id="shopPicker" class="shop-picker" role="group" aria-label="Choose a shop"></div>
        <div class="listing-filters">
          <label>Aisle <select id="groceryType" class="sort-select"><option value="">All</option></select></label>
          <label>Distance <select id="groceryDistance" class="sort-select">
            <option value="">Any</option><option value="1">Within 1 mi</option><option value="3">Within 3 mi</option><option value="5">Within 5 mi</option><option value="10">Within 10 mi</option></select></label>
          <label>Discount <select id="groceryDiscount" class="sort-select">
            <option value="">Any</option><option value="10">10% or more</option><option value="25">25% or more</option><option value="50">50% or more</option></select></label>
          <label>Fresh for <select id="groceryFresh" class="sort-select">
            <option value="">3+ days</option><option value="5">5+ days</option><option value="7">7+ days</option><option value="14">14+ days</option></select></label>
          <a href="/location" class="see-all-link">Pick a shop on the map</a>
        </div>
      </div>
      <div id="homeSections"><p class="listing-empty">Loading deals…</p></div>
    </main>

    <!-- Bottom Navigation -->
    <nav class="bottom-nav">
      <a href="/welcome" class="nav-item active">
        <svg class="nav-icon" width="24" height="24" viewBox="0 0 24 24" fill="none">
          <path d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span>Home</span>
      </a>
      <a href="/cart" class="nav-item">
        <svg class="nav-icon" width="24" height="24" viewBox="0 0 24 24" fill="none">
          <path d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span>Cart</span>
      </a>
      <a href="/favorites" class="nav-item">
        <svg class="nav-icon" width="24" height="24" viewBox="0 0 24 24" fill="none">
          <path d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span>Favourites</span>
      </a>
      <a href="/account" class="nav-item">
        <svg class="nav-icon" width="24" height="24" viewBox="0 0 24 24" fill="none">
          <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          <circle cx="12" cy="7" r="4" stroke="currentColor" stroke-width="2"/>
        </svg>
        <span>Account</span>
      </a>
    </nav>
  </div>

  <div id="locationMessage" style="display: none;"></div>
  <script src="/common.js"></script>
  <script src="/welcome-customer.js"></script>
</body>
</html>`;
  res.send(html);
});

// Location page with map
router.get('/location', (req, res) => {
  if (!req.session.userId || req.session.userType !== 'customer') return res.redirect('/');
  const fullName = req.session.userName || 'Food lover';
  const firstName = String(fullName).split(' ')[0] || 'Food lover';
  // Pass firstName via query or store in session for location.html
  req.session.tempFirstName = firstName;
  res.sendFile(require('path').join(__dirname, '..', 'public', 'location.html'));
});

// Customer profile page (favorites + order summary)
router.get('/profile', (req, res) => {
  if (!req.session.userId || req.session.userType !== 'customer') return res.redirect('/');
  res.sendFile(require('path').join(__dirname, '..', 'public', 'profile.html'));
});

// Profile data (favorites + recent orders + weekly spend)
router.get('/api/profile-data', async (req, res) => {
  if (!req.session.userId || req.session.userType !== 'customer') {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const userId = req.session.userId;
    const userResult = await executeQuery('SELECT name, favorites FROM users WHERE id = ?', [userId]);
    const favorites = userResult.success && userResult.data.length && userResult.data[0].favorites
      ? JSON.parse(userResult.data[0].favorites)
      : [];

    const ordersResult = await executeQuery(
      "SELECT id, price, created_at, status FROM orders WHERE user_id = ? AND status IN ('in_progress','ready','completed') ORDER BY created_at DESC LIMIT 5",
      [userId]
    );
    const orders = ordersResult.success ? ordersResult.data : [];

    const weeklyResult = await executeQuery(
      "SELECT COALESCE(SUM(price),0) AS total FROM orders WHERE user_id = ? AND status IN ('in_progress','ready','completed') AND created_at >= (NOW() - INTERVAL 7 DAY)",
      [userId]
    );
    const weeklySpend = weeklyResult.success && weeklyResult.data.length ? weeklyResult.data[0].total : 0;

    res.json({
      success: true,
      name: userResult.success && userResult.data.length ? userResult.data[0].name : 'User',
      favorites,
      orders,
      weeklySpend
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Vendor profile page (public view for customers)
router.get('/vendor-profile', (req, res) => {
  if (!req.session.userId) return res.redirect('/');
  res.sendFile(require('path').join(__dirname, '..', 'public', 'vendor-profile.html'));
});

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

// Favorites page
router.get('/favorites', (req, res) => {
  if (!req.session.userId || req.session.userType !== 'customer') return res.redirect('/');
  res.sendFile(require('path').join(__dirname, '..', 'public', 'favorites.html'));
});

// Account page
router.get('/account', (req, res) => {
  if (!req.session.userId) return res.redirect('/');
  const fullName = req.session.userName || 'User';
  const firstName = String(fullName).split(' ')[0] || 'User';
  const userType = req.session.userType || 'customer';
  
  res.send(`
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>Grabrush - Account</title>
      <link rel="stylesheet" href="/style.css" />
      <style>
        body { max-width: 100% !important; margin: 0 !important; padding: 0 !important; background: #fff !important; }
      </style>
    </head>
    <body>
      <div class="app-container">
        <header class="app-header">
          <div class="header-top">
            <h1 style="color: white; font-size: 18px; margin: 0;">Account</h1>
          </div>
        </header>
        <main class="main-content" style="padding: 20px;">
          <div style="text-align: center; margin-bottom: 30px;">
            <div style="width: 80px; height: 80px; background: #4CAF50; border-radius: 50%; margin: 0 auto 16px; display: flex; align-items: center; justify-content: center; color: white; font-size: 32px; font-weight: bold; overflow:hidden;">
              <span id="profileAvatarInitial">${escapeHtml(firstName.charAt(0).toUpperCase())}</span>
              <img id="profileAvatarImage" alt="Profile" style="display:none;width:100%;height:100%;object-fit:cover;" />
            </div>
            <h2 style="margin: 0 0 8px 0; color: #333;">${escapeHtml(fullName)}</h2>
            <p style="color: #666; margin: 0;">${userType === 'customer' ? 'Customer' : 'Vendor'}</p>
          </div>
          <form action="/api/profile/avatar" method="POST" enctype="multipart/form-data" style="margin-bottom:16px;">
            <label style="font-size:14px; color:#333; font-weight:600;">Profile photo</label>
            <input type="file" name="avatar" accept="image/*" style="display:block; margin:8px 0 10px;" />
            <button type="submit" class="logout-button" style="width: 100%; background:#4CAF50;">Upload Photo</button>
          </form>
          <div style="background:#fff; border:1px solid #e0e0e0; border-radius:12px; padding:16px; margin-bottom:16px;">
            <h3 style="margin:0 0 10px; font-size:16px; color:#333;">Address</h3>
            <p style="margin:0; color:#666;" id="accountAddress">No address saved</p>
          </div>
          <div style="background:#fff; border:1px solid #e0e0e0; border-radius:12px; padding:16px; margin-bottom:16px;">
            <h3 style="margin:0 0 10px; font-size:16px; color:#333;">Orders</h3>
            <p style="margin:0;"><a href="/my-orders" style="color:#2e7d32; font-weight:600;">See my orders</a></p>
          </div>
          <div style="background:#fff; border:1px solid #e0e0e0; border-radius:12px; padding:16px; margin-bottom:16px;">
            <h3 style="margin:0 0 10px; font-size:16px; color:#333;">Rewards and help</h3>
            <p style="margin:0;"><a href="/rewards" style="color:#2e7d32; font-weight:600;">See my credit</a> &nbsp; <a href="/support" style="color:#2e7d32; font-weight:600;">Get help</a></p>
          </div>
          <div id="alertSettings" class="alert-settings" ${userType === 'customer' ? '' : 'hidden'}>
            <h3>Deal alerts</h3>
            <label><input type="checkbox" id="dealAlerts"> Tell me about new offers and mystery boxes</label>
            <label><input type="checkbox" id="favoritesOnly"> Only from my favorite stores</label>
            <p id="alertStatus" role="status">Alerts show under the bell on your home page.</p>
          </div>
          <form action="/logout" method="POST" style="margin-top: 40px;">
            <button type="submit" class="logout-button" style="width: 100%;">Logout</button>
          </form>
        </main>
        <nav class="bottom-nav">
          <a href="/welcome" class="nav-item">
            <svg class="nav-icon" width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span>Home</span>
          </a>
          <a href="/cart" class="nav-item">
            <svg class="nav-icon" width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span>Cart</span>
          </a>
          <a href="/favorites" class="nav-item">
            <svg class="nav-icon" width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span>Favourites</span>
          </a>
          <a href="/account" class="nav-item active">
            <svg class="nav-icon" width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
              <circle cx="12" cy="7" r="4" stroke="currentColor" stroke-width="2"/>
            </svg>
            <span>Account</span>
          </a>
        </nav>
      </div>
      <script>
        (() => {
          if (document.getElementById('alertSettings').hidden) return;
          const alerts = document.getElementById('dealAlerts');
          const favorites = document.getElementById('favoritesOnly');
          const status = document.getElementById('alertStatus');
          const show = data => { alerts.checked = data.dealAlerts; favorites.checked = data.favoritesOnly; favorites.disabled = !data.dealAlerts; };
          const send = (options) => fetch('/api/deal-alerts', options).then(r => r.json()).then(data => { if (!data.success) throw new Error(data.error); show(data); });
          send().catch(() => { status.textContent = 'Could not load your alert settings.'; });
          const save = () => send({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dealAlerts: alerts.checked, favoritesOnly: favorites.checked }) })
            .then(() => { status.textContent = 'Saved'; }, () => { status.textContent = 'Not saved. Please try again.'; });
          alerts.addEventListener('change', save);
          favorites.addEventListener('change', save);
        })();
        fetch('/api/profile-summary').then(r => r.json()).then(data => {
          if (!data.success || !data.user) return;
          const address = [data.user.street, data.user.city, data.user.zip].filter(Boolean).join(', ');
          if (address) document.getElementById('accountAddress').textContent = address;
          if (!data.user.avatar_url) return;
          const img = document.getElementById('profileAvatarImage');
          const initial = document.getElementById('profileAvatarInitial');
          img.src = data.user.avatar_url;
          img.style.display = 'block';
          if (initial) initial.style.display = 'none';
        });
      </script>
    </body>
    </html>
  `);
});

// Upload avatar
router.post('/api/profile/avatar', uploadAvatar.single('avatar'), async (req, res) => {
  if (!req.session.userId) return res.status(401).send('Unauthorized');
  if (!req.file) return res.status(400).send('No file uploaded');
  const avatarUrl = `/uploads/avatars/${req.file.filename}`;
  try {
    await executeQuery('UPDATE users SET avatar_url = ? WHERE id = ?', [avatarUrl, req.session.userId]);
    res.redirect('/account');
  } catch (error) {
    res.status(500).send('Failed to update avatar');
  }
});

module.exports = router;
