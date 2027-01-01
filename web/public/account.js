// The customer's dashboard: savings, the next pickup, credit and invites, and recent orders.
(() => {
  const { esc, money, request, toast } = GR;
  const root = document.getElementById('dashboard');
  let data = null;

  function when(order) {
    const now = Date.now();
    const start = order.pickupStart ? new Date(order.pickupStart).getTime() : 0;
    const word = order.dineIn ? 'Dine-in' : 'Pickup';
    return now < start ? `${word} opens in ${GR.duration(start - now)}` : `${GR.duration(new Date(order.pickupEnd) - now)} left to ${order.dineIn ? 'dine in' : 'pick up'}`;
  }

  function savedCard() {
    if (!data.orderCount) return '<section class="saved-card"><h2>Your savings start with your first order</h2><p><a href="/welcome">Find a deal near you</a></p></section>';
    return `<section class="saved-card"><p>You've saved</p><strong>${money(data.saved)}</strong>
      <p>${data.deals ? `on ${data.deals} deal${data.deals === 1 ? '' : 's'}, compared with full prices` : 'Your savings from new orders show here'}</p>
      <p>${money(data.spentThisWeek)} spent on food in the last 7 days</p></section>`;
  }

  function nextCard({ next: order, moreWaiting }) {
    if (!order) return '';
    return `<section class="next-pickup"><h2>${order.dineIn ? 'Your next table' : 'Your next pickup'}</h2>
      <span class="pickup-countdown">${when(order)}</span>
      <p class="my-order-name">${order.quantity} × ${esc(order.name)}</p>
      <p>${esc(order.vendorName)}${order.pickupLocation ? `, ${esc(order.pickupLocation)}` : ''}</p>
      <p><strong>${GR.pickupWindow(order.pickupStart, order.pickupEnd)}</strong></p>
      ${GRPickup.pin(order)}
      <p>${order.checkoutId ? `<a href="/order-confirmation?checkout=${order.checkoutId}">Order details</a>` : ''}${moreWaiting ? ` · <a href="/my-orders">${moreWaiting} more waiting</a>` : ''}</p></section>`;
  }

  function creditCard({ credit, invite }) {
    return `<section class="my-order"><p>Your credit</p><p class="reward-balance">${money(credit)}</p><p>It comes off your next order automatically.</p>
      ${invite ? `<h2 style="margin-top:18px">Invite a friend</h2><p>When they pick up their first order, you get ${invite.percent}% off your next ${invite.orders} orders. This is for your first ${invite.maxRewards} friends.</p>
        <div class="invite-row"><input id="inviteLink" aria-label="Your invite link" value="${esc(invite.link)}" readonly>
          <button type="button" id="shareInvite">${navigator.share ? 'Share' : 'Copy'}</button></div>
        ${invite.joined ? `<p>${invite.joined} joined${invite.discountedOrdersLeft ? `, ${invite.discountedOrdersLeft} discounted order${invite.discountedOrdersLeft === 1 ? '' : 's'} left` : ''}</p>` : ''}` : ''}</section>`;
  }

  const CAUSES = [['animal', 'Animal hunger'], ['human', 'Human hunger'], ['both', 'Both']];
  function donationCard({ donationCause, donationPercent }) {
    return `<section class="my-order"><h2>Your hunger donation</h2>
      <p>We give ${donationPercent}% of our profit to fight hunger. ${donationCause ? 'Your share goes to:' : 'Choose where your share goes:'}</p>
      <div role="radiogroup" aria-label="Where your share goes">${CAUSES.map(([value, label]) =>
        `<label class="check-row"><input type="radio" name="donationCause" value="${value}" ${donationCause === value ? 'checked' : ''}> ${label}</label>`).join('')}</div></section>`;
  }

  const labels = { in_progress: 'Being prepared', ready: 'Ready', completed: 'Picked up', cancelled: 'Cancelled', unfulfilled: 'Not fulfilled' };
  const orderCard = order => `<article class="my-order"><div class="my-order-top"><strong>${order.quantity} × ${esc(order.name)}</strong><span class="my-order-price">${money(order.price)}</span></div>
    <p>${esc(order.vendorName)}, ${GR.day(order.createdAt)}. ${order.dineIn && order.status === 'completed' ? 'Served' : !order.dineIn && ['in_progress', 'ready'].includes(order.status) && new Date(order.pickupEnd) < new Date() ? 'Not collected' : labels[order.status]}</p>
    ${GRPickup.pin(order)}${GRRating.line(order)}${GRPickup.report(order)}</article>`;

  async function load() {
    try {
      data = await request('/api/dashboard');
      root.innerHTML = savedCard() + nextCard(data) + creditCard(data) + donationCard(data)
        + (data.recent.length ? `<div class="section-header section-title"><h2>Recent orders</h2><a href="/my-orders" class="see-all-link">See all</a></div><div style="margin-top:12px">${data.recent.map(orderCard).join('')}</div>` : '');
    } catch (error) {
      root.innerHTML = `<p class="listing-empty">${esc(error.message)}</p>`;
    }
  }

  root.addEventListener('change', async e => {
    if (e.target.name !== 'donationCause') return;
    try {
      ({ donationCause: data.donationCause } = await request('/api/donation-cause', { method: 'PUT', body: { donationCause: e.target.value } }));
      toast('Saved');
    } catch (error) { toast(error.message, true); load(); }
  });

  root.addEventListener('click', async e => {
    if (e.target.id !== 'shareInvite') return;
    const { link } = data.invite;
    if (navigator.share) {
      navigator.share({ title: 'GrabRush', text: 'Good food near you, at a discount. Join me on GrabRush:', url: link }).catch(() => { /* The customer closed the menu. */ });
      return;
    }
    try { await navigator.clipboard.writeText(link); toast('Link copied'); } catch { document.getElementById('inviteLink').select(); toast('Press and hold the link to copy it'); }
  });

  const find = id => [data.next, ...data.recent].find(o => o && o.id === id);
  GRPickup.wire(root, find, load);
  GRRating.wire(root, find, load);
  setInterval(() => {
    const el = root.querySelector('.pickup-countdown');
    if (el && data.next) el.textContent = when(data.next);
  }, 30000);
  load();
})();
