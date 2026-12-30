// "Tap to Pickup": during the pickup window, the customer slides in front of the store's staff to prove pickup.
const GRPickup = (() => {
  const { esc, request } = GR;
  const DONE_AT = 0.92; // how far the slider must go to count

  const waiting = order => !order.dineIn && ['in_progress', 'ready'].includes(order.status);
  const isOpen = (order, now = Date.now()) => waiting(order)
    && (!order.pickupStart || new Date(order.pickupStart).getTime() <= now) && new Date(order.pickupEnd).getTime() >= now;

  // Drawn for every order still waiting, and shown only while its pickup window is open.
  const button = order => (waiting(order)
    ? `<button type="button" class="pickup-button" data-pickup="${order.id}"${isOpen(order) ? '' : ' hidden'}>Tap to Pickup</button>` : '');

  const dialog = document.createElement('dialog');
  dialog.className = 'gr-dialog pickup-dialog';
  dialog.setAttribute('aria-labelledby', 'pickupTitle');
  document.body.append(dialog);

  const summary = order => `<p class="pickup-number">Order #${order.id}</p>
    <p class="pickup-item">${order.quantity} × ${esc(order.name)}</p><p>${esc(order.vendorName)}</p>`;

  let pickedUp = null; // set once confirmed, so the rating can follow

  function showDone(order) {
    pickedUp = order;
    const at = order.pickedUpAt;
    dialog.innerHTML = `<div class="order-status-icon"><svg width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="3" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></div>
      <h2 id="pickupTitle" tabindex="-1">Picked up</h2>${summary(order)}
      ${at ? `<p class="pickup-help">Confirmed ${GR.day(at).toLowerCase() === 'today' ? 'today' : GR.day(at)} at ${GR.time(at)}</p>` : ''}
      <form method="dialog"><button>Done</button></form>`;
    dialog.querySelector('h2').focus();
  }

  function showSlider(order) {
    dialog.innerHTML = `<h2 id="pickupTitle">Show this to the store</h2>
      ${GR.picture({ type: order.type, name: order.name }, '')}
      ${summary(order)}
      <p class="pickup-help">Got your order? Slide in front of the staff.</p>
      <div class="pickup-slider">
        <div class="pickup-fill"></div><div class="pickup-label">Slide to confirm pickup</div>
        <div class="pickup-thumb" role="slider" tabindex="0" aria-label="Slide to confirm pickup" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></div>
      </div>
      <p class="pickup-note" role="status">This can't be undone.</p>
      <form method="dialog"><button class="secondary">Not yet</button></form>`;
    const slider = dialog.querySelector('.pickup-slider');
    const thumb = dialog.querySelector('.pickup-thumb');
    const problem = dialog.querySelector('.pickup-note');
    let position = 0; // 0 to 1
    let from = null;
    let sending = false;

    const room = () => slider.clientWidth - thumb.offsetWidth - 12;
    function move(to) {
      position = Math.min(1, Math.max(0, to));
      slider.style.setProperty('--at', `${position * room()}px`);
      thumb.setAttribute('aria-valuenow', Math.round(position * 100));
    }

    async function finish() {
      if (sending) return;
      if (position < DONE_AT) { move(0); return; }
      sending = true;
      move(1);
      slider.setAttribute('aria-disabled', 'true');
      problem.classList.remove('failed');
      dialog.querySelector('.pickup-label').textContent = 'Confirming…';
      try {
        const result = await request(`/api/orders/${order.id}/pickup`, { method: 'POST' });
        if (dialog.contains(slider)) showDone(result.order);
      } catch (error) {
        sending = false;
        move(0);
        slider.removeAttribute('aria-disabled');
        dialog.querySelector('.pickup-label').textContent = 'Slide to confirm pickup';
        problem.textContent = error.message;
        problem.classList.add('failed');
      }
    }

    // Dragging starts on the arrow only, so a stray tap on the bar never confirms.
    thumb.addEventListener('pointerdown', e => {
      if (sending || !e.isPrimary || e.button) return;
      from = e.clientX - position * room();
      thumb.setPointerCapture(e.pointerId);
      slider.classList.add('dragging');
    });
    thumb.addEventListener('pointermove', e => { if (from !== null) move((e.clientX - from) / room()); });
    thumb.addEventListener('pointerup', () => { if (from === null) return; from = null; slider.classList.remove('dragging'); finish(); });
    thumb.addEventListener('pointercancel', () => { from = null; slider.classList.remove('dragging'); move(0); });
    thumb.addEventListener('keydown', e => {
      const step = { ArrowRight: 0.1, ArrowUp: 0.1, ArrowLeft: -0.1, ArrowDown: -0.1 }[e.key];
      if (!step || sending) return;
      e.preventDefault();
      move(position + step);
      if (position >= 0.99) finish();
    });
  }

  // find(id) gives the order behind a button. changed() runs when the dialog closes, so the page shows the new status.
  function wire(root, find, changed) {
    root.addEventListener('click', e => {
      const tapped = e.target.closest('[data-pickup]');
      const order = tapped && find(Number(tapped.dataset.pickup));
      if (!order) return;
      showSlider(order);
      dialog.showModal();
    });
    dialog.addEventListener('close', () => {
      changed();
      // The staff has seen the check by now, so the rating stays between the customer and the app.
      if (pickedUp && pickedUp.canRate) GRRating.open(pickedUp, changed);
      pickedUp = null;
    });
    setInterval(() => root.querySelectorAll('[data-pickup]').forEach(el => {
      const order = find(Number(el.dataset.pickup));
      el.hidden = !order || !isOpen(order);
    }), 5000);
  }

  return { button, wire };
})();
