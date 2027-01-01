// Pickup PIN: the customer tells it to the store's staff, who type it to complete the order. Also the "Report a problem" form.
const GRPickup = (() => {
  const { esc, request, toast } = GR;

  const windowOpen = (order, now = Date.now()) => !!order.pickupPin
    && (!order.pickupStart || new Date(order.pickupStart).getTime() <= now) && new Date(order.pickupEnd).getTime() >= now;

  const pin = order => (order.pickupPin ? `<div class="pickup-pin" data-pin="${order.id}"><span>Pickup PIN</span>
    <strong aria-label="${order.pickupPin.split('').join(' ')}">${order.pickupPin}</strong><small>Tell it to the staff once you have your order</small></div>` : '');

  const report = order => (order.problemThreadId ? `<a class="problem-link" href="/support?id=${order.problemThreadId}">You reported a problem. See the reply</a>`
    : order.canReport ? `<button type="button" class="problem-link" data-problem="${order.id}">Report a problem</button>` : '');

  const dialog = document.createElement('dialog');
  dialog.className = 'gr-dialog';
  dialog.setAttribute('aria-labelledby', 'problemTitle');
  document.body.append(dialog);

  const CHOICES = [['missing', 'I didn\'t get my order'], ['wrong', 'Something was wrong or missing'], ['quality', 'The food wasn\'t good']];

  function openReport(order, changed) {
    dialog.innerHTML = `<h2 id="problemTitle">What went wrong?</h2><p>Order #${order.id}, ${esc(order.name)} from ${esc(order.vendorName)}</p>
      <form class="problem-form">
        ${CHOICES.map(([value, label]) => `<label class="check-row"><input type="radio" name="kind" value="${value}" required> ${label}</label>`).join('')}
        <label>Tell us more (optional)<textarea name="details" rows="3" maxlength="2000"></textarea></label>
        <p class="rating-problem" role="alert"></p>
        <div class="rating-buttons"><button type="button" class="secondary" data-close>Back</button><button>Send</button></div>
      </form><small>Our support team reads it and decides about a refund. You can report until ${GR.time(order.reportBy)}, ${GR.day(order.reportBy)}.</small>`;
    const form = dialog.querySelector('form');
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const send = form.querySelector('button:not([data-close])');
      send.disabled = true;
      try {
        await request(`/api/orders/${order.id}/problem`, { method: 'POST', body: Object.fromEntries(new FormData(form)) });
        dialog.close();
        toast('Sent. We\'ll reply on the Help page.');
        changed();
      } catch (error) {
        form.querySelector('.rating-problem').textContent = error.message;
        send.disabled = false;
      }
    });
    dialog.showModal();
  }

  // find(id) gives the order behind a button. changed() reloads the page's orders.
  function wire(root, find, changed) {
    root.addEventListener('click', event => {
      const button = event.target.closest('[data-problem]');
      const order = button && find(Number(button.dataset.problem));
      if (order) openReport(order, changed);
    });
    // While the customer stands at the counter, notice the staff typing the PIN and ask for stars.
    setInterval(async () => {
      if (document.hidden || document.querySelector('dialog[open]')) return;
      const shown = [...root.querySelectorAll('[data-pin]')].map(el => find(Number(el.dataset.pin))).filter(Boolean);
      if (shown.some(order => new Date(order.pickupEnd) < new Date())) { changed(); return; }
      if (!shown.some(order => windowOpen(order))) return;
      try {
        const { orders } = await request('/api/orders');
        const done = orders.find(o => o.status === 'completed' && shown.some(order => order.id === o.id));
        if (!done) return;
        await changed();
        toast(`Order #${done.id} picked up`);
        if (done.canRate && !document.querySelector('dialog[open]')) GRRating.open(done, changed);
      } catch { /* Offline for a moment. The next round tries again. */ }
    }, 6000);
  }

  return { pin, report, wire };
})();
