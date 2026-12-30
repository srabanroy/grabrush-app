// Stars for a finished order: pickup (service for dine-in), quality and quantity, each out of 5. The customer can skip and come back from My orders.
const GRRating = (() => {
  const { esc, request, toast, ratingText } = GR;
  const topicsFor = order => [order.dineIn ? ['service', 'Service'] : ['pickup', 'Pickup'], ['quality', 'Quality'], ['quantity', 'Quantity']];
  const star = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.4-5.8-3-5.8 3 1.1-6.4L2.6 9.4l6.5-.9z"/></svg>';

  // Under an order: the rating given, or a button to give one.
  const line = order => (order.rating ? `<p class="order-rating">Your rating: ${ratingText(order.rating)}</p>`
    : order.canRate ? `<button type="button" class="rate-button" data-rate="${order.id}">Rate this order</button>` : '');

  const dialog = document.createElement('dialog');
  dialog.className = 'gr-dialog';
  dialog.setAttribute('aria-labelledby', 'ratingTitle');
  document.body.append(dialog);

  const row = ([name, label]) => `<fieldset class="star-row"><legend>${label}</legend><div class="stars">${[1, 2, 3, 4, 5].map(n =>
    `<label><input type="radio" name="${name}" value="${n}" aria-label="${n} star${n === 1 ? '' : 's'}">${star}</label>`).join('')}</div></fieldset>`;

  function open(order, changed) {
    const topics = topicsFor(order);
    dialog.innerHTML = `<h2 id="ratingTitle">How was your ${order.dineIn ? 'meal' : 'order'}?</h2>
      <p>${esc(order.name)} from ${esc(order.vendorName)}</p>
      <form class="rating-form">
        <div class="rating-rows">${topics.map(row).join('')}</div>
        <p class="rating-problem" role="alert"></p>
        <div class="rating-buttons"><button type="button" class="secondary" data-skip>Skip</button><button>Send rating</button></div>
      </form>
      <small>${order.dineIn ? 'In a hurry' : 'Not tried it yet'}? Skip, and rate it later in My orders.</small>`;
    const form = dialog.querySelector('form');
    const send = form.querySelector('button:not([data-skip])');
    dialog.querySelector('[data-skip]').addEventListener('click', () => dialog.close());
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const picked = new FormData(form);
      const body = Object.fromEntries(topics.map(([name]) => [name, picked.has(name) ? Number(picked.get(name)) : null]));
      const problem = form.querySelector('.rating-problem');
      if (topics.every(([name]) => !body[name])) { problem.textContent = 'Tap the stars first, or skip.'; return; }
      send.disabled = true;
      problem.textContent = '';
      try {
        await request(`/api/orders/${order.id}/rating`, { method: 'POST', body });
        dialog.close();
        toast('Thanks for your rating');
        changed();
      } catch (error) {
        problem.textContent = error.message;
        send.disabled = false;
      }
    });
    dialog.showModal();
  }

  function wire(root, find, changed) {
    root.addEventListener('click', event => {
      const button = event.target.closest('[data-rate]');
      const order = button && find(Number(button.dataset.rate));
      if (order) open(order, changed);
    });
  }

  return { line, open, wire };
})();
