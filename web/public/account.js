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
      ${GRPickup.button(order)}
      <p>${order.checkoutId ? `<a href="/order-confirmation?checkout=${order.checkoutId}">Order details</a>` : ''}${moreWaiting ? ` · <a href="/my-orders">${moreWaiting} more waiting</a>` : ''}</p></section>`;
  }

  function creditCard({ credit, invite }) {
    const reward = invite && (invite.friendReward > 0 ? `They start with ${money(invite.friendReward)}, and you` : 'You');
    return `<section class="my-order"><p>Your credit</p><p class="reward-balance">${money(credit)}</p><p>It comes off your next order automatically.</p>
      ${invite ? `<h2 style="margin-top:18px">Invite a friend</h2><p>${reward} get ${money(invite.referrerReward)} once they pick up their first order. This is for your first ${invite.maxRewards} friends.</p>
        <div class="invite-row"><input id="inviteLink" aria-label="Your invite link" value="${esc(invite.link)}" readonly>
          <button type="button" id="shareInvite">${navigator.share ? 'Share' : 'Copy'}</button></div>
        ${invite.joined ? `<p>${invite.joined} joined, ${money(invite.earned)} earned</p>` : ''}` : ''}</section>`;
  }

  const labels = { in_progress: 'Being prepared', ready: 'Ready', completed: 'Picked up', cancelled: 'Cancelled', unfulfilled: 'Not fulfilled' };
  const orderCard = order => `<article class="my-order"><div class="my-order-top"><strong>${order.quantity} × ${esc(order.name)}</strong><span class="my-order-price">${money(order.price)}</span></div>
    <p>${esc(order.vendorName)}, ${GR.day(order.createdAt)}. ${order.dineIn && order.status === 'completed' ? 'Served' : labels[order.status]}</p>
    ${GRPickup.button(order)}${GRRating.line(order)}</article>`;

  async function load() {
    try {
      data = await request('/api/dashboard');
      root.innerHTML = savedCard() + nextCard(data) + creditCard(data)
        + (data.recent.length ? `<div class="section-header section-title"><h2>Recent orders</h2><a href="/my-orders" class="see-all-link">See all</a></div><div style="margin-top:12px">${data.recent.map(orderCard).join('')}</div>` : '');
    } catch (error) {
      root.innerHTML = `<p class="listing-empty">${esc(error.message)}</p>`;
    }
  }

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
