(() => {
  const { esc, money, toast } = GR;
  const main = document.getElementById('main');
  const dialog = document.getElementById('dialog');
  let me = null;

  let turn = 0;
  async function call(path, method = 'GET', body) {
    const started = turn;
    const result = await GR.request(`/admin/api${path}`, { method, body });
    // A slow answer for a page the person has already left must not draw over the new one.
    return method === 'GET' && started !== turn ? new Promise(() => {}) : result;
  }
  const can = permission => me.permissions.includes(permission);
  const when = date => (date ? new Date(date).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  const signed = value => (value < 0 ? `−${money(-value)}` : money(value));
  const words = value => esc(String(value || '').replace(/_/g, ' '));
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const query = values => { const q = new URLSearchParams(Object.entries(values).filter(([, v]) => v)).toString(); return q ? `?${q}` : ''; };
  const options = (list, selected) => list.map(o => { const [value, label] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(value)}" ${String(value) === String(selected ?? '') ? 'selected' : ''}>${esc(label)}</option>`; }).join('');
  const PILLS = { paid: 'good', live: 'good', active: 'good', pending: 'warn', processing: 'warn', held: 'warn', open: 'warn', invited: 'warn', failed: 'bad', suspended: 'bad', off: 'bad' };
  const pill = (text, label = text) => `<span class="pill ${PILLS[text] || ''}">${words(label)}</span>`;
  const head = (title, actions = '') => `<div class="head"><h1>${title}</h1><div class="actions">${actions}</div></div>`;
  const numbers = list => `<div class="panel numbers">${list.filter(Boolean).map(([label, value]) => `<div><b>${value}</b><span>${label}</span></div>`).join('')}</div>`;
  const table = (columns, rows, empty) => (rows.length
    ? `<div class="scroll"><table><thead><tr>${columns.map(c => `<th ${c.startsWith('#') ? 'class="num"' : ''}>${c.replace('#', '')}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.join('')}</tr>`).join('')}</tbody></table></div>`
    : `<div class="scroll"><p class="empty">${empty}</p></div>`);
  const td = (html, type = '') => `<td class="${type}">${html ?? ''}</td>`;

  /* One dialog for every form. Fields: { name, label, type, value, options, hint, required } */
  function ask({ title, text = '', list = [], fields = [], button = 'Save', danger = false, run }) {
    const field = f => {
      const attributes = `name="${f.name}" ${f.required === false ? '' : 'required'} ${f.attributes || ''}`;
      if (f.type === 'check') return `<label class="check"><input type="checkbox" name="${f.name}" ${f.value ? 'checked' : ''}>${esc(f.label)}</label>`;
      const control = f.options ? `<select ${attributes}>${options(f.options, f.value)}</select>`
        : f.type === 'area' ? `<textarea rows="4" ${attributes}>${esc(f.value)}</textarea>`
          : `<input type="${f.type || 'text'}" value="${esc(f.value)}" ${attributes}>`;
      return `<label>${esc(f.label)}${control}${f.hint ? `<span>${esc(f.hint)}</span>` : ''}</label>`;
    };
    dialog.innerHTML = `<form><h2 id="dialogTitle">${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}${list.length ? `<ul>${list.map(line => `<li>${esc(line)}</li>`).join('')}</ul>` : ''}${fields.map(field).join('')}
      <p class="problem" role="alert"></p><div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'main'}">${esc(button)}</button></div></form>`;
    dialog.setAttribute('aria-labelledby', 'dialogTitle');
    const form = dialog.querySelector('form');
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    form.onsubmit = async event => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      for (const f of fields) if (f.type === 'check') values[f.name] = form[f.name].checked;
      const submit = form.querySelector('.actions button:last-child');
      submit.disabled = true;
      try {
        await run(values);
        dialog.close();
      } catch (error) {
        form.querySelector('.problem').textContent = error.message;
        submit.disabled = false;
      }
    };
    dialog.showModal();
  }

  const on = (selector, handler) => main.querySelectorAll(selector).forEach(el => el.addEventListener('click', () => handler(el)));
  // Filters live in the address, so Back and Refresh keep them.
  function filters(path, html) {
    setTimeout(() => {
      const form = main.querySelector('.filters');
      const go = () => { window.location.hash = `${path}${query(Object.fromEntries(new FormData(form)))}`; };
      form.addEventListener('submit', event => { event.preventDefault(); go(); });
      form.addEventListener('change', event => { if (event.target.type !== 'search') go(); });
    });
    return `<form class="filters">${html}<button class="btn">Search</button></form>`;
  }
  const searchBox = value => `<label>Search<input type="search" name="search" value="${esc(value)}"></label>`;

  /* ---------- Pages ---------- */

  // "Up 25% on the 7 days before", or nothing to compare with.
  function trend(now, was, days) {
    const period = days === 1 ? 'this time yesterday' : `the ${days} days before`;
    if (!was) return now ? `none in ${period}` : '';
    const change = Math.round((now - was) / was * 100);
    return change === 0 ? `same as ${period}` : `${change > 0 ? '▲' : '▼'} ${Math.abs(change)}% on ${period}`;
  }

  async function overview(params) {
    const days = [1, 30].includes(Number(params.days)) ? Number(params.days) : 7;
    const [data, { insights: i }] = await Promise.all([call('/overview'), call(`/insights?days=${days}`)]);
    const reply = data.inbox.medianFirstReplyMinutes;
    const seesMoney = 'sales' in i;
    const stat = (label, value, note = '') => `<div class="panel stat"><span>${label}</span><b>${value}</b><small>${note}</small></div>`;
    const urgent = [
      data.inbox.needReply && `<a href="#inbox?status=open">${plural(data.inbox.needReply, 'conversation')} waiting for a reply</a>`,
      data.storesWaiting && `<a href="#contacts?type=vendor">${plural(data.storesWaiting, 'store')} waiting for approval</a>`,
      data.payoutsWaiting && `<a href="#payouts">${plural(data.payoutsWaiting, 'payout')} failed or on hold</a>`,
      i.failedRefunds && `<span>${plural(i.failedRefunds, 'refund')} failed. We retry them every minute.</span>`,
      ...i.lowRated.map(s => `<a href="#contacts/vendor/${s.id}">${esc(s.name)} is rated ${s.average.toFixed(1)} from ${plural(s.count, 'order')}</a>`)
    ].filter(Boolean);
    const total = Object.values(i.outcomes).reduce((a, b) => a + b, 0);
    const outcomes = [['Picked up or served', 'done'], ['Still to come', 'waiting'], ['Not collected', 'missed'], ['Dine-in not served', 'notServed'], ['Cancelled', 'cancelled']]
      .map(([name, key]) => ({ name, value: i.outcomes[key], text: `${i.outcomes[key]} (${Math.round(i.outcomes[key] / total * 100)}%)` })).filter(o => o.value);

    main.innerHTML = head('Dashboard', [[1, 'Today'], [7, 'Last 7 days'], [30, 'Last 30 days']].map(([n, label]) =>
      `<a class="btn ${n === days ? 'main' : ''}" ${n === days ? 'aria-current="true"' : ''} href="#overview?days=${n}">${label}</a>`).join(''))
      + `<div class="panel"><h2>Needs attention</h2>${urgent.length ? `<ul class="todo">${urgent.map(u => `<li>${u}</li>`).join('')}</ul>` : '<p>Nothing right now.</p>'}
        <p class="muted">Typical time to a first reply, last 30 days: ${reply === null ? 'no replies yet' : GR.duration(reply * 60000)}</p></div>
      <div class="stats">
        ${seesMoney ? stat('Sales, after refunds', money(i.sales), trend(i.sales, i.salesBefore, days)) + stat('GrabRush income', signed(i.income.total), 'before Stripe\'s fees') : ''}
        ${stat('Orders', i.orders, trend(i.orders, i.ordersBefore, days))}
        ${seesMoney ? stat('Average order', money(i.averageOrder)) : ''}
        ${stat('New customers', i.newCustomers, trend(i.newCustomers, i.newCustomersBefore, days))}
        ${stat('Customers who ordered', i.buyers, i.buyers ? `${i.returningBuyers} ordered more than once` : '')}
      </div>`
      + (seesMoney ? `<div class="panel"><h2>Hunger donations, ${i.donations.percent}% of commission</h2><div class="stats">${stat('Animal hunger', money(i.donations.animal))}${stat('Human hunger', money(i.donations.human))}${stat('Customer has not chosen', money(i.donations.notChosen))}</div></div>` : '')
      + (seesMoney && days > 1 ? `<div class="panel"><h2>Sales by day</h2>${GR.dayChart(i.byDay)}</div>` : '')
      + `<div class="two"><div><h2>Top stores</h2>${table(['Store', '#Orders', ...(seesMoney ? ['#Sales'] : []), '#Rating'], i.topStores.map(s => [
        td(`<a href="#contacts/vendor/${s.id}">${esc(s.name)}</a>`), td(s.orders, 'num'), ...(seesMoney ? [td(money(s.sales), 'num')] : []), td(s.rating ? `★ ${s.rating.toFixed(1)}` : '', 'num')]), 'No orders in this period yet')}
        <p class="muted" style="margin:8px 0 18px">${i.activeStores} of ${plural(data.vendors, 'store')} had orders. ${plural(data.customers, 'customer')} in total.</p></div>
        <div>${seesMoney ? `<div class="panel"><h2>GrabRush income</h2><dl class="money-list"><dt>Platform and delivery fees</dt><dd>${signed(i.income.fees)}</dd><dt>Commission</dt><dd>${signed(i.income.commission)}</dd>
          <dt>Credit customers used</dt><dd>${i.income.credit ? signed(-i.income.credit) : money(0)}</dd><dt><b>Total</b></dt><dd><b>${signed(i.income.total)}</b></dd></dl><p class="muted">Commission uses today's rates.</p></div>` : ''}
        <div class="panel"><h2>What happened to orders</h2>${total ? GR.barList(outcomes) : '<p class="muted">No orders in this period yet</p>'}</div></div></div>`;
  }

  const contactFields = (type, c = {}) => [
    { name: 'name', label: type === 'vendor' ? 'Business name' : 'Name', value: c.name },
    { name: 'email', label: 'Email', type: 'email', value: c.email },
    { name: 'phone', label: 'Phone', value: c.phone, required: type === 'vendor' },
    ...(type === 'vendor' ? [
      { name: 'location', label: 'Address', value: c.location },
      { name: 'businessType', label: 'Type of business', value: c.businessType, options: [['restaurant', 'Restaurant'], ['grocery', 'Grocery store']] },
      { name: 'commissionPercent', label: 'Commission (%)', type: 'number', value: c.commissionPercent ?? '', required: false, attributes: 'min="0" max="100" step="0.01"', hint: 'Leave empty to use the standard rate. The minimum per order still applies, unless you enter 0.' },
      { name: 'payoutAccount', label: 'Stripe account ID for payouts', value: c.payoutAccount, required: false, hint: 'Starts with acct_' }
    ] : [
      { name: 'street', label: 'Street', value: c.street, required: false },
      { name: 'city', label: 'City', value: c.city, required: false },
      { name: 'zip', label: 'ZIP code', value: c.zip, required: false }
    ])
  ];

  function newContact(type) {
    ask({
      title: `Add a ${type}`, text: 'They get an email to choose their own password.', fields: contactFields(type), button: 'Add',
      run: async values => {
        const { id, emailed } = await call(`/contacts/${type}`, 'POST', values);
        toast(emailed ? 'Added, and the email is on its way' : 'Added, but the email could not be sent', !emailed);
        window.location.hash = `contacts/${type}/${id}`;
      }
    });
  }

  async function contacts(params) {
    const { contacts: list, tags } = await call(`/contacts${query(params)}`);
    main.innerHTML = head('Customers and vendors', can('accounts.manage')
      ? `<button class="btn" data-new="customer">Add customer</button><button class="btn" data-new="vendor">Add vendor</button><a class="btn" href="/admin/api/contacts.csv${query(params)}">Download CSV</a>` : '')
      + filters('contacts', `${searchBox(params.search)}
        <label>Type<select name="type">${options([['', 'Everyone'], ['customer', 'Customers'], ['vendor', 'Vendors']], params.type)}</select></label>
        <label>Tag<select name="tag">${options([['', 'Any'], ...tags], params.tag)}</select></label>`)
      + table(['Name', 'Type', 'Phone', 'Tags', '#Orders', '#Total', ''], list.map(c => [
        td(`<a href="#contacts/${c.type}/${c.id}">${esc(c.name || c.email)}</a><br><span class="muted">${esc(c.email)}</span>`), td(c.type), td(esc(c.phone), 'nowrap'),
        td(c.tags.map(t => pill(t)).join(' ')), td(c.orders, 'num'), td(money(c.total), 'num'), td(c.suspended ? pill('suspended') : c.waiting ? pill('pending', 'needs approval') : '')
      ]), 'Nobody matches.');
    on('[data-new]', el => newContact(el.dataset.new));
  }

  async function contact(params, type, id) {
    const path = `/contacts/${type}/${id}`;
    const { contact: c, timeline } = await call(path);
    const deleted = c.email.endsWith('@deleted.invalid');
    const rows = [['Email', esc(c.email)], ['Phone', esc(c.phone)], ['Address', esc(type === 'vendor' ? c.location : [c.street, c.city, c.zip].filter(Boolean).join(', '))], ['Joined', when(c.createdAt)],
      type === 'customer' && ['Credit', money(c.credit)],
      c.promos && ['Promo codes', c.promos.map(p => `${esc(p.code)}: ${p.percent}% off, used ${p.uses} of ${p.maxUses}`).join('<br>') || 'None'],
      'commissionPercent' in c && ['Commission', c.commissionPercent === null ? `${GR.commissionText(c.defaultCommission, c.commissionMinimum)} (standard)` : GR.commissionText(c.commissionPercent, c.commissionMinimum)],
      'payoutAccount' in c && ['Payout account', esc(c.payoutAccount) || 'Not set']].filter(Boolean);
    main.innerHTML = `<p class="no-print"><a href="#contacts">All customers and vendors</a></p>`
      + head(`${esc(c.name || c.email)} ${c.suspended ? pill('suspended', deleted ? 'deleted' : 'suspended') : c.approved === false ? pill('pending', 'needs approval') : ''}`, `${can('accounts.manage') && !deleted ? `
        ${c.approved === false ? '<button class="btn main" data-approve>Approve store</button>' : ''}${c.promos ? '<button class="btn" data-give-promo>Give promo</button>' : ''}<button class="btn" data-edit>Edit</button><button class="btn" data-suspend>${c.suspended ? 'Restore' : 'Suspend'}</button><button class="btn danger" data-delete>Delete</button>` : ''}
        <button class="btn" data-print>Print or save as PDF</button>`)
      + `<div class="two"><section class="panel"><h2>History</h2>${timeline.length ? `<ol class="timeline">${timeline.map(t => `<li>
          <strong>${t.threadId ? `<a href="#inbox/${t.threadId}">${esc(t.title)}</a>` : esc(t.title)}</strong> <span class="muted">${when(t.at)}</span>${t.body ? `<p>${esc(t.body)}</p>` : ''}</li>`).join('')}</ol>` : '<p class="muted">Nothing yet. Orders, emails and messages show up here on their own.</p>'}</section>
        <div><section class="panel"><h2>Details</h2><dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v || '–'}</dd>`).join('')}</dl></section>
        ${deleted ? '' : `<section class="panel"><h2>Tags</h2><p>${c.tags.map(t => pill(t)).join(' ') || '<span class="muted">No tags</span>'}</p><div class="actions" style="margin-top:10px"><button class="btn" data-tags>Edit tags</button></div></section>
        <section class="panel no-print"><h2>Add to the history</h2><form class="stack" id="note">
          <label>Kind<select name="kind">${options([['note', 'Note'], ['call', 'Call'], ['meeting', 'Meeting']])}</select></label><label>What happened<textarea name="body" rows="3" required maxlength="5000"></textarea></label>
          <button class="btn main">Add</button></form></section>`}</div></div>`;
    on('[data-print]', () => window.print());
    on('[data-give-promo]', () => ask({
      title: `Give ${c.name} a promo code`, text: 'They see it at checkout. GrabRush pays the discount, so the store still gets the full price.', button: 'Give promo',
      fields: [{ name: 'code', label: 'Code', attributes: 'minlength="4" maxlength="30" pattern="[A-Za-z0-9-]+"' }, { name: 'percent', label: 'Discount (%)', type: 'number', attributes: 'min="1" max="100" step="0.01"' },
        { name: 'maxUses', label: 'Number of uses', type: 'number', value: 1, attributes: 'min="1" max="1000"' }],
      run: async v => { await call(`${path}/promos`, 'POST', v); toast('Promo given'); render(); }
    }));
    on('[data-edit]', () => ask({ title: `Edit ${c.name}`, fields: contactFields(type, c), run: async v => { await call(path, 'PUT', v); render(); } }));
    on('[data-approve]', () => ask({
      title: `Approve ${c.name}?`, text: 'Customers can see and buy its items, and it can be paid. Check that the business is real first.', button: 'Approve store',
      run: async () => { await call(`${path}/approve`, 'POST', {}); toast('Store approved'); render(); }
    }));
    on('[data-suspend]', () => ask(c.suspended
      ? { title: `Restore ${c.name}?`, text: 'They can sign in again.', button: 'Restore', run: async () => { await call(`${path}/suspended`, 'PUT', { suspended: false }); render(); } }
      : {
        title: `Suspend ${c.name}?`, text: type === 'vendor' ? 'They are signed out, their listings are hidden, and payouts are held.' : 'They are signed out and can\'t order.', button: 'Suspend', danger: true,
        fields: [{ name: 'reason', label: 'Reason', required: false }], run: async v => { await call(`${path}/suspended`, 'PUT', { ...v, suspended: true }); render(); }
      }));
    on('[data-delete]', () => ask({
      title: `Delete ${c.name}?`, text: 'Their personal details, notes and messages are erased. Orders and payments stay without a name. This can\'t be undone.', button: 'Delete', danger: true,
      run: async () => { await call(path, 'DELETE'); toast('Account deleted'); window.location.hash = 'contacts'; }
    }));
    on('[data-tags]', () => ask({
      title: 'Tags', fields: [{ name: 'tags', label: 'Tags, separated by commas', value: c.tags.join(', '), required: false }],
      run: async v => { await call(`${path}/tags`, 'PUT', { tags: v.tags.split(',').map(t => t.trim()).filter(Boolean) }); render(); }
    }));
    const note = document.getElementById('note');
    if (note) note.onsubmit = async event => {
      event.preventDefault();
      try { await call(`${path}/notes`, 'POST', Object.fromEntries(new FormData(note))); render(); } catch (error) { toast(error.message, true); }
    };
  }

  const STATUSES = [['open', 'Needs a reply'], ['waiting', 'Waiting for them'], ['closed', 'Closed']];
  const statusName = value => (STATUSES.find(s => s[0] === value) || [])[1];

  async function inbox(params) {
    const { threads, stats, tags } = await call(`/inbox${query(params)}`);
    const reply = stats.medianFirstReplyMinutes;
    main.innerHTML = head('Inbox')
      + numbers([['need a reply', stats.needReply], ['started, last 30 days', stats.started], ['of those, closed', stats.closed], ['typical first reply', reply === null ? '–' : GR.duration(reply * 60000)]])
      + (stats.started ? `<p class="muted" style="margin-bottom:16px">Last 30 days by tag: ${Object.entries(stats.byTag).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${esc(t)} ${n}`).join(', ')}</p>` : '')
      + filters('inbox', `${searchBox(params.search)}
        <label>Status<select name="status">${options([['', 'All'], ...STATUSES], params.status)}</select></label><label>Tag<select name="tag">${options([['', 'Any'], ...tags], params.tag)}</select></label>`)
      + table(['Subject', 'From', 'Tag', 'Status', 'Handled by', 'Updated'], threads.map(t => [
        td(`<a href="#inbox/${t.id}">${esc(t.subject)}</a>`), td(`${esc(t.name)}<br><span class="muted">${esc(t.contactType)}</span>`), td(t.tag ? pill(t.tag) : ''), td(pill(t.status, statusName(t.status))), td(esc(t.assignee)), td(when(t.updatedAt), 'time')
      ]), 'No conversations here.');
  }

  function orderPanel(o) {
    const refunded = (o.refundAmount || 0) + o.refundCredit;
    const state = o.status === 'completed' ? (o.pickedUpAt ? `Picked up, PIN entered ${when(o.pickedUpAt)}` : 'Picked up, no PIN') : o.missed ? 'Not collected, no PIN entered' : words(o.status);
    return `<h2>Order #${o.id}</h2><p>${o.quantity} × ${esc(o.name)}, ${money(o.price)}<br>${esc(o.vendorName)}</p>
      <p>${state}<br><span class="muted">Pickup ${when(o.pickupStart)}${o.pickupStart ? ' to ' : 'by '}${when(o.pickupEnd)}</span></p>
      ${refunded ? `<p>${money(refunded)} ${o.refundStatus === 'refunded' ? 'refunded' : 'refund on its way'}</p>` : ''}
      ${o.canRefund && can('refunds') ? '<button type="button" class="btn" data-refund>Refund</button>' : ''}`;
  }

  async function thread(params, id) {
    const [{ thread: t, order }, { tags, staff }] = await Promise.all([call(`/inbox/${id}`), call('/inbox')]);
    main.innerHTML = `<p><a href="#inbox">Inbox</a></p>` + head(esc(t.subject))
      + `<div class="two"><section class="panel">${t.messages.map(m => `<div class="bubble ${m.fromStaff ? 'ours' : ''}"><strong>${esc(m.author)}</strong> <span class="muted">${when(m.at)}</span><p>${esc(m.body)}</p></div>`).join('')}
        <form class="stack" id="reply"><label>Reply<textarea name="body" rows="5" required maxlength="5000"></textarea></label><button class="btn main">Send reply</button></form></section>
      <form class="panel stack" id="props"><h2>${t.contactId ? `<a href="#contacts/${t.contactType}/${t.contactId}">${esc(t.name)}</a>` : esc(t.name)}</h2><p class="muted">${esc(t.email)}, ${esc(t.contactType)}</p>
        <label>Status<select name="status">${options(STATUSES, t.status)}</select></label><label>Tag<select name="tag">${options([['', 'None'], ...tags], t.tag)}</select></label>
        <label>Handled by<select name="assignedTo">${options([['', 'Nobody'], ...staff.map(s => [s.id, s.name])], t.assignedTo)}</select></label>${order ? orderPanel(order) : ''}</form></div>`;
    on('[data-refund]', () => ask({
      title: `Refund order #${order.id}`, danger: true, button: 'Refund', text: `${order.name}, ${money(order.price)}. It goes back to the customer and comes off ${order.vendorName}'s payout. The platform fee isn't refunded. An order can be refunded once.`,
      fields: [{ name: 'percent', label: 'Percent of the price', type: 'number', value: 100, attributes: 'min="1" max="100" step="1"' }],
      run: async v => { const { refund } = await call(`/inbox/${id}/refund`, 'POST', { percent: Number(v.percent) }); render(); toast(`$${refund} refunded`); }
    }));
    document.getElementById('props').onchange = async event => {
      try { await call(`/inbox/${id}`, 'PUT', Object.fromEntries(new FormData(event.currentTarget))); toast('Saved'); } catch (error) { toast(error.message, true); }
    };
    document.getElementById('reply').onsubmit = async event => {
      event.preventDefault();
      const button = event.target.querySelector('button');
      button.disabled = true;
      try {
        const { emailed } = await call(`/inbox/${id}/reply`, 'POST', Object.fromEntries(new FormData(event.target)));
        await render();
        toast(emailed ? 'Reply sent' : 'Reply saved in the app, but the email could not be sent', !emailed);
      } catch (error) { toast(error.message, true); button.disabled = false; }
    };
  }

  const LEDGER = { charge: 'Sale', platform_fee: 'Platform fee', delivery_fee: 'Delivery fee', refund: 'Refund', credit: 'Credit' };

  async function ledger(params) {
    const data = await call(`/ledger${query(params)}`);
    const count = data.totals.reduce((n, t) => n + t.count, 0);
    main.innerHTML = head('Ledger', `<a class="btn" href="/admin/api/ledger.csv${query({ ...params, from: data.from, to: data.to })}">Download CSV</a>`)
      + filters('ledger', `<label>From<input type="date" name="from" value="${data.from}"></label><label>To<input type="date" name="to" value="${data.to}"></label>
        <label>Type<select name="kind">${options([['', 'All'], ...Object.entries(LEDGER)], params.kind)}</select></label>${searchBox(params.search)}`)
      + numbers([...data.totals.map(t => [`${LEDGER[t.kind].toLowerCase()} (${t.count})`, signed(t.amount)]), ['net received', signed(data.net)]])
      + (data.months.length > 1 ? `<p class="muted" style="margin-bottom:16px">Net by month: ${data.months.map(m => `${m.month} ${signed(m.amount)}`).join(', ')}</p>` : '')
      + table(['Time', 'Type', 'Order', 'Item', 'Customer', 'Vendor', '#Amount'], data.rows.map(r => [
        td(when(r.created_at), 'time'), td(LEDGER[r.kind]), td(r.order_id ? `#${r.order_id}` : ''), td(esc(r.description)), td(r.user_id ? `<a href="#contacts/customer/${r.user_id}">${esc(r.customer)}</a>` : ''),
        td(r.vendor_id ? `<a href="#contacts/vendor/${r.vendor_id}">${esc(r.vendor)}</a>` : ''), td(signed(r.amount), 'num')
      ]), 'Nothing in these dates.')
      + `<p class="muted" style="margin-top:10px">${count > data.rows.length ? `Showing the latest ${data.rows.length} of ${count}. The CSV has all of them. ` : ''}Entries can't be edited or deleted. Dates use ${esc(me.timeZone.replace('_', ' '))} time.</p>`;
  }

  async function payouts(params) {
    const { settlements, commissionPercent, commissionMinimum } = await call(`/settlements${query(params)}`);
    main.innerHTML = head('Vendor payouts', '<a class="btn" href="#rules">Change commission</a><button class="btn" data-run>Run now</button>')
      + `<p class="muted" style="margin-bottom:16px">Each day's finished orders are paid out after 2 AM. Standard commission: ${GR.commissionText(commissionPercent, commissionMinimum)}. A vendor's own rate, set on their record, comes first.</p>`
      + filters('payouts', `<label>Status<select name="status">${options([['', 'All'], ...['pending', 'processing', 'paid', 'failed', 'held'].map(s => [s, s[0].toUpperCase() + s.slice(1)])], params.status)}</select></label>`)
      + table(['Day', 'Vendor', '#Sales', '#Refunds', '#Commission', '#Payout', 'Status'], settlements.map(s => [
        td(`<a href="#payouts/${s.id}">${GR.shortDate(s.periodDate)}</a>`), td(esc(s.vendorName)), td(money(s.sales), 'num'), td(money(s.refunds), 'num'), td(money(s.commission), 'num'), td(money(s.payout), 'num'),
        td(pill(s.status) + (s.error ? `<br><span class="muted">${esc(s.error)}</span>` : ''))
      ]), 'No payouts yet.');
    on('[data-run]', () => ask({
      title: 'Run payouts now?', text: 'This settles finished orders up to yesterday and sends the payouts that are due.', button: 'Run payouts',
      run: async () => { const { created } = await call('/settlements/run', 'POST', {}); toast(`${plural(created, 'new payout')} created`); render(); }
    }));
  }

  async function payout(params, id) {
    const { settlement: s } = await call(`/settlements/${id}`);
    const open = ['pending', 'failed', 'held'].includes(s.status);
    main.innerHTML = `<p class="no-print"><a href="#payouts">All payouts</a></p>`
      + head(`Invoice ${s.id} ${pill(s.status)}`, `${open ? `<button class="btn main" data-do="retry">Pay now</button>${s.status === 'held' ? '' : '<button class="btn" data-do="hold">Hold</button>'}<button class="btn" data-do="mark_paid">Mark as paid</button>` : ''}<button class="btn" data-print>Print or save as PDF</button>`)
      + (s.error ? `<p class="problem">${esc(s.error)}</p>` : '')
      + `<section class="panel"><h2>${esc(s.vendorName)}</h2><p class="muted">${esc(s.address)}</p><p>Orders finished by ${GR.shortDate(s.periodDate)}${s.paidAt ? `. Paid ${when(s.paidAt)}${s.payoutRef ? `, reference ${esc(s.payoutRef)}` : ''}` : ''}</p></section>`
      + table(['Order', 'Item', '#Amount'], [...s.lines.map(l => [td(`#${l.orderId}`), td(`${esc(l.description)}${l.kind === 'refund' ? ' (refund)' : ''}`), td(signed(l.amount), 'num')]),
        [td(''), td(`Commission (${GR.commissionText(s.commissionPercent, s.commissionMinimum)})`), td(signed(-s.commission), 'num')], [td(''), td('<strong>Payout</strong>'), td(`<strong>${money(s.payout)}</strong>`, 'num')]])
      + `<section class="panel no-print" style="margin-top:18px"><h2>What happened</h2><ol class="timeline">${s.events.map(e => `<li><strong>${words(e.event)}</strong> <span class="muted">${when(e.at)}${e.staff ? ` by ${esc(e.staff)}` : ''}</span><p>${esc(e.message)}</p></li>`).join('')}</ol></section>`;
    const forms = {
      retry: { title: `Pay ${money(s.payout)} to ${s.vendorName}?`, button: 'Pay now' },
      hold: { title: 'Hold this payout?', button: 'Hold', fields: [{ name: 'note', label: 'Reason' }] },
      mark_paid: { title: 'Mark as paid?', text: 'Use this only if you already paid the vendor another way.', button: 'Mark as paid', fields: [{ name: 'note', label: 'Payment reference' }] }
    };
    on('[data-do]', el => ask({ ...forms[el.dataset.do], run: async v => { await call(`/settlements/${id}/${el.dataset.do}`, 'POST', v); render(); } }));
    on('[data-print]', () => window.print());
  }

  async function rewards() {
    const { rules, totals, top, promos } = await call('/rewards');
    main.innerHTML = head('Referrals and codes', '<a class="btn" href="#rules">Referral rules</a><button class="btn main" data-promo>New code</button>')
      + `<div class="panel"><h2>Referrals are ${rules.enabled ? 'on' : 'off'}</h2><p>A customer gets ${rules.percent}% off their next ${rules.orders} orders when a friend they invited picks up a first order, up to ${rules.maxRewards} times. Friends get nothing. Returned credit lasts ${rules.creditDays} days.</p></div>`
      + numbers([['friends joined', totals.joined], ['rewarded', totals.rewarded], ['over the limit', totals.capped], ['referral discounts given', money(totals.discounts)], ['credit customers hold now', money(totals.outstanding)]])
      + `<h2>Limited-time codes</h2>` + table(['Code', '#Credit', '#Claimed', 'Starts', 'Ends', 'Status', ''], promos.map(p => [
        td(`<strong>${esc(p.code)}</strong>`), td(money(p.amount), 'num'), td(`${p.claims} of ${p.maxClaims}`, 'num'), td(when(p.startsAt), 'time'), td(when(p.expiresAt), 'time'), td(pill(p.state)),
        td(['live', 'scheduled'].includes(p.state) ? `<button class="btn" data-end="${p.id}" data-code="${esc(p.code)}">End</button>` : '')
      ]), 'No codes yet.')
      + `<h2 style="margin-top:22px">Top referrers</h2>` + table(['Customer', '#Friends joined', '#Rewarded'], top.map(t => [td(`<a href="#contacts/customer/${t.id}">${esc(t.name)}</a>`), td(t.joined, 'num'), td(t.rewarded, 'num')]), 'Nobody has invited a friend yet.');
    on('[data-promo]', () => ask({
      title: 'New limited-time code', text: 'It stops working when it ends or is fully claimed. Unused credit from it ends then too.', button: 'Create',
      fields: [{ name: 'code', label: 'Code', attributes: 'pattern="[A-Za-z0-9\\-]{4,30}" title="4 to 30 letters, numbers and dashes"' }, { name: 'amount', label: 'Credit ($)', type: 'number', attributes: 'min="0.5" max="100" step="0.01"' },
        { name: 'maxClaims', label: 'How many people can claim it', type: 'number', attributes: 'min="1" max="100000"' }, { name: 'startsAt', label: 'Starts (empty for now)', type: 'datetime-local', required: false }, { name: 'expiresAt', label: 'Ends', type: 'datetime-local' }],
      run: async v => { await call('/rewards/promos', 'POST', { ...v, startsAt: v.startsAt ? new Date(v.startsAt).toISOString() : null, expiresAt: new Date(v.expiresAt).toISOString() }); render(); }
    }));
    on('[data-end]', el => ask({ title: `End ${el.dataset.code} now?`, text: 'Nobody else can claim it. People who already did keep their credit.', button: 'End code', danger: true, run: async () => { await call(`/rewards/promos/${el.dataset.end}`, 'DELETE'); render(); } }));
  }

  // "$1.00", "5%", "36 hours", "on"
  const ruleText = (r, value) => (r.type === 'check' ? (value ? 'on' : 'off') : r.unit === '$' ? money(value) : r.unit === '%' ? `${value}%` : `${value} ${r.unit}`);

  async function rules() {
    const { groups } = await call('/rules');
    const all = groups.flatMap(g => g.rules);
    const row = r => `<div class="rule"><label for="${r.key}">${esc(r.label)}${r.hint ? `<small>${esc(r.hint)}</small>` : ''}</label>
      <span class="rule-value">${r.type === 'check' ? `<input type="checkbox" id="${r.key}" name="${r.key}" ${r.value ? 'checked' : ''}>`
        : `${r.unit === '$' ? '<i>$</i>' : ''}<input type="number" id="${r.key}" name="${r.key}" value="${r.value}" min="${r.min}" max="${r.max}" step="${r.whole ? 1 : 0.01}" required>${r.unit === '$' ? '' : `<i>${esc(r.unit)}</i>`}`}
        ${r.value === r.start ? '' : `<small>Started as ${esc(ruleText(r, r.start))}</small>`}</span></div>`;
    main.innerHTML = head('Business rules') + '<p class="muted" style="margin-bottom:16px">Changes apply as soon as you save, and the activity log keeps who made them.</p>'
      + `<form id="rules">${groups.map(g => `<section class="panel"><h2>${esc(g.title)}</h2>${g.note ? `<p class="muted">${esc(g.note)}</p>` : ''}${g.rules.map(row).join('')}</section>`).join('')}
        <div class="save-bar" hidden><span role="status"></span><button type="button" class="btn" data-undo>Undo</button><button class="btn main">Review changes</button></div></form>`;
    const form = document.getElementById('rules');
    const now = r => (r.type === 'check' ? form.elements[r.key].checked : form.elements[r.key].value);
    const changed = () => all.filter(r => (r.type === 'check' ? now(r) !== r.value : now(r) === '' || Number(now(r)) !== r.value));
    const update = () => {
      const count = changed().length;
      form.querySelector('.save-bar').hidden = !count;
      form.querySelector('.save-bar span').textContent = count ? `${plural(count, 'change')} not saved` : '';
    };
    form.addEventListener('input', update);
    on('[data-undo]', () => { form.reset(); update(); });
    form.onsubmit = event => {
      event.preventDefault();
      const list = changed();
      if (!list.length) return;
      ask({
        title: 'Save these changes?', list: list.map(r => `${r.label}: ${ruleText(r, r.value)} to ${ruleText(r, now(r))}`), button: 'Save',
        run: async () => { await call('/rules', 'PUT', { changes: Object.fromEntries(list.map(r => [r.key, now(r)])) }); toast('Rules saved'); render(); }
      });
    };
  }

  const ROLES = [['support', 'Support: inbox and customer records'], ['admin', 'Admin: everything']];

  async function staff() {
    const { staff: list } = await call('/staff');
    main.innerHTML = head('Team', '<button class="btn main" data-invite>Invite someone</button>')
      + table(['Name', 'Email', 'Role', 'Status', ''], list.map(s => [td(esc(s.name)), td(esc(s.email)), td(s.role), td(!s.isActive ? pill('off') : s.invited ? pill('invited') : pill('active')), td(`<button class="btn" data-id="${s.id}">Change</button>`)]), '');
    on('[data-invite]', () => ask({
      title: 'Invite someone', button: 'Send invite', fields: [{ name: 'name', label: 'Name' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'role', label: 'Role', options: ROLES }],
      run: async v => { const { emailed } = await call('/staff', 'POST', v); await render(); toast(emailed ? 'Invite sent' : 'Added, but the email could not be sent', !emailed); }
    }));
    on('[data-id]', el => {
      const person = list.find(s => s.id === Number(el.dataset.id));
      ask({ title: person.name, fields: [{ name: 'role', label: 'Role', options: ROLES, value: person.role }, { name: 'isActive', label: 'Can sign in', type: 'check', value: person.isActive }], run: async v => { await call(`/staff/${person.id}`, 'PUT', v); render(); } });
    });
  }

  function details(value) {
    if (!value) return '';
    let data = value;
    try { data = typeof value === 'string' ? JSON.parse(value) : value; } catch { return esc(value); }
    if (typeof data !== 'object' || !data) return esc(data);
    return Object.entries(data).filter(([, v]) => v !== null && v !== '').map(([k, v]) => `${words(k)}: ${esc(typeof v === 'object' ? Object.values(v).join(', ') : v)}`).join('<br>');
  }

  async function activity(params) {
    const { entries } = await call(`/audit${query(params)}`);
    main.innerHTML = head('Activity log') + filters('activity', searchBox(params.search))
      + table(['Time', 'Who', 'What', 'On', 'Details'], entries.map(e => [td(when(e.at), 'time'), td(esc(e.staff || 'System')), td(words(e.action.replace('.', ' '))),
        td(e.targetType ? (['customer', 'vendor'].includes(e.targetType) ? `<a href="#contacts/${e.targetType}/${Number(e.targetId)}">${e.targetType} ${Number(e.targetId)}</a>` : `${words(e.targetType)} ${esc(e.targetId)}`) : ''), td(details(e.details))]), 'Nothing matches.')
      + '<p class="muted" style="margin-top:10px">Shows the latest 300. Entries can\'t be edited or deleted.</p>';
  }

  const PAGES = {
    overview: ['Dashboard', 'dashboard', overview], contacts: ['Customers and vendors', 'accounts.view', contacts, contact], inbox: ['Inbox', 'inbox', inbox, thread], ledger: ['Ledger', 'ledger', ledger],
    payouts: ['Payouts', 'settlements', payouts, payout], rewards: ['Referrals and codes', 'rewards', rewards], rules: ['Business rules', 'rules', rules], team: ['Team', 'staff', staff], activity: ['Activity log', 'audit', activity]
  };

  async function render() {
    turn += 1;
    const mine = turn;
    const [path, search] = window.location.hash.slice(1).split('?');
    const [name, ...rest] = (path || 'overview').split('/');
    const page = PAGES[name] || PAGES.overview;
    document.querySelectorAll('.side a').forEach(a => (a.hash === `#${name}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    document.title = `${page[0]} - GrabRush back office`;
    try {
      if (!can(page[1])) throw new Error('Your role can\'t open this page.');
      await (rest.length && page[3] ? page[3] : page[2])(Object.fromEntries(new URLSearchParams(search)), ...rest.map(encodeURIComponent));
    } catch (error) {
      if (mine !== turn) return;
      if (/sign in again/.test(error.message)) { window.location.href = '/admin/login'; return; }
      main.innerHTML = head(page[0]) + `<p class="problem">${esc(error.message)}</p>`;
    }
  }

  (async () => {
    try { me = await call('/me'); } catch { window.location.href = '/admin/login'; return; }
    document.getElementById('side').innerHTML = `<strong>GrabRush</strong>${Object.entries(PAGES).filter(([, p]) => can(p[1])).map(([key, p]) => `<a href="#${key}">${p[0]}</a>`).join('')}
      <div class="who"><span>${esc(me.staff.name)}, ${me.staff.role}</span><br><button id="logout">Sign out</button></div>`;
    document.getElementById('logout').onclick = async () => { await GR.request('/admin/logout', { method: 'POST' }); window.location.href = '/admin/login'; };
    window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });
    render();
  })();
})();
