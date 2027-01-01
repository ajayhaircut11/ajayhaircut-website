// Ajay Haircut — booking server (zero dependencies, Node built-ins only)
// Run: node server.js   (PORT env optional, default 3000)
// Admin password: set ADMIN_PASSWORD env, or change DEFAULT_ADMIN_PASSWORD below.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'ajay-admin-2026';

// Booking emails (like the old site): confirmation to the customer + a copy to the owner.
// Sent through Brevo's HTTPS API: Render's free plan blocks SMTP connections,
// so Gmail SMTP cannot be used from the site. Set BREVO_API_KEY in the environment
// to enable; the sender address must be a verified sender in Brevo.
// Without the key the site still takes bookings; emails are simply skipped.
const BREVO_API_KEY = process.env.BREVO_API_KEY || '';
const OWNER_EMAIL = process.env.OWNER_EMAIL || 'Popularsalon1@gmail.com';
async function sendEmail(to, subject, text, html) {
  if (!BREVO_API_KEY || !to) return false;
  try {
    const payload = {
      sender: { name: 'Ajay Haircut', email: 'bookings@ajayhaircut.com' },
      replyTo: { name: 'Ajay Haircut', email: OWNER_EMAIL },
      to: [{ email: to }],
      subject, textContent: text,
    };
    if (html) payload.htmlContent = html;
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': BREVO_API_KEY, 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) { console.error('Email failed:', res.status, (await res.text()).slice(0, 200)); return false; }
    return true;
  } catch (e) { console.error('Email failed:', e.message); return false; }
}
function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
// Branded booking email in the old site's design: dark header card with a
// gold eyebrow line, then label/value rows.
function bookingEmailHtml(eyebrow, title, rows, footerLines, strikeRows) {
  const strike = strikeRows ? 'text-decoration:line-through;' : '';
  const rowHtml = rows.map(r =>
    '<tr><td style="padding:13px 28px;border-bottom:1px solid #eceae4;color:#8a8f9c;font-size:15px;' + strike + '">' + esc(r[0]) + '</td>' +
    '<td style="padding:13px 28px;border-bottom:1px solid #eceae4;color:#141a29;font-size:15px;font-weight:700;text-align:right;' + strike + '">' + r[1] + '</td></tr>').join('');
  const foot = (footerLines || []).map(l =>
    '<div style="color:#8a8f9c;font-size:15px;line-height:1.5;text-align:center;">' + l + '</div>').join('');
  return '<div style="margin:0;padding:24px 12px;background:#f4f2ed;font-family:Arial,Helvetica,sans-serif;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="width:100%;max-width:560px;background:#ffffff;border:1px solid #e6e2d9;">' +
    '<tr><td style="background:#0d1526;padding:30px 28px 30px;text-align:center;">' +
    '<img src="https://ajayhaircut.com/images/logo-email.png" width="120" alt="Ajay Haircut" style="display:block;margin:0 auto 16px;">' +
    '<div style="color:#c9a24b;font-size:13px;font-weight:700;letter-spacing:4px;">' + esc(eyebrow) + '</div>' +
    '<div style="color:#ffffff;font-size:30px;font-weight:800;line-height:1.25;margin-top:10px;">' + esc(title) + '</div>' +
    '</td></tr>' +
    '<tr><td style="padding:10px 0 16px;"><table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;">' + rowHtml + '</table></td></tr>' +
    (foot ? '<tr><td style="padding:0 28px 26px;">' + foot + '</td></tr>' : '') +
    '</table></div>';
}
// Notification rules: website (public) bookings notify the owner by email
// only, and the customer by email only. Dashboard bookings notify NOBODY
// except the customer — and only by text, only when a phone was filled in.
const PERM_INSTRUCTIONS_TEXT = 'Beard Perm - before your appointment:\n- Before coming, wash your beard thoroughly with shampoo.\n- Come with a clean, dry beard - do not apply beard oil, balm or wax that day.\n- Any other questions? Call (778) 344-2550.';
const PERM_INSTRUCTIONS_HTML = '<div style="text-align:left;color:#141a29;font-size:15px;line-height:1.6;"><b>Beard Perm \u2014 before your appointment:</b><br>\u2022 Before coming, wash your beard thoroughly with shampoo.<br>\u2022 Come with a clean, dry beard \u2014 no beard oil, balm or wax that day.<br>\u2022 Any other questions? Call (778) 344-2550.</div>';
function shortName(n){return String(n||'').trim().split(/\s+/)[0].slice(0,4);}
const PERM_SMS_TEXT = 'Ajay Haircut - Beard Perm instructions: Before coming, wash your beard thoroughly with shampoo. Come with a clean, dry beard - no beard oil, balm or wax that day. Questions? Call (778) 344-2550. Please do not reply to this text.';
function hasBeardPerm(b) { const list = Array.isArray(b.services) && b.services.length ? b.services : [b.service]; return list.includes('Beard Perm'); }
// A dashboard booking can cover several people under one name/number
// (e.g. 2 beard perms booked together): the appointment lasts the
// service time multiplied by the number of persons, and messages say
// so. Online bookings are always 1 person. (Owner's rule 2026-12-10.)
function personsOf(b) { const n = parseInt(b && b.persons, 10); return (n >= 1 && n <= 4) ? n : 1; }
function serviceLabel(b) { const p = personsOf(b); return b.service + (p > 1 ? ' \u00D7 ' + p + ' persons' : ''); }
function depositDollars(b) { return Math.round((b.depositAmount || DEPOSIT_CENTS) / 100); }
// Google review requests: the owner taps "⭐ Review" on a dashboard booking
// and that customer gets one request with the shop's Google review share
// link — by text when a phone is on file, otherwise by email. Once per
// booking (reviewSentAt is set on success).
const REVIEW_LINK = 'https://g.page/r/CR7Ng0NFgzYsEBM/review';
async function sendReviewRequest(bk) {
  const first = String(bk.name || 'there').split(' ')[0];
  const phone = normalizePhone(bk.phone);
  if (phone && SMS_ENABLED) {
    const ok = await sendSms(phone, 'Hi ' + shortName(first) + ', thanks for visiting Ajay Haircut! If you liked our work, please leave us a quick Google review - it really helps us: ' + REVIEW_LINK + '\n- Ajay Haircut\nPlease do not reply to this text.');
    if (ok) return 'text';
  }
  if (bk.email) {
    const ok = await sendEmail(bk.email, 'How was your visit to Ajay Haircut?',
      'Hi ' + bk.name + ',\n\nThanks for visiting Ajay Haircut!\n\nIf you liked our work, please leave us a quick Google review \u2014 it really helps us:\n' + REVIEW_LINK + '\n\n\u2014 Ajay Haircut \u00b7 Unit 102, 9385 120 St, Delta, BC \u00b7 (778) 344-2550',
      bookingEmailHtml('THANK YOU', 'How was your visit?', [
        ['Service', esc(serviceLabel(bk))],
        ['Date', esc(bk.date)],
      ], ['If you liked our work, please leave us a quick Google review \u2014 it really helps us:', '<a href="' + REVIEW_LINK + '" style="color:#c9a24b;font-weight:700;">\u2B50 Leave a Google review</a>', 'Ajay Haircut \u00b7 Unit 102, 9385 120 St, Delta, BC \u00b7 (778) 344-2550']));
    if (ok) return 'email';
  }
  return null;
}
function sendBookingEmails(b, fromDashboard) {
  if (!BREVO_API_KEY) return;
  const when = b.date + ' at ' + b.time;
  if (b.email) {
    sendEmail(b.email,
      'Booking Confirmed: ' + serviceLabel(b) + ' \u2014 ' + b.date + ' ' + b.time,
      'Hi ' + b.name + ',\n\nYour booking at Ajay Haircut is confirmed.\n\nService: ' + serviceLabel(b) + '\nDate: ' + b.date + '\nTime: ' + b.time + '\n\nAjay Haircut \u00b7 Unit 102, 9385 120 St, Delta, BC \u00b7 (778) 344-2550\nOpen daily 9AM\u20139PM, closed Tuesdays.\n\nNeed to change or cancel? Just call us at (778) 344-2550.\n' + (hasBeardPerm(b) ? '' : 'Book online: ajayhaircut.com\n') + (hasBeardPerm(b) ? '\n' + PERM_INSTRUCTIONS_TEXT + '\n' : ''),
      bookingEmailHtml('BOOKING CONFIRMED', 'Your appointment is confirmed', [
        ['Service', esc(serviceLabel(b))],
        ['Date', esc(b.date)],
        ['Time', esc(b.time)],
      ], [...(hasBeardPerm(b) ? [PERM_INSTRUCTIONS_HTML] : []), 'Ajay Haircut \u00b7 Unit 102, 9385 120 St, Delta, BC', 'Need to change or cancel? Call (778) 344-2550', ...(hasBeardPerm(b) ? [] : ['Book online: ajayhaircut.com'])]));
  }
  if (fromDashboard) return;
  sendEmail(OWNER_EMAIL,
    'New Booking: ' + serviceLabel(b) + ' \u2014 ' + b.date + ' ' + b.time,
    'New online booking:\n\nName: ' + b.name + '\nPhone: ' + (b.phone || '\u2014') + '\nEmail: ' + (b.email || '\u2014') + '\nService: ' + serviceLabel(b) + '\nDate: ' + b.date + '\nTime: ' + b.time + '\n' + (b.notes ? 'Notes: ' + b.notes + '\n' : ''),
    bookingEmailHtml('NEW APPOINTMENT', 'You have a new booking', [
      ['Service', esc(serviceLabel(b))],
      ['Date', esc(b.date)],
      ['Time', esc(b.time)],
      ['Customer', esc(b.name)],
      ['Phone', (b.phone && normalizePhone(b.phone)) ? '<a href="tel:' + normalizePhone(b.phone) + '" style="color:#c9a24b;text-decoration:none;font-weight:700;">\uD83D\uDCDE ' + esc(b.phone) + '</a>' : '<span style="color:#c9a24b;">' + esc(b.phone || '\u2014') + '</span>'],
      ['Email', b.email ? '<a href="mailto:' + esc(b.email) + '" style="color:#2f6fd0;text-decoration:underline;">' + esc(b.email) + '</a>' : '\u2014'],
      ...(b.notes ? [['Notes', esc(b.notes)]] : []),
    ]));
}
// Booking texts via Telnyx (number +1 778-658-4519, bought 2026-12-20 and
// assigned to the "Ajay Haircut - Appointments" messaging profile), with
// Twilio kept as an automatic fallback until Telnyx is proven.
// Set TELNYX_API_KEY in the host environment to switch sending to Telnyx;
// TELNYX_FROM_NUMBER can override the sending number. The API key belongs
// only in the host environment, never in code or chat.
// Without either provider configured the site still takes bookings; texts
// are simply skipped. OWNER_PHONE is kept for reference only — the owner
// is not texted about bookings.
const TWILIO_SID = process.env.TWILIO_ACCOUNT_SID || '';
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN || '';
const TWILIO_FROM = process.env.TWILIO_FROM_NUMBER || '';
const TELNYX_API_KEY = process.env.TELNYX_API_KEY || '';
const TELNYX_FROM = process.env.TELNYX_FROM_NUMBER || '+17786584519';
const SMS_ENABLED = !!((TELNYX_API_KEY && TELNYX_FROM) || (TWILIO_SID && TWILIO_TOKEN && TWILIO_FROM));
const OWNER_PHONE = process.env.OWNER_PHONE || '+17783442550';
function normalizePhone(p) {
  const raw = String(p || '').trim();
  const d = raw.replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d.startsWith('1')) return '+' + d;
  if (raw.startsWith('+') && d.length >= 7) return '+' + d;
  return '';
}
async function sendSmsViaTelnyx(to, body) {
  const res = await fetch('https://api.telnyx.com/v2/messages', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + TELNYX_API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from: TELNYX_FROM, to: to, text: body }),
  });
  if (!res.ok) { console.error('Telnyx SMS failed:', res.status, (await res.text()).slice(0, 200)); return false; }
  return true;
}
async function sendSmsViaTwilio(to, body) {
  const res = await fetch('https://api.twilio.com/2010-04-01/Accounts/' + TWILIO_SID + '/Messages.json', {
    method: 'POST',
    headers: {
      'Authorization': 'Basic ' + Buffer.from(TWILIO_SID + ':' + TWILIO_TOKEN).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ From: TWILIO_FROM, To: to, Body: body }),
  });
  if (!res.ok) { console.error('Twilio SMS failed:', res.status, (await res.text()).slice(0, 200)); return false; }
  return true;
}
async function sendSms(to, body) {
  if (!to) return false;
  if (new Date() < new Date('2027-01-02T00:00:00-07:00') && !body.startsWith('Customer reply') && !body.includes('Happy New Year')) {
    body = body.includes('Please do not reply') ? body.replace('Please do not reply', 'Happy Holidays from Ajay Haircut! Please do not reply') : body + ' Happy Holidays from Ajay Haircut!';
  }
  // Telnyx first once its key is set; Twilio stays as fallback so a Telnyx
  // problem never silently drops a customer text.
  if (TELNYX_API_KEY && TELNYX_FROM) {
    try { if (await sendSmsViaTelnyx(to, body)) return true; }
    catch (e) { console.error('Telnyx SMS failed:', e.message); }
  }
  if (TWILIO_SID && TWILIO_TOKEN && TWILIO_FROM) {
    try { return await sendSmsViaTwilio(to, body); }
    catch (e) { console.error('Twilio SMS failed:', e.message); return false; }
  }
  return false;
}
function sendBookingTexts(b, authed) {
  if (!SMS_ENABLED || b.blockedSlot) return;
  // Online customers get their confirmation by email only — no text.
  // Dashboard bookings still text the customer when a number was given.
  if (!authed) return;
  if (b.phone) {
    sendSms(normalizePhone(b.phone),
      'Hi ' + shortName(b.name) + ', your booking at Ajay Haircut is confirmed:\nDate: ' + b.date + '\nTime: ' + b.time + '\nService: ' + serviceLabel(b) + '\nUnit 102, 9385 120 St, Delta, BC. Need to change or cancel? Call (778) 344-2550.' + (hasBeardPerm(b) ? '' : ' Book online: ajayhaircut.com.') + ' Please do not reply to this text.');
    if (hasBeardPerm(b)) {
      sendSms(normalizePhone(b.phone),
        PERM_SMS_TEXT);
    }
  }
  // The owner is never texted about bookings — website bookings reach him
  // by email only, and dashboard bookings do not notify him at all.
}

// ---------- Booking deposits (Stripe) ----------
// Bookings that include a perm service need a $20 deposit, paid by
// card (Apple Pay / Google Pay included) through Stripe Checkout before
// the booking is confirmed. Online bookings always ask; dashboard
// bookings ask only when the owner ticks the option, and then the
// payment link is texted to the customer. Rules set by the owner 2026-11-27: $20, perm
// services only, and the deposit is refunded automatically when the
// booking is cancelled 6 or more hours before the appointment; inside
// 6 hours it is kept. Set STRIPE_SECRET_KEY in the environment to enable
// (STRIPE_WEBHOOK_SECRET too, for instant confirmation). Without the key
// the site takes perm bookings exactly as before — no deposit is asked.
// Stripe is called over its HTTPS API, like Brevo and the SMS providers above.
const STRIPE_KEY = process.env.STRIPE_SECRET_KEY || '';
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || '';
const SITE_URL = (process.env.SITE_URL || 'https://ajayhaircut.com').replace(/\/$/, '');
const DEPOSIT_CENTS = 2000;
const DEPOSIT_SERVICES = ['Beard Perm', 'Hair Perm'];
const DEPOSIT_REFUND_WINDOW_MS = 6 * 60 * 60 * 1000;
const DEPOSIT_HOLD_MS = 35 * 60 * 1000; // an unpaid booking holds its slot this long
function depositEnabled() { return !!STRIPE_KEY; }
function needsDeposit(svcList) { return (svcList || []).some(s => DEPOSIT_SERVICES.includes(s)); }
async function stripeApi(method, stripePath, params) {
  const res = await fetch('https://api.stripe.com/v1/' + stripePath, {
    method,
    headers: { 'Authorization': 'Bearer ' + STRIPE_KEY, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params ? new URLSearchParams(params).toString() : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('Stripe ' + res.status + ': ' + ((data.error && data.error.message) || 'request failed'));
  return data;
}
async function createDepositSession(booking) {
  const params = {
    mode: 'payment',
    success_url: SITE_URL + '/?deposit=success&session_id={CHECKOUT_SESSION_ID}#book',
    cancel_url: SITE_URL + '/?deposit=cancelled&session_id={CHECKOUT_SESSION_ID}#book',
    expires_at: String(Math.floor(Date.now() / 1000) + 30 * 60),
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'cad',
    'line_items[0][price_data][unit_amount]': String(booking.depositAmount || DEPOSIT_CENTS),
    'line_items[0][price_data][product_data][name]': 'Booking deposit \u2014 ' + serviceLabel(booking),
    'line_items[0][price_data][product_data][description]': 'Ajay Haircut appointment on ' + booking.date + ' at ' + booking.time + '. Fully refunded if you cancel 6 or more hours before your appointment.',
    'metadata[bookingId]': booking.id,
    'payment_intent_data[metadata][bookingId]': booking.id,
  };
  if (booking.email) params.customer_email = booking.email;
  return stripeApi('POST', 'checkout/sessions', params);
}
// Texts the customer the Stripe payment link for a dashboard-made perm
// booking (the dashboard has no email field, so the link goes by text).
// The booking stays 'pending' until the deposit is paid.
function sendDepositLink(b, checkoutUrl) {
  if (!SMS_ENABLED || !b.phone) return;
  sendSms(normalizePhone(b.phone),
    'Hi ' + shortName(b.name) + ', your appointment at Ajay Haircut is reserved:\nDate: ' + b.date + '\nTime: ' + b.time + '\nService: ' + serviceLabel(b) + '\nTo confirm it, please pay the $' + depositDollars(b) + ' booking deposit here: ' + checkoutUrl + '\nIt is fully refunded if you cancel 6 or more hours before your appointment. This link expires in 30 minutes.\nUnit 102, 9385 120 St, Delta, BC. Questions? Call (778) 344-2550.' + (hasBeardPerm(b) ? '' : ' Book online: ajayhaircut.com.') + ' Please do not reply to this text.');
}
// Marks a pending booking confirmed once Stripe says the deposit is paid,
// then sends the usual confirmations for the booking's source (online:
// customer + owner emails; dashboard: customer text, owner nothing).
// Safe to call more than once — it only acts on a still-pending booking.
function confirmDepositPaid(list, booking, session) {
  if (booking.status !== 'pending' || booking.depositStatus !== 'pending') return false;
  booking.status = 'booked';
  booking.depositStatus = 'paid';
  if (session && session.payment_intent) booking.depositPaymentIntent = session.payment_intent;
  booking.depositPaidAt = new Date().toISOString();
  saveBookings(list);
  if (booking.source === 'dashboard') { sendBookingEmails(booking, true); sendBookingTexts(booking, true); }
  else sendBookingEmails(booking, false);
  console.log('Deposit paid, booking confirmed:', booking.id);
  return true;
}
// Releases a pending booking whose deposit was never paid. Silent — the
// customer never completed a booking, so no cancellation notice goes out.
function expirePendingDeposit(list, booking) {
  booking.status = 'cancelled';
  booking.depositStatus = 'expired';
  saveBookings(list);
  notifyWaitlist(booking);
}
// On cancellation of a deposit-paid booking: refund when the appointment
// is still 6+ hours away, otherwise the deposit is kept (owner's rule).
async function settleDepositOnCancel(b) {
  if (b.depositStatus !== 'paid' || !b.depositPaymentIntent || !depositEnabled()) return;
  if (shopInstant(b.date, b.time) - Date.now() >= DEPOSIT_REFUND_WINDOW_MS) {
    try {
      await stripeApi('POST', 'refunds', { payment_intent: b.depositPaymentIntent });
      b.depositStatus = 'refunded';
      b.depositRefundedAt = new Date().toISOString();
      console.log('Deposit refunded for booking', b.id);
    } catch (e) { console.error('Deposit refund failed:', e.message); }
  } else {
    b.depositStatus = 'kept';
    console.log('Deposit kept (cancelled inside 6 hours) for booking', b.id);
  }
}
let depositCheckRunning = false;
// Safety net alongside the reminder sweep: confirms pending bookings
// Stripe says are paid (webhook/return normally beat this to it) and
// releases slots whose deposit was never paid within the hold window.
async function checkDeposits() {
  if (!depositEnabled() || depositCheckRunning) return;
  depositCheckRunning = true;
  try {
    const list = loadBookings();
    for (const b of list) {
      if (b.status !== 'pending' || b.depositStatus !== 'pending' || !b.depositSessionId) continue;
      const age = Date.now() - new Date(b.depositCreatedAt || b.createdAt).getTime();
      if (age < 5 * 60 * 1000) continue;
      try {
        const s = await stripeApi('GET', 'checkout/sessions/' + b.depositSessionId);
        if (s.payment_status === 'paid') { confirmDepositPaid(list, b, s); continue; }
      } catch (e) { console.error('Deposit check failed:', e.message); }
      if (age > DEPOSIT_HOLD_MS) expirePendingDeposit(list, b);
    }
  } catch (e) { console.error('Deposit sweep failed:', e.message); }
  depositCheckRunning = false;
}

// ---------- Appointment reminders ----------
// A reminder text goes out 2 hours before each appointment (shop timezone),
// in the exact format the owner asked for. Runs every 5 minutes while the
// service is awake; each booking is reminded at most once.
const SHOP_TZ = 'America/Vancouver';
// Vancouver's offset from UTC. British Columbia adopted a permanent time
// zone (Pacific Time, UTC-7 all year) and stopped changing its clocks on
// Nov 1, 2026 — so the offset is always 7 hours now. (This used to follow
// the old DST rules; those went stale when BC made the change, which also
// made the 2-hour reminders fire an hour late until this was fixed.)
function vancouverOffsetMs(y, mo, da, mins) {
  return 7 * 60 * 60 * 1000;
}
function shopInstant(dateStr, timeStr) {
  const [y, mo, da] = String(dateStr).split('-').map(Number);
  const mins = slotMinutes(timeStr);
  return Date.UTC(y, mo - 1, da, Math.floor(mins / 60), mins % 60) + vancouverOffsetMs(y, mo, da, mins);
}
// The current date and minute-of-day at the shop (Vancouver), from the same
// DST rules — used to hide and reject time slots that have already passed.
function shopNow() {
  const now = new Date();
  let off = vancouverOffsetMs(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate(), now.getUTCHours() * 60 + now.getUTCMinutes());
  let local = new Date(now.getTime() - off);
  off = vancouverOffsetMs(local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate(), local.getUTCHours() * 60 + local.getUTCMinutes());
  local = new Date(now.getTime() - off);
  const date = local.getUTCFullYear() + '-' + String(local.getUTCMonth() + 1).padStart(2, '0') + '-' + String(local.getUTCDate()).padStart(2, '0');
  return { date, minutes: local.getUTCHours() * 60 + local.getUTCMinutes() };
}
let reminderCheckRunning = false;
// Cancellation notices: online customers are emailed, dashboard customers
// are texted. If the preferred channel is unavailable, the other is used so
// the customer always hears. Legacy bookings have no source: email first.
function sendCancellationNotice(b) {
  if (b.blockedSlot) return;
  const depositNote = b.depositStatus === 'refunded' ? 'Your $' + depositDollars(b) + ' booking deposit has been refunded to your card (it can take a few days to appear).'
    : b.depositStatus === 'kept' ? 'As this cancellation was within 6 hours of the appointment, the $' + depositDollars(b) + ' booking deposit is non-refundable.' : '';
  const emailIt = () => {
    if (!b.email || !BREVO_API_KEY) return false;
    sendEmail(b.email,
      'Appointment Cancelled: ' + serviceLabel(b) + ' \u2014 ' + b.date + ' ' + b.time,
      'Hi ' + b.name + ',\n\nYour appointment at Ajay Haircut has been cancelled.\n\nService: ' + serviceLabel(b) + '\nDate: ' + b.date + '\nTime: ' + b.time + '\n' + (depositNote ? '\n' + depositNote + '\n' : '') + '\nTo rebook, call us at (778) 344-2550' + (hasBeardPerm(b) ? '.\n' : ' or visit ajayhaircut.com.\n'),
      bookingEmailHtml('APPOINTMENT CANCELLED', 'Your appointment has been cancelled', [
        ['Service', esc(serviceLabel(b))],
        ['Date', esc(b.date)],
        ['Time', esc(b.time)],
      ], [...(depositNote ? [depositNote] : []), hasBeardPerm(b) ? 'To rebook, call (778) 344-2550' : 'To rebook, call (778) 344-2550 or visit ajayhaircut.com'], true));
    return true;
  };
  const textIt = () => {
    if (!b.phone || !SMS_ENABLED) return false;
    sendSms(normalizePhone(b.phone),
      'Hi ' + shortName(b.name) + ', your appointment at Ajay Haircut has been cancelled:\nDate: ' + b.date + '\nTime: ' + b.time + '\nService: ' + serviceLabel(b) + '\nTo rebook, call (778) 344-2550' + (hasBeardPerm(b) ? '.' : ' or visit ajayhaircut.com.') + (depositNote ? ' ' + depositNote : '') + ' Please do not reply to this text.');
    return true;
  };
  if (b.source === 'dashboard') { if (!textIt()) emailIt(); }
  else { if (!emailIt()) textIt(); }
}

// Reschedule notices use the same channel rule as cancellations: online
// customers are emailed, dashboard customers are texted, with the other
// channel as fallback. Fires only when the date or time actually changed.
function sendUpdateNotice(b, oldService, oldList) {
  if (b.blockedSlot) return;
  const newlyPerm = !(oldList || []).includes('Beard Perm') && hasBeardPerm(b);
  const emailIt = () => {
    if (!b.email || !BREVO_API_KEY) return false;
    sendEmail(b.email,
      'Appointment Updated: ' + serviceLabel(b) + ' \u2014 ' + b.date + ' ' + b.time,
      'Hi ' + b.name + ',\n\nYour appointment at Ajay Haircut has been updated.\n\nService was: ' + oldService + '\nService now: ' + serviceLabel(b) + '\nDate: ' + b.date + '\nTime: ' + b.time + '\n\nQuestions? Call us at (778) 344-2550.' + (hasBeardPerm(b) ? '' : ' Book online: ajayhaircut.com') + '\n' + (newlyPerm ? '\n' + PERM_INSTRUCTIONS_TEXT + '\n' : ''),
      bookingEmailHtml('APPOINTMENT UPDATED', 'Your appointment has been updated', [
        ['Service was', esc(oldService)],
        ['Service now', esc(serviceLabel(b))],
        ['Date', esc(b.date)],
        ['Time', esc(b.time)],
      ], [...(newlyPerm ? [PERM_INSTRUCTIONS_HTML] : []), hasBeardPerm(b) ? 'Questions? Call (778) 344-2550' : 'Questions? Call (778) 344-2550 · Book online: ajayhaircut.com']));
    return true;
  };
  const textIt = () => {
    if (!b.phone || !SMS_ENABLED) return false;
    sendSms(normalizePhone(b.phone),
      'Hi ' + shortName(b.name) + ', your appointment at Ajay Haircut has been updated: service changed from ' + oldService + ' to ' + serviceLabel(b) + '.\nDate: ' + b.date + '\nTime: ' + b.time + '\nQuestions? Call (778) 344-2550.' + (hasBeardPerm(b) ? '' : ' Book online: ajayhaircut.com.') + ' Please do not reply to this text.');
    if (newlyPerm) sendSms(normalizePhone(b.phone), PERM_SMS_TEXT);
    return true;
  };
  if (b.source === 'dashboard') { if (!textIt()) emailIt(); }
  else { if (!emailIt()) textIt(); }
}

function sendRescheduleNotice(b, oldDate, oldTime, oldList) {
  if (b.blockedSlot) return;
  const newlyPerm = !(oldList || []).includes('Beard Perm') && hasBeardPerm(b);
  const emailIt = () => {
    if (!b.email || !BREVO_API_KEY) return false;
    sendEmail(b.email,
      'Appointment Rescheduled: ' + serviceLabel(b) + ' \u2014 ' + b.date + ' ' + b.time,
      'Hi ' + b.name + ',\n\nYour appointment at Ajay Haircut has been rescheduled.\n\nService: ' + serviceLabel(b) + '\nWas: ' + oldDate + ' at ' + oldTime + '\nNow: ' + b.date + ' at ' + b.time + '\n\nQuestions? Call us at (778) 344-2550.' + (hasBeardPerm(b) ? '' : ' Book online: ajayhaircut.com') + '\n' + (newlyPerm ? '\n' + PERM_INSTRUCTIONS_TEXT + '\n' : ''),
      bookingEmailHtml('APPOINTMENT RESCHEDULED', 'Your appointment has been moved', [
        ['Service', esc(serviceLabel(b))],
        ['Was', esc(oldDate) + ' at ' + esc(oldTime)],
        ['Now', esc(b.date) + ' at ' + esc(b.time)],
      ], [...(newlyPerm ? [PERM_INSTRUCTIONS_HTML] : []), hasBeardPerm(b) ? 'Questions? Call (778) 344-2550' : 'Questions? Call (778) 344-2550 · Book online: ajayhaircut.com']));
    return true;
  };
  const textIt = () => {
    if (!b.phone || !SMS_ENABLED) return false;
    sendSms(normalizePhone(b.phone),
      'Hi ' + shortName(b.name) + ', your appointment at Ajay Haircut has been rescheduled:\nDate: ' + b.date + '\nTime: ' + b.time + '\nService: ' + serviceLabel(b) + '\nQuestions? Call (778) 344-2550.' + (hasBeardPerm(b) ? '' : ' Book online: ajayhaircut.com.') + ' Please do not reply to this text.');
    if (newlyPerm) sendSms(normalizePhone(b.phone), PERM_SMS_TEXT);
    return true;
  };
  if (b.source === 'dashboard') { if (!textIt()) emailIt(); }
  else { if (!emailIt()) textIt(); }
}

// ---------- Waitlist ----------
// Customers join the waitlist for a day + preferred time from the public
// form. When a booked slot on that date is cancelled (or a deposit hold
// expires), everyone whose preferred time is within an hour of the freed
// slot gets one text for that opening — first come, first served. Each
// opening is tracked by the freed booking's id so nobody is texted twice
// for the same opening. Beard Perm entries get no website link (his rule).
async function notifyWaitlist(freed) {
  try {
    if (!freed || freed.blockedSlot || !SMS_ENABLED) return;
    const list = loadWaitlist();
    if (!list.length) return;
    const freedStart = slotMinutes(freed.time);
    let changed = false;
    for (const w of list) {
      if (w.date !== freed.date) continue;
      if ((w.notifiedFor || []).includes(freed.id)) continue;
      if (Math.abs(slotMinutes(w.time) - freedStart) > 60) continue;
      const phone = normalizePhone(w.phone);
      if (!phone) continue;
      const first = String(w.name || 'there').trim().split(/\s+/)[0] || 'there';
      const beard = (Array.isArray(w.services) && w.services.length ? w.services : [w.service]).includes('Beard Perm');
      const ok = await sendSms(phone,
        'Hi ' + shortName(first) + ', good news - a spot just opened up at Ajay Haircut!\nDate: ' + freed.date + '\nTime: ' + freed.time + '\nService: ' + w.service + '\nBook fast - first come, first served.' + (beard ? ' Call (778) 344-2550 to book.' : ' Book online: ajayhaircut.com') + ' Please do not reply to this text.');
      if (ok) { w.notifiedFor = [...(w.notifiedFor || []), freed.id]; changed = true; }
    }
    if (changed) saveWaitlist(list);
  } catch (e) { console.error('Waitlist notify failed:', e.message); }
}

async function sendReminderEmail(b) {
  if (!b.email) return false;
  const first = String(b.name || '').trim().split(/\s+/)[0] || 'there';
  const subject = 'Reminder: ' + serviceLabel(b) + ' — ' + b.date + ' ' + b.time;
  const text = 'Hi ' + first + ', this is a reminder from Ajay Haircut: your appointment is today at ' + b.time + ' (' + serviceLabel(b) + '). Unit 102, 9385 120 St, Delta, BC. Need to change or cancel? Call (778) 344-2550.' + (hasBeardPerm(b) ? '' : ' Book online: ajayhaircut.com.');
  const row = (label, value) => '<div style="padding:7px 0;border-bottom:1px solid #eeeeF1;font-size:15px;"><span style="color:#8a8f9c;">' + label + ':</span> <b style="color:#17171c;">' + esc(value) + '</b></div>';
  const rows = row('Service', serviceLabel(b)) + row('Date', b.date) + row('Time', b.time);
  const html = '<div style="margin:0;padding:24px;background:#f4f4f6;font-family:Arial,Helvetica,sans-serif;">'
    + '<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e6e6ea;">'
    + '<div style="background:#101014;padding:22px 26px;">'
    + '<div style="color:#c9a227;font-size:11px;font-weight:700;letter-spacing:3px;">APPOINTMENT REMINDER</div>'
    + '<div style="color:#ffffff;font-size:22px;font-weight:700;margin-top:6px;">See you soon, ' + esc(first) + '</div></div>'
    + '<div style="padding:20px 26px 24px;">' + rows
    + '<p style="color:#55555e;font-size:15px;line-height:1.6;margin:16px 0 0;">Unit 102, 9385 120 St, Delta, BC<br>Need to change or cancel? Call <b>(778) 344-2550</b>.' + (hasBeardPerm(b) ? '' : ' Book online: <b>ajayhaircut.com</b>') + '</p>'
    + '</div></div></div>';
  return sendEmail(b.email, subject, text, html);
}

async function checkReminders() {
  if (reminderCheckRunning) return;
  reminderCheckRunning = true;
  try {
    const now = Date.now();
    const bookings = loadBookings();
    let changed = false;
    for (const b of bookings) {
      if (b.status !== 'booked' || b.blockedSlot || b.reminderSentAt) continue;
      if (!b.phone && !b.email) continue;
      const diff = shopInstant(b.date, b.time) - now;
      if (diff > 0 && diff <= 2 * 60 * 60 * 1000) {
        const first = String(b.name || '').trim().split(/\s+/)[0] || 'there';
        console.log('Sending reminder for booking', b.id, b.date, b.time);
        // Reminders go out on BOTH channels: text and email.
        let ok = false;
        if (b.phone && SMS_ENABLED) {
          ok = (await sendSms(normalizePhone(b.phone),
            'Ajay Haircut reminder: Hi ' + shortName(first) + ', your appointment is coming up\nDate: ' + b.date + '\nTime: ' + b.time + '\nService: ' + serviceLabel(b) + '\nUnit 102, 9385 120 St, Delta, BC. Change/cancel: (778) 344-2550' + (hasBeardPerm(b) ? '. Please do not reply to this text.' : '. Book online: ajayhaircut.com. Please do not reply to this text.'))) || ok;
        }
        if (b.email) ok = (await sendReminderEmail(b)) || ok;
        if (ok) { b.reminderSentAt = new Date().toISOString(); changed = true; }
      }
    }
    if (changed) saveBookings(bookings);
  } catch (e) { console.error('Reminder check failed:', e.message); }
  reminderCheckRunning = false;
}

const PUBLIC_DIR = path.join(__dirname, 'public');

const SERVICES = [
  'Haircut & Beard', 'Beard Trim and Threading', 'Beard Trim', "Men's Haircut", 'Face Scrub',
  'Head Massage', 'Beard Perm', 'Hair Perm', "Men's Facial", 'Phone / Walk-in',
];

// Display durations in minutes (shown in the owner dashboard, like the old site).
const DURATIONS = {
  "Men's Haircut": 30, 'Head Massage': 15, 'Skin Fade': 30, 'Beard Trim': 15, 'Beard Trim and Threading': 30, 'Haircut & Beard': 45,
  'Face Scrub': 15, 'Styling / Wash': 20, 'Hair Perm': 30, 'Beard Perm': 30, "Men's Facial": 45, 'Phone / Walk-in': 30,
};

// Bookable slots: 9:00 AM to 8:00 PM, every 15 minutes. Last slot = 8:00 PM.
// The owner's dashboard gets one extra hour at the start (from 8:00 AM) so
// he can book early appointments by phone; online customers never see those.
function allSlots(startHour = 9) {
  const slots = [];
  for (let mins = startHour * 60; mins <= 20 * 60; mins += 15) {
    const h24 = Math.floor(mins / 60), m = mins % 60;
    const ampm = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    slots.push(`${h12}:${String(m).padStart(2, '0')} ${ampm}`);
  }
  return slots;
}

// ---------- Storage ----------
// Permanent storage in Postgres when DATABASE_URL is set (Neon), with an
// in-memory cache so the request handlers stay synchronous. Falls back to
// local JSON files when DATABASE_URL is not set (local development), or if
// the database cannot be reached at startup.
const DATA_FILE = path.join(__dirname, 'data', 'bookings.json');
const BLOCKED_FILE = path.join(__dirname, 'data', 'blocked.json');
const WAITLIST_FILE = path.join(__dirname, 'data', 'waitlist.json');
const CLIENTS_FILE = path.join(__dirname, 'data', 'clients.json');
let pool = null;
if (process.env.DATABASE_URL) {
  try { pool = new (require('pg').Pool)({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } }); }
  catch (e) { console.error('Postgres disabled:', e.message); pool = null; }
}
const cache = { bookings: null, blocked: null, waitlist: null, clients: null };
function readJsonFile(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; } }
function writeJsonFile(file, list) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list, null, 2));
}
let persistChain = Promise.resolve();
function persist(key, list) {
  if (!pool) return;
  persistChain = persistChain.then(async () => {
    try {
      await pool.query('INSERT INTO store (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(list)]);
    } catch (e) { console.error('Store persist failed:', e.message); }
  });
}
function loadBookings() { return cache.bookings || []; }
function saveBookings(list) {
  cache.bookings = list;
  if (pool) persist('bookings', list); else writeJsonFile(DATA_FILE, list);
}
function loadBlocked() { return cache.blocked || []; }
function saveBlocked(list) {
  cache.blocked = list;
  if (pool) persist('blocked', list); else writeJsonFile(BLOCKED_FILE, list);
}
function loadWaitlist() { return cache.waitlist || []; }
function saveWaitlist(list) {
  cache.waitlist = list;
  if (pool) persist('waitlist', list); else writeJsonFile(WAITLIST_FILE, list);
}
// Client photos, keyed by normalized phone number: { photo, name, updatedAt }.
// Photos arrive already resized by the dashboard (max ~900px JPEG), so each
// entry is a few hundred KB at most.
function loadClients() { return cache.clients || {}; }
function saveClients(map) {
  cache.clients = map;
  if (pool) persist('clients', map); else writeJsonFile(CLIENTS_FILE, map);
}
async function initStore() {
  if (pool) {
    try {
      await pool.query('CREATE TABLE IF NOT EXISTS store (key TEXT PRIMARY KEY, value JSONB NOT NULL)');
      const rows = await pool.query("SELECT key, value FROM store WHERE key IN ('bookings', 'blocked', 'waitlist', 'clients')");
      const found = {};
      for (const r of rows.rows) found[r.key] = r.value;
      cache.bookings = Array.isArray(found.bookings) ? found.bookings : readJsonFile(DATA_FILE);
      cache.blocked = Array.isArray(found.blocked) ? found.blocked : readJsonFile(BLOCKED_FILE);
      cache.waitlist = Array.isArray(found.waitlist) ? found.waitlist : readJsonFile(WAITLIST_FILE);
      const cj = readJsonFile(CLIENTS_FILE);
      cache.clients = (found.clients && typeof found.clients === 'object' && !Array.isArray(found.clients)) ? found.clients
        : (cj && typeof cj === 'object' && !Array.isArray(cj) ? cj : {});
      if (found.bookings === undefined && cache.bookings.length) persist('bookings', cache.bookings);
      if (found.blocked === undefined && cache.blocked.length) persist('blocked', cache.blocked);
      console.log('Storage: Postgres connected,', cache.bookings.length, 'bookings loaded.');
      return;
    } catch (e) {
      console.error('Postgres init failed, falling back to files:', e.message);
      pool = null;
    }
  }
  cache.bookings = readJsonFile(DATA_FILE);
  cache.blocked = readJsonFile(BLOCKED_FILE);
  cache.waitlist = readJsonFile(WAITLIST_FILE);
  const cj2 = readJsonFile(CLIENTS_FILE);
  cache.clients = (cj2 && typeof cj2 === 'object' && !Array.isArray(cj2)) ? cj2 : {};
}
function slotMinutes(t) {
  const m = String(t).match(/^(\d+):(\d+) (AM|PM)$/);
  if (!m) return 0;
  let h = parseInt(m[1], 10) % 12;
  if (m[3] === 'PM') h += 12;
  return h * 60 + parseInt(m[2], 10);
}

function slotLabel(mins) {
  const h24 = Math.floor(mins / 60), m = mins % 60;
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}
// The time a booking occupies: its service duration, so a 45-minute
// Haircut & Beard at 9:00 AM blocks 9:00, 9:15 and 9:30 and the next
// appointment can only start at 9:45. Blocked slots occupy only their
// own 15 minutes.
function bookingSpan(b) {
  const start = slotMinutes(b.time);
  const dur = b.blockedSlot ? (b.blockMinutes || 15) : totalDuration(b);
  return { start, end: start + dur };
}
// A booking can hold several services at once (e.g. Haircut & Beard plus a
// Facial): the appointment lasts the sum of their durations. Older bookings
// only have the single `service` string; newer ones also carry `services`.
function serviceListOf(b) {
  if (b && Array.isArray(b.services) && b.services.length) return b.services;
  return b && b.service ? [b.service] : [];
}
function totalDuration(b) {
  const list = serviceListOf(b);
  if (!list.length) return 30;
  return list.reduce((sum, s) => sum + (DURATIONS[s] || 30), 0) * personsOf(b);
}
// Validate a requested service selection (array, or a single string for
// older callers). Returns the cleaned list, or null if any entry is unknown.
function parseServiceList(raw) {
  const arr = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  const list = [...new Set(arr.map(s => String(s)))];
  if (list.some(s => !SERVICES.includes(s))) return null;
  return list;
}
function spansOverlap(aStart, aEnd, b) {
  const s = bookingSpan(b);
  return aStart < s.end && s.start < aEnd;
}
function takenSlots(date) {
  const taken = new Set();
  for (const b of loadBookings()) {
    // 'pending' = a perm booking waiting for its deposit — it holds its slot.
    if (b.date !== date || (b.status !== 'booked' && b.status !== 'pending')) continue;
    const { start, end } = bookingSpan(b);
    for (let m = start; m < end; m += 15) taken.add(slotLabel(m));
  }
  return [...taken];
}
function adminToken() {
  return crypto.createHmac('sha256', ADMIN_PASSWORD).update('ajayhaircut-admin-v1').digest('hex');
}
function isAuthed(req) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  if (!t) return false;
  const a = Buffer.from(t), b = Buffer.from(adminToken());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain', '.xml': 'application/xml', '.ico': 'image/x-icon' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  // ---------- API ----------
  if (url.pathname === '/api/availability' && req.method === 'GET') {
    const date = url.searchParams.get('date') || '';
    const taken = takenSlots(date);
    // Booked spans (start/end in minutes) let the booking form grey out any
    // start time whose service duration would run into the next appointment.
    const spans = loadBookings()
      .filter(b => b.date === date && (b.status === 'booked' || b.status === 'pending'))
      .map(b => { const s = bookingSpan(b); return { start: s.start, end: s.end }; });
    const sn = shopNow();
    return sendJson(res, 200, { date, slots: allSlots(), taken, spans, blocked: loadBlocked().includes(date), today: sn.date, nowMinutes: sn.minutes });
  }

  // Stripe calls this when a checkout finishes or expires. The raw body is
  // needed for the signature check. A payment is only ever confirmed after
  // re-reading the session from Stripe itself, so a forged call cannot
  // fake a paid deposit.
  if (url.pathname === '/api/stripe/webhook' && req.method === 'POST') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    if (STRIPE_WEBHOOK_SECRET) {
      const parts = {};
      for (const p of String(req.headers['stripe-signature'] || '').split(',')) { const i = p.indexOf('='); if (i > 0) parts[p.slice(0, i)] = p.slice(i + 1); }
      const expected = crypto.createHmac('sha256', STRIPE_WEBHOOK_SECRET).update(String(parts.t || '') + '.' + raw.toString('utf8')).digest('hex');
      const a = Buffer.from(expected), bb = Buffer.from(String(parts.v1 || ''));
      if (!parts.t || a.length !== bb.length || !crypto.timingSafeEqual(a, bb)) return sendJson(res, 400, { error: 'Bad signature.' });
    }
    let event = {};
    try { event = JSON.parse(raw.toString('utf8')); } catch { return sendJson(res, 400, { error: 'Bad payload.' }); }
    const obj = (event.data && event.data.object) || {};
    if (depositEnabled() && (event.type === 'checkout.session.completed' || event.type === 'checkout.session.expired')) {
      const list = loadBookings();
      const bk = list.find(x => x.depositSessionId && x.depositSessionId === obj.id)
        || list.find(x => obj.metadata && obj.metadata.bookingId && x.id === obj.metadata.bookingId);
      if (bk && bk.status === 'pending' && bk.depositStatus === 'pending') {
        if (event.type === 'checkout.session.completed') {
          try { const s = await stripeApi('GET', 'checkout/sessions/' + obj.id); if (s.payment_status === 'paid') confirmDepositPaid(list, bk, s); }
          catch (e) { console.error('Webhook confirm failed:', e.message); }
        } else {
          expirePendingDeposit(list, bk);
        }
      }
    }
    return sendJson(res, 200, { received: true });
  }

  // The page the customer returns to after Stripe polls this to learn the
  // outcome; it also confirms the booking on the spot when Stripe says the
  // deposit is paid, and releases the slot when the customer backed out.
  if (url.pathname === '/api/deposit/status' && req.method === 'GET') {
    const sid = url.searchParams.get('session_id') || '';
    const list = loadBookings();
    const bk = list.find(x => x.depositSessionId && x.depositSessionId === sid);
    if (!bk) return sendJson(res, 404, { error: 'Booking not found.' });
    if (bk.status === 'pending' && bk.depositStatus === 'pending' && depositEnabled()) {
      try {
        const s = await stripeApi('GET', 'checkout/sessions/' + sid);
        if (s.payment_status === 'paid') confirmDepositPaid(list, bk, s);
        else if (s.status === 'expired' || url.searchParams.get('release') === '1') expirePendingDeposit(list, bk);
      } catch (e) { console.error('Deposit status check failed:', e.message); }
    }
    return sendJson(res, 200, {
      status: bk.status, depositStatus: bk.depositStatus || 'none',
      booking: { name: bk.name, service: bk.service, services: serviceListOf(bk), date: bk.date, time: bk.time },
    });
  }

  if (url.pathname === '/api/telnyx-inbound' && req.method === 'POST') {
    const b = await readBody(req);
    try {
      const p = (b.data && b.data.payload) || {};
      if (b.data && b.data.event_type === 'message.received' && p.direction === 'inbound') {
        const from = (p.from && p.from.phone_number) || '';
        const text = String(p.text || '').slice(0, 500);
        if (from && text) await sendSms('+17783442550', 'Customer reply from ' + from + ': ' + text);
      }
    } catch (e) { console.error('Telnyx inbound forward failed:', e.message); }
    return sendJson(res, 200, { received: true });
  }

  if (url.pathname === '/api/bookings' && req.method === 'POST') {
    const b = await readBody(req);
    const { name, phone, date, time } = b;
    const email = String(b.email || '').trim().slice(0, 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return sendJson(res, 400, { error: 'That email address does not look right.' });
    let svcList = parseServiceList(b.services !== undefined ? b.services : b.service);
    if (svcList === null) return sendJson(res, 400, { error: 'Unknown service.' });
    if (b.blockTime && svcList.length === 0) svcList = ['Phone / Walk-in'];
    if ((!name && !b.blockTime) || svcList.length === 0 || !date || !time) return sendJson(res, 400, { error: 'Name, service, date and time are required.' });
    const service = svcList.join(' + ');
    const authed = isAuthed(req);
    if (!authed && !b.blockTime) {
      const digits = String(phone || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
      if (digits.length !== 10) return sendJson(res, 400, { error: 'A valid 10-digit phone number is required.' });
      if (!email) return sendJson(res, 400, { error: 'An email address is required for your booking confirmation.' });
    }
    if (!(authed ? allSlots(8) : allSlots()).includes(time)) return sendJson(res, 400, { error: 'That time is not bookable.' });
    // Online customers cannot book a time that has already passed today
    // (shop time). Dashboard bookings are the owner's own and stay flexible.
    if (!authed) { const sn = shopNow(); if (date === sn.date && slotMinutes(time) <= sn.minutes) return sendJson(res, 400, { error: 'That time has already passed. Please pick a later time.' }); }
    // Beard Perm (beard curling) online bookings stop at 6:30 PM — 6:30 PM
    // is the last online start time (his rule, 2026-12-05). Dashboard
    // bookings are his own and stay flexible at any time.
    if (!authed && svcList.includes('Beard Perm') && slotMinutes(time) > 18 * 60 + 30)
      return sendJson(res, 400, { error: 'Beard Perm appointments are available until 6:30 PM only. Please pick a time at or before 6:30 PM, or call (778) 344-2550.' });
    // A dashboard perm booking can ask the customer for the deposit by text
    // link — that needs a phone number to send the link to.
    if (authed && b.askDeposit === true && needsDeposit(svcList) && !normalizePhone(phone)) return sendJson(res, 400, { error: 'A phone number is needed to text the deposit link.' });
    const d = new Date(date + 'T12:00:00');
    if (d.getDay() === 2) return sendJson(res, 400, { error: 'We are closed on Tuesdays.' });
    if (loadBlocked().includes(date)) return sendJson(res, 400, { error: 'We are closed on this day. Please pick another day.' });
    const bookings = loadBookings();
    // One appointment per phone number per day for online bookings: the
    // same number cannot book a second appointment on the same day.
    // Dashboard bookings are the owner's own entries and stay flexible.
    if (!authed && !b.blockTime) {
      const np = normalizePhone(phone);
      if (np && bookings.some(x => x.date === date && !x.blockedSlot && (x.status === 'booked' || x.status === 'pending') && normalizePhone(x.phone) === np))
        return sendJson(res, 409, { error: 'This phone number already has an appointment on this day. To book another appointment, please call (778) 344-2550.' });
    }
    let blockMinutes = null;
    if (b.blockTime) {
      const bm = parseInt(b.blockMinutes, 10);
      blockMinutes = (bm >= 15 && bm <= 720 && bm % 15 === 0) ? bm : 15;
    }
    const persons = (authed && !b.blockTime) ? personsOf(b) : 1;
    const nStart = slotMinutes(time);
    const nEnd = nStart + (b.blockTime ? blockMinutes : totalDuration({ services: svcList, persons }));
    if (bookings.some(x => x.date === date && (x.status === 'booked' || x.status === 'pending') && spansOverlap(nStart, nEnd, x)))
      return sendJson(res, 409, { error: 'That time overlaps an existing booking. Please pick another time.' });
    const booking = {
      id: crypto.randomUUID(), name: b.blockTime ? 'Blocked' : String(name).slice(0, 80),
      phone: String(phone || '').slice(0, 30), email, service, services: svcList, date, time,
      notes: String(b.notes || '').slice(0, 300), blockedSlot: !!b.blockTime, blockMinutes, persons,
      source: authed ? 'dashboard' : 'online', smsConsent: authed ? !!b.smsConsent : true, status: 'booked', createdAt: new Date().toISOString(),
    };
    bookings.push(booking);
    // Perm bookings wait for their $20 Stripe deposit before they are
    // confirmed: the booking is saved as 'pending' (holding its slot for
    // 30 minutes) and no confirmations go out until the deposit is paid.
    // Online bookings always ask; dashboard bookings ask only when the
    // owner ticked the deposit option, and then the payment link is
    // texted to the customer. If Stripe cannot be reached, the booking
    // is confirmed without a deposit rather than lost.
    if (!b.blockTime && depositEnabled() && needsDeposit(svcList) && (!authed || b.askDeposit === true)) {
      booking.status = 'pending';
      booking.depositStatus = 'pending';
      booking.depositAmount = DEPOSIT_CENTS * persons;
      booking.depositCreatedAt = new Date().toISOString();
      try {
        const session = await createDepositSession(booking);
        booking.depositSessionId = session.id;
        saveBookings(bookings);
        if (authed) { sendDepositLink(booking, session.url); return sendJson(res, 201, { ok: true, depositLinkSent: true, booking }); }
        return sendJson(res, 201, { ok: true, depositRequired: true, checkoutUrl: session.url, booking });
      } catch (e) {
        console.error('Deposit session failed — confirming without deposit:', e.message);
        booking.status = 'booked';
        booking.depositStatus = 'none';
        delete booking.depositCreatedAt;
      }
    }
    saveBookings(bookings);
    sendBookingEmails(booking, authed);
    sendBookingTexts(booking, authed);
    return sendJson(res, 201, { ok: true, booking });
  }

  if (url.pathname === '/api/login' && req.method === 'POST') {
    const { password } = await readBody(req);
    if (password !== ADMIN_PASSWORD) return sendJson(res, 401, { error: 'Wrong password.' });
    return sendJson(res, 200, { token: adminToken() });
  }

  if (url.pathname === '/api/bookings' && req.method === 'GET') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const sorted = loadBookings().sort((a, b) => (a.date + String(slotMinutes(a.time)).padStart(4, '0')).localeCompare(b.date + String(slotMinutes(b.time)).padStart(4, '0')));
    return sendJson(res, 200, { bookings: sorted, durations: DURATIONS, services: SERVICES, slots: allSlots(8) });
  }

  if (url.pathname === '/api/blocked' && req.method === 'GET') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    return sendJson(res, 200, { blocked: loadBlocked() });
  }
  if (url.pathname === '/api/blocked' && req.method === 'POST') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const { date } = await readBody(req);
    if (!date) return sendJson(res, 400, { error: 'Date is required.' });
    const blocked = loadBlocked();
    if (!blocked.includes(date)) { blocked.push(date); saveBlocked(blocked); }
    return sendJson(res, 200, { ok: true, blocked });
  }
  const unblockMatch = url.pathname.match(/^\/api\/blocked\/(.+)$/);
  if (unblockMatch && req.method === 'DELETE') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const blocked = loadBlocked().filter(d => d !== unblockMatch[1]);
    saveBlocked(blocked);
    return sendJson(res, 200, { ok: true, blocked });
  }

  const putMatch = url.pathname.match(/^\/api\/bookings\/(.+)$/);
  if (putMatch && req.method === 'PUT') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const b = await readBody(req);
    const bookings = loadBookings();
    const idx = bookings.findIndex(x => x.id === putMatch[1]);
    if (idx === -1) return sendJson(res, 404, { error: 'Booking not found.' });
    const cur = bookings[idx];
    const next = {
      blockedSlot: b.blockTime !== undefined ? !!b.blockTime : !!cur.blockedSlot,
      blockMinutes: cur.blockMinutes || null,
      name: b.name !== undefined ? String(b.name).slice(0, 80) : cur.name,
      phone: b.phone !== undefined ? String(b.phone).slice(0, 30) : cur.phone,
      email: b.email !== undefined ? String(b.email).trim().slice(0, 120) : (cur.email || ''),
      notes: b.notes !== undefined ? String(b.notes).slice(0, 300) : (cur.notes || ''),
      service: b.service !== undefined ? b.service : cur.service,
      services: Array.isArray(cur.services) ? cur.services : undefined,
      date: b.date !== undefined ? b.date : cur.date,
      time: b.time !== undefined ? b.time : cur.time,
      persons: b.persons !== undefined ? personsOf(b) : personsOf(cur),
    };
    if (b.services !== undefined || b.service !== undefined) {
      const list = parseServiceList(b.services !== undefined ? b.services : b.service);
      if (list === null) return sendJson(res, 400, { error: 'Unknown service.' });
      if (list.length) { next.services = list; next.service = list.join(' + '); }
    }
    if (!Array.isArray(next.services)) next.services = next.service ? [next.service] : [];
    if (next.blockedSlot) {
      next.name = 'Blocked';
      if (b.blockMinutes !== undefined) {
        const bm = parseInt(b.blockMinutes, 10);
        next.blockMinutes = (bm >= 15 && bm <= 720 && bm % 15 === 0) ? bm : (cur.blockMinutes || 15);
      } else if (!next.blockMinutes) next.blockMinutes = 15;
    } else next.blockMinutes = null;
    if (next.blockedSlot) next.persons = 1;
    if ((!next.name && !next.blockedSlot) || !next.service || !next.date || !next.time) return sendJson(res, 400, { error: 'Name, service, date and time are required.' });
    if (!allSlots(8).includes(next.time)) return sendJson(res, 400, { error: 'That time is not bookable.' });
    const d = new Date(next.date + 'T12:00:00');
    if (d.getDay() === 2) return sendJson(res, 400, { error: 'We are closed on Tuesdays.' });
    if (loadBlocked().includes(next.date)) return sendJson(res, 400, { error: 'That day is blocked.' });
    // Overlap is only enforced when the booking actually moves or changes
    // service — older bookings may already overlap and must stay editable.
    if (next.date !== cur.date || next.time !== cur.time || next.service !== cur.service || next.persons !== personsOf(cur) || next.blockedSlot !== !!cur.blockedSlot || (next.blockMinutes || null) !== (cur.blockMinutes || null)) {
      const nStart = slotMinutes(next.time);
      const nEnd = nStart + (next.blockedSlot ? (next.blockMinutes || 15) : totalDuration(next));
      if (bookings.some(x => x.id !== cur.id && x.date === next.date && (x.status === 'booked' || x.status === 'pending') && spansOverlap(nStart, nEnd, x)))
        return sendJson(res, 409, { error: 'That slot is already taken.' });
    }
    const oldDate = cur.date, oldTime = cur.time, oldService = serviceLabel(cur), oldList = serviceListOf(cur).slice(), oldPersons = personsOf(cur);
    Object.assign(cur, next);
    const moved = oldDate !== cur.date || oldTime !== cur.time;
    const svcChanged = JSON.stringify([...serviceListOf(cur)].sort()) !== JSON.stringify([...oldList].sort()) || personsOf(cur) !== oldPersons;
    if ((moved || svcChanged) && cur.status === 'booked' && !cur.blockedSlot) {
      if (moved) {
        cur.reminderSentAt = null; // re-arm the 2-hour reminder for the new slot
        sendRescheduleNotice(cur, oldDate, oldTime, oldList);
      } else {
        // Service-only change (same date/time): the customer still gets an
        // update notice — plus the Beard Perm prep instructions when the
        // new services newly include a Beard Perm.
        sendUpdateNotice(cur, oldService, oldList);
      }
    }
    saveBookings(bookings);
    return sendJson(res, 200, { ok: true, booking: cur });
  }

  // ---------- Waitlist ----------
  // Public join: name + phone + service + date + preferred time. One entry
  // per phone number per day. The dashboard reads and removes entries.
  if (url.pathname === '/api/waitlist' && req.method === 'POST') {
    const b = await readBody(req);
    const name = String(b.name || '').trim();
    const date = String(b.date || '');
    const time = String(b.time || '');
    const svcList = parseServiceList(b.services !== undefined ? b.services : b.service);
    if (svcList === null || svcList.length === 0) return sendJson(res, 400, { error: 'Please choose a service first.' });
    if (!name) return sendJson(res, 400, { error: 'Please enter your name first.' });
    const np = normalizePhone(b.phone);
    if (!np) return sendJson(res, 400, { error: 'A valid 10-digit phone number is required for the waitlist.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !allSlots().includes(time)) return sendJson(res, 400, { error: 'Please pick a date and your preferred time.' });
    const d = new Date(date + 'T12:00:00');
    if (d.getDay() === 2) return sendJson(res, 400, { error: 'We are closed on Tuesdays.' });
    if (loadBlocked().includes(date)) return sendJson(res, 400, { error: 'We are closed on this day. Please pick another day.' });
    const todayStr = shopNow().date;
    const list = loadWaitlist().filter(w => w.date >= todayStr);
    if (list.some(w => w.date === date && normalizePhone(w.phone) === np))
      return sendJson(res, 409, { error: 'You are already on the waitlist for this day — we will text you if a spot opens up.' });
    const entry = {
      id: crypto.randomUUID(), name: name.slice(0, 80), phone: String(b.phone || '').slice(0, 30),
      service: svcList.join(' + '), services: svcList, date, time,
      createdAt: new Date().toISOString(), notifiedFor: [],
    };
    list.push(entry);
    saveWaitlist(list);
    return sendJson(res, 201, { ok: true, entry });
  }

  if (url.pathname === '/api/waitlist' && req.method === 'GET') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const date = url.searchParams.get('date') || '';
    const todayStr = shopNow().date;
    const list = loadWaitlist().filter(w => w.date >= todayStr && (!date || w.date === date));
    return sendJson(res, 200, { waitlist: list });
  }

  const wlDelMatch = url.pathname.match(/^\/api\/waitlist\/(.+)$/);
  if (wlDelMatch && req.method === 'DELETE') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const list = loadWaitlist();
    const idx = list.findIndex(w => w.id === wlDelMatch[1]);
    if (idx === -1) return sendJson(res, 404, { error: 'Not found.' });
    list.splice(idx, 1);
    saveWaitlist(list);
    return sendJson(res, 200, { ok: true });
  }

  // Client photos (dashboard only): saved per phone number so a returning
  // customer is recognizable on their next booking.
  if (url.pathname === '/api/clients/photo' && req.method === 'POST') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const b = await readBody(req);
    const np = normalizePhone(b.phone || '');
    if (!np) return sendJson(res, 400, { error: 'A valid phone number is required.' });
    if (typeof b.photo !== 'string' || !b.photo.startsWith('data:image/jpeg;base64,') || b.photo.length > 900000) {
      return sendJson(res, 400, { error: 'Photo missing or too large.' });
    }
    const clients = loadClients();
    clients[np] = { photo: b.photo, name: String(b.name || ''), updatedAt: new Date().toISOString() };
    saveClients(clients);
    return sendJson(res, 200, { ok: true, phone: np });
  }

  if (url.pathname === '/api/clients/photo' && req.method === 'DELETE') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const b = await readBody(req);
    const np = normalizePhone(b.phone || '');
    if (!np) return sendJson(res, 400, { error: 'A valid phone number is required.' });
    const clients = loadClients();
    delete clients[np];
    saveClients(clients);
    return sendJson(res, 200, { ok: true });
  }

  if (url.pathname === '/api/clients/photos' && req.method === 'POST') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const b = await readBody(req);
    const clients = loadClients();
    const photos = {};
    for (const raw of (Array.isArray(b.phones) ? b.phones : [])) {
      const np = normalizePhone(String(raw || ''));
      if (np && clients[np] && clients[np].photo) photos[np] = clients[np].photo;
    }
    return sendJson(res, 200, { photos });
  }

  const reviewMatch = url.pathname.match(/^\/api\/bookings\/(.+)\/review$/);
  if (reviewMatch && req.method === 'POST') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const bookings = loadBookings();
    const bk = bookings.find(x => x.id === reviewMatch[1]);
    if (!bk) return sendJson(res, 404, { error: 'Booking not found.' });
    if (bk.blockedSlot) return sendJson(res, 400, { error: 'Not a customer booking.' });
    if (bk.reviewSentAt) return sendJson(res, 409, { error: 'Review request already sent to this customer.' });
    const channel = await sendReviewRequest(bk);
    if (!channel) return sendJson(res, 400, { error: 'Could not send \u2014 this customer has no phone number or email on file.' });
    bk.reviewSentAt = new Date().toISOString();
    bk.reviewChannel = channel;
    saveBookings(bookings);
    return sendJson(res, 200, { ok: true, channel, booking: bk });
  }

  const statusMatch = url.pathname.match(/^\/api\/bookings\/(.+)\/status$/);
  if (statusMatch && req.method === 'POST') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const b = await readBody(req);
    if (!['booked', 'cancelled', 'completed'].includes(b.status)) return sendJson(res, 400, { error: 'Bad status.' });
    const bookings = loadBookings();
    const bk = bookings.find(x => x.id === statusMatch[1]);
    if (!bk) return sendJson(res, 404, { error: 'Booking not found.' });
    const wasStatus = bk.status;
    bk.status = b.status;
    if (b.status === 'cancelled' && wasStatus === 'booked') await settleDepositOnCancel(bk);
    saveBookings(bookings);
    if (b.status === 'cancelled' && wasStatus !== 'cancelled' && wasStatus !== 'pending') sendCancellationNotice(bk);
    if (b.status === 'cancelled' && wasStatus !== 'cancelled') notifyWaitlist(bk);
    return sendJson(res, 200, { ok: true, booking: bk });
  }

  const delMatch = url.pathname.match(/^\/api\/bookings\/(.+)$/);
  if (delMatch && req.method === 'DELETE') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const bookings = loadBookings();
    const idx = bookings.findIndex(b => b.id === delMatch[1]);
    if (idx === -1) return sendJson(res, 404, { error: 'Booking not found.' });
    const wasDelStatus = bookings[idx].status;
    if (wasDelStatus === 'booked') await settleDepositOnCancel(bookings[idx]);
    bookings[idx].status = 'cancelled';
    saveBookings(bookings);
    if (wasDelStatus !== 'cancelled' && wasDelStatus !== 'pending') sendCancellationNotice(bookings[idx]);
    if (wasDelStatus !== 'cancelled') notifyWaitlist(bookings[idx]);
    return sendJson(res, 200, { ok: true });
  }

  // Bulk greeting (owner only): clients from a date range, deduplicated so
  // each client gets ONE message. Clients with an email get email only;
  // clients with only a phone number get a text. mode 'count' sends nothing.
  if (url.pathname === '/api/admin/greeting' && req.method === 'POST') {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Login required.' });
    const b = await readBody(req);
    const from = String(b.from || '2026-11-01').slice(0, 10);
    const to = String(b.to || '2026-12-31').slice(0, 10);
    const rows = loadBookings().filter(x => x.date >= from && x.date <= to && x.status !== 'cancelled' && !x.blockedSlot);
    const emailOf = x => { const e = String(x.email || '').trim().toLowerCase(); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e !== OWNER_EMAIL.toLowerCase() ? e : ''; };
    const phoneOf = x => { const p = String(x.phone || '').replace(/\D/g, '').slice(-10); return p.length === 10 && p !== '7783442550' ? p : ''; };
    // Group bookings into clients: same email or same phone = same client.
    const parent = rows.map((_, i) => i);
    const find = x => parent[x] === x ? x : (parent[x] = find(parent[x]));
    const seen = {};
    rows.forEach((x, i) => {
      for (const k of [emailOf(x) ? 'e:' + emailOf(x) : '', phoneOf(x) ? 'p:' + phoneOf(x) : '']) {
        if (!k) continue;
        if (k in seen) { const a = find(i), c = find(seen[k]); if (a !== c) parent[a] = c; }
        else seen[k] = i;
      }
    });
    const clients = {};
    rows.forEach((x, i) => {
      const r = find(i);
      clients[r] = clients[r] || { email: '', phone: '' };
      if (emailOf(x)) clients[r].email = emailOf(x);
      if (phoneOf(x)) clients[r].phone = phoneOf(x);
    });
    const list = Object.values(clients);
    const emailGroup = list.filter(c => c.email);
    const textGroup = list.filter(c => !c.email && c.phone);
    const counts = { bookings: rows.length, clients: list.length, emailClients: emailGroup.length, textOnlyClients: textGroup.length, noContact: list.filter(c => !c.email && !c.phone).length };
    if (b.mode !== 'send' && b.mode !== 'test') return sendJson(res, 200, { ok: true, counts });
    const subject = String(b.subject || 'Happy New Year 2027!').slice(0, 120);
    const text = String(b.text || '').slice(0, 1000);
    if (!text) return sendJson(res, 400, { error: 'Message text is required.' });
    const paras = text.split(/\n+/).filter(Boolean);
    const html = '<div style="background:#111;color:#f5eeda;max-width:520px;margin:0 auto;border-radius:16px;border:1px solid #c9a227;padding:28px 24px;text-align:center;font-family:Georgia,serif">'
      + '<img src="https://ajayhaircut.com/images/logo-email.png" width="120" alt="Ajay Haircut" style="display:block;margin:0 auto 12px">'
      + '<div style="font-size:13px;letter-spacing:3px;color:#c9a227">AJAY HAIRCUT</div>'
      + (paras[0] ? '<div style="font-size:32px;margin:14px 0 4px">&#10024; ' + esc(paras[0]) + ' &#10024;</div>' : '')
      + '<div style="width:64px;height:2px;background:#c9a227;margin:14px auto"></div>'
      + paras.slice(1).map(p => '<p style="font-family:Arial,sans-serif;font-size:16px;line-height:1.65;color:#eeeeee">' + esc(p) + '</p>').join('')
      + '<div style="margin-top:16px;font-family:Arial,sans-serif;font-size:13px;color:#999999">Book online: ajayhaircut.com</div>'
      + '<p style="font-family:Arial,sans-serif;font-size:12px;color:#888888">Ajay Haircut, Unit 102, 9385 120 St, Delta, BC. To stop receiving these emails, reply STOP.</p></div>';
    if (b.mode === 'test') { const ok = await sendEmail('Singhsukhpreet413@gmail.com', subject, text, html); const okText = await sendSms('+17783442550', text + ' Please do not reply to this text.'); return sendJson(res, 200, { ok: true, counts, testSent: ok, testTo: 'Singhsukhpreet413@gmail.com', testTextSent: okText }); }
    let emailsSent = 0, emailsFailed = 0, textsSent = 0, textsFailed = 0;
    if (b.channel !== 'text') for (const c of emailGroup) { (await sendEmail(c.email, subject, text, html)) ? emailsSent++ : emailsFailed++; }
    if (b.channel !== 'email') for (const c of textGroup) { (await sendSms(normalizePhone(c.phone), text + ' Please do not reply to this text.')) ? textsSent++ : textsFailed++; }
    return sendJson(res, 200, { ok: true, counts, emailsSent, emailsFailed, textsSent, textsFailed });
  }

  // ---------- Static ----------
  let file = url.pathname === '/' ? '/index.html' : url.pathname;
  if (file === '/admin') file = '/admin.html';
  if (file === '/beard-perm') file = '/beard-perm.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(file).replace(/^(\.\.[\/\\])+/, ''));
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(filePath);
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    // HTML pages must never be served from a stale phone/browser cache -
    // the booking form changes often and an old copy breaks bookings.
    if (ext === '.html') headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
    // Static media rarely changes: cache 30 days in the browser so repeat
    // visits do not re-download videos/posters (saves hosting bandwidth).
    // HTML above stays no-cache; bump ?v= in pages when media is replaced.
    else if (['.mp4', '.webm', '.jpg', '.jpeg', '.png', '.svg', '.ico'].includes(ext)) headers['Cache-Control'] = 'public, max-age=2592000, immutable';
    // Range support: iOS Safari refuses to play <video> without it.
    headers['Accept-Ranges'] = 'bytes';
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (m) {
        const start = m[1] ? parseInt(m[1], 10) : 0;
        const end = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
        if (start <= end && start < stat.size) {
          headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + stat.size;
          headers['Content-Length'] = end - start + 1;
          res.writeHead(206, headers);
          return fs.createReadStream(filePath, { start, end }).pipe(res);
        }
      }
      headers['Content-Range'] = 'bytes */' + stat.size;
      res.writeHead(416, headers);
      return res.end();
    }
    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  });
});

initStore().then(() => {
  server.listen(PORT, () => console.log(`Ajay Haircut site running on http://localhost:${PORT}`));
  checkReminders();
  checkDeposits();
  setInterval(() => { checkReminders(); checkDeposits(); }, 5 * 60 * 1000);
});
