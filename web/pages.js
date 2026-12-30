// The two pages that carry the visitor's name.
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function welcomePage({ userName }) {
  const fullName = userName || 'Food lover';
  const firstName = String(fullName).split(' ')[0] || 'Food lover';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="icon" type="image/svg+xml" href="/dishes/box.svg">
  <title>GrabRush - Home</title>
  <link rel="stylesheet" href="/style.css" />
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
        <div class="notification-icon" id="notificationIcon" role="button" aria-label="Notifications" tabindex="0">
          <svg width="24" height="24" viewBox="0 0 20 20" fill="none">
            <path d="M10 2C6.69 2 4 4.69 4 8v4.59l-1.71 1.7a1 1 0 00-.29.7v1a1 1 0 001 1h14a1 1 0 001-1v-1a1 1 0 00-.29-.7L16 12.59V8c0-3.31-2.69-6-6-6z" fill="currentColor"/>
          </svg>
          <span class="notification-badge" id="notificationBadge"></span>
        </div>
        <a href="/account" class="profile-bubble" id="profileBubble" aria-label="Account">
          <div class="profile-avatar" id="profileAvatar">${escapeHtml(firstName.charAt(0).toUpperCase())}</div>
        </a>
        <div class="notification-panel" id="notificationPanel" aria-hidden="true">
          <div class="notification-title">Notifications</div>
          <div class="notification-list" id="notificationList"></div>
        </div>
      </div>
      <h1 class="home-hello">What are you rescuing today?</h1>
      <div class="search-bar">
        <svg class="search-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
          <circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5"/>
          <path d="m13 13 3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
        <input type="text" placeholder="Search for food or restaurants" aria-label="Search" class="search-input" />
        <button type="button" class="search-clear" aria-label="Clear search">×</button>
      </div>
    </header>

    <!-- Category Filter Bar -->
    <div class="category-bar">
      <div class="category-item active" data-category="all"><img src="/dishes/burger.svg" alt=""><span>All</span></div>
      <a href="/mystery-box" class="category-item" data-category="mystery-box"><img src="/dishes/box.svg" alt=""><span>Mystery Box</span></a>
      <div class="category-item" data-category="premium-dine-in"><img src="/dishes/ramen.svg" alt=""><span>Premium Dine-in</span></div>
      <div class="category-item" data-category="grocery"><img src="/dishes/fruit.svg" alt=""><span>Grocery</span></div>
      <div class="category-item" data-category="deals"><img src="/dishes/pizza.svg" alt=""><span>Deals</span></div>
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
    <nav class="bottom-nav" data-nav="home"></nav>
  </div>

  <script src="/common.js"></script>
  <script src="/welcome-customer.js"></script>
</body>
</html>`;
}

function accountPage({ userName, userType }) {
  const fullName = userName || 'User';
  const firstName = String(fullName).split(' ')[0] || 'User';
  const customer = (userType || 'customer') === 'customer';
  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <link rel="icon" type="image/svg+xml" href="/dishes/box.svg">
      <title>GrabRush - Account</title>
      <link rel="stylesheet" href="/style.css" />
    </head>
    <body>
      <div class="app-container">
        <header class="app-header"><div class="header-top"><h1 class="page-title">Account</h1></div></header>
        <main class="main-content account-page">
          <div class="account-head">
            <div class="account-avatar">
              <span id="profileAvatarInitial">${escapeHtml(firstName.charAt(0).toUpperCase())}</span>
              <img id="profileAvatarImage" alt="Profile" hidden />
            </div>
            <div><h2>${escapeHtml(fullName)}</h2><p>${customer ? 'Customer' : 'Vendor'}</p></div>
          </div>
          ${customer ? '<div id="dashboard"><p class="listing-empty">Loading…</p></div>' : ''}
          <div class="account-links">
            ${customer ? '<a href="/my-orders">My orders</a><a href="/rewards">My credit</a>' : ''}<a href="/support">Get help</a>
          </div>
          <h2 class="section-title settings-title">Settings</h2>
          <form action="/api/profile/avatar" method="POST" enctype="multipart/form-data" class="my-order photo-form">
            <label for="avatarFile">Profile photo</label>
            <input type="file" id="avatarFile" name="avatar" accept="image/*" required />
            <button type="submit">Upload photo</button>
          </form>
          <section class="my-order"><h2>Address</h2><p id="accountAddress">No address saved</p></section>
          <div id="alertSettings" class="my-order alert-settings" ${customer ? '' : 'hidden'}>
            <h3>Deal alerts</h3>
            <label><input type="checkbox" id="dealAlerts"> Tell me about new offers and mystery boxes</label>
            <label><input type="checkbox" id="favoritesOnly"> Only from my favorite stores</label>
            <p id="alertStatus" role="status">Alerts show under the bell on your home page.</p>
          </div>
          <form action="/logout" method="POST"><button type="submit" class="logout-button wide">Log out</button></form>
        </main>
        <nav class="bottom-nav" data-nav="${customer ? '' : 'vendor-'}account"></nav>
      </div>
      <script src="/common.js"></script>
      ${customer ? '<script src="/rating.js"></script><script src="/pickup.js"></script><script src="/account.js"></script>' : ''}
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
          img.hidden = false;
          initial.hidden = true;
        });
      </script>
    </body>
    </html>
  `;
}

module.exports = { welcomePage, accountPage };
