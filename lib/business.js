// Safety Simplified's own running of the business, the way the Elevate portal runs the school:
//  - Today: what needs doing now, across money, packs, audits and emails.
//  - Money: payment requests with a pay-by-bank link (GoCardless, Tresor's own token), marked paid
//    automatically once GoCardless confirms the payment. Turnover figures are left blank for now.
//  - Outbox and Automations: emails are queued here and handed to the Google receiver (google/Code.gs,
//    action "mail"). Each automation has its own switch and they all start switched off.
// Variables: GC_ACCESS_TOKEN (Tresor's own), optional GC_ENV=sandbox, GC_WEBHOOK_SECRET (the webhook endpoint's
// secret; endpoint URL https://<domain>/webhooks/gocardless), PUBLIC_URL, GOOGLE_RECEIVER_URL/SECRET.
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const gc = require('./gocardless');
const google = require('./google');
const { INSPECTIONS_DUE } = require('./inspections');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS pay_requests (
  id SERIAL PRIMARY KEY,
  ref TEXT UNIQUE NOT NULL,
  client TEXT NOT NULL,
  contact TEXT,
  email TEXT,
  description TEXT NOT NULL,
  invoice_no TEXT,
  amount_pence INTEGER NOT NULL CHECK (amount_pence > 0),
  due_on DATE,
  status TEXT NOT NULL DEFAULT 'unpaid',
  paid_how TEXT,
  br_id TEXT,
  pay_url TEXT,
  payment_id TEXT,
  link_error TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ,
  checked_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS outbox (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ,
  UNIQUE (kind, ref)
);
CREATE TABLE IF NOT EXISTS automations (
  key TEXT PRIMARY KEY,
  on_ BOOLEAN NOT NULL DEFAULT FALSE,
  changed_by TEXT,
  changed_at TIMESTAMPTZ
);`;

// The switches. All start off: nothing is emailed to a client until someone turns it on.
const AUTOMATIONS = [
  ['pay_link', 'Payment request emails', 'When a payment request is made with an email address, email the client their pay-by-bank link.'],
  ['pay_reminder', 'Payment reminders', 'Remind the client 7 days after a payment request if it is still unpaid, and once more at 14 days.'],
  ['pay_thanks', 'Payment received', 'Thank the client once GoCardless confirms their payment (or it is marked paid here).'],
  ['pack_reminder', 'Policy pack reminders', 'Remind the signer 5 days after a policy pack was sent if it is still not signed, and once more at 12 days.'],
  ['ssip_reminder', 'SSIP renewal reminders', 'Email the client contact 60 days before their SSIP expires to start the renewal, and again at 30 days if it has not started.'],
];
const SIGN_OFF = 'Thanks,\nSafety Simplified Ltd';
const money = p => '£' + (p / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const first = n => String(n || '').trim().split(/\s+/)[0] || 'there';
const publicUrl = req => (process.env.PUBLIC_URL || (req ? `${req.protocol}://${req.get('host')}` : 'https://app.tresorhq.com')).replace(/\/+$/, '');

const templates = {
  pay_link: r => ({ subject: `Payment request from Safety Simplified${r.invoice_no ? `: invoice ${r.invoice_no}` : ''}`,
    body: `Hi ${first(r.contact)},\n\n${r.description}${r.invoice_no ? ` (invoice ${r.invoice_no})` : ''}: ${money(r.amount_pence)}${r.due_on ? `, due by ${ukDate(r.due_on)}` : ''}.\n\nYou can pay straight from your bank with this link. It takes a minute in your banking app and there is no card or fee:\n\n${r.pay_url}\n\n${SIGN_OFF}` }),
  pay_reminder: (r, n) => ({ subject: `Reminder: payment to Safety Simplified${r.invoice_no ? `, invoice ${r.invoice_no}` : ''}`,
    body: `Hi ${first(r.contact)},\n\nA ${n === 2 ? 'second ' : ''}friendly reminder that ${money(r.amount_pence)} for ${r.description}${r.invoice_no ? ` (invoice ${r.invoice_no})` : ''} is still to pay.\n\n${r.pay_url ? `You can pay from your bank here:\n\n${r.pay_url}\n\n` : ''}If you have already paid, thank you, and please ignore this.\n\n${SIGN_OFF}` }),
  pay_thanks: r => ({ subject: `Payment received, thank you${r.invoice_no ? `: invoice ${r.invoice_no}` : ''}`,
    body: `Hi ${first(r.contact)},\n\nThank you. We have received ${money(r.amount_pence)} for ${r.description}${r.invoice_no ? ` (invoice ${r.invoice_no})` : ''}.\n\n${SIGN_OFF}` }),
  pack_reminder: (p, link, n) => ({ subject: `${n === 2 ? 'Second reminder' : 'Reminder'}: ${p.company} policies to sign`,
    body: `Hi ${first(p.signer)},\n\nJust a reminder that your company policies for ${p.company} are ready to sign. It takes a few minutes and works on a phone:\n\n${link}\n\nOnce you sign, a copy comes straight back to us, so there is nothing to send.\n\n${SIGN_OFF}` }),
};
function ukDate(d) { const x = new Date(d); return x.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }); }

module.exports = function business(app, { db, user, needUser, wrap, clients }) {
  const on = async key => !!(await db.q('SELECT on_ FROM automations WHERE key = $1', [key])).rows[0]?.on_;

  // Queue one email. (kind, ref) is unique, so an automation never sends the same email twice.
  async function queue(kind, ref, to, { subject, body }) {
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return false;
    const r = await db.q('INSERT INTO outbox (kind, ref, to_email, subject, body) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (kind, ref) DO NOTHING RETURNING id', [kind, ref, to, subject, body]);
    return r.rows.length > 0;
  }
  // A reminder written earlier is dropped if, by the time it would go, it no longer applies (paid, signed, renewal started).
  async function stillWanted(m) {
    if (m.kind.startsWith('pay_reminder') || m.kind === 'pay_link') return !!(await db.q("SELECT 1 FROM pay_requests WHERE ref = $1 AND status = 'unpaid'", [m.ref])).rows[0];
    if (m.kind.startsWith('pack_reminder')) return !!(await db.q("SELECT 1 FROM policy_packs WHERE ref = $1 AND status <> 'signed'", [m.ref])).rows[0];
    if (m.kind.startsWith('ssip_reminder')) { const [id, exp] = m.ref.split(':'); return !!(await db.q("SELECT 1 FROM ssip WHERE id = $1 AND stage = 'current' AND expires_on = $2", [Number(id) || 0, exp])).rows[0]; }
    return true;
  }
  let sending = false;
  async function sendDue() {
    if (!google.ready() || sending) return;
    sending = true;
    try {
      const due = (await db.q("SELECT * FROM outbox WHERE status = 'waiting' ORDER BY id LIMIT 20")).rows;
      for (const m of due) {
        if (!(await stillWanted(m))) { await db.q("UPDATE outbox SET status = 'cancelled', error = 'No longer needed' WHERE id = $1", [m.id]); continue; }
        const g = await google.call({ action: 'mail', to: m.to_email, subject: m.subject, body: m.body });
        if (g.ok) await db.q("UPDATE outbox SET status = 'sent', sent_at = NOW(), error = NULL WHERE id = $1", [m.id]);
        else { await db.q('UPDATE outbox SET error = $2 WHERE id = $1', [m.id, String(g.error || 'Not sent').slice(0, 300)]); break; } // try again on the next round
      }
    } finally { sending = false; }
  }

  async function markPaid(r, how, paymentId) {
    const u = (await db.q("UPDATE pay_requests SET status = 'paid', paid_how = $2, payment_id = COALESCE($3, payment_id), paid_at = NOW() WHERE id = $1 AND status = 'unpaid' RETURNING *", [r.id, how, paymentId || null])).rows[0];
    if (u && u.email && (await on('pay_thanks'))) await queue('pay_thanks', u.ref, u.email, templates.pay_thanks(u));
    return u;
  }
  async function checkOne(r) {
    if (!r.br_id || r.status !== 'unpaid' || !gc.ready()) return r;
    const c = await gc.check(r.br_id);
    await db.q('UPDATE pay_requests SET checked_at = NOW() WHERE id = $1', [r.id]);
    if (c.state === 'paid') return (await markPaid(r, 'Pay by bank', c.paymentId)) || r;
    if (c.state === 'failed') await db.q("UPDATE pay_requests SET link_error = 'The bank payment failed or was cancelled. Make a new link, or mark it paid if they paid another way.' WHERE id = $1", [r.id]);
    return r;
  }
  // Every 5 minutes, and whenever GoCardless calls the webhook: look at every unpaid request with a link (last 90 days).
  async function sweep() {
    if (!gc.ready()) return;
    const rows = (await db.q("SELECT * FROM pay_requests WHERE status = 'unpaid' AND br_id IS NOT NULL AND created_at > NOW() - INTERVAL '90 days'")).rows;
    for (const r of rows) { try { await checkOne(r); } catch (e) { console.error('Payment check', r.ref, e.message); } }
  }

  // The automations that run on a timer: reminders.
  async function runAutomations() {
    if (await on('pay_reminder')) {
      const rows = (await db.q("SELECT *, EXTRACT(EPOCH FROM NOW() - created_at) / 86400 AS age FROM pay_requests WHERE status = 'unpaid' AND email IS NOT NULL AND created_at > NOW() - INTERVAL '60 days'")).rows;
      for (const r of rows) {
        if (r.age >= 14) await queue('pay_reminder_2', r.ref, r.email, templates.pay_reminder(r, 2));
        else if (r.age >= 7) await queue('pay_reminder_1', r.ref, r.email, templates.pay_reminder(r, 1));
      }
    }
    if (await on('pack_reminder')) {
      const rows = (await db.q("SELECT id, ref, token, company, signer, email, EXTRACT(EPOCH FROM NOW() - sent_at) / 86400 AS age FROM policy_packs WHERE status <> 'signed' AND email IS NOT NULL AND sent_at > NOW() - INTERVAL '60 days'")).rows;
      for (const p of rows) {
        const link = `${publicUrl()}/sign/${p.token}`;
        if (p.age >= 12) await queue('pack_reminder_2', p.ref, p.email, templates.pack_reminder(p, link, 2));
        else if (p.age >= 5) await queue('pack_reminder_1', p.ref, p.email, templates.pack_reminder(p, link, 1));
      }
    }
    for (const run of runners) await run();
    await sendDue();
  }
  const runners = [];

  // ---- GoCardless webhook: signed with GC_WEBHOOK_SECRET. It only says "look again"; the sweep does the checking.
  app.post('/webhooks/gocardless', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
    const secret = process.env.GC_WEBHOOK_SECRET || '';
    const sig = String(req.get('webhook-signature') || '');
    const want = crypto.createHmac('sha256', secret).update(req.body || Buffer.alloc(0)).digest('hex');
    if (!secret || sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return res.status(498).end();
    res.status(204).end();
    sweep().then(sendDue).catch(e => console.error('Webhook sweep', e.message));
  });

  // Where the client lands after paying in their banking app.
  app.get('/paid/:ref', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'paid.html')));
  app.get('/api/paid/:ref', wrap(async (req, res) => {
    let r = (await db.q('SELECT * FROM pay_requests WHERE ref = $1', [String(req.params.ref).toUpperCase()])).rows[0];
    if (!r) return res.status(404).json({ error: 'Not found.' });
    try { r = await checkOne(r); } catch (e) { /* the sweep will try again */ }
    res.json({ status: r.status, amount: money(r.amount_pence), description: r.description });
  }));

  // ---- staff side ----
  const LIST = 'id, ref, client, contact, email, description, invoice_no, amount_pence, due_on, status, paid_how, pay_url, link_error, created_by, created_at, paid_at, checked_at';
  app.get('/api/money', needUser, wrap(async (req, res) => {
    const rows = (await db.q(`SELECT ${LIST} FROM pay_requests ORDER BY (status = 'unpaid') DESC, created_at DESC LIMIT 300`)).rows;
    res.json({ gocardless: gc.ready(), clients: clients.map(c => c.name), requests: rows });
  }));
  app.post('/api/money', needUser, wrap(async (req, res) => {
    const b = req.body || {};
    const client = String(b.client || '').trim().slice(0, 160), contact = String(b.contact || '').trim().slice(0, 120);
    const email = String(b.email || '').trim().toLowerCase().slice(0, 160), description = String(b.description || '').trim().slice(0, 200);
    const invoiceNo = String(b.invoiceNo || '').trim().slice(0, 40), due = String(b.due || '').trim();
    const pence = Math.round(Number(String(b.amount || '').replace(/[£,\s]/g, '')) * 100);
    if (!client) return res.status(400).json({ error: 'Enter the client.' });
    if (!description) return res.status(400).json({ error: 'Enter what it is for.' });
    if (!(pence >= 100 && pence <= 5000000)) return res.status(400).json({ error: 'Enter an amount between £1 and £50,000.' });
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'That email address does not look right.' });
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return res.status(400).json({ error: 'Pick a due date, or leave it empty.' });
    const ref = 'SS' + crypto.randomBytes(4).toString('hex').toUpperCase();
    let r = (await db.q(`INSERT INTO pay_requests (ref, client, contact, email, description, invoice_no, amount_pence, due_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [ref, client, contact || null, email || null, description, invoiceNo || null, pence, due || null, user(req).name])).rows[0];
    let linkError = null;
    if (gc.ready()) {
      try {
        const back = `${publicUrl(req)}/paid/${ref}`;
        const l = await gc.createPayLink({ ref, amountPence: pence, description: `Safety Simplified: ${invoiceNo ? `invoice ${invoiceNo}` : description}`, name: contact, email, redirectUri: back, exitUri: back });
        r = (await db.q('UPDATE pay_requests SET br_id = $2, pay_url = $3 WHERE id = $1 RETURNING *', [r.id, l.brId, l.payUrl])).rows[0];
      } catch (e) { linkError = e.message; await db.q('UPDATE pay_requests SET link_error = $2 WHERE id = $1', [r.id, e.message.slice(0, 300)]); }
    } else linkError = 'GoCardless is not connected yet, so there is no pay link. You can still mark it paid when the money arrives.';
    let queued = false;
    if (r.pay_url && email && (await on('pay_link'))) { queued = await queue('pay_link', ref, email, templates.pay_link(r)); sendDue().catch(() => {}); }
    res.json({ ref, payUrl: r.pay_url, linkError, queued });
  }));
  app.post('/api/money/:id/check', needUser, wrap(async (req, res) => {
    const r = (await db.q('SELECT * FROM pay_requests WHERE id = $1', [Number(req.params.id) || 0])).rows[0];
    if (!r) return res.status(404).json({ error: 'Not found.' });
    res.json({ status: (await checkOne(r)).status });
  }));
  app.post('/api/money/:id/paid', needUser, wrap(async (req, res) => {
    const r = (await db.q('SELECT * FROM pay_requests WHERE id = $1', [Number(req.params.id) || 0])).rows[0];
    if (!r) return res.status(404).json({ error: 'Not found.' });
    const how = String((req.body || {}).how || 'Bank transfer').trim().slice(0, 60);
    if (!(await markPaid(r, `${how} (marked by ${user(req).name})`))) return res.status(409).json({ error: 'It is not unpaid.' });
    sendDue().catch(() => {});
    res.json({ ok: true });
  }));
  app.post('/api/money/:id/cancel', needUser, wrap(async (req, res) => {
    const r = await db.q("UPDATE pay_requests SET status = 'cancelled' WHERE id = $1 AND status = 'unpaid' RETURNING ref", [Number(req.params.id) || 0]);
    if (!r.rows.length) return res.status(409).json({ error: 'Only an unpaid request can be cancelled.' });
    await db.q("UPDATE outbox SET status = 'cancelled' WHERE ref = $1 AND status = 'waiting'", [r.rows[0].ref]);
    res.json({ ok: true });
  }));

  // Outbox: everything queued, and the switches.
  app.get('/api/outbox', needUser, wrap(async (req, res) => {
    const rows = (await db.q('SELECT id, kind, ref, to_email, subject, body, status, error, created_at, sent_at FROM outbox ORDER BY id DESC LIMIT 200')).rows;
    res.json({ google: google.ready(), messages: rows });
  }));
  app.post('/api/outbox/:id/hold', needUser, wrap(async (req, res) => {
    const r = await db.q("UPDATE outbox SET status = 'cancelled' WHERE id = $1 AND status = 'waiting'", [Number(req.params.id) || 0]);
    res.json({ ok: r.rowCount > 0 });
  }));
  app.post('/api/outbox/send', needUser, wrap(async (req, res) => { await sendDue(); res.json({ ok: true }); }));
  app.get('/api/automations', needUser, wrap(async (req, res) => {
    const set = Object.fromEntries((await db.q('SELECT key, on_, changed_by, changed_at FROM automations')).rows.map(r => [r.key, r]));
    res.json({ google: google.ready(), automations: AUTOMATIONS.map(([key, name, what]) => ({ key, name, what, on: !!set[key]?.on_, changed_by: set[key]?.changed_by || null, changed_at: set[key]?.changed_at || null })) });
  }));
  app.post('/api/automations', needUser, wrap(async (req, res) => {
    const { key, on: want } = req.body || {};
    if (!AUTOMATIONS.some(a => a[0] === key)) return res.status(400).json({ error: 'Unknown automation.' });
    await db.q('INSERT INTO automations (key, on_, changed_by, changed_at) VALUES ($1,$2,$3,NOW()) ON CONFLICT (key) DO UPDATE SET on_ = EXCLUDED.on_, changed_by = EXCLUDED.changed_by, changed_at = NOW()', [key, !!want, user(req).name]);
    res.json({ ok: true });
  }));
  app.post('/api/automations/run', needUser, wrap(async (req, res) => { await runAutomations(); res.json({ ok: true }); }));

  // Today: what needs doing now.
  app.get('/api/today', needUser, wrap(async (req, res) => {
    const unpaid = (await db.q("SELECT id, ref, client, description, invoice_no, amount_pence, due_on, created_at, link_error FROM pay_requests WHERE status = 'unpaid' ORDER BY COALESCE(due_on, created_at::date), id")).rows;
    const paid = (await db.q("SELECT id, ref, client, description, amount_pence, paid_at, paid_how FROM pay_requests WHERE status = 'paid' AND paid_at > NOW() - INTERVAL '7 days' ORDER BY paid_at DESC")).rows;
    const packs = (await db.q("SELECT id, ref, company, signer, email, sent_at FROM policy_packs WHERE status <> 'signed' AND sent_at < NOW() - INTERVAL '3 days' ORDER BY sent_at")).rows;
    const audits = (await db.q("SELECT a.id, a.visit_no, a.auditor, a.submitted_at, s.client, s.site FROM audits a JOIN audit_sites s ON s.id = a.site_id WHERE a.status = 'submitted' ORDER BY a.submitted_at")).rows;
    const ssip = (await db.q("SELECT id, client, scheme, expires_on, stage, stage_at FROM ssip WHERE stage <> 'lapsed' AND ((expires_on IS NOT NULL AND expires_on < CURRENT_DATE + 60 AND stage = 'current') OR (stage IN ('collecting', 'submitted', 'queries') AND stage_at < NOW() - INTERVAL '10 days')) ORDER BY expires_on NULLS LAST")).rows;
    const inspections = (await db.q(`SELECT * FROM (${INSPECTIONS_DUE}) d WHERE next_due < CURRENT_DATE + 8 ORDER BY next_due`)).rows;
    const outbox = (await db.q("SELECT COUNT(*) FILTER (WHERE status = 'waiting')::int AS waiting, COUNT(*) FILTER (WHERE status = 'waiting' AND error IS NOT NULL)::int AS stuck FROM outbox")).rows[0];
    res.json({ unpaid, paid, packs, audits, ssip, inspections, outbox, gocardless: gc.ready(), google: google.ready() });
  }));

  return {
    queue, on, sendDue, addRunner: fn => runners.push(fn),
    migrate: () => db.enabled && db.q(SCHEMA),
    start() {
      if (!db.enabled) return;
      const safely = (name, fn) => () => fn().catch(e => console.error(name, e.message));
      setInterval(safely('payment sweep', async () => { await sweep(); await sendDue(); }), 5 * 60 * 1000);
      setInterval(safely('automations', runAutomations), 30 * 60 * 1000);
      setTimeout(safely('startup', async () => { await sweep(); await runAutomations(); }), 10000);
    },
  };
};
module.exports.templates = templates;
module.exports.AUTOMATIONS = AUTOMATIONS;
