// Work equipment inspections: Safety Simplified sends a client their own link, they record each tool, sign once,
// and the signed PDF comes back here (and on to Google Drive when the Google receiver is connected).
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { google, clean, ukDate, connected } = require('./google');
const FORM = require('../public/pack/inspection-form.js'); // the equipment list and checks, shared with the client's page

const TITLE = 'Work Equipment Inspection';
const text = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const day = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(v)) ? v : '');
// The receiver in Hannah's account may be the older script, which only knows policy packs.
const reason = (g, what) => (g.off ? `${what} is not connected yet` : g.error === 'Unknown request.' ? 'The Google script needs updating to the latest version first' : g.error);

function message(i, link) {
  return {
    subject: `${i.company}: work equipment inspection to complete`,
    lines: [`Your work equipment inspection for ${i.company} is ready to complete.`, 'Please check each tool, record what you find and sign at the bottom. It works on a phone, so you can do it with the tools in front of you:'],
    after: ['Once you sign, a copy comes straight back to us, so there is nothing to send.']
  };
}
function messageText(i, link) {
  const m = message(i);
  return [`Hi ${i.contact.split(' ')[0] || 'there'},`, ...m.lines, link, ...m.after, 'Thanks,\nHannah\nSafety Simplified Ltd'].join('\n\n');
}

module.exports = function inspections(app, { db, user, needUser, wrap }) {
  const base = req => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  const one = async (where, v) => (await db.q(`SELECT * FROM equipment_inspections WHERE ${where} = $1`, [v])).rows[0];
  const file = async r => {
    const defects = r.record.items.filter(x => x.result !== FORM.FIT).length;
    const g = await google({ action: 'store', company: r.company, filename: r.pdf_name, pdf: r.pdf.toString('base64'),
      subject: `Signed: ${r.company} work equipment inspection${defects ? ` (${defects} defective)` : ''}`,
      lines: [`${r.company} has completed their work equipment inspection.`, '', `Signed by: ${r.signed_name}`, `Items: ${r.record.items.length}`, `Defective: ${defects}`, `Ref: ${r.ref}`] });
    await db.q('UPDATE equipment_inspections SET drive_url = $2, drive_error = $3 WHERE id = $1', [r.id, g.ok ? g.url : null, g.ok ? null : reason(g, 'Drive')]);
    return g;
  };

  // ---- Safety Simplified side (logged in) ----
  app.get('/api/inspections', needUser, wrap(async (req, res) => {
    const rows = (await db.q('SELECT id, ref, token, company, contact, email, status, emailed, sent_by, sent_at, signed_name, signed_at, record, drive_url, drive_error FROM equipment_inspections ORDER BY sent_at DESC')).rows;
    res.json({ google: connected, inspections: rows.map(({ token, record, ...r }) => ({ ...r, link: `${base(req)}/inspect/${token}`,
      items: record ? record.items.length : 0, defective: record ? record.items.filter(x => x.result !== FORM.FIT).length : 0 })) });
  }));

  app.post('/api/inspections', needUser, wrap(async (req, res) => {
    const b = req.body || {}, company = text(b.company, 160), contact = text(b.contact, 120), email = text(b.email, 160), wantEmail = !b.noEmail;
    if (!company) return res.status(400).json({ error: 'Enter the company name.' });
    if (!contact) return res.status(400).json({ error: 'Enter who is doing the inspection.' });
    if (wantEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter their email address, or choose to just get the link.' });
    const token = crypto.randomBytes(24).toString('base64url'), ref = crypto.randomBytes(5).toString('hex').toUpperCase();
    const { id } = (await db.q('INSERT INTO equipment_inspections (token, ref, company, contact, email, sent_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [token, ref, company, contact, email || null, user(req).name])).rows[0];
    const link = `${base(req)}/inspect/${token}`;
    let emailed = false, emailError = null;
    if (wantEmail) {
      const g = await google({ action: 'message', to: email, name: contact, link, button: 'Start the inspection', ...message({ company }) });
      emailed = !!g.ok; emailError = g.ok ? null : `${reason(g, 'Emailing')}, so send this one yourself.`;
      if (emailed) await db.q('UPDATE equipment_inspections SET emailed = TRUE WHERE id = $1', [id]);
    }
    res.json({ id, link, emailed, emailError, emailText: messageText({ company, contact }, link) });
  }));

  app.get('/api/inspections/:id/pdf', needUser, wrap(async (req, res) => {
    const r = await one('id', Number(req.params.id) || 0);
    if (!r || !r.pdf) return res.status(404).json({ error: 'Not signed yet.' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(r.pdf_name)}"`);
    res.send(r.pdf);
  }));

  app.post('/api/inspections/:id/refile', needUser, wrap(async (req, res) => {
    const r = await one('id', Number(req.params.id) || 0);
    if (!r || !r.pdf) return res.status(404).json({ error: 'Not signed yet.' });
    const g = await file(r);
    if (!g.ok) return res.status(502).json({ error: `${reason(g, 'Drive')}.` });
    res.json({ ok: true, url: g.url });
  }));

  app.post('/api/inspections/:id/delete', needUser, wrap(async (req, res) => {
    const r = await db.q("DELETE FROM equipment_inspections WHERE id = $1 AND status <> 'signed'", [Number(req.params.id) || 0]);
    if (!r.rowCount) return res.status(400).json({ error: 'Signed inspections are kept.' });
    res.json({ ok: true });
  }));

  // ---- the client's side: one unguessable link, their own inspection only ----
  app.get('/inspect/:token', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'inspect.html')));

  app.get('/api/inspect/:token', wrap(async (req, res) => {
    const r = await one('token', req.params.token);
    if (!r) return res.status(404).json({ error: 'This link is not recognised.' });
    res.setHeader('Cache-Control', 'no-store');
    if (r.status === 'signed') return res.json({ signed: true, company: r.company, signed_at: r.signed_at });
    res.json({ ref: r.ref, company: r.company, contact: r.contact });
  }));

  app.post('/api/inspect/:token', express.json({ limit: '12mb' }), wrap(async (req, res) => {
    const b = req.body || {}, bad = error => res.status(400).json({ error });
    // The record is checked here as well as on the page, so what Tresor lists always matches the rules of the form.
    const record = { inspected_by: text(b.inspected_by, 120), date: day(b.date), site: text(b.site, 200), items: [] };
    if (!record.inspected_by || !record.date || !record.site) return bad('The inspection details are not complete.');
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > FORM.MAX_ITEMS) return bad('Add at least one item.');
    for (const x of b.items) {
      const it = { type: text(x && x.type, 80), make: text(x && x.make, 200), pat: day(x && x.pat), checks: {}, result: text(x && x.result, 60), action: text(x && x.action, 60), defects: text(x && x.defects, 1500), comments: text(x && x.comments, 1500) };
      for (const c of FORM.CHECKS) it.checks[c.id] = text(x && x.checks && x.checks[c.id], 10);
      const wrong = FORM.problem(it);
      if (wrong) return bad(wrong);
      record.items.push(it);
    }
    const pdf = Buffer.from(typeof b.pdf === 'string' ? b.pdf : '', 'base64');
    if (pdf.length < 1000 || pdf.subarray(0, 4).toString() !== '%PDF') return bad('That is not a signed copy.');
    const r = await one('token', req.params.token);
    if (!r) return res.status(404).json({ error: 'This link is not recognised.' });
    const name = `${clean(r.company)} - ${TITLE} - signed ${ukDate(new Date())}.pdf`;
    const saved = (await db.q("UPDATE equipment_inspections SET status = 'signed', signed_name = $2, signed_at = NOW(), record = $3, pdf = $4, pdf_name = $5 WHERE id = $1 AND status <> 'signed' RETURNING *", [r.id, record.inspected_by, JSON.stringify(record), pdf, name])).rows[0];
    if (!saved) return res.status(409).json({ error: 'This inspection has already been signed.' });
    // The client is finished at this point. Filing in Drive happens behind them, and can be retried from Tresor.
    res.json({ ok: true });
    file(saved).catch(e => console.error('Drive filing failed:', e.message));
  }));
};
