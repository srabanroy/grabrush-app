(() => {
  const { esc, money, request } = GR;
  const form = document.getElementById('offerForm');
  const $ = id => document.getElementById(id);
  const picks = new Map(); // Chosen product id to its random discount.
  const expiries = new Map(); // Chosen grocery id to the expiry date the vendor confirmed.
  let products = [];
  let rules = null; // Set with the products, so nothing can be chosen before it is known.
  let offers = [];
  let editing = null;

  const pad = n => String(n).padStart(2, '0');
  const localDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const inDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return localDate(d); };
  const value = name => form.elements[name].value;
  const isRandom = () => !editing && value('mode') === 'random';
  const byType = () => !editing && value('scope') === 'type';
  const isGrocery = p => p.category === 'grocery';
  const types = () => [...new Set(products.filter(p => isGrocery(p) && p.product_type).map(p => p.product_type))].sort();
  const sameType = p => isGrocery(p) && (p.product_type || '').toLowerCase() === value('product_type').toLowerCase();
  // Matches the server: an item is good until the end of its expiry day and stops selling a set time before.
  const tooClose = date => !date || new Date(`${date}T23:59`) - Date.now() < rules.minGroceryExpiryHours * 3600000;
  const chosen = () => products.filter(p => (byType() ? sameType(p) && !tooClose(dateOf(p)) : picks.has(p.id)));
  const dateOf = p => (byType() ? (p.expiry_date || '').slice(0, 10) : expiries.get(p.id) ?? (p.expiry_date || '').slice(0, 10));
  const needsExpiry = p => !editing && !byType() && isGrocery(p);
  const range = () => [Math.ceil(Number(value('random_min'))), Math.floor(Number(value('random_max')))];
  const validRange = () => { const [min, max] = range(); return min >= 1 && (!rules || max <= rules.maxDiscountPercent) && min <= max; };

  function roll() {
    const [min, max] = range();
    for (const id of picks.keys()) picks.set(id, validRange() ? min + Math.floor(Math.random() * (max - min + 1)) : null);
    typePercent = validRange() ? min + Math.floor(Math.random() * (max - min + 1)) : null;
  }

  let typePercent = null; // One random discount for a whole type.
  const percentFor = id => (isRandom() ? (byType() ? typePercent : picks.get(id)) : Number(value('percent')));

  function drawItems() {
    const term = $('itemSearch').value.trim().toLowerCase();
    const label = p => (p.brand ? `${p.brand} ${p.name}` : p.name);
    const list = products.filter(p => label(p).toLowerCase().includes(term));
    $('itemList').innerHTML = list.length ? list.map(p => `<label><input type="checkbox" value="${p.id}" ${picks.has(p.id) ? 'checked' : ''}>
      <span>${esc(label(p))}</span><span>${money(p.price)}</span></label>`).join('')
      : `<p>${products.length ? 'No items match.' : 'Add a product first. <a href="/vendor/products/new">Add a product</a>'}</p>`;
  }

  function draw() {
    const later = editing ? editing.state === 'scheduled' : value('publish') === 'later';
    $('dateField').hidden = !later;
    $('manualFields').hidden = isRandom();
    $('randomFields').hidden = !isRandom();
    $('submitButton').textContent = editing ? 'Save changes' : later ? 'Schedule' : 'Publish now';
    $('scopeField').hidden = !!editing || !types().length;
    $('pickItems').hidden = byType();
    $('typeField').hidden = !byType();
    const list = chosen();
    const withExpiry = list.some(needsExpiry);
    const rows = list.map(p => {
      const percent = percentFor(p.id);
      const service = p.dine_in_enabled ? 1 + Math.max(Number(p.service_charge_percent), rules.minServicePercent) / 100 : 1;
      const ok = percent >= 1 && percent <= rules.maxDiscountPercent;
      const date = dateOf(p);
      const badge = !isGrocery(p) || !date ? '' : tooClose(date) ? ' <span class="offer-state expired">Too close to expiry</span>'
        : GR.daysLeft(date) <= rules.closeToExpiryDays ? ' <span class="offer-state expiring">Close to expiry</span>' : '';
      const expiry = needsExpiry(p) ? `<td><input type="date" data-expiry="${p.id}" value="${esc(date)}" required aria-label="Expiry date of ${esc(p.name)}"></td>` : withExpiry ? '<td></td>' : '';
      return `<tr><td>${esc(p.brand ? `${p.brand} ${p.name}` : p.name)}${badge}</td>${expiry}<td>${money(p.price * service)}</td><td>${ok ? `${percent}%` : '–'}</td>
        <td><strong>${ok ? money(p.price * (1 - percent / 100) * service) : '–'}</strong></td></tr>`;
    });
    $('preview').innerHTML = rows.length ? `<table class="offers-table"><thead><tr><th>Item</th>${withExpiry ? '<th>Expiry date</th>' : ''}<th>Before</th><th>Discount</th><th>After</th></tr></thead><tbody>${rows.join('')}</tbody></table>`
      : `<p class="offers-hint">${byType() ? 'No items of this type can be sold right now.' : 'Choose an item to see its new price.'}</p>`;
  }

  const repeatText = { none: '', daily: ', repeats every day', weekly: ', repeats every week', monthly: ', repeats every month' };
  const stateText = { live: 'Live', scheduled: 'Scheduled', ended: 'Ended', unpublished: 'Unpublished' };

  function offerRow(o) {
    const active = ['live', 'scheduled'].includes(o.state);
    return `<div class="offer-row"><strong>${esc(o.productName)}</strong><span class="offer-state ${o.state}">${stateText[o.state]}</span>
      <p>Offer #${o.id}: ${o.discountPercent}% off${o.randomMin !== null ? ` (random, ${o.randomMin}–${o.randomMax}%)` : ''}, ${money(o.originalPrice)} to ${money(o.originalPrice * (1 - o.discountPercent / 100))}</p>
      <p>${GR.shortDate(o.date)}, ${GR.clock(o.slotStart)} – ${GR.clock(o.slotEnd)}${repeatText[o.repeats]}. ${o.sold} sold.</p>
      ${active ? `<div class="offers-actions">${o.canEdit ? `<button type="button" class="plain" data-edit="${o.id}">Edit</button>` : ''}
        <button type="button" class="danger" data-stop="${o.id}">Unpublish${o.repeats !== 'none' ? ' and stop repeats' : ''}</button></div>` : ''}</div>`;
  }

  function drawOffers() {
    const active = offers.filter(o => ['live', 'scheduled'].includes(o.state)).sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
    const past = offers.filter(o => !['live', 'scheduled'].includes(o.state));
    $('activeOffers').innerHTML = active.map(offerRow).join('') || '<p class="offers-hint">Nothing live or scheduled.</p>';
    $('offerHistory').innerHTML = past.map(offerRow).join('') || '<p class="offers-hint">Past offers will show here.</p>';
  }

  async function loadOffers() {
    offers = (await request('/vendor/offers')).offers;
    drawOffers();
  }

  function setEditing(offer) {
    editing = offer;
    $('formTitle').textContent = offer ? `Edit offer #${offer.id}: ${offer.productName}` : 'New offer';
    ['itemsField', 'publishField', 'repeatField', 'modeField'].forEach(id => { $(id).hidden = !!offer; });
    $('cancelEdit').hidden = !offer;
    $('formError').textContent = '';
    picks.clear();
    expiries.clear();
    if (offer) {
      picks.set(offer.productId, null);
      form.elements.offer_date.value = offer.date;
      form.elements.slot_start.value = offer.slotStart;
      form.elements.slot_end.value = offer.slotEnd;
      form.elements.percent.value = offer.discountPercent;
      form.scrollIntoView({ block: 'start' });
    } else reset();
    drawItems();
    draw();
  }

  function reset() {
    form.reset();
    const now = new Date();
    const later = new Date(now.getTime() + 3 * 3600000);
    form.elements.offer_date.min = localDate(now);
    form.elements.offer_date.value = inDays(1);
    form.elements.slot_start.value = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    form.elements.slot_end.value = localDate(later) === localDate(now) ? `${pad(later.getHours())}:${pad(later.getMinutes())}` : '23:59';
  }

  form.addEventListener('input', event => {
    const { target } = event;
    if (target.id === 'itemSearch') { drawItems(); return; }
    // Redrawn on change instead, so typing a date keeps focus.
    if (target.dataset.expiry) { expiries.set(Number(target.dataset.expiry), target.value); return; }
    if (target.type === 'checkbox') {
      const id = Number(target.value);
      if (target.checked) picks.set(id, null); else picks.delete(id);
      const [min, max] = range();
      if (target.checked && validRange()) picks.set(id, min + Math.floor(Math.random() * (max - min + 1)));
    }
    if (['mode', 'random_min', 'random_max'].includes(target.name)) roll();
    draw();
  });
  form.addEventListener('change', event => { if (event.target.dataset.expiry) draw(); });
  $('reroll').addEventListener('click', () => { roll(); draw(); });
  $('cancelEdit').addEventListener('click', () => setEditing(null));

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const error = $('formError');
    error.textContent = '';
    const list = chosen();
    if (!list.length) { error.textContent = byType() ? 'No items of this type can be sold right now.' : 'Choose at least one item.'; return; }
    const stale = list.find(p => needsExpiry(p) && tooClose(dateOf(p)));
    if (stale) { error.textContent = dateOf(stale) ? `${stale.name} expires in less than ${rules.minGroceryExpiryHours} hours, so it can't be sold.` : `Enter the expiry date of ${stale.name}.`; return; }
    if (isRandom() && !validRange()) { error.textContent = `Set a range between 1 and ${rules.maxDiscountPercent} percent, lowest first.`; return; }
    const later = editing ? editing.state === 'scheduled' : value('publish') === 'later';
    const body = {
      offer_date: editing && !later ? editing.date : later ? value('offer_date') : localDate(new Date()),
      slot_start: value('slot_start'), slot_end: value('slot_end'), time_zone: GR.timeZone()
    };
    const button = $('submitButton');
    button.disabled = true;
    try {
      let text;
      if (editing) {
        await request(`/vendor/offers/${editing.id}`, { method: 'PUT', body: { ...body, discount_percent: Number(value('percent')) } });
        text = `Offer #${editing.id} updated.`;
      } else {
        const result = await request('/vendor/offers', { method: 'POST', body: {
          ...body, publish: value('publish'), repeats: value('repeats'),
          ...(byType() ? { product_type: value('product_type'), discount_percent: percentFor(null) }
            : { items: list.map(p => ({ product_id: p.id, discount_percent: percentFor(p.id), ...(isGrocery(p) ? { expiry_date: dateOf(p) } : {}) })) }),
          ...(isRandom() ? { random_min: range()[0], random_max: range()[1] } : {})
        } });
        const ids = result.offers.map(o => `#${o.id}`).join(', ');
        text = `${result.offers.length === 1 ? 'Offer' : 'Offers'} ${ids} ${later ? `scheduled. Goes live at midnight on ${GR.shortDate(body.offer_date)}.` : 'published. Customers can see it now.'}`;
      }
      setEditing(null);
      $('confirmation').textContent = text;
      $('confirmation').hidden = false;
      $('confirmation').scrollIntoView({ block: 'center' });
      await loadOffers();
    } catch (failure) { error.textContent = failure.message; }
    button.disabled = false;
  });

  document.querySelector('.offers-page').addEventListener('click', async event => {
    const edit = event.target.closest('[data-edit]');
    const stop = event.target.closest('[data-stop]');
    if (edit) setEditing(offers.find(o => o.id === Number(edit.dataset.edit)));
    if (!stop) return;
    stop.disabled = true;
    try {
      await request(`/vendor/offers/${stop.dataset.stop}`, { method: 'DELETE' });
      if (editing && editing.id === Number(stop.dataset.stop)) setEditing(null);
      GR.toast('Unpublished. Orders already placed are not affected.');
    } catch (failure) { GR.toast(failure.message, true); }
    loadOffers();
  });

  reset();
  draw();
  Promise.all([request('/vendor/products'), GR.rules()]).then(([{ data }, current]) => {
    rules = current;
    products = data;
    ['percent', 'random_min', 'random_max'].forEach(name => { form.elements[name].max = rules.maxDiscountPercent; });
    $('typeSelect').innerHTML = types().map(t => `<option>${esc(t)}</option>`).join('');
    drawItems(); draw();
  })
    .catch(failure => { $('itemList').innerHTML = `<p>${esc(failure.message)}</p>`; });
  loadOffers().catch(failure => GR.toast(failure.message, true));
  setInterval(() => { if (!document.hidden) loadOffers().catch(() => {}); }, 30000);
})();
