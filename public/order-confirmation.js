(() => {
  const { esc, money, request } = GR;
  const content = document.getElementById('orderContent');
  const checkoutId = new URLSearchParams(window.location.search).get('checkout');
  let checkout = null;
  let checks = 0;

  function countdown(order) {
    const now = Date.now();
    const start = order.pickupStart ? new Date(order.pickupStart).getTime() : 0;
    const end = new Date(order.pickupEnd).getTime();
    if (now > end) return order.dineIn ? 'Dine-in has ended' : 'Pickup time has passed';
    return now < start ? `${order.dineIn ? 'Dine-in' : 'Pickup'} opens in ${GR.duration(start - now)}` : `${GR.duration(end - now)} left to ${order.dineIn ? 'dine in' : 'pick up'}`;
  }

  function orderBlock(order) {
    const cancelled = ['cancelled', 'unfulfilled'].includes(order.status);
    return `<div class="order-status-section">
      <div class="order-status-card">
        <div class="order-status-left">
          <div class="order-status-icon" ${cancelled ? 'style="background:#9e9e9e"' : ''}><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="3" aria-hidden="true">${cancelled ? '<path d="M6 6l12 12M18 6L6 18"/>' : '<polyline points="20 6 9 17 4 12"/>'}</svg></div>
          <div><div class="order-status-text">${order.status === 'unfulfilled' ? `Not fulfilled. ${money(order.refundAmount + order.refundCredit)} refunded` : cancelled ? 'Cancelled' : order.status === 'completed' ? (order.dineIn ? 'Served' : 'Picked up') : order.status === 'ready' ? (order.dineIn ? 'Table ready' : 'Ready for pickup') : 'Order placed'}</div>
          <div class="order-number">Order #${order.id}</div></div>
        </div>
      </div>
      ${order.dineIn && !cancelled ? `<div class="dine-in-valid">Valid for dine-in until ${GR.time(order.pickupEnd)}</div>` : ''}
      <div class="pickup-time-large">${GR.pickupWindow(order.pickupStart, order.pickupEnd)}</div>
      ${cancelled || order.status === 'completed' ? '' : `<div class="pickup-countdown" data-order="${order.id}">${countdown(order)}</div>`}
      ${order.closingTime ? `<div class="shop-closes-row"><span>Store closes</span><span style="font-weight:600">${GR.clock(order.closingTime)}</span></div>` : ''}
      <div class="order-details-section" style="padding-left:0;padding-right:0">
        <div class="detail-row"><span class="detail-label">Item</span><span class="detail-value">${order.quantity} × ${esc(order.name)}</span></div>
        <div class="detail-row"><span class="detail-label">${order.dineIn ? 'Dine in at' : 'Pick up from'}</span><span class="detail-value">${esc(order.vendorName)}</span></div>
        <div class="detail-row"><span class="detail-label">Address</span><span class="detail-value">${order.pickupLocation ? `<a href="https://www.openstreetmap.org/search?query=${encodeURIComponent(order.pickupLocation)}" target="_blank" rel="noopener">${esc(order.pickupLocation)}</a>` : 'Ask the store'}</span></div>
        <div class="detail-row"><span class="detail-label">Price</span><span class="detail-value">${money(order.price)}</span></div>
      </div>
    </div>`;
  }

  function render() {
    const names = [...new Set(checkout.orders.map(o => o.vendorName))];
    document.getElementById('restaurantNameHeader').textContent = names.join(', ');
    const fee = (label, value) => (value > 0 ? `<div class="detail-row"><span class="detail-label">${label}</span><span class="detail-value">${money(value)}</span></div>` : '');
    content.innerHTML = `
      ${checkout.testPayment ? '<div class="test-banner">Test order. No money was charged.</div>' : ''}
      ${checkout.orders.map(orderBlock).join('')}
      <div class="order-details-section">
        <div class="order-details-title">Payment</div>
        ${fee('Subtotal', checkout.subtotal)}${fee('Delivery fee', checkout.deliveryFee)}${fee('Platform fee', checkout.platformFee)}
        ${checkout.credit > 0 ? `<div class="detail-row"><span class="detail-label">Credit used</span><span class="detail-value">−${money(checkout.credit)}</span></div>` : ''}
        <div class="detail-row"><span class="detail-label">Total paid</span><span class="detail-value"><strong>${money(checkout.total)}</strong></span></div>
      </div>
      <div class="disclaimer-section">
        <div class="warning-message"><span>${esc(checkout.latePickupPolicy)}</span></div>
        <p class="disclaimer-text">Show the order number at the counter. Contact the restaurant directly about any food allergies.</p>
        <p><a class="orders-link" href="/my-orders">See all my orders</a></p>
      </div>`;
  }

  const message = (title, text) => { content.innerHTML = `<div class="listing-empty"><h2>${title}</h2><p>${text}</p></div>`; };

  async function load() {
    if (!checkoutId) { window.location.href = '/my-orders'; return; }
    try {
      checkout = (await request(`/api/checkouts/${encodeURIComponent(checkoutId)}`)).checkout;
    } catch (error) {
      message("We couldn't load this order", esc(error.message));
      return;
    }
    if (checkout.status === 'paid') return render();
    if (checkout.status === 'expired') return message('This payment was not completed', 'If you were charged, we have refunded you. <a href="/cart">Back to your cart</a>');
    // Payment can take a few seconds to confirm.
    message('Confirming your payment…', 'This usually takes a few seconds.');
    checks += 1;
    if (checks < 10) setTimeout(load, 2000);
    else message('Still confirming your payment', 'You can leave this page. The order will appear in <a href="/my-orders">My orders</a> once it is confirmed.');
  }

  setInterval(() => {
    document.querySelectorAll('.pickup-countdown').forEach(el => {
      const order = checkout.orders.find(o => o.id === Number(el.dataset.order));
      if (order) el.textContent = countdown(order);
    });
  }, 30000);

  load();
})();
