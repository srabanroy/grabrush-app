// Spreadsheet upload: send the file, show every row with what is wrong, let the vendor fix it here, then publish.
(() => {
  const { esc } = GR;
  const $ = id => document.getElementById(id);
  const status = $('uploadStatus');
  let columns = [];
  let rows = [];
  let latest = 0;
  let checking = false;
  let publishing = false;

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const wrong = row => Object.keys(row.errors).length > 0;
  const ready = () => rows.filter(row => row.action !== 'same' && row.chosen && !wrong(row));

  function say(message, kind = '') { status.className = `statusBox ${kind}`; status.textContent = message; }

  async function send(path, body) {
    body.set('time_zone', GR.timeZone());
    let reply;
    try { reply = await (await fetch(`/vendor/products/import/${path}`, { method: 'POST', body })).json(); }
    catch { throw new Error('We could not reach GrabRush. Check your connection and try again.'); }
    if (!reply.success) throw Object.assign(new Error(reply.error || 'Something went wrong. Please try again.'), { rows: reply.rows });
    return reply;
  }

  function rowsBody(list) {
    const body = new FormData();
    body.set('rows', JSON.stringify(list.map(({ line, values }) => ({ line, values }))));
    return body;
  }

  /* Rows on screen. Each is drawn once, and later checks only change its messages, so typing is never interrupted. */
  function fieldHtml(column, row, index) {
    const value = row.values[column.field];
    const id = `r${index}-${column.field}`;
    const input = column.options
      ? `<select id="${id}" name="${column.field}"><option value=""></option>${[...new Set([...column.options, value].filter(Boolean))].map(o => `<option${o === value ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`
      : `<input id="${id}" name="${column.field}" type="text" value="${esc(value)}" aria-describedby="${id}-error">`;
    return `<label for="${id}">${esc(column.label)}${column.required ? '*' : ''}${input}<span class="field-error" id="${id}-error"></span></label>`;
  }

  function draw() {
    const shown = rows.filter(row => row.action !== 'same');
    $('rows').innerHTML = rows.map((row, i) => (row.action === 'same' ? '' : `<div class="import-row" data-index="${i}">
      <div class="import-head"><input type="checkbox" id="pick${i}"><div><strong></strong><span data-about></span></div><button type="button" class="plain" data-edit aria-controls="fields${i}">Edit</button></div>
      <div class="import-note" data-note></div>
      <div class="import-fields" id="fields${i}" hidden></div></div>`)).join('');
    shown.filter(wrong).forEach(row => open(rows.indexOf(row), true));
    refresh();
  }

  const element = index => $('rows').querySelector(`[data-index="${index}"]`);

  function open(index, yes) {
    const el = element(index); const row = rows[index];
    const fields = el.querySelector('.import-fields');
    if (yes && !fields.children.length) {
      // What needs a fix comes first.
      const sorted = columns.filter(c => (c.field === 'id' ? row.values.id : true)).sort((a, b) => (b.field in row.errors) - (a.field in row.errors));
      fields.innerHTML = sorted.map(c => fieldHtml(c, row, index)).join('');
    }
    fields.hidden = !yes;
    const button = el.querySelector('[data-edit]');
    button.textContent = yes ? 'Close' : 'Edit';
    button.setAttribute('aria-expanded', String(yes));
  }

  function refresh() {
    rows.forEach((row, i) => {
      const el = element(i);
      if (!el) return;
      const bad = wrong(row);
      const box = el.querySelector('input[type=checkbox]');
      box.checked = row.chosen && !bad;
      box.disabled = bad || row.action === 'same';
      box.setAttribute('aria-label', `Publish ${row.name || `row ${row.line}`}`);
      el.classList.toggle('wrong', bad);
      el.querySelector('strong').textContent = row.name || `Row ${row.line}`;
      const about = [row.action === 'update' ? 'Update' : row.action === 'same' ? 'No change' : 'New', row.values.price && `Price ${row.values.price}`, row.values.quantity && `Qty ${row.values.quantity}`];
      el.querySelector('[data-about]').textContent = about.filter(Boolean).join(' · ');
      const hidden = Object.keys(row.errors).filter(field => !columns.some(c => c.field === field)).map(field => row.errors[field]);
      const changes = row.changes.map(c => `${c.label}: ${c.from || 'blank'} → ${c.to || 'blank'}`);
      el.querySelector('[data-note]').innerHTML = [...hidden, ...row.warnings, ...changes].map(line => `<div>${esc(line)}</div>`).join('');
      el.querySelectorAll('.import-fields [name]').forEach(input => {
        const message = row.errors[input.name] || '';
        input.setAttribute('aria-invalid', String(!!message));
        $(`${input.id}-error`).textContent = message;
      });
    });
    const count = ready().length;
    const bad = rows.filter(wrong).length;
    const left = rows.filter(row => row.action !== 'same' && !wrong(row) && !row.chosen).length;
    const same = rows.filter(row => row.action === 'same').length;
    $('summary').textContent = [`${count} ready`, bad && `${bad} to fix`, left && `${left} not ticked`, same && `${same} unchanged`].filter(Boolean).join(', ');
    const button = $('publish');
    button.textContent = publishing ? 'Publishing...' : count ? `Publish ${plural(count, 'item')}` : 'Publish';
    button.disabled = !count || checking || publishing;
  }

  function take(checked) {
    checked.forEach((row, i) => { rows[i] = { ...row, values: rows[i].values, chosen: rows[i].chosen && !(row.skip && !rows[i].skip) }; });
  }

  async function recheck() {
    const turn = ++latest;
    checking = true;
    refresh();
    try {
      const reply = await send('check', rowsBody(rows));
      if (turn !== latest) return;
      take(reply.rows);
      say('');
    } catch (error) {
      if (turn !== latest) return;
      say(error.message, 'error');
      GR.toast(error.message, true);
      // Publishing checks every row again, so a failed check here can't let a mistake through.
    }
    checking = false;
    refresh();
  }

  $('csvFile').addEventListener('change', async event => {
    const file = event.target.files[0];
    if (!file) return;
    const turn = ++latest;
    checking = false;
    rows = [];
    $('review').hidden = true;
    say('Checking your file...');
    try {
      const body = new FormData();
      body.set('file', file);
      const [reply] = await Promise.all([send('check', body), loadColumns]);
      if (turn !== latest) return;
      rows = reply.rows.map(row => ({ ...row, chosen: !row.skip }));
      const same = rows.filter(row => row.action === 'same').length;
      $('reviewNotes').textContent = [
        reply.ignored.length && `We don't use these columns, so we left them out: ${reply.ignored.join(', ')}.`,
        same && `${plural(same, 'product')} in the file ${same === 1 ? 'is' : 'are'} unchanged and not shown.`
      ].filter(Boolean).join(' ');
      if (same === rows.length) return say('Nothing in this file is different from what you already list.');
      say(`${plural(rows.length, 'product')} found in ${file.name}.`, 'success');
      $('review').hidden = false;
      draw();
      $('reviewTitle').focus();
    } catch (error) {
      if (turn === latest) say(error.message, 'error');
    } finally { event.target.value = ''; }
  });

  $('rows').addEventListener('click', event => {
    const button = event.target.closest('[data-edit]');
    if (button) open(Number(button.closest('.import-row').dataset.index), button.textContent === 'Edit');
  });

  $('rows').addEventListener('change', event => {
    const el = event.target.closest('.import-row');
    const row = rows[el.dataset.index];
    if (event.target.type === 'checkbox') { row.chosen = event.target.checked; refresh(); return; }
    row.values[event.target.name] = event.target.value;
    recheck();
  });

  $('publish').addEventListener('click', async () => {
    const chosen = ready();
    if (!chosen.length || publishing) return;
    publishing = true;
    refresh();
    $('rows').inert = true;
    $('csvFile').disabled = true;
    try {
      const reply = await send('publish', rowsBody(chosen));
      const done = [reply.added && `${plural(reply.added, 'product')} added`, reply.updated && `${plural(reply.updated, 'product')} updated`].filter(Boolean).join(' and ');
      rows = rows.filter(row => !chosen.includes(row) && row.action !== 'same');
      publishing = false;
      $('review').hidden = !rows.length;
      draw();
      say(`${done}. Customers can see ${chosen.length === 1 ? 'it' : 'them'} now.${rows.length ? ` ${plural(rows.length, 'row')} left below.` : ''} `, 'success');
      status.insertAdjacentHTML('beforeend', '<a href="/vendor/products-page">See your products</a>');
      status.scrollIntoView({ block: 'center' });
    } catch (error) {
      if (error.rows) error.rows.forEach((row, i) => { Object.assign(chosen[i], { errors: row.errors, warnings: row.warnings, changes: row.changes, action: row.action }); });
      publishing = false;
      refresh();
      chosen.filter(wrong).forEach(row => open(rows.indexOf(row), true));
      refresh();
      GR.toast(error.message, true);
    } finally {
      $('rows').inert = false;
      $('csvFile').disabled = false;
    }
  });

  for (const id of ['templateLink', 'productsLink']) {
    const link = new URL($(id).href);
    link.searchParams.set('time_zone', GR.timeZone());
    $(id).href = link;
  }

  const loadColumns = GR.request('/vendor/products/import/columns').then(reply => {
    columns = reply.columns;
    $('columnGuide').innerHTML = columns.map(c => `<dt>${esc(c.label)}${c.required ? ' (needed)' : ''}</dt><dd>${esc([c.hint, c.options && `${c.options.join(', ')}.`].filter(Boolean).join(' '))}</dd>`).join('');
  });
  loadColumns.catch(error => say(error.message, 'error'));
})();
