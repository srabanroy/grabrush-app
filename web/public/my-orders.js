(() => {
  const { esc, money, request, toast } = GR;
  const page = document.getElementById('ordersPage');
  const dialog = document.getElementById('cancelDialog');
  const labels = { in_progress: 'Being prepared', ready: 'Ready for pickup', completed: 'Picked up', cancelled: 'Cancelled', unfulfilled: 'Not fulfilled' };
  let orders = [];
  let cancelling = null;

  function refundText(order) {
    const credit = order.refundCredit > 0 ? ` ${money(order.refundCredit)} is back in your credit.` : '';
    if (order.refundStatus === 'refunded') return `${order.refundAmount > 0 ? `Refund of ${money(order.refundAmount)} started. Banks usually take 5 to 10 business days.` : ''}${credit}`;
    if (order.refundStatus === 'pending' || order.refundStatus === 'failed') return `Refund of ${money(order.refundAmount)} is being processed.`;
    return '';
  }

  function card(order) {
    const open = ['in_progress', 'ready'].includes(order.status);
    const missed = open && new Date(order.pickupEnd) < new Date();
    const cancel = !open || missed ? ''
      : order.canCancel
        ? `<button type="button" class="order-cancel" data-cancel="${order.id}">Cancel order</button><span class="order-note">Free until ${GR.time(order.cancelBy)}, ${GR.day(order.cancelBy)}</span>`
        : `<span class="order-note">Can't be cancelled within ${order.cancelHours} hour${order.cancelHours === 1 ? '' : 's'} of ${order.dineIn ? 'dine-in' : 'pickup'}</span>`;
    return `<article class="my-order">
      <div class="my-order-top"><strong>Order #${order.id}</strong><span class="order-pill ${missed ? 'cancelled' : order.status}">${missed ? (order.dineIn ? 'Dine-in ended' : 'Not collected') : order.dineIn && order.status === 'ready' ? 'Table ready' : order.dineIn && order.status === 'completed' ? 'Served' : labels[order.status]}</span></div>
      <p class="my-order-name">${order.quantity} × ${esc(order.name)}</p>
      <p>${esc(order.vendorName)}${order.pickupLocation ? `, ${esc(order.pickupLocation)}` : ''}</p>
      ${['cancelled', 'unfulfilled'].includes(order.status) ? `<p>${refundText(order)}</p>` : `<p>${order.dineIn ? `Valid for dine-in until ${GR.time(order.pickupEnd)}: ` : 'Pickup: '}<strong>${GR.pickupWindow(order.pickupStart, order.pickupEnd)}</strong></p>`}
      ${!['cancelled', 'unfulfilled'].includes(order.status) && order.refundStatus !== 'none' ? `<p>${refundText(order)}</p>` : ''}
      <div class="my-order-bottom"><span class="my-order-price">${money(order.price)}</span>
        ${order.checkoutId ? `<a href="/order-confirmation?checkout=${order.checkoutId}">Details</a>` : ''}</div>
      ${GRPickup.pin(order)}
      ${GRRating.line(order)}
      ${GRPickup.report(order)}
      ${cancel ? `<div class="my-order-actions">${cancel}</div>` : ''}
    </article>`;
  }

  async function load() {
    try {
      orders = (await request('/api/orders')).orders;
      page.innerHTML = orders.length ? orders.map(card).join('')
        : '<p class="listing-empty">No orders yet. <a href="/welcome">Find a deal near you</a></p>';
    } catch (error) {
      page.innerHTML = `<p class="listing-empty">${esc(error.message)}</p>`;
    }
  }

  page.addEventListener('click', e => {
    const button = e.target.closest('[data-cancel]');
    if (!button) return;
    cancelling = orders.find(o => o.id === Number(button.dataset.cancel));
    document.getElementById('cancelText').textContent = `${cancelling.quantity} × ${cancelling.name} from ${cancelling.vendorName}. You'll get your money back.`;
    dialog.returnValue = '';
    dialog.showModal();
  });

  dialog.addEventListener('close', async () => {
    if (dialog.returnValue !== 'cancel' || !cancelling) return;
    try {
      const { order } = await request(`/api/orders/${cancelling.id}/cancel`, { method: 'POST' });
      toast(`Order #${order.id} cancelled. ${refundText(order)}`);
    } catch (error) { toast(error.message, true); }
    load();
  });

  const find = id => orders.find(o => o.id === id);
  GRPickup.wire(page, find, load);
  GRRating.wire(page, find, load);
  load();
})();
