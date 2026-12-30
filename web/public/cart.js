(() => {
  const { esc, money, request, toast } = GR;
  const content = document.getElementById('cartContent');
  let data = null;
  let accepted = false;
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
    const { cart, totals, latePickupPolicy } = data;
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
          ${totals.credit > 0 ? `<div class="cost-row"><span class="cost-label">Your credit</span><span class="cost-value">−${money(totals.credit)}</span></div>` : ''}
        </div>
        <div class="disclaimer">
          <div class="disclaimer-title">Allergies</div>
          <div class="disclaimer-text">GrabRush is not responsible for allergy-related issues. Please contact the restaurant directly if you have any food allergies.</div>
        </div>
      </div>
      <div class="total-section">
        <div class="total-row"><span class="total-label">Total, fees included</span><span class="total-amount">${money(totals.total)}</span></div>
        <label class="policy-check"><input type="checkbox" id="policyCheck" ${accepted ? 'checked' : ''}><span>I understand: <strong>${esc(latePickupPolicy)}</strong></span></label>
        <button type="button" class="confirm-button" id="confirmButton" ${accepted && !blocked ? '' : 'disabled'}>Continue to payment</button>
        ${blocked ? '<div class="item-problem">Fix the items marked above to continue.</div>' : ''}
      </div></div>`;
  }

  async function load() {
    try {
      data = await request('/api/cart');
      render();
    } catch (error) {
      content.innerHTML = `<div class="empty-cart"><h2>We couldn't load your cart</h2><p>${esc(error.message)}</p></div>`;
    }
  }

  async function confirmOrder(button) {
    button.disabled = true;
    button.textContent = 'One moment…';
    try {
      const { redirect } = await request('/api/order/confirm', {
        method: 'POST',
        body: { acceptedLatePolicy: accepted, expectedTotal: data.totals.total, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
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
    const button = e.target.closest('[data-quantity]');
    if (!button) return;
    button.disabled = true;
    try {
      data = await request('/api/cart/update', {
        method: 'POST', body: { type: button.dataset.type, id: Number(button.dataset.id), quantity: Number(button.dataset.quantity) }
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
