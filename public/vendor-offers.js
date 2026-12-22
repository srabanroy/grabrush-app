(() => {
  const { esc, money, request } = GR;
  const form = document.getElementById('offerForm');
  const $ = id => document.getElementById(id);
  const picks = new Map(); // Chosen product id to its random discount.
  let products = [];
  let offers = [];
  let editing = null;

  const pad = n => String(n).padStart(2, '0');
  const localDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const inDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return localDate(d); };
  const value = name => form.elements[name].value;
  const isRandom = () => !editing && value('mode') === 'random';
  const range = () => [Math.ceil(Number(value('random_min'))), Math.floor(Number(value('random_max')))];
  const validRange = () => { const [min, max] = range(); return min >= 1 && max <= 95 && min <= max; };

  function roll() {
    const [min, max] = range();
    for (const id of picks.keys()) picks.set(id, validRange() ? min + Math.floor(Math.random() * (max - min + 1)) : null);
  }

  const percentFor = id => (isRandom() ? picks.get(id) : Number(value('percent')));

  function drawItems() {
    const term = $('itemSearch').value.trim().toLowerCase();
    const list = products.filter(p => p.name.toLowerCase().includes(term));
    $('itemList').innerHTML = list.length ? list.map(p => `<label><input type="checkbox" value="${p.id}" ${picks.has(p.id) ? 'checked' : ''}>
      <span>${esc(p.name)}</span><span>${money(p.price)}</span></label>`).join('')
      : `<p>${products.length ? 'No items match.' : 'Add a product first. <a href="/vendor/products/new">Add a product</a>'}</p>`;
  }

  function draw() {
    const later = editing ? editing.state === 'scheduled' : value('publish') === 'later';
    $('dateField').hidden = !later;
    $('manualFields').hidden = isRandom();
    $('randomFields').hidden = !isRandom();
    $('submitButton').textContent = editing ? 'Save changes' : later ? 'Schedule' : 'Publish now';
    const rows = products.filter(p => picks.has(p.id)).map(p => {
      const percent = percentFor(p.id);
      const service = p.dine_in_enabled ? 1 + Number(p.service_charge_percent) / 100 : 1;
      const ok = percent >= 1 && percent <= 95;
      return `<tr><td>${esc(p.name)}</td><td>${money(p.price * service)}</td><td>${ok ? `${percent}%` : '–'}</td>
        <td><strong>${ok ? money(p.price * (1 - percent / 100) * service) : '–'}</strong></td></tr>`;
    });
    $('preview').innerHTML = rows.length ? `<table class="offers-table"><thead><tr><th>Item</th><th>Before</th><th>Discount</th><th>After</th></tr></thead><tbody>${rows.join('')}</tbody></table>`
      : '<p class="offers-hint">Choose an item to see its new price.</p>';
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
    if (target.type === 'checkbox') {
      const id = Number(target.value);
      if (target.checked) picks.set(id, null); else picks.delete(id);
      const [min, max] = range();
      if (target.checked && validRange()) picks.set(id, min + Math.floor(Math.random() * (max - min + 1)));
    }
    if (['mode', 'random_min', 'random_max'].includes(target.name)) roll();
    draw();
  });
  $('reroll').addEventListener('click', () => { roll(); draw(); });
  $('cancelEdit').addEventListener('click', () => setEditing(null));

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const error = $('formError');
    error.textContent = '';
    if (!picks.size) { error.textContent = 'Choose at least one item.'; return; }
    if (isRandom() && !validRange()) { error.textContent = 'Set a range between 1 and 95 percent, lowest first.'; return; }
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
          items: [...picks.keys()].map(id => ({ product_id: id, discount_percent: percentFor(id) })),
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
  request('/vendor/products').then(({ data }) => { products = data; drawItems(); draw(); })
    .catch(failure => { $('itemList').innerHTML = `<p>${esc(failure.message)}</p>`; });
  loadOffers().catch(failure => GR.toast(failure.message, true));
  setInterval(() => { if (!document.hidden) loadOffers().catch(() => {}); }, 30000);
})();
