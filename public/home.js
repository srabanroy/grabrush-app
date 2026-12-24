// The public home page: orbiting dishes, a box that opens on scroll, live deals and one liquid transition.
(() => {
  const $ = id => document.getElementById(id);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const TAU = Math.PI * 2;
  const NAV = 60;
  const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));
  const ease = (from, to, v) => { const t = clamp((v - from) / (to - from)); return t * t * (3 - 2 * t); };

  /* Spiral gallery */
  const hero = $('hero');
  const plates = [['pizza', 'Margherita'], ['donut', 'Donuts'], ['salad', 'Garden bowl'], ['ramen', 'Shoyu ramen'], ['tart', 'Berry tart'],
    ['burger', 'Burger'], ['fruit', 'Fresh fruit'], ['sushi', 'Sushi set'], ['taco', 'Tacos']].map(([dish, name]) => {
    const el = document.createElement('div');
    el.className = 'hero-dish';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = `<img src="/dishes/${dish}.svg" alt=""><span>${name}</span>`;
    hero.append(el);
    return el;
  });
  let held = null;
  let speed = 1;
  let turn = 0;
  let arrived = calm ? 1 : 0;
  const hold = plate => { held = plate; plates.forEach(p => p.classList.toggle('on', p === plate)); };
  plates.forEach(plate => {
    plate.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') hold(plate); });
    plate.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') hold(null); });
    plate.addEventListener('click', () => hold(plate));
  });

  function orbit(seconds) {
    const w = hero.clientWidth;
    const h = hero.clientHeight;
    const tall = w < h * 0.8;
    const radiusX = w * (tall ? 0.74 : w < 900 ? 0.42 : 0.38);
    const radiusY = h * (tall ? 0.37 : 0.375);
    const size = clamp(Math.min(w, h) * 0.23, 112, 190);
    arrived = Math.min(1, arrived + seconds / 1.6);
    const settled = 1 - (1 - arrived) ** 3;
    const scrolled = clamp(window.scrollY / h);
    speed += ((held ? 0 : 1) - speed) * 0.08;
    turn += seconds * 0.13 * speed;
    plates.forEach((plate, i) => {
      const f = i / plates.length;
      const angle = turn + f * TAU - 1.2 - (1 - settled) * 2.6 + scrolled * 1.1;
      const reach = (0.2 + 0.8 * settled) * (0.88 + 0.24 * f) * (1 + scrolled * 0.7);
      const width = size * (0.78 + 0.42 * f);
      plate.style.width = `${width}px`;
      plate.style.transform = `translate(${Math.cos(angle) * radiusX * reach - width / 2}px, ${Math.sin(angle) * radiusY * reach - width / 2}px)`;
    });
  }

  /* The box: closed position, open position (as a share of the space), turn when open */
  const drawing = (viewBox, body) => `<svg viewBox="${viewBox}" width="360" style="display:block" aria-hidden="true">${body}</svg>`;
  const food = (dish, name, closed, open, phone, rotate) => ({ html: `<img src="/dishes/${dish}.svg" alt=""><div class="box-label">${name}</div>`, food: true, closed, open, phone, rotate, z: 2 });
  const parts = [
    { html: drawing('0 0 360 200', '<path d="M20 60L70 8H290L340 60Z" fill="#0a2414"/><path d="M20 60H340V200H20Z" fill="#0d2c19"/>'), closed: [0, -20], open: [0, 0.74], z: 1 },
    food('loaf', 'Country loaf', [-84, 10], [-0.92, -0.12], [-0.62, -0.46], -14),
    food('croissant', 'Croissants', [-6, 24], [0, -0.42], [0, -0.58], 6),
    food('donut', 'Donuts', [80, 10], [0.92, -0.12], [0.62, -0.46], 14),
    food('muffin', 'Blueberry muffin', [-46, 24], [-0.46, 0.1], [-0.42, 0.1], -8),
    food('tart', 'Berry tart', [44, 10], [0.46, 0.1], [0.42, 0.1], 10),
    { html: drawing('0 0 360 178', '<path d="M12 0H348L336 178H24Z" fill="#123a22"/><path d="M12 0H348L346 22H14Z" fill="#0d2c19"/><text x="180" y="112" text-anchor="middle" font-family="Gabarito, sans-serif" font-weight="800" font-size="50" fill="#ffc72c">GrabRush</text>'), closed: [0, 50], open: [0, 0.92], z: 3 },
    { html: drawing('0 0 360 76', '<path d="M10 40L62 4H298L350 40Z" fill="#1d5733"/><path d="M4 40H356V72H4Z" fill="#17492b"/><path d="M150 4H210L218 40V72H142V40Z" fill="#fff4d6"/><path d="M142 40H218V72H142Z" fill="#ecd9a4"/>'), closed: [0, -62], open: [0, -1], rotate: -7, z: 4 },
    { html: '<div class="box-note">An example. Every box is different.</div>', note: true, z: 5 }
  ];
  const stage = $('stage');
  parts.forEach(part => {
    part.el = document.createElement('div');
    part.el.innerHTML = part.html;
    part.el.style.zIndex = part.z;
    stage.append(part.el);
  });
  const foods = parts.filter(p => p.food);

  function unpack() {
    const section = $('open');
    const view = section.firstElementChild;
    const w = section.clientWidth;
    const h = view.clientHeight;
    const progress = calm ? 0.5 : clamp((NAV - section.getBoundingClientRect().top) / (section.offsetHeight - h));
    const open = ease(0.08, 0.42, progress) * (1 - ease(0.68, 0.94, progress));
    const phone = w < 700;
    const scale = Math.min(w / 430, h / 760, 1.15);
    const plate = clamp(Math.min(w * 0.27, h * 0.2), 84, 170);
    const reachX = phone ? w * 0.5 - 20 : Math.min((w * 0.5 - plate * 0.65) / 0.92, 480);
    const reachY = h * 0.34;
    const squash = Math.sin(ease(0.94, 1, progress) * Math.PI) * 0.06;
    parts.forEach(part => {
      if (part.note) {
        part.el.style.transform = `translate(0px, ${reachY * 0.92 - 70 * scale - 6}px) translate(-50%, -50%)`;
        part.el.style.opacity = ease(0.6, 1, open);
        return;
      }
      const amount = part.food ? clamp(open * 1.25 - foods.indexOf(part) * 0.05) : open;
      const target = part.food && phone ? part.phone : part.open;
      const x = part.closed[0] * scale * (1 - amount) + target[0] * reachX * amount;
      const y = part.closed[1] * scale * (1 - amount) + target[1] * reachY * amount;
      const size = part.food ? 0.72 + 0.28 * amount : scale * (1 - open * 0.22) * (1 + squash);
      part.el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%) rotate(${part.food ? 0 : (part.rotate || 0) * amount}deg) scale(${size})`;
      if (!part.food) return;
      part.el.style.width = `${plate}px`;
      part.el.firstChild.style.transform = `rotate(${part.rotate * amount}deg)`;
      part.el.lastChild.style.opacity = ease(0.7, 1, amount);
    });
  }

  /* Live deals */
  function dealCard(deal) {
    const kind = deal.type === 'mystery_box' ? 'kind-box' : deal.dineIn ? 'kind-dine' : deal.category === 'grocery' ? 'kind-grocery' : '';
    return `<article class="mystery-box-card ${kind}">
      ${GR.picture(deal, 'restaurant-image')}
      <span class="restaurant-name-below-image">${GR.esc(deal.vendorName)}</span>
      <div class="mystery-box-card-content">
        <h3 class="item-name">${GR.esc(deal.name)}</h3>
        <div class="pickup-info">${GR.windowHtml(deal)}</div>
        <div class="price-section">${GR.priceHtml(deal)}</div>
        <a class="get-deal" href="/login" aria-label="Get ${GR.esc(deal.name)}">Get this deal</a>
      </div></article>`;
  }
  GR.request('/api/public/deals').then(({ deals }) => {
    $('deals').innerHTML = deals.length ? `<div class="deals-scroll">${deals.map(dealCard).join('')}</div>`
      : '<p class="listing-empty">Nothing is on sale this minute. New boxes usually appear before closing time.</p>';
  }).catch(() => { $('live').hidden = true; });

  /* Accordion */
  const ways = [...$('ways').children];
  const openWay = way => ways.forEach(w => w.setAttribute('aria-expanded', String(w === way)));
  ways.forEach(way => {
    way.addEventListener('click', () => openWay(way));
    way.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') openWay(way); });
  });

  /* Liquid transition: a dinner table that ripples under the pointer and melts away on scroll. */
  const canvas = $('table');
  let paint = null;
  let ripple = 0;
  let pointer = [0.5, 0.5];
  let scrollSpeed = 0;
  let lastScroll = window.scrollY;

  async function setTable(w, h) {
    const art = document.createElement('canvas');
    art.width = w;
    art.height = h;
    const ctx = art.getContext('2d');
    const unit = Math.min(w, h);
    const check = unit / 9;
    ctx.fillStyle = '#c8401a';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#a83210';
    ctx.globalAlpha = 0.42;
    for (let x = 0; x < w; x += check * 2) ctx.fillRect(x, 0, check, h);
    for (let y = 0; y < h; y += check * 2) ctx.fillRect(0, y, w, check);
    ctx.globalAlpha = 1;
    const places = w < h
      ? [['ramen', 0.3, 0.62, 0.5], ['pizza', 0.82, 0.72, 0.56], ['salad', 0.34, 0.9, 0.42], ['taco', 0.95, 0.46, 0.36], ['burger', 0.78, 0.98, 0.34]]
      : [['pizza', 0.6, 0.3, 0.58], ['ramen', 0.83, 0.62, 0.62], ['salad', 0.56, 0.86, 0.5], ['sushi', 0.95, 0.16, 0.4], ['taco', 0.3, 0.88, 0.44], ['burger', 0.06, 0.96, 0.4]];
    for (const [dish, x, y, share] of places) {
      const img = new Image();
      img.src = `/dishes/${dish}.svg`;
      await img.decode();
      const size = share * unit;
      ctx.save();
      ctx.shadowColor = '#0006';
      ctx.shadowBlur = unit * 0.03;
      ctx.shadowOffsetX = ctx.shadowOffsetY = unit * 0.02;
      ctx.drawImage(img, x * w - size / 2, y * h - size / 2, size, size);
      ctx.restore();
    }
    return art;
  }

  const VERTEX = 'attribute vec2 p; varying vec2 v; void main() { v = p * .5 + .5; gl_Position = vec4(p, 0., 1.); }';
  const FRAGMENT = `precision highp float;
    varying vec2 v; uniform sampler2D table; uniform float time, melt, wobble, ripple, aspect; uniform vec2 pointer;
    float drip(float x) { return .5 + .22 * sin(x * 7. + 1.) + .18 * sin(x * 17. + time * .5) + .1 * sin(x * 31. + 2.); }
    void main() {
      vec2 u = v;
      float a = .0035 + wobble + melt * .03;
      float edge = melt * (.18 + .85 * drip(v.x)) - .02;
      float near = smoothstep(.45, 0., v.y - edge) * melt;
      u.x += sin(u.y * 11. + time * 1.3) * a + sin(u.y * 23. - time * 1.9) * a * .5;
      u.y += sin(u.x * 9. + time * 1.1) * a + near * .22;
      vec2 d = (v - pointer) * vec2(aspect, 1.);
      float r = length(d);
      u += normalize(d + 1e-4) * sin(r * 38. - time * 7.) * exp(-r * 7.) * ripple * .03;
      vec4 c = texture2D(table, clamp(u, .002, .998));
      float keep = melt <= 0. ? 1. : smoothstep(edge - .004, edge + .004, v.y);
      float rim = (melt <= 0. ? 0. : smoothstep(.035, 0., v.y - edge)) * .35;
      gl_FragColor = vec4(mix(c.rgb, vec3(1., .82, .5), rim) * keep, keep);
    }`;

  function startLiquid() {
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true });
    if (!gl) return false;
    const program = gl.createProgram();
    [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]].forEach(([type, source]) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    });
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]
      .forEach(([name, value]) => gl.texParameteri(gl.TEXTURE_2D, name, value));
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    const uniform = Object.fromEntries(['time', 'melt', 'wobble', 'ripple', 'aspect', 'pointer'].map(name => [name, gl.getUniformLocation(program, name)]));
    let ready = false;

    async function load() {
      const density = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.round(canvas.clientWidth * density);
      const h = Math.round(canvas.clientHeight * density);
      if (!w || (ready && w === canvas.width && h === canvas.height)) return;
      const art = await setTable(w, h);
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, art);
      ready = true;
      if (calm) paint(0);
    }

    paint = now => {
      if (!ready) return;
      const box = canvas.getBoundingClientRect();
      if (!calm && (box.bottom < -50 || box.top > window.innerHeight + 50)) return;
      gl.uniform1f(uniform.time, (now / 1000) % 600);
      gl.uniform1f(uniform.melt, calm ? 0 : clamp((window.innerHeight - box.bottom) / window.innerHeight));
      gl.uniform1f(uniform.wobble, Math.min(0.02, scrollSpeed * 0.0006));
      gl.uniform1f(uniform.ripple, ripple);
      gl.uniform1f(uniform.aspect, box.width / box.height);
      gl.uniform2f(uniform.pointer, ...pointer);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    let timer;
    new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(load, 150); }).observe(canvas);
    return true;
  }
  if (!startLiquid()) canvas.style.background = '#c8401a';
  $('liquid').addEventListener('pointermove', e => {
    const box = canvas.getBoundingClientRect();
    pointer = [(e.clientX - box.left) / box.width, 1 - (e.clientY - box.top) / box.height];
    ripple = Math.min(1, ripple + 0.12);
  });

  /* One loop drives everything, and only draws what is on screen. */
  const onScreen = el => { const box = el.getBoundingClientRect(); return box.bottom > 0 && box.top < window.innerHeight; };
  let previous = performance.now();
  function tick(now) {
    const seconds = Math.min(0.05, (now - previous) / 1000);
    previous = now;
    scrollSpeed += (Math.abs(window.scrollY - lastScroll) - scrollSpeed) * 0.12;
    lastScroll = window.scrollY;
    ripple *= 0.975;
    if (onScreen(hero)) orbit(seconds);
    if (onScreen($('open'))) unpack();
    if (paint) paint(now);
    requestAnimationFrame(tick);
  }
  orbit(0);
  unpack();
  if (!calm) requestAnimationFrame(tick);
  window.addEventListener('resize', () => { orbit(0); unpack(); });
})();
