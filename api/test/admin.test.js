process.env.INBOUND_EMAIL_SECRET = 'inbound-test';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const h = require('./helpers');
const orders = require('../src/orders');
const payments = require('../src/payments');
const settlements = require('../src/settlements');
const referrals = require('../src/referrals');
const staffing = require('../src/staff');
const credits = require('../src/credits');
const { saveSetting } = require('../src/settings');
const { csvCell } = require('../src/adminRoutes');
const { today, addDays } = require('../src/dates');

const PASSWORD = 'Staff-pass-123';
let customer, vendor, asCustomer, asVendor, asAdmin, asSupport, admin, support;

async function makeStaff(role) {
  const [result] = await h.pool.execute('INSERT INTO staff (name, email, password, role, created_at) VALUES (?, ?, ?, ?, ?)',
    [`${role} person`, `${role}@staff.test`, bcrypt.hashSync(PASSWORD, 4), role, new Date()]);
  return { id: result.insertId, name: `${role} person`, role };
}

async function staffLogin(role) {
  const response = await fetch(`${h.baseUrl()}/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${role}@staff.test`, password: PASSWORD }) });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  return async (method, path, body) => {
    const result = await fetch(`${h.baseUrl()}/admin/api${path}`, { method, headers: { cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const text = await result.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* CSV */ }
    return { status: result.status, data, text };
  };
}

before(async () => { await h.startApp(); });
after(() => h.stopApp());
beforeEach(async () => {
  payments.setProvider(payments.createTestProvider());
  await h.resetData();
  customer = await h.createCustomer();
  vendor = await h.createVendor();
  asCustomer ||= null;
  admin = await makeStaff('admin');
  support = await makeStaff('support');
  asAdmin = await staffLogin('admin');
  asSupport = await staffLogin('support');
});
const signIn = async () => { asCustomer = await h.login(customer.email); asVendor = await h.login(vendor.email); };

async function buy(userId, { price = 10, quantity = 1, startsIn = 5, endsIn = 7 } = {}) {
  const id = await h.createBox(vendor.id, { price, startsIn, endsIn });
  await h.pool.query('UPDATE users SET cart = ? WHERE id = ?', [JSON.stringify([{ type: 'mystery_box', id, quantity }]), userId]);
  const { checkoutId } = await orders.placeOrder(userId, { acceptedLatePolicy: true });
  return h.one('SELECT * FROM orders WHERE checkout_id = ?', [checkoutId]);
}
const pickedUp = id => h.pool.query("UPDATE orders SET status = 'completed', pickup_end_time = UTC_TIMESTAMP() - INTERVAL 2 DAY WHERE id = ?", [id]);
const yesterday = () => addDays(today(), -1);
const ledgerSum = async () => Number((await h.one('SELECT COALESCE(SUM(amount), 0) AS s FROM transactions')).s);

test('roles are enforced on every endpoint, and a changed role applies at once', async () => {
  for (const path of ['/staff', '/audit', '/ledger', '/ledger.csv', '/settlements', '/rewards', '/rules', '/contacts.csv']) {
    assert.equal((await asSupport('GET', path)).status, 403, path);
    assert.equal((await asAdmin('GET', path)).status, 200, path);
  }
  assert.equal((await asSupport('GET', '/contacts')).status, 200);
  assert.equal((await asSupport('DELETE', `/contacts/customer/${customer.id}`)).status, 403);
  await signIn();
  assert.equal((await asCustomer('GET', '/admin/api/contacts')).status, 401);
  assert.equal((await asCustomer('GET', '/users')).status, 403);
  assert.equal((await asAdmin('PUT', `/staff/${support.id}`, { role: 'support', isActive: false })).status, 200);
  assert.equal((await asSupport('GET', '/contacts')).status, 401);
  assert.equal((await asAdmin('PUT', `/staff/${admin.id}`, { role: 'support', isActive: true })).status, 409, 'the last admin stays');
});

test('a staff invitation works once', async () => {
  const { token } = await staffing.createStaff({ name: 'New', email: 'new@staff.test', role: 'support' });
  await assert.rejects(staffing.acceptInvite(token, 'short'), /10 characters/);
  await staffing.acceptInvite(token, 'Long-enough-1');
  await assert.rejects(staffing.acceptInvite(token, 'Long-enough-2'), /expired/);
  assert.ok(await staffing.signIn('NEW@staff.test', 'Long-enough-1'));
  assert.equal(await staffing.signIn('new@staff.test', 'wrong'), null);
});

test('accounts can be created, edited, suspended and deleted, and it is logged', async () => {
  await signIn();
  const made = await asAdmin('POST', '/contacts/customer', { name: 'Pat', email: 'pat@test.local' });
  assert.equal(made.status, 200, made.text);
  assert.equal((await asAdmin('POST', '/contacts/customer', { name: 'Pat', email: 'pat@test.local' })).status, 409);
  assert.equal((await asAdmin('PUT', `/contacts/customer/${made.data.id}`, { name: 'Pat Lee', email: 'pat@test.local' })).status, 200);

  await h.createBox(vendor.id);
  assert.equal((await asAdmin('PUT', `/contacts/vendor/${vendor.id}/suspended`, { suspended: true })).status, 200);
  assert.equal((await asCustomer('GET', '/api/listings')).data.boxes.length, 0);
  assert.equal((await asVendor('GET', '/vendor/products')).status, 302);
  await asAdmin('PUT', `/contacts/vendor/${vendor.id}/suspended`, { suspended: false });

  const order = await buy(customer.id);
  assert.equal((await asAdmin('DELETE', `/contacts/customer/${customer.id}`)).status, 409, 'open order');
  await pickedUp(order.id);
  assert.equal((await asAdmin('DELETE', `/contacts/customer/${customer.id}`)).status, 200);
  assert.equal((await h.one('SELECT name FROM users WHERE id = ?', [customer.id])).name, 'Deleted customer');
  assert.ok(await h.one('SELECT id FROM orders WHERE id = ?', [order.id]));
  const actions = (await asAdmin('GET', '/audit')).data.entries.map(e => e.action);
  for (const action of ['account.create', 'account.update', 'account.suspend', 'account.restore', 'account.delete']) assert.ok(actions.includes(action), action);
});

test('ledger and audit rows cannot be changed or deleted', async () => {
  await buy(customer.id);
  await assert.rejects(h.pool.query('UPDATE transactions SET amount = 0'), /permanent/);
  await assert.rejects(h.pool.query('DELETE FROM transactions'), /permanent/);
  await assert.rejects(h.pool.query('DELETE FROM audit_log'), /permanent/);
});

test('the ledger filters, totals and exports safely', async () => {
  const order = await buy(customer.id, { price: 10 });
  await orders.cancelOrder(customer.id, order.id);
  await buy(customer.id, { price: 8 });
  const { data } = await asAdmin('GET', '/ledger');
  const total = kind => data.totals.find(t => t.kind === kind).amount;
  assert.equal(total('charge'), 18);
  assert.equal(total('refund'), -10);
  assert.equal(total('platform_fee'), 1);
  assert.equal(data.net, 9);
  assert.equal((await asAdmin('GET', `/ledger?search=%23${order.id}&kind=refund`)).data.rows.length, 1);
  assert.equal((await asAdmin('GET', `/ledger?from=2020-01-01&to=2020-01-31`)).data.rows.length, 0);
  assert.equal((await asAdmin('GET', '/ledger?from=2026-02-30')).status, 400);
  assert.equal((await asAdmin('GET', '/ledger.csv')).text.split('\r\n').length, 1 + data.rows.length);
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell(-5), '-5');
});

test('daily settlement pays each vendor once, after refunds and commission', async () => {
  await h.pool.query('UPDATE vendors SET commission_percent = 15');
  const kept = await buy(customer.id, { price: 20 });
  const cancelled = await buy(customer.id, { price: 10 });
  await orders.cancelOrder(customer.id, cancelled.id);
  await buy(customer.id, { price: 50 }); // Not picked up yet, so not due.
  await pickedUp(kept.id);
  await h.pool.query('UPDATE orders SET pickup_end_time = UTC_TIMESTAMP() - INTERVAL 2 DAY WHERE id = ?', [cancelled.id]);
  const results = await Promise.all([settlements.createSettlements(yesterday()), settlements.createSettlements(yesterday())]);
  assert.equal(results.flat().length, 1);
  await settlements.runSettlements();
  const [row] = (await asAdmin('GET', '/settlements')).data.settlements;
  assert.deepEqual([row.sales, row.refunds, row.commission, row.payout, row.status], [30, 10, 3, 17, 'paid']);
  assert.equal((await settlements.createSettlements(yesterday())).length, 0);
  await signIn();
  const invoice = (await asVendor('GET', `/vendor/settlements/${row.id}`)).data.invoice;
  assert.equal(invoice.lines.length, 3);
  assert.equal(invoice.events, undefined);
  const other = await h.createVendor('Other');
  assert.equal((await (await h.login(other.email))('GET', `/vendor/settlements/${row.id}`)).status, 404);
});

test('admins set the standard commission, and a vendor\'s own rate comes first', async () => {
  const setPercent = (percent, as = asAdmin) => as('PUT', '/rules', { changes: { 'commission.percent': percent } });
  assert.equal((await setPercent(5, asSupport)).status, 403);
  for (const percent of ['', -1, 101]) assert.equal((await setPercent(percent)).status, 400);
  assert.equal((await setPercent('12.5')).status, 200);
  await pickedUp((await buy(customer.id, { price: 20 })).id);
  const [first] = await settlements.createSettlements(yesterday());
  assert.equal((await settlements.getSettlement(first)).commission, 2.5);

  await setPercent(20);
  assert.equal((await settlements.getSettlement(first)).commission, 2.5, 'earlier payouts keep their rate');
  await h.pool.query("UPDATE settlements SET period_date = period_date - INTERVAL 1 DAY");
  await h.pool.query('UPDATE vendors SET commission_percent = 0');
  await pickedUp((await buy(customer.id, { price: 20 })).id);
  const [second] = await settlements.createSettlements(yesterday());
  assert.equal((await settlements.getSettlement(second)).payout, 20);
  assert.ok((await asAdmin('GET', '/audit')).data.entries.some(e => e.action === 'rules.change'));
});

test('a failed payout is retried, then waits for a person', async () => {
  let calls = 0;
  const provider = payments.createTestProvider();
  provider.payout = async () => { calls += 1; throw new Error('bank is down'); };
  payments.setProvider(provider);
  await pickedUp((await buy(customer.id)).id);
  const [id] = await settlements.createSettlements(yesterday());
  for (let i = 0; i < 8; i += 1) {
    await h.pool.query('UPDATE settlements SET next_attempt_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE');
    await settlements.runSettlements();
  }
  assert.equal(calls, 5);
  assert.equal((await settlements.getSettlement(id)).status, 'failed');
  assert.equal((await asAdmin('POST', `/settlements/${id}/mark_paid`, {})).status, 400);
  provider.payout = async () => ({ ref: 'tr_1' });
  const { data } = await asAdmin('POST', `/settlements/${id}/retry`, {});
  assert.equal(data.settlement.status, 'paid');
  assert.equal(data.settlement.payoutRef, 'tr_1');
  assert.ok(data.settlement.events.some(e => e.event === 'retry' && e.staff === 'admin person'));
  assert.equal((await asAdmin('POST', `/settlements/${id}/mark_paid`, { note: 'again' })).status, 409);
});

test('Stripe payouts need a connected account and never send twice', async () => {
  const transfers = [];
  const stripe = { transfers: {
    list: async ({ transfer_group: group }) => ({ data: transfers.filter(t => t.transfer_group === group) }),
    create: async params => { const t = { id: `tr_${transfers.length + 1}`, ...params }; transfers.push(t); return t; }
  } };
  await pickedUp((await buy(customer.id)).id);
  payments.setProvider(payments.createStripeProvider(stripe));
  const [id] = await settlements.createSettlements(yesterday());
  await settlements.payOne(id);
  assert.equal((await settlements.getSettlement(id)).status, 'held');
  await h.pool.query("UPDATE vendors SET payout_account = 'acct_1'");
  await asAdmin('POST', `/settlements/${id}/retry`, {});
  assert.deepEqual([transfers.length, transfers[0].amount, transfers[0].destination], [1, 900, 'acct_1']);
  await payments.getProvider().payout({ account: 'acct_1', amountCents: 1000, settlementId: id });
  assert.equal(transfers.length, 1);
});

test('credit lowers what the customer pays, not what the vendor earns, and comes back on refunds', async () => {
  const inMonth = new Date(Date.now() + 30 * 24 * h.HOUR);
  await credits.grant(h.pool, customer.id, 400, 'Test', inMonth);
  const order = await buy(customer.id, { price: 10 });
  const checkout = await h.one('SELECT * FROM checkouts');
  assert.deepEqual([Number(checkout.credit), Number(checkout.total)], [4, 7]);
  assert.equal(await credits.balance(h.pool, customer.id), 0);
  assert.equal(await ledgerSum(), 7);
  const cancelled = await orders.cancelOrder(customer.id, order.id);
  assert.deepEqual([cancelled.refundAmount, cancelled.refundCredit], [7, 4]);
  assert.equal(await credits.balance(h.pool, customer.id), 400);
  assert.equal(await ledgerSum(), 0);
  assert.equal(Number((await h.one('SELECT SUM(amount) AS s FROM transactions WHERE vendor_id IS NOT NULL')).s), 0);

  await credits.grant(h.pool, customer.id, 10000, 'Lots', inMonth);
  await buy(customer.id, { price: 10 });
  assert.equal(Number((await h.one('SELECT total FROM checkouts ORDER BY id DESC LIMIT 1')).total), 1, 'fees are still paid by card');
  assert.deepEqual(credits.shares([333, 333, 334], 100), [34, 33, 33]);
  assert.equal(credits.shares([1, 1, 1000], 1001).reduce((a, b) => a + b), 1001);
});

test('credit held by an unpaid Stripe checkout comes back', async () => {
  const sessions = {};
  const coupons = [];
  payments.setProvider(payments.createStripeProvider({
    coupons: { create: async params => { coupons.push(params); return { id: 'co_1' }; } },
    checkout: { sessions: { create: async params => { sessions.last = params; return { id: 'cs_1', url: 'https://stripe.test' }; } } }
  }));
  await credits.grant(h.pool, customer.id, 300, 'Test', new Date(Date.now() + 24 * h.HOUR));
  await buy(customer.id, { price: 10 });
  assert.equal(coupons[0].amount_off, 300);
  assert.deepEqual(sessions.last.discounts, [{ coupon: 'co_1' }]);
  assert.equal(await credits.balance(h.pool, customer.id), 0);
  const { id } = await h.one('SELECT id FROM checkouts');
  await orders.releaseCheckout(id);
  await orders.releaseCheckout(id);
  assert.equal(await credits.balance(h.pool, customer.id), 300);
});

test('a friend\'s first order earns the inviter 10% off 3 orders, once, up to the cap', async () => {
  await signIn();
  const { enabled, rules } = (await asCustomer('GET', '/api/rewards')).data;
  assert.deepEqual([enabled, rules.percent, rules.orders, rules.maxRewards], [true, 10, 3, 10]);
  assert.equal((await asAdmin('PUT', '/rules', { changes: { 'referrals.enabled': false } })).status, 200);
  assert.equal((await asCustomer('GET', '/api/rewards')).data.link, null);
  await saveSetting('referrals', { enabled: true, percent: 10, orders: 3, maxRewards: 1, creditDays: 30 });
  const { link } = (await asCustomer('GET', '/api/rewards')).data;
  const code = link.split('/').pop();
  const friends = [await h.createCustomer(), await h.createCustomer()];
  for (const [index, friend] of friends.entries()) {
    await h.pool.query('UPDATE users SET referred_by_code = ? WHERE id = ?', [code, friend.id]);
    await referrals.recordSignup(friend.id);
    await referrals.recordSignup(friend.id);
    assert.equal(await credits.balance(h.pool, friend.id), 0, 'the friend gets nothing');
  }
  const earned = () => h.pool.query('SELECT code, percent, max_uses, created_by FROM customer_promos WHERE user_id = ?', [customer.id]).then(([rows]) => rows);
  await referrals.rewardReferrals();
  assert.deepEqual(await earned(), [], 'nothing until a pickup');
  for (const friend of friends) await pickedUp((await buy(friend.id)).id);
  await Promise.all([referrals.rewardReferrals(), referrals.rewardReferrals()]);
  const promos = await earned();
  assert.equal(promos.length, 1);
  assert.deepEqual([Number(promos[0].percent), promos[0].max_uses, promos[0].created_by], [10, 3, 'Referral']);
  assert.equal(await credits.balance(h.pool, customer.id), 0, 'no more cash reward');
  assert.equal((await asCustomer('GET', '/api/rewards')).data.discountedOrdersLeft, 3);
  const { totals } = (await asAdmin('GET', '/rewards')).data;
  assert.deepEqual([totals.joined, totals.rewarded, totals.capped], [2, 1, 1]);
});

test('limited offers stop at their deadline and claim limit', async () => {
  await signIn();
  const create = change => asAdmin('POST', '/rewards/promos', { code: 'launch5', amount: 5, maxClaims: 1, expiresAt: new Date(Date.now() + h.HOUR).toISOString(), ...change });
  assert.equal((await create({ expiresAt: new Date(Date.now() - h.HOUR).toISOString() })).status, 400);
  assert.equal((await create()).status, 200);
  assert.equal((await create()).status, 409);
  const claim = (who, code = 'Launch5') => who('POST', '/api/rewards/claim', { code });
  assert.equal((await claim(asCustomer)).status, 200);
  assert.equal(await credits.balance(h.pool, customer.id), 500);
  assert.equal(await credits.balance(h.pool, customer.id, new Date(Date.now() + 2 * h.HOUR)), 0, 'the credit ends with the offer');
  assert.equal((await claim(await h.login((await h.createCustomer()).email))).status, 410);
  await create({ code: 'SECOND', maxClaims: 9 });
  await h.pool.query("UPDATE promo_offers SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE code = 'SECOND'");
  assert.equal((await claim(asCustomer, 'SECOND')).status, 410);
});

test('messages, email replies and staff answers share one conversation', async () => {
  await signIn();
  const { threadId } = (await asCustomer('POST', '/api/support', { subject: 'Where is my refund?', body: 'Order 5', tag: 'Refund' })).data;
  assert.equal((await asVendor('GET', `/api/support/${threadId}`)).status, 404);
  const answer = await asSupport('POST', `/inbox/${threadId}/reply`, { body: 'On its way' });
  assert.equal(answer.data.thread.status, 'waiting');
  const inbound = (body, secret = 'inbound-test') => fetch(`${h.baseUrl()}/inbound/email`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-inbound-secret': secret }, body: JSON.stringify(body) });
  const email = { from: `Casey <${customer.email}>`, subject: `Re: Where is my refund? [#${threadId}]`, text: 'Thanks', messageId: 'm1' };
  assert.equal((await inbound(email, 'wrong')).status, 403);
  assert.equal((await (await inbound(email)).json()).threadId, threadId);
  assert.equal((await (await inbound(email)).json()).threadId, threadId, 'the same email twice is saved once');
  const stranger = await (await inbound({ ...email, from: 'evil@elsewhere.test', messageId: 'm2' })).json();
  assert.notEqual(stranger.threadId, threadId);
  const { thread } = (await asCustomer('GET', `/api/support/${threadId}`)).data;
  assert.deepEqual(thread.messages.map(m => m.body), ['Order 5', 'On its way', 'Thanks']);
  assert.equal(thread.messages[1].author, 'GrabRush support');
  const { stats, threads } = (await asSupport('GET', '/inbox?tag=Refund')).data;
  assert.equal(threads.length, 1);
  assert.equal(stats.byTag.Refund, 1);
  assert.notEqual(stats.medianFirstReplyMinutes, null);
});

test('customer records combine orders, emails, messages, notes and tags', async () => {
  await signIn();
  await buy(customer.id);
  await asCustomer('POST', '/api/support', { subject: 'Hi', body: 'Hello' });
  assert.equal((await asSupport('POST', `/contacts/customer/${customer.id}/notes`, { kind: 'call', body: 'Asked about hours' })).status, 200);
  assert.equal((await asSupport('PUT', `/contacts/customer/${customer.id}/tags`, { tags: ['VIP', 'VIP', 'Austin'] })).status, 200);
  const { contact, timeline } = (await asSupport('GET', `/contacts/customer/${customer.id}`)).data;
  assert.deepEqual(contact.tags, ['Austin', 'VIP']);
  for (const kind of ['order', 'email', 'message', 'call']) assert.ok(timeline.some(t => t.kind === kind), kind);
  assert.equal((await asSupport('GET', '/contacts?tag=VIP')).data.contacts.length, 1);
  assert.match((await asAdmin('GET', '/contacts.csv?type=customer')).text, /Austin; VIP/);
});

test('support refunds a reported order once, and it comes off the store\'s sales', async () => {
  await signIn();
  const order = await buy(customer.id, { price: 20, startsIn: -1, endsIn: 1 });
  const { threadId } = (await asCustomer('POST', `/api/orders/${order.id}/problem`, { kind: 'wrong' })).data;
  const refund = percent => asSupport('POST', `/inbox/${threadId}/refund`, { percent });
  assert.equal((await refund(50)).status, 409, 'not while it can still be collected');
  assert.equal((await asSupport('GET', `/inbox/${threadId}`)).data.order.canRefund, false);
  await h.pool.query('UPDATE orders SET pickup_end_time = ? WHERE id = ?', [new Date(Date.now() - 60000), order.id]);
  const seen = (await asSupport('GET', `/inbox/${threadId}`)).data.order;
  assert.deepEqual([seen.id, seen.missed, seen.canRefund], [order.id, true, true]);
  for (const bad of [0, 101, 1.5, '50', undefined]) assert.equal((await refund(bad)).status, 400);
  const answers = await Promise.all([refund(50), refund(50)]);
  assert.deepEqual(answers.map(a => a.status).sort(), [200, 409]);
  const row = await h.one("SELECT COUNT(*) AS n, SUM(amount) AS total, MAX(vendor_id) AS vendor FROM transactions WHERE kind = 'refund' AND order_id = ?", [order.id]);
  assert.deepEqual([row.n, Number(row.total), row.vendor], [1, -10, vendor.id]);
  const mine = (await asCustomer('GET', '/api/orders')).data.orders[0];
  assert.deepEqual([mine.refundStatus, mine.refundAmount], ['refunded', 10]);
  assert.ok(await h.one("SELECT id FROM audit_log WHERE action = 'order.refund'"));

  const plain = (await asCustomer('POST', '/api/support', { subject: 'Hi', body: 'Hello' })).data.threadId;
  assert.equal((await asSupport('GET', `/inbox/${plain}`)).data.order, null);
  assert.equal((await asSupport('POST', `/inbox/${plain}/refund`, { percent: 50 })).status, 404);
});

test('the dashboard adds up sales, income and orders, and hides money from support', async () => {
  const { adminInsights } = require('../src/insights');
  await h.pool.query('UPDATE vendors SET commission_percent = 10 WHERE id = ?', [vendor.id]);
  await credits.grant(h.pool, customer.id, 200, 'Test', new Date(Date.now() + 24 * h.HOUR));
  const first = await buy(customer.id, { price: 10 });
  await buy(customer.id, { price: 30 });
  const cancelled = await buy(customer.id, { price: 50 });
  await orders.cancelOrder(customer.id, cancelled.id);
  await h.pool.query("UPDATE orders SET status = 'completed' WHERE id = ?", [first.id]);
  await h.pool.query('INSERT INTO ratings (order_id, vendor_id, quality_stars, created_at) VALUES (?, ?, 2, ?)', [first.id, vendor.id, new Date()]);

  const { insights } = (await asAdmin('GET', '/insights?days=7')).data;
  assert.deepEqual([insights.sales, insights.orders, insights.averageOrder, insights.buyers, insights.returningBuyers], [40, 2, 20, 1, 1]);
  // Two $1 platform fees, the third came back. 10% of $40, less the $2 credit.
  assert.deepEqual(insights.income, { fees: 2, commission: 4, credit: 2, total: 4 });
  // 1% of the $4 commission. "both" splits it in half.
  assert.deepEqual(insights.donations, { percent: 1, animal: 0, human: 0, notChosen: 0.04 });
  await h.pool.query("UPDATE users SET donation_cause = 'both' WHERE id = ?", [customer.id]);
  assert.deepEqual((await asAdmin('GET', '/insights?days=7')).data.insights.donations, { percent: 1, animal: 0.02, human: 0.02, notChosen: 0 });
  assert.deepEqual(insights.outcomes, { done: 1, waiting: 1, missed: 0, notServed: 0, cancelled: 1 });
  assert.deepEqual(insights.topStores, [{ id: vendor.id, name: 'Corner Bakery', orders: 2, sales: 40, rating: 2 }]);
  assert.equal(insights.byDay.length, 7);
  assert.deepEqual(insights.byDay.at(-1), { date: today(), sales: 40, orders: 2 });
  assert.deepEqual(insights.lowRated, [], 'one rating is too few to judge');

  const seen = (await asSupport('GET', '/insights?days=7')).data.insights;
  assert.equal(seen.orders, 2);
  for (const field of ['sales', 'salesBefore', 'averageOrder', 'income', 'donations', 'byDay', 'failedRefunds']) assert.equal(field in seen, false, field);
  assert.equal('sales' in seen.topStores[0], false);

  await h.pool.query('UPDATE orders SET created_at = created_at - INTERVAL 8 DAY WHERE id = ?', [first.id]);
  const later = await adminInsights(7, { withMoney: true });
  assert.deepEqual([later.sales, later.salesBefore, later.orders, later.ordersBefore], [30, 10, 1, 1]);
});

test('commission is 5% of each order or $1, whichever is more, and never more than the order', async () => {
  const { commissionRule, orderCommission } = require('../src/commission');
  const standard = await commissionRule({ commission_percent: null });
  assert.deepEqual(standard, { percent: 5, minimum: 1 });
  //            order: $50     $20.20 $20    $5     60c   refunded
  assert.deepEqual([5000, 2020, 2000, 500, 60, 0].map(net => orderCommission(net, standard)), [250, 101, 100, 100, 60, 0]);
  assert.deepEqual(await commissionRule({ commission_percent: '8.00' }), { percent: 8, minimum: 1 });
  assert.deepEqual(await commissionRule({ commission_percent: '0.00' }), { percent: 0, minimum: 0 });

  // Two orders in one day: $1 on the $5 one and $2.50 on the $50 one, not 5% of $55.
  for (const price of [5, 50]) await pickedUp((await buy(customer.id, { price })).id);
  const cancelled = await buy(customer.id, { price: 30 });
  await orders.cancelOrder(customer.id, cancelled.id);
  await pickedUp(cancelled.id);
  await h.pool.query("UPDATE orders SET status = 'cancelled' WHERE id = ?", [cancelled.id]);
  const [id] = await settlements.createSettlements(yesterday());
  const invoice = await settlements.getSettlement(id);
  assert.deepEqual([invoice.commission, invoice.payout, invoice.commissionPercent, invoice.commissionMinimum], [3.5, 51.5, 5, 1]);
  assert.equal((await asAdmin('GET', '/insights')).data.insights.income.commission, 3.5);
  await signIn();
  assert.equal((await asVendor('GET', '/vendor/insights/data')).data.earned, 51.5);
  assert.equal((await asVendor('GET', '/vendor/account/summary')).data.data.stats.monthlyPayout, 51.5);

  assert.equal((await asAdmin('PUT', '/rules', { changes: { 'commission.percent': 6, 'commission.minimum': 101 } })).status, 400);
  assert.equal((await asAdmin('PUT', '/rules', { changes: { 'commission.percent': 6, 'commission.minimum': 2 } })).status, 200);
  const { commissionPercent, commissionMinimum } = (await asAdmin('GET', '/settlements')).data;
  assert.deepEqual([commissionPercent, commissionMinimum], [6, 2]);
  assert.equal((await settlements.getSettlement(id)).commission, 3.5, 'an earlier payout keeps its terms');
});

test('each store pays one commission per checkout, even when items are settled on different days or refunded late', async () => {
  const other = await h.createVendor('Other');
  const boxes = [await h.createBox(vendor.id, { price: 3 }), await h.createBox(vendor.id, { price: 4 }), await h.createBox(vendor.id, { price: 23 }), await h.createBox(other.id, { price: 6 })];
  await h.pool.query('UPDATE users SET cart = ? WHERE id = ?', [JSON.stringify(boxes.map(id => ({ type: 'mystery_box', id, quantity: 1 }))), customer.id]);
  const { checkoutId } = await orders.placeOrder(customer.id, { acceptedLatePolicy: true });
  const [items] = await h.pool.query('SELECT id, mystery_box_id FROM orders WHERE checkout_id = ?', [checkoutId]);
  const orderOf = box => items.find(i => i.mystery_box_id === box).id;
  // $1.50 on the $30 from one store, and $1 on the $6 from the other.
  assert.equal((await asAdmin('GET', '/insights')).data.insights.income.commission, 2.5);

  // Settles the day, then moves those payouts back so the next step gets a payout of its own.
  const settle = async () => {
    const ids = await settlements.createSettlements(yesterday());
    const made = await Promise.all(ids.map(id => settlements.getSettlement(id)));
    await h.pool.query('UPDATE settlements SET period_date = period_date - INTERVAL 1 DAY ORDER BY period_date');
    return made.map(s => [s.vendorId, s.sales, s.refunds, s.commission, s.payout]).sort((a, b) => a[0] - b[0]);
  };
  for (const box of [boxes[0], boxes[1], boxes[3]]) await pickedUp(orderOf(box));
  assert.deepEqual(await settle(), [[vendor.id, 7, 0, 1, 6], [other.id, 6, 0, 1, 5]]);
  await pickedUp(orderOf(boxes[2]));
  assert.deepEqual(await settle(), [[vendor.id, 23, 0, 0.5, 22.5]], 'the minimum is not charged again');

  // The $23 item is refunded after it was paid out: 50 cents of commission comes back.
  await h.pool.query(`INSERT INTO transactions (kind, checkout_id, order_id, user_id, vendor_id, order_type, description, amount, provider, created_at)
    SELECT 'refund', checkout_id, id, user_id, vendor_id, 'mystery_box', 'Refund', -23, 'demo', UTC_TIMESTAMP() FROM orders WHERE id = ?`, [orderOf(boxes[2])]);
  await pickedUp((await buy(customer.id, { price: 40 })).id);
  assert.deepEqual(await settle(), [[vendor.id, 40, 23, 1.5, 15.5]]);
});

test('an admin gives one customer a promo code, it is logged and the customer is told', async () => {
  const give = (as, body) => as('POST', `/contacts/customer/${customer.id}/promos`, { code: 'thanks-15', percent: 15, maxUses: 3, ...body });
  assert.equal((await give(asSupport)).status, 403);
  assert.equal((await give(asAdmin, { percent: 0 })).status, 400);
  assert.equal((await give(asAdmin)).status, 200);
  assert.equal((await give(asAdmin)).status, 409);
  const { contact } = (await asAdmin('GET', `/contacts/customer/${customer.id}`)).data;
  assert.deepEqual(contact.promos, [{ code: 'THANKS-15', percent: 15, uses: 0, maxUses: 3 }]);
  assert.ok(await h.one("SELECT 1 FROM audit_log WHERE action = 'promo.grant'"));
  assert.ok(await h.one("SELECT 1 FROM notifications WHERE recipient_type = 'customer' AND recipient_id = ? AND title = 'You have a promo code'", [customer.id]));
});
