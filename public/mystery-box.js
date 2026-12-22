// Mystery Box page: every box vendors have on sale.
(() => {
  const list = document.getElementById('mysteryBoxList');
  const state = { boxes: [], term: '', sort: 'ending', maxPrice: '', location: GR.savedLocation() };

  function render() {
    const boxes = GR.sortItems(GR.nearby(state.boxes, state.location)
      .filter(b => GR.matches(b, state.term) && (!state.maxPrice || b.price <= Number(state.maxPrice))), state.sort);
    list.innerHTML = boxes.length ? boxes.map(GR.boxCard).join('')
      : `<p class="listing-empty">${state.boxes.length ? 'No boxes match. Try another search, price or distance.' : 'No mystery boxes right now. New ones usually appear before closing time.'}</p>`;
  }

  async function load(quiet = false) {
    try {
      state.boxes = (await GR.request('/api/listings')).boxes;
      if (!quiet || !list.querySelector('details[open]')) render();
    } catch (error) {
      if (!quiet) list.innerHTML = `<p class="listing-empty">${GR.esc(error.message)}</p>`;
    }
  }

  document.querySelector('.search-input').addEventListener('input', e => { state.term = e.target.value; render(); });
  document.getElementById('boxSort').addEventListener('change', e => { state.sort = e.target.value; render(); });
  document.getElementById('boxPrice').addEventListener('change', e => { state.maxPrice = e.target.value; render(); });
  GR.wireBuying(list);
  GR.showLocation();
  load();
  GR.detectLocation().then(location => { state.location = location; GR.showLocation(); render(); });
  setInterval(() => { if (!document.hidden) load(true); }, 30000);
})();
