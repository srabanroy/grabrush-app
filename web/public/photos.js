// Product photos for vendors: shrinking and sending files, the photo list of one product, and matching many files to products.
const Photos = (() => {
  const { esc } = GR;
  const MAX = 8;
  const LONGEST_SIDE = 1600;
  const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.heic';
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  // A smaller copy sends faster on a store's Wi-Fi. The server checks, shrinks and re-saves every photo anyway.
  async function shrink(file) {
    if (!/^image\//.test(file.type) || file.type === 'image/gif') return file;
    try {
      const picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const scale = Math.min(1, LONGEST_SIDE / Math.max(picture.width, picture.height));
      if (scale === 1 && file.size < 600000 && !/hei[cf]/i.test(file.type)) { picture.close(); return file; }
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(picture.width * scale); canvas.height = Math.round(picture.height * scale);
      const pen = canvas.getContext('2d');
      // JPG has no see-through areas, which would turn black.
      pen.fillStyle = '#fff'; pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
      picture.close();
      return await new Promise(resolve => canvas.toBlob(blob => resolve(blob || file), 'image/jpeg', 0.88));
    } catch { return file; }
  }

  // Three at a time, so a large batch keeps moving without flooding the connection.
  let sending = 0;
  const queue = [];
  async function upload(file) {
    if (sending >= 3) await new Promise(resolve => queue.push(resolve)); else sending++;
    try {
      const photo = await shrink(file);
      for (let attempt = 0; ; attempt++) {
        const body = new FormData();
        body.set('image_file', photo, 'photo');
        let response;
        try { response = await fetch('/vendor/photos', { method: 'POST', body }); } catch { throw new Error('We could not reach GrabRush. Check your connection and try again.'); }
        if (response.status === 429 && attempt < 8) { await wait(10000); continue; }
        const reply = await response.json().catch(() => ({}));
        if (!reply.success) throw new Error(reply.error || 'The photo could not be uploaded. Please try again.');
        return reply.url;
      }
    } finally { const next = queue.shift(); if (next) next(); else sending--; }
  }

  const byName = files => [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  /* One product's photos. The first is the main one. */
  let made = 0;
  function picker(container, { photos = [], onChange = () => {}, name = 'product' } = {}) {
    const id = `photos${++made}`;
    let list = [...photos];
    let busy = 0;
    container.classList.add('photo-picker');
    container.innerHTML = `<div class="photo-list"></div>
      <div class="photo-add"><label class="photo-button" for="${id}-file">Add photos<input type="file" id="${id}-file" accept="${ACCEPT}" multiple></label>
      <input type="url" aria-label="Photo link" placeholder="Or paste a link: https://..."><button type="button" class="plain" data-link>Add link</button></div>
      <p class="field-error" role="alert"></p>`;
    const [file, link] = container.querySelectorAll('input');
    const say = message => { container.querySelector('.field-error').textContent = message; };

    function draw() {
      container.querySelector('.photo-list').innerHTML = list.map((url, i) => `<figure><img src="${esc(url)}" alt="Photo ${i + 1} of ${esc(name)}">
        <figcaption>${i ? `<button type="button" data-main="${i}">Make main</button>` : '<span>Main photo</span>'}
        <button type="button" data-remove="${i}" aria-label="Remove photo ${i + 1}">Remove</button></figcaption></figure>`).join('')
        + '<figure class="photo-wait" role="status">Uploading...</figure>'.repeat(busy ? 1 : 0);
      container.querySelectorAll('.photo-list img').forEach(img => img.addEventListener('error', () => { img.closest('figure').classList.add('broken'); say('A link doesn\'t open a picture. Customers won\'t see it, so replace or remove it.'); }));
    }
    const change = next => { list = next; say(''); draw(); onChange([...list]); };
    const room = () => MAX - list.length - busy;

    async function addFiles(files) {
      const chosen = byName(files).slice(0, Math.max(room(), 0));
      const skipped = files.length - chosen.length;
      busy += chosen.length;
      say(''); draw();
      const problems = skipped ? [`A product can have ${MAX} photos, so ${skipped} ${skipped === 1 ? 'was' : 'were'} left out.`] : [];
      // Sent together, added in order.
      const sent = chosen.map(f => upload(f).then(url => ({ url }), error => ({ error: `${f.name}: ${error.message}` })));
      for (const one of sent) {
        const { url, error } = await one;
        busy--;
        if (url) change([...list, url]); else { problems.push(error); draw(); }
      }
      if (problems.length) say(problems.join(' '));
    }

    file.addEventListener('change', event => { event.stopPropagation(); const files = [...file.files]; file.value = ''; if (files.length) addFiles(files); });
    const addLink = () => {
      const url = link.value.trim();
      if (!/^https?:\/\/[^\s"<>]+$/i.test(url)) return say('A photo link must start with https://');
      if (list.includes(url)) return say('This photo is already here.');
      if (room() < 1) return say(`A product can have ${MAX} photos.`);
      link.value = '';
      change([...list, url]);
    };
    // Typing here belongs to this list only, not to the form around it.
    for (const type of ['input', 'change']) link.addEventListener(type, event => event.stopPropagation());
    link.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); addLink(); } });
    container.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      if ('link' in button.dataset) addLink();
      else if (button.dataset.remove) change(list.filter((_, i) => i !== Number(button.dataset.remove)));
      else if (button.dataset.main) { const i = Number(button.dataset.main); change([list[i], ...list.filter((_, j) => j !== i)]); }
    });
    draw();
    return { photos: () => [...list], busy: () => busy > 0, set(next) { if (next.join() === list.join()) return; list = [...next]; say(''); draw(); }, unsentLink: () => link.value.trim() !== '' };
  }

  /* Which product a file belongs to, from its name: "Chicken Burrito-2.jpg" is the chicken burrito. */
  const words = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  function match(fileName, items) {
    const file = words(fileName.replace(/\.[a-z0-9]{2,5}$/i, ''));
    // "burrito 2", "burrito copy" and "burrito (1)" are all photos of the burrito.
    const base = file.replace(/( (copy|photo|image|pic|main|front|back|\d{1,2}))+$/, '');
    const only = found => (found.length === 1 ? found[0] : null);
    const names = item => [item.name, `${item.name} ${item.size || ''}`, `${item.brand || ''} ${item.name}`, `${item.brand || ''} ${item.name} ${item.size || ''}`].map(words).filter(Boolean);
    for (const wanted of [file, base]) {
      const exact = items.filter(item => names(item).includes(wanted));
      if (exact.length) return only(exact);
    }
    // Otherwise the longest product name whose words are all in the file name, such as "IMG chicken burrito final".
    const inFile = new Set(file.split(' '));
    const inside = items.filter(item => words(item.name) && words(item.name).split(' ').every(w => inFile.has(w)));
    const longest = Math.max(0, ...inside.map(item => words(item.name).length));
    return only(inside.filter(item => words(item.name).length === longest));
  }

  /* Many photos at once. `items()` lists the products, `add(key, url)` puts a photo on one and says if it fit. */
  function batch(container, { items, add, onChange = () => {} }) {
    const id = `batch${++made}`;
    let loose = [];
    let left = 0;
    container.classList.add('photo-batch');
    container.innerHTML = `<label class="photo-drop" for="${id}"><strong>Add photos for many products</strong>
      <span>Choose or drop all your photos here. We match each one to a product by its file name, such as "Chicken burrito.jpg" or "Chicken burrito 2.jpg".</span>
      <input type="file" id="${id}" accept="${ACCEPT}" multiple></label><p class="photo-status" role="status"></p><div class="loose-photos"></div>`;
    const drop = container.querySelector('.photo-drop');
    const input = container.querySelector('input');
    const status = container.querySelector('.photo-status');

    function drawLoose() {
      const products = items();
      container.querySelector('.loose-photos').innerHTML = loose.length ? `<h3>Which product is this?</h3>
        ${loose.length > 1 ? '<button type="button" class="plain" data-clear>Remove all of these</button>' : ''}
        <div class="loose-list">${loose.map((photo, i) => `<figure><img src="${esc(photo.url)}" alt="${esc(photo.name)}"><figcaption><span>${esc(photo.name)}</span>
          <select data-loose="${i}" aria-label="Product for ${esc(photo.name)}"><option value="">Choose a product</option>${products.map(p => `<option value="${esc(p.key)}">${esc([p.name, p.size].filter(Boolean).join(', '))}</option>`).join('')}</select>
          <button type="button" data-drop="${i}">Remove</button></figcaption></figure>`).join('')}</div>` : '';
      onChange();
    }

    async function addFiles(files) {
      const chosen = byName(files);
      if (!chosen.length) return;
      left += chosen.length;
      const total = chosen.length; let done = 0; let matched = 0; const problems = [];
      const progress = () => { status.textContent = `Uploading ${done} of ${plural(total, 'photo')}...`; };
      progress(); onChange();
      const sent = chosen.map(file => upload(file).then(url => ({ file, url }), error => ({ file, error: error.message })));
      for (const one of sent) {
        const { file, url, error } = await one;
        done++; left--;
        if (error) problems.push(`${file.name}: ${error}`);
        else {
          const item = match(file.name, items());
          if (!item) loose.push({ name: file.name, url });
          else if (add(item.key, url)) matched++;
          else problems.push(`${file.name}: ${item.name} already has ${MAX} photos.`);
        }
        progress();
      }
      status.innerHTML = [`${plural(matched, 'photo')} matched.`, loose.length ? `${loose.length} still need${loose.length === 1 ? 's' : ''} a product.` : '', ...problems].filter(Boolean).map(esc).join('<br>');
      drawLoose();
    }

    input.addEventListener('change', event => { event.stopPropagation(); const files = [...input.files]; input.value = ''; addFiles(files); });
    for (const type of ['dragenter', 'dragover']) drop.addEventListener(type, event => { event.preventDefault(); drop.classList.add('over'); });
    for (const type of ['dragleave', 'drop']) drop.addEventListener(type, event => { event.preventDefault(); drop.classList.remove('over'); });
    drop.addEventListener('drop', event => addFiles([...event.dataTransfer.files]));
    container.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      if ('clear' in button.dataset) loose = []; else loose.splice(Number(button.dataset.drop), 1);
      status.textContent = '';
      drawLoose();
    });
    container.addEventListener('change', event => {
      if (!event.target.dataset.loose || !event.target.value) return;
      event.stopPropagation();
      const photo = loose[Number(event.target.dataset.loose)];
      if (!add(event.target.value, photo.url)) { event.target.value = ''; GR.toast(`That product already has ${MAX} photos.`, true); return; }
      loose = loose.filter(p => p !== photo);
      status.textContent = '';
      drawLoose();
    });
    return { waiting: () => left, loose: () => loose.length, reset() { loose = []; status.textContent = ''; drawLoose(); } };
  }

  return { MAX, picker, batch, match };
})();
