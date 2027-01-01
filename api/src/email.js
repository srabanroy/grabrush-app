const nodemailer = require('nodemailer');
const { executeQuery } = require('../database');
const logger = require('./logger');
const config = require('./config');

// Keeps a record of each email for the customer's history.
async function record(options, sent) {
  await executeQuery('INSERT INTO email_log (to_email, subject, sent, created_at) VALUES (?, ?, ?, ?)',
    [String(options.to).slice(0, 200), String(options.subject).slice(0, 255), sent, new Date()]);
}

function createTransporter() {
  const transport = baseTransporter();
  const sendMail = transport.sendMail.bind(transport);
  transport.sendMail = async options => {
    try {
      const result = await sendMail(options);
      await record(options, true);
      return result;
    } catch (error) {
      await record(options, false);
      throw error;
    }
  };
  return transport;
}

// EMAIL_TRANSPORT=log writes emails to the log instead of sending them (for tests and local runs).
function baseTransporter() {
  if (process.env.EMAIL_TRANSPORT === 'log') {
    const transport = nodemailer.createTransport({ jsonTransport: true });
    const send = transport.sendMail.bind(transport);
    transport.sendMail = async options => {
      logger.info(`Email not sent (log mode): "${options.subject}" to ${options.to}`);
      return send(options);
    };
    return transport;
  }
  return nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.EMAIL_USER || 'your-email@gmail.com',
      pass: process.env.EMAIL_PASS || 'your-app-password'
    }
  });
}

function buildVerificationLink(token, email) {
  return `${config.baseUrl()}/register?token=${token}&email=${encodeURIComponent(email)}`;
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function formatWindow(start, end, timeZone) {
  const options = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: timeZone || 'UTC', timeZoneName: 'short' };
  const format = new Intl.DateTimeFormat('en-US', options);
  if (start && end) return format.formatRange(new Date(start), new Date(end));
  return end ? `before ${format.format(new Date(end))}` : '';
}

async function send(to, subject, html) {
  await createTransporter().sendMail({ from: process.env.EMAIL_USER || 'your-email@gmail.com', to, subject, html });
}

async function sendOrderConfirmation(checkout) {
  if (!checkout.email) return;
  const orders = checkout.orders.map(o => `
    <h3 style="margin:16px 0 4px">Order #${o.id}: ${o.quantity} x ${escapeHtml(o.name)}</h3>
    <p style="margin:0">${escapeHtml(o.vendorName)}<br>${escapeHtml(o.pickupLocation)}<br>
    ${o.pickupPin ? `Pickup PIN: <strong>${o.pickupPin}</strong><br>` : ''}
    ${o.dineIn ? 'Dine in' : 'Pick up'}: <strong>${escapeHtml(formatWindow(o.pickupStart, o.pickupEnd, checkout.timeZone))}</strong><br>
    $${o.price.toFixed(2)}${o.serviceCharge > 0 ? `, including a $${o.serviceCharge.toFixed(2)} service charge` : ''}</p>`).join('');
  await send(checkout.email, 'Your GrabRush order is confirmed', `
    <h2>Order confirmed</h2><p>${checkout.orders.some(o => o.pickupPin) ? 'At the counter, give your order number and PIN once you have your order.' : 'Show the order number at the counter.'}</p>${orders}
    <p>${checkout.discount ? `Promo discount: $${checkout.discount.toFixed(2)}<br>` : ''}${checkout.credit ? `GrabRush credit used: $${checkout.credit.toFixed(2)}<br>` : ''}Total paid: <strong>$${checkout.total.toFixed(2)}</strong></p>
    <p><strong>${escapeHtml(checkout.latePickupPolicy)}</strong></p>
    <p><a href="${config.baseUrl()}/my-orders">See your orders</a></p>`);
}

async function sendCancellation(email, order) {
  if (!email) return;
  const credit = order.refundCredit ? ` $${order.refundCredit.toFixed(2)} in GrabRush credit was returned too.` : '';
  const refund = order.refundStatus === 'refunded'
    ? `Your refund of $${order.refundAmount.toFixed(2)} has been started. Banks usually take 5 to 10 business days to show it.`
    : `Your refund of $${order.refundAmount.toFixed(2)} is being processed.`;
  await send(email, `GrabRush order #${order.id} cancelled`,
    `<h2>Order #${order.id} is cancelled</h2><p>${order.quantity} x ${escapeHtml(order.name)} from ${escapeHtml(order.vendorName)}</p><p>${refund}${credit}</p>`);
}

async function sendStaffInvite(email, name, token) {
  await send(email, 'Your GrabRush staff account', `<p>Hi ${escapeHtml(name)},</p>
    <p>You've been given access to the GrabRush back office. <a href="${config.baseUrl()}/admin/invite?token=${token}">Choose a password</a> within 3 days.</p>`);
}

async function sendAccountInvite(email, token) {
  await send(email, 'Your GrabRush account', `<p>An account was created for you on GrabRush.
    <a href="${config.baseUrl()}/reset-password?token=${token}">Choose a password</a> within 3 days.</p>`);
}

async function sendSupportReply(email, thread, body) {
  await send(email, `Re: ${thread.subject} [#${thread.id}]`, `<p>${escapeHtml(body).replace(/\n/g, '<br>')}</p><p>GrabRush support</p>`);
}

async function sendInvoice(email, s) {
  const row = (label, amount) => `<tr><td>${label}</td><td align="right">$${amount.toFixed(2)}</td></tr>`;
  await send(email, `GrabRush payout of $${s.payout.toFixed(2)} for ${s.periodDate}`, `
    <h2>Invoice ${s.id}: ${escapeHtml(s.vendorName)}</h2>
    <table cellpadding="4">${row('Sales', s.sales)}${row('Refunds', -s.refunds)}${row(`GrabRush commission (${s.commissionPercent}%${s.commissionMinimum > 0 ? `, at least $${s.commissionMinimum.toFixed(2)} per order` : ''})`, -s.commission)}${row('<strong>Payout</strong>', s.payout)}</table>
    <p>${s.lines.length} entries. <a href="${config.baseUrl()}/vendor/payouts">See the details</a></p>`);
}

async function sendDineInRefund(email, order, amount, percent) {
  if (!email) return;
  await send(email, `$${amount} refund for your GrabRush order`, `
    <h2>Your dine-in wasn't fulfilled</h2>
    <p>Order #${order.id}: ${escapeHtml(order.item_name)} at ${escapeHtml(order.business_name)}</p>
    <p>We've started a refund of <strong>$${amount}</strong> (${percent}%). Banks usually take 5 to 10 business days to show it.</p>`);
}

async function sendPickupReminder(email, order, timeLeft) {
  if (!email) return;
  const until = formatWindow(null, order.pickup_end_time, order.time_zone);
  await send(email, `${order.dine_in ? 'Dine in for' : 'Pick up'} your GrabRush order within ${timeLeft}`, `
    <h2>Order #${order.id}: ${order.quantity} x ${escapeHtml(order.item_name)}</h2>
    <p>${escapeHtml(order.business_name)}<br>${escapeHtml(order.location)}<br>${order.dine_in ? 'Dine in' : 'Pick up'} <strong>${escapeHtml(until)}</strong></p>
    <p><strong>${escapeHtml(config.latePickupPolicy)}</strong></p>`);
}

module.exports = { createTransporter, buildVerificationLink, sendOrderConfirmation, sendCancellation, sendPickupReminder, sendDineInRefund,
  sendStaffInvite, sendAccountInvite, sendSupportReply, sendInvoice };
