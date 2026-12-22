// Helpers shared by the customer and vendor pages.
const GR = (() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const money = value => `$${Number(value || 0).toFixed(2)}`;
  const image = url => esc(url || '/placeholder.svg');
  const time = date => new Date(date).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

  function day(date) {
    const d = new Date(date);
    const midnight = offset => { const m = new Date(); m.setHours(0, 0, 0, 0); m.setDate(m.getDate() + offset); return m; };
    if (d >= midnight(0) && d < midnight(1)) return 'Today';
    if (d >= midnight(1) && d < midnight(2)) return 'Tomorrow';
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }

  function pickupWindow(start, end) {
    if (!end) return 'Within 24 hours of ordering';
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
    : `<span>Pickup: ${pickupWindow(item.pickupStart, item.pickupEnd)}</span>`);

  const metaHtml = item => [
    item.distance !== null && item.distance !== undefined ? `${item.distance.toFixed(1)} mi` : '',
    item.quantity <= 5 ? `${item.quantity} left` : ''
  ].filter(Boolean).map(t => `<span>${t}</span>`).join('');

  function boxCard(box) {
    return `<article class="mystery-box-card">
      <img src="${image(box.image)}" alt="" class="restaurant-image" loading="lazy">
      <a class="restaurant-name-below-image" href="/vendor-profile?id=${box.vendorId}">${esc(box.vendorName)}</a>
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

  function productCard(item) {
    return `<article class="mystery-box-card">
      <img src="${image(item.image)}" alt="" class="restaurant-image" loading="lazy">
      ${item.isPremium || item.dineIn ? `<span class="premium-badge">${[item.isPremium ? '★ Premium' : '', item.dineIn ? 'Dine-in' : ''].filter(Boolean).join(' · ')}</span>` : ''}
      <a class="restaurant-name-below-image" href="/vendor-profile?id=${item.vendorId}">${esc(item.vendorName)}</a>
      <div class="mystery-box-card-content">
        ${item.brand ? `<div class="item-brand">${esc(item.brand)}</div>` : ''}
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

  // One listener per page handles every Add and Buy button, including cards drawn later.
  function wireBuying(root) {
    root.addEventListener('click', async event => {
      const button = event.target.closest('[data-add], [data-buy]');
      if (!button || button.disabled) return;
      button.disabled = true;
      try {
        await request('/api/cart/add', { method: 'POST', body: { type: button.dataset.type, id: Number(button.dataset.id), quantity: 1 } });
        if ('buy' in button.dataset) { window.location.href = '/cart'; return; }
        toast('Added to your cart');
      } catch (error) {
        toast(error.message, true);
      }
      button.disabled = false;
    });
  }

  return { windowHtml, esc, money, image, time, day, pickupWindow, shortDate, daysLeft, timeZone, clock, duration, request, toast, savedLocation, detectLocation, showLocation,
    miles, radius, setRadius, nearby, sortItems, matches, priceHtml, boxCard, productCard, wireBuying };
})();
