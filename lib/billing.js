// Who the audits are for and what they cost: each client's rate, billing details and logo, and the invoice that is
// made when an audit is approved. Hannah downloads the invoice and the report, sends them, and marks the invoice sent.
//  - Rate not set: the invoice is still made, and waits for the rate. Rate of 0: the client's audits are not charged.
//  - Invoices are numbered in their own run (AUD-0001 on) so they never clash with the ones made in the accounts package.
//  - While an invoice is ready to send it follows the client's current details; once sent it is kept exactly as it went.
const express = require('express');
const { belongs, norm } = require('./audit-feed');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS audit_clients (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  aliases JSONB NOT NULL DEFAULT '[]',
  rate_pence INTEGER CHECK (rate_pence >= 0),
  contact TEXT,
  address TEXT,
  logo BYTEA,
  logo_mime TEXT,
  logo_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS audit_invoices (
  id SERIAL PRIMARY KEY,
  seq INTEGER UNIQUE NOT NULL,
  audit_id INTEGER UNIQUE NOT NULL REFERENCES audits(id),
  client_id INTEGER NOT NULL REFERENCES audit_clients(id),
  details TEXT NOT NULL,
  amount_pence INTEGER CHECK (amount_pence > 0),
  po TEXT,
  status TEXT NOT NULL DEFAULT 'ready',
  invoice_date DATE NOT NULL,
  sent_copy JSONB,
  sent_at TIMESTAMPTZ,
  sent_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS audit_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  body JSONB NOT NULL,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`;

const VAT = 20;
const FIELDS = ['address', 'vat_no', 'company_no', 'bank', 'sort_code', 'account', 'terms'];
const DEFAULTS = { address: '', vat_no: '314 0084 52', company_no: '11688463', bank: 'Tide', sort_code: '', account: '', terms: 'Due on receipt' };
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n || 200);
const number = seq => 'AUD-' + String(seq).padStart(4, '0');
const fail = (status, message) => Object.assign(new Error(message), { status });

module.exports = function billing(app, { db, user, needUser, needStaff, wrap, clients }) {
  // ---- clients ----
  const all = async () => (await db.q('SELECT id, name, aliases, rate_pence, contact, address, logo_at FROM audit_clients ORDER BY name')).rows;
  const isOne = (c, name) => [c.name, ...(c.aliases || [])].some(a => norm(a) === norm(name));
  // The client a name belongs to, however it is written. The portal client list knows some names already (DXI, DXI Regen).
  function match(list, name) {
    const hit = list.find(c => isOne(c, name)); if (hit) return hit;
    const portal = clients.find(p => belongs(p, name));
    return portal ? list.find(c => [portal.name, portal.id, ...(portal.audits || [])].some(n => isOne(c, n))) || null : null;
  }
  let adding = Promise.resolve();
  const ensure = name => (adding = adding.catch(() => {}).then(async () => {
    const had = match(await all(), name); if (had) return had;
    const portal = clients.find(p => belongs(p, name));
    return (await db.q('INSERT INTO audit_clients (name, aliases) VALUES ($1,$2) RETURNING id, name, aliases, rate_pence, contact, address, logo_at', [portal ? portal.name : str(name, 160), JSON.stringify(portal && norm(portal.name) !== norm(name) ? [str(name, 160)] : [])])).rows[0];
  }));
  const shown = c => ({ id: c.id, name: c.name, aliases: c.aliases || [], rate_pence: c.rate_pence, contact: c.contact || '', address: c.address || '', logo: c.logo_at ? new Date(c.logo_at).getTime() : null });

  app.get('/api/audit-clients', needUser, wrap(async (req, res) => {
    for (const s of (await db.q('SELECT DISTINCT client FROM audit_sites WHERE active')).rows) await ensure(s.client);
    res.json({ clients: (await all()).map(shown), settings: await settings() });
  }));
  app.put('/api/audit-clients/:id', needUser, wrap(async (req, res) => {
    const id = Number(req.params.id) || 0, b = req.body || {}, list = await all(), was = list.find(c => c.id === id);
    if (!was) throw fail(404, 'That client is not here.');
    const name = str(b.name, 160); if (!name) throw fail(400, 'Enter the name to go on the invoice.');
    const rate = b.rate === '' || b.rate == null ? null : Math.round(Number(String(b.rate).replace(/[£,\s]/g, '')) * 100);
    if (rate != null && !(rate >= 0 && rate <= 1000000)) throw fail(400, 'Enter the rate in pounds, such as 150.');
    const aliases = [...new Set((Array.isArray(b.aliases) ? b.aliases : []).map(a => str(a, 160)).filter(Boolean))].filter(a => norm(a) !== norm(name));
    if (norm(was.name) !== norm(name) && !aliases.some(a => norm(a) === norm(was.name))) aliases.push(was.name); // the old name still finds them
    // Saying another entry is the same client folds it into this one, as long as it has not been invoiced.
    const same = list.filter(c => c.id !== id && [name, ...aliases].some(a => isOne(c, a)));
    for (const c of same) {
      if ((await db.q('SELECT 1 FROM audit_invoices WHERE client_id = $1 LIMIT 1', [c.id])).rows.length) throw fail(409, `${c.name} already has invoices of its own, so it cannot be folded into this client.`);
      for (const a of [c.name, ...(c.aliases || [])]) if (norm(a) !== norm(name) && !aliases.some(x => norm(x) === norm(a))) aliases.push(a);
    }
    if (same.length) await db.q('DELETE FROM audit_clients WHERE id = ANY($1)', [same.map(c => c.id)]);
    await db.q('UPDATE audit_clients SET name = $2, aliases = $3, rate_pence = $4, contact = $5, address = $6 WHERE id = $1', [id, name, JSON.stringify(aliases), rate, str(b.contact, 160) || null, str(b.address, 400) || null]);
    // Invoices that were waiting for a rate pick it up.
    if (rate) await db.q("UPDATE audit_invoices SET amount_pence = $2 WHERE client_id = $1 AND status = 'ready' AND amount_pence IS NULL", [id, rate]);
    res.json({ ok: true });
  }));
  app.post('/api/audit-clients/:id/logo', express.json({ limit: '2mb' }), needUser, wrap(async (req, res) => {
    const m = /^data:(image\/(?:png|jpeg));base64,(.+)$/s.exec(String((req.body || {}).image || ''));
    if (!m) throw fail(400, 'Use a PNG or JPG picture.');
    const bytes = Buffer.from(m[2], 'base64'); if (bytes.length > 1024 * 1024) throw fail(400, 'That logo is too large.');
    const r = await db.q('UPDATE audit_clients SET logo = $2, logo_mime = $3, logo_at = NOW() WHERE id = $1', [Number(req.params.id) || 0, bytes, m[1]]);
    if (!r.rowCount) throw fail(404, 'That client is not here.');
    res.json({ ok: true });
  }));
  app.get('/api/audit-clients/:id/logo', needStaff, wrap(async (req, res) => {
    const c = (await db.q('SELECT logo, logo_mime FROM audit_clients WHERE id = $1', [Number(req.params.id) || 0])).rows[0];
    if (!c || !c.logo) throw fail(404, 'No logo yet.');
    res.set('Content-Type', c.logo_mime).set('Cache-Control', 'private, max-age=86400').send(c.logo);
  }));

  // ---- our own details, as they go on every invoice ----
  async function settings() { const r = (await db.q('SELECT body FROM audit_settings WHERE id = 1')).rows[0]; return { ...DEFAULTS, ...(r ? r.body : {}) }; }
  const lacking = s => [['address', 'address'], ['sort_code', 'sort code'], ['account', 'account number']].filter(([k]) => !s[k]).map(x => x[1]);
  app.put('/api/audit-settings', needUser, wrap(async (req, res) => {
    const body = Object.fromEntries(FIELDS.map(k => [k, str((req.body || {})[k], 400)]));
    await db.q('INSERT INTO audit_settings (id, body, updated_by) VALUES (1,$1,$2) ON CONFLICT (id) DO UPDATE SET body = EXCLUDED.body, updated_by = EXCLUDED.updated_by, updated_at = NOW()', [JSON.stringify(body), user(req).name]);
    res.json({ ok: true });
  }));

  // ---- invoices ----
  // Made in the same transaction as the approval (lib/audits.js), so an approved audit cannot miss its invoice.
  async function forAudit(tx, { audit, site, client }) {
    if (client.rate_pence === 0) return null;
    await tx.query('LOCK TABLE audit_invoices IN EXCLUSIVE MODE'); // one at a time, so the numbers run on without gaps
    const on = new Date(audit.started_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
    const details = `Site safety audit\n${[site.address && norm(site.address).startsWith(norm(site.site)) ? '' : site.site, site.address].filter(Boolean).join('\n')}\nCarried out on ${on}`;
    const r = (await tx.query(`INSERT INTO audit_invoices (seq, audit_id, client_id, details, amount_pence, invoice_date)
      SELECT COALESCE(MAX(seq), 0) + 1, $1, $2, $3, $4, (NOW() AT TIME ZONE 'Europe/London')::date FROM audit_invoices RETURNING seq`, [audit.id, client.id, details, client.rate_pence])).rows[0];
    return number(r.seq);
  }
  const day = d => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d).slice(0, 10));
  const full = (r, s) => {
    const net = r.amount_pence, vat = net == null ? null : Math.round(net * VAT / 100);
    const live = { client: r.name, contact: r.contact || '', address: r.address || '', us: s };
    return { id: r.id, number: number(r.seq), audit_id: r.audit_id, site: r.site, visit_no: r.visit_no, status: r.status, date: day(r.invoice_date), details: r.details, po: r.po || '', net, vat, vat_rate: VAT, total: net == null ? null : net + vat, sent_at: r.sent_at, sent_by: r.sent_by, to: r.sent_copy || live, client_id: r.client_id };
  };
  const SELECT = `SELECT i.*, c.name, c.contact, c.address, a.visit_no, s.site FROM audit_invoices i JOIN audit_clients c ON c.id = i.client_id JOIN audits a ON a.id = i.audit_id JOIN audit_sites s ON s.id = a.site_id`;
  app.get('/api/audit-invoices', needUser, wrap(async (req, res) => {
    const s = await settings();
    res.json({ invoices: (await db.q(`${SELECT} ORDER BY i.seq DESC LIMIT 500`)).rows.map(r => full(r, s)), lacking: lacking(s) });
  }));
  const one = async req => { const r = (await db.q(`${SELECT} WHERE i.id = $1`, [Number(req.params.id) || 0])).rows[0]; if (!r) throw fail(404, 'That invoice is not here.'); return r; };
  app.put('/api/audit-invoices/:id', needUser, wrap(async (req, res) => {
    const r = await one(req), b = req.body || {}; if (r.status !== 'ready') throw fail(409, 'Only an invoice that is ready to send can be changed.');
    const pence = Math.round(Number(String(b.amount == null ? '' : b.amount).replace(/[£,\s]/g, '')) * 100), details = str(b.details, 1000);
    if (!(pence > 0 && pence <= 1000000)) throw fail(400, 'Enter the amount before VAT, in pounds.');
    if (!details) throw fail(400, 'Say what the invoice is for.');
    await db.q("UPDATE audit_invoices SET amount_pence = $2, details = $3, po = $4 WHERE id = $1 AND status = 'ready'", [r.id, pence, details, str(b.po, 60) || null]);
    res.json({ ok: true });
  }));
  app.post('/api/audit-invoices/:id/status', needUser, wrap(async (req, res) => {
    const r = await one(req), to = str((req.body || {}).status, 20), s = await settings();
    const may = { ready: ['sent', 'cancelled'], sent: ['ready'], cancelled: ['ready'] }[r.status] || [];
    if (!may.includes(to)) throw fail(409, 'That invoice has already moved on. Refresh the page.');
    if (to === 'sent') {
      if (r.amount_pence == null) throw fail(400, `Set a rate for ${r.name} first.`);
      if (lacking(s).length) throw fail(400, `Add our ${lacking(s).join(' and ')} first, on Clients and rates.`);
    }
    const copy = to === 'sent' ? JSON.stringify(full({ ...r, sent_copy: null }, s).to) : null;
    const done = await db.q('UPDATE audit_invoices SET status = $2, sent_copy = $3, sent_at = $4, sent_by = $5 WHERE id = $1 AND status = $6', [r.id, to, copy, to === 'sent' ? new Date() : null, to === 'sent' ? user(req).name : null, r.status]);
    if (!done.rowCount) throw fail(409, 'That invoice has already moved on. Refresh the page.');
    res.json({ ok: true });
  }));

  return { migrate: () => db.enabled && db.q(SCHEMA), all, match, ensure, forAudit, number };
};
