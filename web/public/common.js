// Helpers shared by the customer and vendor pages.
const GR = (() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const money = value => `$${Number(value || 0).toFixed(2)}`;
  const image = url => esc(url || '/placeholder.svg');

  // Without a photo, an item is shown as the drawn dish that fits its name best.
  const dishes = [
    ['pizza', /pizza|calzone|focaccia/], ['sushi', /sushi|sashimi|nigiri|maki|poke|\broll/], ['taco', /taco|burrito|quesadilla|fajita|nacho/],
    ['ramen', /ramen|noodle|pho\b|soup|broth|curry|pasta|spaghetti|stew|chili/], ['burger', /burger|sandwich|slider|\bsub\b|wrap/],
    ['croissant', /croissant|pastr|danish|bakery/], ['muffin', /muffin|cupcake|scone/], ['donut', /donut|doughnut|bagel/],
    ['tart', /tart|cake|\bpie\b|dessert|brownie|cookie|cheesecake/], ['loaf', /bread|loaf|sourdough|baguette|\bbuns?\b|toast/],
    ['granola', /granola|cereal|oat|muesli|snack|chips|cracker/], ['milk', /milk|yogurt|cream|cheese|dairy|juice|egg|butter/],
    ['steak', /steak|beef|rib|lamb|pork|chicken|meat|turkey|bbq|grill|salmon|fish/],
    ['salad', /salad|bowl|veg|kale|spinach|lettuce|greens|tofu/], ['fruit', /fruit|apple|berr|banana|orange|mango|grape|produce/]
  ];
  function dish(item) {
    const words = [item.name, item.brand, item.groceryType, item.description].filter(Boolean).map(v => v.toLowerCase());
    if (item.type === 'mystery_box') return '/dishes/box.svg';
    for (const text of words) {
      const found = dishes.find(([, pattern]) => pattern.test(text));
      if (found) return `/dishes/${found[0]}.svg`;
    }
    return `/dishes/${item.category === 'grocery' ? 'fruit' : 'ramen'}.svg`;
  }
  const picture = (item, className) => `<img src="${esc(item.image || dish(item))}" alt="" class="${className} ${item.image ? 'photo' : 'drawn'}" loading="lazy">`;
  const time = date => new Date(date).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

  function day(date) {
    const d = new Date(date);
    const midnight = offset => { const m = new Date(); m.setHours(0, 0, 0, 0); m.setDate(m.getDate() + offset); return m; };
    if (d >= midnight(0) && d < midnight(1)) return 'Today';
    if (d >= midnight(1) && d < midnight(2)) return 'Tomorrow';
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }

  // `hours` is how long the customer has after ordering when the item has no window.
  function pickupWindow(start, end, hours) {
    if (!end) return hours ? `Within ${hours} hour${hours === 1 ? '' : 's'} of ordering` : 'Soon after ordering';
    if (!start) return `Before ${time(end)} ${['Today', 'Tomorrow'].includes(day(end)) ? day(end).toLowerCase() : `on ${day(end)}`}`;
    const sameDay = new Date(start).toDateString() === new Date(end).toDateString();
    return sameDay ? `${day(start)}, ${time(start)} – ${time(end)}` : `${day(start)} ${time(start)} – ${day(end)} ${time(end)}`;
  }

  // A calendar date (YYYY-MM-DD) with no time attached, such as an expiry date.
  const calendarDate = value => { const [y, m, d] = value.split('-').map(Number); return new Date(y, m - 1, d); };
  const shortDate = value => calendarDate(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  function daysLeft(value) { const now = new Date(); now.setHours(0, 0, 0, 0); return Math.round((calendarDate(value) - now) / 86400000); }

  const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || '';

  // "22:00" to "10:00 PM"
  function clock(hhmm) {
    if (!hhmm) return '';
    const [h, m] = hhmm.split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
  }

  function duration(ms) {
    const minutes = Math.max(0, Math.ceil(ms / 60000));
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return `${hours}h ${minutes % 60}m`;
    return `${Math.floor(hours / 24)} days`;
  }

  async function request(url, options = {}) {
    const init = { ...options };
    if (init.body && !(init.body instanceof FormData)) {
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(init.body);
    }
    let data;
    try {
      data = await (await fetch(url, init)).json();
    } catch {
      throw new Error('We could not reach GrabRush. Check your connection and try again.');
    }
    if (!data.success) throw new Error(data.error || 'Something went wrong. Please try again.');
    return data;
  }

  // { pickup: 5, quality: 4, quantity: null } to "Pickup 5 ★, Quality 4 ★"
  const ratingText = rating => [['Pickup', rating.pickup], ['Service', rating.service], ['Quality', rating.quality], ['Quantity', rating.quantity]]
    .filter(([, stars]) => stars).map(([label, stars]) => `${label} ${stars}\u00a0★`).join(', ');

  // A store's average, such as "★ 4.6 (12)". Nothing until enough orders are rated.
  const starsHtml = rating => (rating ? `<span class="store-stars" aria-label="Rated ${rating.average} out of 5 from ${rating.count} orders">★\u00a0${rating.average.toFixed(1)} (${rating.count})</span>` : '');

  /* Charts. Hover on a computer or tap on a phone to read one day; the table has them all. */
  const orderCount = n => `${n} order${n === 1 ? '' : 's'}`;
  function dayChart(byDay) {
    const best = byDay.reduce((a, b) => (b.sales > a.sales ? b : a));
    const label = d => `${shortDate(d.date)}: ${money(d.sales)}, ${orderCount(d.orders)}`;
    return `<p class="day-detail" aria-live="polite">Best day: ${shortDate(best.date)}, ${money(best.sales)}</p>
      <div class="day-chart" role="img" aria-label="Sales by day. The best day was ${shortDate(best.date)} with ${money(best.sales)}. The table below has every day.">
        ${byDay.map(d => `<div data-label="${esc(label(d))}"><i style="height:${best.sales > 0 && d.sales > 0 ? Math.max(2, d.sales / best.sales * 100) : 0}%"></i></div>`).join('')}</div>
      <div class="day-labels" aria-hidden="true"><span>${shortDate(byDay[0].date)}</span><span>Today</span></div>
      <details class="day-table"><summary>See every day</summary><table><thead><tr><th>Day</th><th>Orders</th><th>Sales</th></tr></thead>
        <tbody>${byDay.slice().reverse().map(d => `<tr><td>${shortDate(d.date)}</td><td>${d.orders}</td><td>${money(d.sales)}</td></tr>`).join('')}</tbody></table></details>`;
  }
  for (const type of ['pointerover', 'click']) {
    document.addEventListener(type, event => {
      const column = event.target.closest && event.target.closest('.day-chart > [data-label]');
      if (!column) return;
      column.parentElement.querySelectorAll('.picked').forEach(el => el.classList.remove('picked'));
      column.classList.add('picked');
      column.parentElement.previousElementSibling.textContent = column.dataset.label;
    });
  }
  // "5%, or $1.00 per order if that is more"
  const commissionText = (percent, minimum) => (minimum > 0 ? `${percent}%, or ${money(minimum)} per order if that is more` : `${percent}%`);

  // [{ name, text, value }], longest bar first
  function barList(items) {
    const top = Math.max(...items.map(i => i.value), 0);
    return `<div class="bar-list">${items.map(i => `<div><span><b>${esc(i.name)}</b><b>${esc(i.text)}</b></span><i style="width:${top > 0 ? Math.max(2, i.value / top * 100) : 0}%"></i></div>`).join('')}</div>`;
  }

  // The business rules vendor forms check, as set in the back office. Asked for once per page.
  let rulesRequest;
  const rules = () => (rulesRequest ||= request('/api/rules').then(reply => reply.rules));

  function toast(message, isError = false) {
    let el = document.getElementById('grToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'grToast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.className = `gr-toast visible${isError ? ' error' : ''}`;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { el.className = 'gr-toast'; }, 3500);
  }

  /* Location: remembered on this device, so addresses are looked up once and not on every page. */
  const read = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
  const savedLocation = () => read('grLocation');

  function detectLocation() {
    return new Promise(resolve => {
      if (!navigator.geolocation) return resolve(savedLocation());
      navigator.geolocation.getCurrentPosition(position => {
        const previous = savedLocation();
        const location = { lat: position.coords.latitude, lng: position.coords.longitude };
        const moved = !previous || !previous.label || miles(previous, location) > 0.3;
        if (!moved) location.label = previous.label;
        localStorage.setItem('grLocation', JSON.stringify(location));
        resolve(location);
        if (moved) lookUpAddress(location);
      }, () => resolve(savedLocation()), { timeout: 10000, maximumAge: 10 * 60 * 1000 });
    });
  }

  async function lookUpAddress(location) {
    try {
      const response = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${location.lat.toFixed(4)}&lon=${location.lng.toFixed(4)}&zoom=16`);
      const data = await response.json();
      if (!data.display_name) return;
      location.label = data.display_name.split(',').slice(0, 3).join(',');
      localStorage.setItem('grLocation', JSON.stringify(location));
      showLocation();
    } catch { /* The page works without an address label. */ }
  }

  function showLocation() {
    const el = document.querySelector('.location-text');
    const location = savedLocation();
    if (el && location) el.textContent = location.label || 'Near you';
  }

  function miles(a, b) {
    const rad = d => d * Math.PI / 180;
    const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
    return 3958.8 * 2 * Math.asin(Math.sqrt(h));
  }

  const radius = () => Number(localStorage.getItem('grRadiusMiles')) || 10;
  const setRadius = value => localStorage.setItem('grRadiusMiles', String(value));

  // Adds a distance and drops anything outside the radius. Stores without a map point stay visible.
  function nearby(items, location) {
    return items
      .map(i => ({ ...i, distance: location && i.lat !== null && i.lng !== null ? miles(location, i) : null }))
      .filter(i => i.distance === null || i.distance <= radius());
  }

  function sortItems(items, mode) {
    const far = i => (i.distance === null || i.distance === undefined ? Infinity : i.distance);
    const by = {
      distance: (a, b) => (far(a) === far(b) ? 0 : far(a) - far(b)),
      savings: (a, b) => b.savePercent - a.savePercent,
      price: (a, b) => a.price - b.price,
      name: (a, b) => a.name.localeCompare(b.name),
      expiry: (a, b) => (a.freshUntil || '9999').localeCompare(b.freshUntil || '9999'),
      ending: (a, b) => new Date(a.pickupEnd) - new Date(b.pickupEnd)
    };
    return items.slice().sort(by[mode] || by.distance);
  }

  const matches = (item, term) => {
    const t = term.trim().toLowerCase();
    return !t || [item.name, item.vendorName, item.description, item.category, item.brand, item.groceryType].some(v => v && v.toLowerCase().includes(t));
  };

  function priceHtml(item) {
    if (!item.savePercent) return `<span class="price-new">${money(item.price)}</span>`;
    return `<span class="price-old">${money(item.originalPrice)}</span>
      <span class="price-new">${money(item.price)}</span>
      <span class="save-tag">Save ${item.savePercent}%</span>`;
  }

  // "Dine in: Today, 5:00 PM – 9:00 PM" or "Pickup: ..."
  const windowHtml = item => (item.dineIn
    ? `<span>Dine in: ${item.pickupEnd ? pickupWindow(item.pickupStart, item.pickupEnd) : 'set your hours'}</span>`
    : `<span>Pickup: ${pickupWindow(item.pickupStart, item.pickupEnd, item.pickupHours)}</span>`);

  const metaHtml = item => [
    item.distance !== null && item.distance !== undefined ? `${item.distance.toFixed(1)} mi` : '',
    item.quantity <= 5 ? `${item.quantity} left` : ''
  ].filter(Boolean).map(t => `<span>${t}</span>`).join('');

  function boxCard(box) {
    return `<article class="mystery-box-card kind-box">
      ${picture(box, 'restaurant-image')}
      <a class="restaurant-name-below-image" href="/vendor-profile?id=${box.vendorId}">${esc(box.vendorName)} ${starsHtml(box.vendorRating)}</a>
      <div class="mystery-box-card-content">
        <div class="item-name">${esc(box.name)}</div>
        <div class="item-description">${esc(box.description)}</div>
        <div class="pickup-info"><span>Pickup: ${pickupWindow(box.pickupStart, box.pickupEnd)}</span></div>
        <div class="price-section">${priceHtml(box)}</div>
        <div class="card-meta">${metaHtml(box)}</div>
        <details class="more-info"><summary>More info</summary>
          <p>${esc(box.description)}</p>
          ${box.contents.length ? `<p><strong>Might include:</strong> ${box.contents.map(esc).join(', ')}</p>` : ''}
          <p><strong>Pick up at:</strong> ${esc(box.address)}</p>
          ${box.closingTime ? `<p><strong>Store closes:</strong> ${clock(box.closingTime)}</p>` : ''}
        </details>
        ${buyButtons(box)}
      </div></article>`;
  }

  // Every photo of an item. Most have one, or the drawing.
  const photoStrip = item => (item.photos && item.photos.length > 1
    ? `<div class="photo-strip"><div>${item.photos.map(image => picture({ ...item, image }, 'restaurant-image')).join('')}</div>
        <button type="button" data-next-photo aria-label="Next photo of ${esc(item.name)}">1/${item.photos.length} ›</button></div>`
    : picture(item, 'restaurant-image'));
  const photoAt = strip => Math.round(strip.scrollLeft / strip.clientWidth);
  document.addEventListener('click', event => {
    const button = event.target.closest && event.target.closest('[data-next-photo]');
    if (!button) return;
    const strip = button.previousElementSibling;
    strip.scrollTo({ left: ((photoAt(strip) + 1) % strip.children.length) * strip.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });
  document.addEventListener('scroll', event => {
    const strip = event.target;
    if (strip.parentElement && strip.parentElement.classList.contains('photo-strip')) strip.nextElementSibling.textContent = `${photoAt(strip) + 1}/${strip.children.length} ›`;
  }, true);

  function productCard(item) {
    return `<article class="mystery-box-card ${item.dineIn ? 'kind-dine' : item.category === 'grocery' ? 'kind-grocery' : ''}">
      ${photoStrip(item)}
      ${item.closeToExpiry ? '<span class="expiry-tag">Close to expiry</span>' : ''}
      ${item.isPremium || item.dineIn ? `<span class="premium-badge">${[item.isPremium ? '★ Premium' : '', item.dineIn ? 'Dine-in' : ''].filter(Boolean).join(' · ')}</span>` : ''}
      <a class="restaurant-name-below-image" href="/vendor-profile?id=${item.vendorId}">${esc(item.vendorName)} ${starsHtml(item.vendorRating)}</a>
      <div class="mystery-box-card-content">
        ${item.brand && item.brand !== item.vendorName ? `<div class="item-brand">${esc(item.brand)}</div>` : ''}
        <div class="item-name">${esc(item.name)}${item.size ? ` <span class="item-size">${esc(item.size)}</span>` : ''}</div>
        <div class="item-description">${esc(item.description)}</div>
        ${item.freshUntil ? `<div class="fresh-until">Fresh until ${shortDate(item.freshUntil)}</div>` : ''}
        <div class="pickup-info">${windowHtml(item)}</div>
        <div class="price-section">${priceHtml(item)}</div>
        ${item.servicePercent ? `<div class="item-size">Includes ${item.servicePercent}% service charge</div>` : ''}
        ${item.offerEnds ? `<div class="fresh-until">Offer ends ${time(item.offerEnds)}</div>` : ''}
        <div class="card-meta">${metaHtml(item)}</div>
        ${buyButtons(item)}
      </div></article>`;
  }

  const buyButtons = item => `<div class="buy-row">
    <button type="button" class="add-button" data-add data-type="${item.type}" data-id="${item.id}" aria-label="Add ${esc(item.name)} to cart">Add to cart</button>
    <button type="button" class="buy-button" data-buy data-type="${item.type}" data-id="${item.id}" aria-label="Buy ${esc(item.name)} now">Buy now</button>
  </div>`;

  /* The menu for customers and vendors: <nav class="bottom-nav" data-nav="cart"></nav> */
  const icons = {
    home: '<path d="M3 11l9-8 9 8M5 9.5V20a1 1 0 001 1h4v-6h4v6h4a1 1 0 001-1V9.5"/>',
    cart: '<path d="M3 3h2l3 12h10l3-9H6"/><circle cx="9" cy="19.5" r="1.5"/><circle cx="17" cy="19.5" r="1.5"/>',
    favorites: '<path d="M12 21l-8.8-8.9a5.5 5.5 0 017.8-7.8l1 1 1-1a5.5 5.5 0 017.8 7.8z"/>',
    orders: '<path d="M6 2h12v20l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6"/>',
    products: '<path d="M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8"/>',
    account: '<path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/>'
  };
  const customerMenu = [['home', '/welcome', 'Home'], ['cart', '/cart', 'Cart'], ['favorites', '/favorites', 'Favorites'], ['account', '/account', 'Account']];
  const vendorMenu = [['home', '/vendor/dashboard', 'Home'], ['orders', '/vendor/orders-page', 'Orders'], ['products', '/vendor/products-page', 'Products'], ['account', '/vendor/account', 'Account']];
  const nav = document.querySelector('.bottom-nav[data-nav]');
  if (nav) {
    const vendor = nav.dataset.nav.startsWith('vendor-');
    const menu = vendor ? vendorMenu : customerMenu;
    const current = nav.dataset.nav.replace('vendor-', '');
    nav.setAttribute('aria-label', 'Main');
    nav.innerHTML = `<a href="${menu[0][1]}" class="nav-brand">GrabRush</a>${menu.map(([key, href, label]) => `<a href="${href}" class="nav-item${current === key ? ' active" aria-current="page' : ''}">
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[key]}</svg><span>${label}</span></a>`).join('')}`;
    if (!vendor) request('/api/cart').then(data => showCartCount(data.cart)).catch(() => {});
  }
  const cartLink = nav && nav.querySelector('[href="/cart"]');

  function showCartCount(items) {
    if (!cartLink) return;
    const count = items.reduce((sum, i) => sum + Number(i.quantity), 0);
    if (count) cartLink.dataset.count = count; else delete cartLink.dataset.count;
  }

  // The dish leaves its card and lands in the cart.
  function flyToCart(button) {
    const from = button.closest('.mystery-box-card, .dine-panel, .feature')?.querySelector('img');
    if (!cartLink || !from) return;
    const bump = () => { cartLink.classList.remove('bump'); void cartLink.offsetWidth; cartLink.classList.add('bump'); };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const a = from.getBoundingClientRect();
    const b = cartLink.getBoundingClientRect();
    const size = Math.min(a.width, a.height, 150);
    const x = a.left + (a.width - size) / 2;
    const y = a.top + (a.height - size) / 2;
    const dx = b.left + b.width / 2 - x - size / 2;
    const dy = b.top + b.height / 2 - y - size / 2;
    const flying = from.cloneNode();
    flying.className = 'fly';
    Object.assign(flying.style, { left: `${x}px`, top: `${y}px`, width: `${size}px`, height: `${size}px` });
    document.body.append(flying);
    flying.animate([
      { transform: 'none' },
      { transform: `translate(${dx * 0.5}px, ${Math.min(0, dy) * 0.5 - 70}px) scale(.8) rotate(120deg)`, offset: 0.45 },
      { transform: `translate(${dx}px, ${dy}px) scale(.14) rotate(300deg)`, opacity: 0.7 }
    ], { duration: 650, easing: 'cubic-bezier(.45, .05, .55, .95)' }).finished.finally(() => { flying.remove(); bump(); });
  }

  // One listener per page handles every Add and Buy button, including cards drawn later.
  function wireBuying(root) {
    root.addEventListener('click', async event => {
      const button = event.target.closest('[data-add], [data-buy]');
      if (!button || button.disabled) return;
      button.disabled = true;
      try {
        const { cart } = await request('/api/cart/add', { method: 'POST', body: { type: button.dataset.type, id: Number(button.dataset.id), quantity: 1 } });
        if ('buy' in button.dataset) { window.location.href = '/cart'; return; }
        flyToCart(button);
        showCartCount(cart);
        toast('Added to your cart');
      } catch (error) {
        toast(error.message, true);
      }
      button.disabled = false;
    });
  }

  return { rules, ratingText, starsHtml, dayChart, barList, orderCount, commissionText, windowHtml, esc, money, image, time, day, pickupWindow, shortDate, daysLeft, timeZone, clock, duration, request, toast, savedLocation, detectLocation, showLocation,
    miles, radius, setRadius, nearby, sortItems, matches, priceHtml, metaHtml, dish, picture, boxCard, productCard, buyButtons, showCartCount, wireBuying };
})();
