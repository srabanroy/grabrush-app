(() => {
  const { esc, money, request, toast } = GR;
  const content = document.getElementById('cartContent');
  let data = null;
  let accepted = false;
  let promo = '';
  let notice = new URLSearchParams(window.location.search).get('payment') === 'cancelled'
    ? 'Payment was not completed, so you were not charged. Your cart is still here.' : '';

  function itemRow(item) {
    const key = `data-type="${item.type}" data-id="${item.id}"`;
    return `<div class="order-item-row">
      ${GR.picture(item, 'order-item-picture')}
      <div class="order-item-desc">
        <div class="order-item-title">${esc(item.name)}</div>
        <div class="order-item-subtitle">${esc(item.vendorName)}${item.address ? `, ${esc(item.address)}` : ''}</div>
        ${item.freshUntil ? `<div class="item-pickup">Fresh until ${GR.shortDate(item.freshUntil)}</div>` : ''}
        <div class="item-pickup">${item.dineIn ? `Valid for dine-in until ${GR.time(item.pickupEnd)}<br>` : ''}${GR.windowHtml(item)}${item.servicePercent ? `<br>Includes ${item.servicePercent}% service charge` : ''}${item.closingTime ? `<br>Store closes: ${GR.clock(item.closingTime)}` : ''}</div>
        ${item.problem ? `<div class="item-problem">${esc(item.problem)}</div>` : ''}
      </div>
      <div class="order-item-actions">
        <div class="order-item-lineprice">${money(item.price * item.quantity)}</div>
        <div class="quantity-controls">
          <button type="button" class="qty-btn ${item.quantity <= 1 ? 'disabled' : ''}" ${key} data-quantity="${item.quantity - 1}" ${item.quantity <= 1 ? 'disabled' : ''} aria-label="One less ${esc(item.name)}">−</button>
          <span class="qty-value">${item.quantity}</span>
          <button type="button" class="qty-btn ${item.quantity >= item.stock ? 'disabled' : ''}" ${key} data-quantity="${item.quantity + 1}" ${item.quantity >= item.stock ? 'disabled' : ''} aria-label="One more ${esc(item.name)}">+</button>
        </div>
        <button type="button" class="remove-item-btn" ${key} data-quantity="0" aria-label="Remove ${esc(item.name)}">Remove</button>
      </div>
    </div>`;
  }

  function render() {
    const { cart, totals, latePickupPolicy, promos } = data;
    GR.showCartCount(cart);
    const message = notice ? `<div class="cart-message" role="status">${esc(notice)}</div>` : '';
    if (!cart.length) {
      content.innerHTML = `${message}<div class="empty-cart"><h2>Your cart is empty</h2><p>Boxes and deals you add show up here.</p><a href="/welcome" class="location-button">Find a deal near you</a></div>`;
      return;
    }
    const blocked = cart.some(i => i.problem);
    const fee = (label, value) => (value > 0 ? `<div class="cost-row"><span class="cost-label">${label}</span><span class="cost-value">${money(value)}</span></div>` : '');
    content.innerHTML = `${message}<div class="cart-layout">
      <div class="order-summary">
        <div class="order-summary-title">Order summary</div>
        <div class="order-items">${cart.map(itemRow).join('')}</div>
        <div class="cost-breakdown">
          ${fee('Subtotal', totals.subtotal)}${fee('Dine-in service charge (included)', totals.serviceCharge)}${fee('Delivery fee', totals.deliveryFee)}${fee('Platform fee', totals.platformFee)}
          ${totals.promo ? `<div class="cost-row"><span class="cost-label">${totals.promo.referral ? 'Friend referral' : `Promo ${esc(totals.promo.code)}`} (${totals.promo.percent}% off)</span><span class="cost-value">−${money(totals.promo.amount)}</span></div>` : ''}
          ${totals.credit > 0 ? `<div class="cost-row"><span class="cost-label">Your credit</span><span class="cost-value">−${money(totals.credit)}</span></div>` : ''}
        </div>
        <div class="disclaimer">
          <div class="disclaimer-title">Allergies</div>
          <div class="disclaimer-text">GrabRush is not responsible for allergy-related issues. Please contact the restaurant directly if you have any food allergies.</div>
        </div>
      </div>
      <div class="total-section">
        <div class="promo-box">
          ${totals.promo
            ? `<div class="cost-row"><span>${totals.promo.referral ? `<strong>${totals.promo.percent}% off</strong> for inviting a friend applied` : `Promo <strong>${esc(totals.promo.code)}</strong> applied`}</span><button type="button" class="remove-item-btn" id="removePromo">Remove</button></div>`
            : `${promos.length ? `<div>You have a promo code: ${promos.map(p => `<button type="button" class="promo-chip" data-promo="${esc(p.code)}">${esc(p.code)}, ${p.percent}% off</button>`).join(' ')}</div>` : ''}
              <div class="invite-row"><input id="promoInput" placeholder="Promo code" aria-label="Promo code" maxlength="30" autocomplete="off"><button type="button" id="applyPromo">Apply Promo</button></div>`}
        </div>
        <div class="total-row"><span class="total-label">Total, fees included</span><span class="total-amount">${money(totals.total)}</span></div>
        <label class="policy-check"><input type="checkbox" id="policyCheck" ${accepted ? 'checked' : ''}><span>I understand: <strong>${esc(latePickupPolicy)}</strong></span></label>
        <button type="button" class="confirm-button" id="confirmButton" ${accepted && !blocked ? '' : 'disabled'}>Continue to payment</button>
        ${blocked ? '<div class="item-problem">Fix the items marked above to continue.</div>' : ''}
      </div></div>`;
  }

  async function load() {
    try {
      data = await request(`/api/cart${promo ? `?promo=${encodeURIComponent(promo)}` : ''}`);
      render();
    } catch (error) {
      if (promo) {
        toast(error.message, true);
        promo = '';
        return load();
      }
      content.innerHTML = `<div class="empty-cart"><h2>We couldn't load your cart</h2><p>${esc(error.message)}</p></div>`;
    }
  }

  async function confirmOrder(button) {
    button.disabled = true;
    button.textContent = 'One moment…';
    try {
      const { redirect } = await request('/api/order/confirm', {
        method: 'POST',
        body: { acceptedLatePolicy: accepted, expectedTotal: data.totals.total, promo: promo || undefined, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
      });
      window.location.href = redirect;
    } catch (error) {
      notice = error.message;
      await load();
      window.scrollTo({ top: 0 });
    }
  }

  content.addEventListener('change', e => {
    if (e.target.id !== 'policyCheck') return;
    accepted = e.target.checked;
    document.getElementById('confirmButton').disabled = !accepted || data.cart.some(i => i.problem);
  });
  content.addEventListener('click', async e => {
    if (e.target.id === 'confirmButton') return confirmOrder(e.target);
    if (e.target.dataset.promo) document.getElementById('promoInput').value = e.target.dataset.promo;
    if (e.target.id === 'applyPromo') {
      promo = document.getElementById('promoInput').value.trim();
      if (promo) return load();
    }
    if (e.target.id === 'removePromo') {
      // "none" also stops a referral discount from applying by itself.
      promo = 'none';
      return load();
    }
    const button = e.target.closest('[data-quantity]');
    if (!button) return;
    button.disabled = true;
    try {
      data = await request('/api/cart/update', {
        method: 'POST', body: { type: button.dataset.type, id: Number(button.dataset.id), quantity: Number(button.dataset.quantity), promo: promo || undefined }
      });
      notice = '';
      render();
    } catch (error) {
      toast(error.message, true);
      load();
    }
  });

  load();
})();
