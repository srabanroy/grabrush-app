// Customer home: real stores, mystery boxes and products from vendors.
(() => {
  const { esc, request, toast } = GR;
  const root = document.getElementById('homeSections');
  const state = { stores: [], boxes: [], products: [], favorites: [], term: '', sort: 'distance', category: 'all', location: GR.savedLocation(),
    shop: null, groceryType: '', groceryDistance: '', groceryDiscount: '', groceryFresh: '',
    favoritesOnly: false };

  const query = new URLSearchParams(window.location.search);
  const requested = query.get('category');
  state.shop = Number(query.get('shop')) || null;
  if (requested) state.category = requested;

  const isFavorite = store => state.favorites.some(f => f.name === store.name);
  const allowed = item => !state.favoritesOnly || isFavorite({ name: item.vendorName || item.name });

  function storeCard(store) {
    const favorite = isFavorite(store);
    const status = store.boxesLeft > 0 ? `${store.boxesLeft} mystery box${store.boxesLeft === 1 ? '' : 'es'} left` : 'No mystery boxes right now';
    return `<article class="store-card-home">
      <a href="/vendor-profile?id=${store.id}">
        ${store.logo ? `<img class="store-logo" src="${GR.image(store.logo)}" alt="" loading="lazy">` : `<span class="store-logo initial" aria-hidden="true">${esc(store.name.charAt(0).toUpperCase())}</span>`}
        <strong>${esc(store.name)}</strong>
        ${GR.starsHtml(store.rating)}
        <span class="store-status ${store.boxesLeft > 0 ? 'open' : ''}">${status}</span>
        <span class="store-distance-home">${store.distance !== null ? `${store.distance.toFixed(1)} mi away` : esc(store.address || '')}</span>
      </a>
      <button type="button" class="store-heart" data-favorite="${store.id}" aria-pressed="${favorite}" aria-label="${favorite ? 'Remove' : 'Save'} ${esc(store.name)} ${favorite ? 'from' : 'to'} favorites">${favorite ? '♥' : '♡'}</button>
    </article>`;
  }

  function section(title, items, card, { category, empty, grid }) {
    const alone = state.category !== 'all';
    const link = !alone && category && items.length ? `<button type="button" class="see-all-link" data-show="${category}">See all</button>` : '';
    const body = items.length
      ? `<div class="${alone || grid ? 'listing-grid' : 'deals-scroll'}">${(alone ? items : items.slice(0, 10)).map(card).join('')}</div>`
      : `<p class="listing-empty">${empty}</p>`;
    return `<section class="deals-section"><div class="section-header"><h2>${title}</h2>${link}</div>${body}</section>`;
  }

  // The box whose pickup window ends first gets the big card.
  function featured(box) {
    return `<section class="feature">
      ${GR.picture(box, 'feature-photo')}
      <p class="pickup-info">Closing soon, ${GR.duration(new Date(box.pickupEnd) - Date.now())} left</p>
      <h3><a href="/vendor-profile?id=${box.vendorId}">${esc(box.vendorName)}: ${esc(box.name)}</a></h3>
      <p class="pickup-info">Pickup: ${GR.pickupWindow(box.pickupStart, box.pickupEnd)}</p>
      <div class="price-section">${GR.priceHtml(box)}</div>
      <div class="card-meta">${GR.metaHtml(box)}</div>
      ${GR.buyButtons(box)}
    </section>`;
  }

  // Premium and dine-in: one table open at a time. Hover opens it on a computer, a tap on a phone.
  function accordion(items) {
    const open = Math.max(0, items.findIndex(i => i.id === state.openDish));
    return `<div class="dine-accordion">${items.map((item, i) => `<article class="dine-panel${i === open ? ' open' : ''}" data-dish="${item.id}">
      ${GR.picture(item, '')}
      <button type="button" class="dine-toggle" aria-expanded="${i === open}"><span>${esc(item.name)}</span></button>
      <div class="dine-body">
        <h3>${esc(item.name)}</h3>
        <a href="/vendor-profile?id=${item.vendorId}">${esc(item.vendorName)}</a>
        <p>${GR.windowHtml(item)}</p>
        <div class="price-section">${GR.priceHtml(item)}</div>
        ${item.servicePercent ? `<p>Includes ${item.servicePercent}% service charge</p>` : ''}
        ${GR.buyButtons(item)}
      </div></article>`).join('')}</div>`;
  }

  function dineSection(items, empty) {
    const options = { category: 'premium-dine-in', empty };
    if (state.category !== 'premium-dine-in' || items.length < 2) return section('Premium and dine-in', items, GR.productCard, options);
    const rest = items.slice(5);
    return `<section class="deals-section"><h2>Premium and dine-in</h2>${accordion(items.slice(0, 5))}
      ${rest.length ? `<div class="listing-grid">${rest.map(GR.productCard).join('')}</div>` : ''}</section>`;
  }

  const isGroceryItem = p => p.category === 'grocery';

  // The shop cards and the aisle list come from what is on sale right now.
  function drawGroceryFilters() {
    const bar = document.getElementById('groceryFilters');
    bar.hidden = state.category !== 'grocery';
    document.querySelector('.search-input').placeholder = bar.hidden ? 'Search for food or restaurants' : 'Search groceries by name, brand or aisle';
    if (bar.hidden) return;
    const groceries = GR.nearby(state.products, state.location).filter(isGroceryItem);
    const count = id => groceries.filter(p => p.vendorId === id).length;
    const shops = GR.sortItems(GR.nearby(state.stores, state.location).filter(s => s.type === 'grocery' || count(s.id)), 'distance');
    if (state.shop && !shops.some(s => s.id === state.shop)) {
      const chosen = state.stores.find(s => s.id === state.shop);
      if (chosen) shops.unshift({ ...chosen, distance: null });
    }
    document.getElementById('shopPicker').innerHTML = [{ id: null, name: 'All shops' }, ...shops].map(s => `<button type="button"
      class="shop-chip" data-shop="${s.id || ''}" aria-pressed="${state.shop === s.id}"><strong>${esc(s.name)}</strong>
      <span>${s.id ? `${count(s.id)} item${count(s.id) === 1 ? '' : 's'}${s.distance !== null ? `, ${s.distance.toFixed(1)} mi` : ''}` : `${groceries.length} items`}</span></button>`).join('');
    const types = [...new Set(groceries.map(p => p.groceryType).filter(Boolean))].sort();
    if (state.groceryType && !types.includes(state.groceryType)) types.push(state.groceryType);
    const select = document.getElementById('groceryType');
    if (document.activeElement !== select) {
      select.innerHTML = `<option value="">All</option>${types.map(t => `<option>${esc(t)}</option>`).join('')}`;
      select.value = state.groceryType;
    }
  }

  const passesGroceryFilters = p => (!state.shop || p.vendorId === state.shop)
    && (!state.groceryType || p.groceryType === state.groceryType)
    && (!state.groceryDistance || (p.distance !== null && p.distance <= Number(state.groceryDistance)))
    && (!state.groceryDiscount || p.savePercent >= Number(state.groceryDiscount))
    && (!state.groceryFresh || (p.freshUntil && GR.daysLeft(p.freshUntil) >= Number(state.groceryFresh)));

  function render() {
    drawGroceryFilters();
    const prepare = items => GR.sortItems(GR.nearby(items, state.location).filter(i => allowed(i) && GR.matches(i, state.term)), state.sort);
    const allBoxes = prepare(state.boxes);
    const products = prepare(state.products);
    const storeSort = ['name', 'distance'].includes(state.sort) ? state.sort : 'distance';
    const withMatch = new Set([...allBoxes, ...products].map(i => i.vendorId));
    const stores = GR.sortItems(GR.nearby(state.stores, state.location)
      .filter(s => allowed(s) && (GR.matches(s, state.term) || withMatch.has(s.id))), storeSort);
    const none = state.term ? 'Nothing matches your search.' : state.favoritesOnly ? 'Nothing here from your favorites right now. Tap a heart to save a store.' : null;

    const soonest = state.category === 'all' && !state.term && GR.sortItems(allBoxes, 'ending')[0];
    const otherBoxes = allBoxes.filter(b => b !== soonest);

    const all = {
      stores: () => section('Restaurants and shops near you', stores, storeCard, { category: 'stores', empty: none || 'No stores near you yet. Try a wider search radius.' }),
      'mystery-box': () => soonest && !otherBoxes.length ? '' : section('Mystery box deals', otherBoxes, GR.boxCard, { category: 'mystery-box', empty: none || 'No mystery boxes near you right now.' }),
      today: () => section('Today\'s offers', products.filter(p => p.today), GR.productCard, { category: 'today', empty: none || 'No offers for today yet.' }),
      'premium-dine-in': () => dineSection(products.filter(p => p.isPremium || p.dineIn || p.category === 'premium-dine-in'), none || 'No premium dishes near you right now.'),
      grocery: () => section('Grocery deals', products.filter(p => isGroceryItem(p) && (state.category !== 'grocery' || passesGroceryFilters(p))), GR.productCard,
        { category: 'grocery', empty: none || (state.category === 'grocery' && state.products.some(isGroceryItem) ? 'No groceries match these filters.' : 'No grocery deals near you right now.') }),
      deals: () => section('All deals', products.filter(p => p.savePercent > 0), GR.productCard, { category: 'deals', empty: none || 'No discounted items near you right now.' })
    };
    root.innerHTML = state.category !== 'all' && all[state.category]
      ? all[state.category]()
      : (soonest ? featured(soonest) : '') + ['mystery-box', 'stores', 'today', 'premium-dine-in', 'grocery', 'deals'].map(k => all[k]()).join('');
    document.querySelectorAll('.category-item').forEach(item => {
      const active = item.dataset.category === (all[state.category] && state.category !== 'stores' ? state.category : 'all');
      item.classList.toggle('active', active);
    });
  }

  function show(category) {
    state.category = category;
    state.shop = null;
    window.history.replaceState(null, '', category === 'all' ? '/welcome' : `/welcome?category=${encodeURIComponent(category)}`);
    render();
    window.scrollTo({ top: 0 });
  }

  async function toggleFavorite(id) {
    const store = state.stores.find(s => s.id === id);
    if (!store) return;
    try {
      const data = await request(isFavorite(store) ? '/api/favorites/remove' : '/api/favorites/add', {
        method: 'POST', body: { storeName: store.name, storeType: store.type, storeId: store.id, lat: store.lat, lng: store.lng }
      });
      state.favorites = data.favorites;
      render();
    } catch (error) { toast(error.message, true); }
  }

  /* Notifications */
  async function loadNotifications() {
    const list = document.getElementById('notificationList');
    const badge = document.getElementById('notificationBadge');
    try {
      const { notifications, reminders } = await request('/api/notifications');
      const now = Date.now();
      const live = reminders.map(r => {
        const start = r.pickupStart ? new Date(r.pickupStart).getTime() : 0;
        const end = new Date(r.pickupEnd).getTime();
        const open = now >= start;
        const closes = r.closingTime ? ` Store closes at ${GR.clock(r.closingTime)}.` : '';
        return {
          urgent: open ? end - now < 60 * 60000 : start - now < 30 * 60000,
          title: open ? `Pick up within ${GR.duration(end - now)}` : `Pickup opens in ${GR.duration(start - now)}`,
          body: `${r.name}, ${r.vendorName}.${closes}`, link: `/order-confirmation?checkout=${r.checkoutId}`
        };
      });
      const items = [...live, ...notifications.map(n => ({ title: n.title, body: n.body, link: n.link, unread: !n.read_at }))];
      badge.style.display = items.some(i => i.urgent || i.unread) ? 'block' : 'none';
      list.innerHTML = items.length ? items.map(i => `<a class="notification-item${i.urgent ? ' urgent' : ''}" href="${esc(i.link || '#')}">
        <div class="notification-item-title">${esc(i.title)}</div>
        ${i.body ? `<div class="notification-item-time">${esc(i.body)}</div>` : ''}</a>`).join('')
        : '<div class="notification-item"><div class="notification-item-title">No new notifications</div></div>';
    } catch {
      list.innerHTML = '<div class="notification-item"><div class="notification-item-title">Notifications could not be loaded</div></div>';
    }
  }

  function wireNotifications() {
    const icon = document.getElementById('notificationIcon');
    const panel = document.getElementById('notificationPanel');
    const toggle = () => {
      const open = panel.classList.toggle('open');
      panel.setAttribute('aria-hidden', String(!open));
      if (open) request('/api/notifications/read', { method: 'POST' }).catch(() => {});
    };
    icon.addEventListener('click', toggle);
    icon.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    document.addEventListener('click', e => {
      if (!panel.contains(e.target) && !icon.contains(e.target)) {
        panel.classList.remove('open');
        panel.setAttribute('aria-hidden', 'true');
      }
    });
  }

  async function loadAvatar() {
    try {
      const { user } = await request('/api/profile-summary');
      if (user && user.avatar_url) document.getElementById('profileAvatar').innerHTML = `<img src="${GR.image(user.avatar_url)}" alt="Profile">`;
    } catch { /* The initial stays. */ }
  }

  async function loadListings(quiet = false) {
    try {
      const { stores, boxes, products } = await request('/api/listings');
      Object.assign(state, { stores, boxes, products });
      // Don't redraw under someone reading a box's details.
      if (!quiet || !root.querySelector('details[open]')) render();
    } catch (error) {
      if (!quiet) root.innerHTML = `<p class="listing-empty">${esc(error.message)}</p>`;
    }
  }

  document.querySelectorAll('.category-item').forEach(item => {
    if (item.tagName === 'A') return;
    item.setAttribute('role', 'button');
    item.tabIndex = 0;
    item.addEventListener('click', () => show(item.dataset.category));
    item.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(item.dataset.category); } });
  });
  function openPanel(panel) {
    if (!panel || panel.classList.contains('open')) return;
    state.openDish = Number(panel.dataset.dish);
    panel.parentElement.querySelectorAll('.dine-panel').forEach(p => {
      p.classList.toggle('open', p === panel);
      p.querySelector('.dine-toggle').setAttribute('aria-expanded', String(p === panel));
    });
  }
  if (matchMedia('(hover: hover)').matches) root.addEventListener('mouseover', e => openPanel(e.target.closest('.dine-panel')));

  root.addEventListener('click', e => {
    const toggle = e.target.closest('.dine-toggle');
    if (toggle) openPanel(toggle.parentElement);
    const more = e.target.closest('[data-show]');
    const heart = e.target.closest('[data-favorite]');
    if (more) show(more.dataset.show);
    if (heart) toggleFavorite(Number(heart.dataset.favorite));
  });
  const input = document.querySelector('.search-input');
  const clear = document.querySelector('.search-clear');
  input.addEventListener('input', () => { state.term = input.value; clear.classList.toggle('visible', !!input.value.trim()); render(); });
  clear.addEventListener('click', () => { input.value = ''; state.term = ''; clear.classList.remove('visible'); render(); });
  document.getElementById('favoritesOnly').addEventListener('change', e => { state.favoritesOnly = e.target.checked; render(); });
  document.getElementById('sortSelect').addEventListener('change', e => { state.sort = e.target.value; render(); });

  document.getElementById('shopPicker').addEventListener('click', e => {
    const chip = e.target.closest('[data-shop]');
    if (!chip) return;
    state.shop = Number(chip.dataset.shop) || null;
    window.history.replaceState(null, '', `/welcome?category=grocery${state.shop ? `&shop=${state.shop}` : ''}`);
    render();
  });
  ['groceryType', 'groceryDistance', 'groceryDiscount', 'groceryFresh'].forEach(id =>
    document.getElementById(id).addEventListener('change', e => { state[id] = e.target.value; e.target.blur(); render(); }));

  GR.wireBuying(root);
  GR.showLocation();
  wireNotifications();
  loadNotifications();
  loadAvatar();
  request('/api/favorites').then(d => { state.favorites = d.favorites; render(); }).catch(() => {});
  loadListings();
  GR.detectLocation().then(location => { state.location = location; GR.showLocation(); render(); });
  setInterval(() => { if (!document.hidden) { loadListings(true); loadNotifications(); } }, 30000);
})();
