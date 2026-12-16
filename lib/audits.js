// Site audits: the Standard General Audit, done on site section by section, reviewed and published in Tresor.
// Each site's visits follow on from one another: actions raised on one visit stay open on the next until closed.
// The questions, weights and required photos live in the 'audit' library (seeded from lib/audit-seed.json).
const express = require('express');
const fs = require('fs');
const path = require('path');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS audit_sites (
  id SERIAL PRIMARY KEY,
  client TEXT NOT NULL,
  site TEXT NOT NULL,
  address TEXT,
  manager TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS audits (
  id SERIAL PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES audit_sites(id),
  visit_no INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  template_version INTEGER NOT NULL,
  data JSONB NOT NULL DEFAULT '{}',
  auditor TEXT,
  score NUMERIC,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  published_by TEXT
);
CREATE TABLE IF NOT EXISTS audit_photos (
  id SERIAL PRIMARY KEY,
  audit_id INTEGER NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  section TEXT NOT NULL,
  slot TEXT,
  mime TEXT NOT NULL,
  bytes BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_photos_audit ON audit_photos (audit_id);
CREATE TABLE IF NOT EXISTS audit_actions (
  id SERIAL PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES audit_sites(id),
  section TEXT NOT NULL,
  issue TEXT NOT NULL,
  rating TEXT,
  raised_audit INTEGER NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'open',
  closed_audit INTEGER,
  closed_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`;

const RATINGS = ['compliant', 'low', 'medium', 'high'];
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n || 2000);

// The overall percentage: each section keeps its weight less whatever its rating docks. Not applicable sections are left out.
function score(template, data) {
  const docks = template.docks || { compliant: 0, low: 25, medium: 50, high: 100 };
  let kept = 0, total = 0;
  for (const s of template.sections) {
    const d = ((data || {}).sections || {})[s.id] || {};
    if (d.rating === 'na' || !RATINGS.includes(d.rating)) continue;
    const w = Number(s.weight) || 1;
    total += w; kept += w * (100 - (Number(docks[d.rating]) || 0)) / 100;
  }
  return total ? Math.round(kept / total * 1000) / 10 : null;
}

// What still stops an audit being finished, section by section.
function missing(template, data, photos, actions, carried) {
  const out = [];
  for (const s of template.sections) {
    const d = ((data || {}).sections || {})[s.id] || {};
    const need = [];
    if (d.rating === 'na') { if (!str(d.naReason)) need.push('Say why this section does not apply'); }
    else {
      if (!RATINGS.includes(d.rating)) need.push('Choose Compliant, Low, Medium or High');
      for (const p of s.photos || []) {
        const skip = (d.skips || {})[p.id];
        if (photos.some(x => x.section === s.id && x.slot === p.id)) continue;
        if (!skip || !str(skip)) need.push('Photo: ' + p.label);
      }
      if (RATINGS.includes(d.rating) && d.rating !== 'compliant') {
        if (!str(d.note)) need.push('Say what you found');
        if (!actions.some(a => a.section === s.id)) need.push('Add the action needed');
      }
    }
    for (const a of carried.filter(a => a.section === s.id)) {
      const c = (d.carried || {})[a.id];
      if (c !== 'closed' && c !== 'open') need.push('Earlier action: closed or still open?');
    }
    if (need.length) out.push({ section: s.id, title: s.title, need });
  }
  return out;
}

function validTemplate(b) {
  if (!b || !Array.isArray(b.sections) || !b.sections.length) return 'There must be at least one section.';
  const ids = new Set();
  for (const s of b.sections) {
    if (!/^[a-z0-9-]{1,40}$/.test(s.id || '') || ids.has(s.id)) return 'Each section needs its own id.';
    ids.add(s.id);
    if (!str(s.title)) return 'Every section needs a title.';
    if (!(Number(s.weight) >= 1 && Number(s.weight) <= 5)) return 'Weights are between 1 and 5.';
    const pids = new Set();
    for (const p of s.photos || []) { if (!/^[a-z0-9-]{1,40}$/.test(p.id || '') || pids.has(p.id) || !str(p.label)) return `Check the photo list for ${s.title}.`; pids.add(p.id); }
  }
  for (const k of RATINGS) if (!(Number((b.docks || {})[k]) >= 0 && Number(b.docks[k]) <= 100)) return 'Each rating docks between 0 and 100 percent.';
  return null;
}

const { belongs, norm } = require('./audit-feed');

// Who may use this: anyone with a Tresor login. An auditor (Mick) carries audits out and sends them in; changing the
// questions, sending an audit back and approving it are for the office.
module.exports = function audits(app, { db, user, needStaff, needUser, wrap, clients = [], portalSites, billing, schedule }) {
  const big = express.json({ limit: '8mb' });
  const template = async version => (await db.q(version
    ? "SELECT version, body FROM library_versions WHERE name = 'audit' AND version = $1"
    : "SELECT version, body FROM library_versions WHERE name = 'audit' ORDER BY version DESC LIMIT 1", version ? [version] : [])).rows[0];
  const id = req => Number(req.params.id) || 0;
  const fail = (status, message) => Object.assign(new Error(message), { status });

  async function load(auditId) {
    const a = (await db.q('SELECT * FROM audits WHERE id = $1', [auditId])).rows[0];
    if (!a) throw fail(404, 'That audit is not here.');
    const site = (await db.q('SELECT * FROM audit_sites WHERE id = $1', [a.site_id])).rows[0];
    const tpl = await template(a.template_version);
    const photos = (await db.q('SELECT id, section, slot FROM audit_photos WHERE audit_id = $1 ORDER BY id', [a.id])).rows;
    const actions = (await db.q('SELECT id, section, issue, rating FROM audit_actions WHERE raised_audit = $1 ORDER BY id', [a.id])).rows;
    // Actions from earlier visits to this site: still open, or closed on this visit.
    const carried = (await db.q(`SELECT x.id, x.section, x.issue, x.rating, x.status, x.closed_note, x.created_at, r.visit_no
      FROM audit_actions x JOIN audits r ON r.id = x.raised_audit
      WHERE x.site_id = $1 AND r.id < $2 AND r.status <> 'draft' AND (x.status = 'open' OR x.closed_audit = $2) ORDER BY x.id`, [a.site_id, a.id])).rows;
    const previous = (await db.q("SELECT id, visit_no, score, submitted_at, status FROM audits WHERE site_id = $1 AND id < $2 AND status <> 'draft' ORDER BY id DESC LIMIT 6", [a.site_id, a.id])).rows;
    const signed = (await db.q('SELECT who, name, role, reason, image IS NOT NULL AS drawn, signed_at FROM audit_signatures WHERE audit_id = $1', [a.id])).rows;
    const client = billing.match(await billing.all(), site.client);
    return { a, site, tpl, photos, actions, carried, previous, signed, client };
  }
  const view = x => ({
    audit: { id: x.a.id, visit_no: x.a.visit_no, status: x.a.status, data: x.a.data, auditor: x.a.auditor, score: x.a.score == null ? null : Number(x.a.score),
      started_at: x.a.started_at, submitted_at: x.a.submitted_at, published_at: x.a.published_at, published_by: x.a.published_by, on: x.a.started_at },
    signed: Object.fromEntries(x.signed.map(s => [s.who, s])), client: { name: x.client ? x.client.name : x.site.client, id: x.client ? x.client.id : null, logo: x.client && x.client.logo_at ? new Date(x.client.logo_at).getTime() : null },
    site: x.site, template: x.tpl.body, template_version: x.tpl.version, photos: x.photos, actions: x.actions, carried: x.carried,
    previous: x.previous.map(p => ({ ...p, score: p.score == null ? null : Number(p.score) })),
    live_score: score(x.tpl.body, x.a.data), missing: missing(x.tpl.body, x.a.data, x.photos, x.actions, x.carried)
  });
  // Once sent in, an audit is the reviewer's to change; once approved, nobody's.
  const open = (x, req) => {
    if (x.a.status === 'published') throw fail(409, 'This audit has been approved and can no longer be changed.');
    if (x.a.status === 'submitted' && user(req).role === 'auditor') throw fail(409, 'This audit is with Frank. Ask him to send it back if something needs changing.');
  };

  // ---- the questions, weights and required photos ----
  app.get('/api/audit/template', needStaff, wrap(async (req, res) => { const t = await template(); res.json({ version: t.version, template: t.body }); }));
  app.put('/api/audit/template', needUser, wrap(async (req, res) => {
    const b = (req.body || {}).template; const bad = validTemplate(b);
    if (bad) throw fail(400, bad);
    const clean = { name: str(b.name, 120) || 'Standard General Audit', docks: Object.fromEntries(RATINGS.map(k => [k, Number(b.docks[k])])),
      sections: b.sections.map(s => ({ id: s.id, title: str(s.title, 160), weight: Number(s.weight), question: str(s.question, 4000), photos: (s.photos || []).map(p => ({ id: p.id, label: str(p.label, 160) })) })) };
    const prev = await template();
    await db.q("INSERT INTO library_versions (name, version, body, note, resign, published_by) VALUES ('audit', $1, $2, $3, FALSE, $4)", [prev.version + 1, JSON.stringify(clean), 'Audit questions updated', user(req).name]);
    res.json({ version: prev.version + 1 });
  }));

  // ---- clients and sites ----
  // For a client marked "portalSites" in clients.json, the sites on their own portal are brought in here so nobody
  // types them twice. A site is tied to its portal reference: new ones are added, a renamed one follows its new name,
  // and a site typed in here earlier with the same name is adopted, not doubled. Nothing is ever removed by this.
  const syncedAt = new Map();
  async function syncSites(c) {
    if (!c.portalSites || !portalSites || Date.now() - (syncedAt.get(c.id) || 0) < 5 * 60 * 1000) return;
    syncedAt.set(c.id, Date.now());
    const list = await portalSites(c);
    if (!list) return syncedAt.delete(c.id);
    const have = (await db.q('SELECT id, client, site, portal_ref FROM audit_sites')).rows.filter(s => belongs(c, s.client));
    for (const p of list) {
      const ref = str(p.ref, 60), name = str(p.name, 160);
      if (!ref || !name) continue;
      const hit = have.find(s => s.portal_ref === ref) || have.find(s => !s.portal_ref && norm(s.site) === norm(name));
      if (!hit) await db.q('INSERT INTO audit_sites (client, site, portal_ref, created_by) VALUES ($1,$2,$3,$4)', [c.name, name, ref, 'From the client portal']);
      else if (hit.portal_ref !== ref || hit.site !== name) { await db.q('UPDATE audit_sites SET portal_ref = $2, site = $3 WHERE id = $1', [hit.id, ref, hit.portal_ref === ref ? name : hit.site]); hit.portal_ref = ref; }
    }
  }
  app.get('/api/audit/sites', needStaff, wrap(async (req, res) => {
    for (const c of clients) await syncSites(c).catch(e => { syncedAt.delete(c.id); console.log('Portal sites not brought in for', c.id + ':', e.message); });
    const rows = (await db.q(`SELECT s.*,
      (SELECT COUNT(*)::int FROM audit_actions x WHERE x.site_id = s.id AND x.status = 'open' AND EXISTS (SELECT 1 FROM audits r WHERE r.id = x.raised_audit AND r.status <> 'draft')) AS open_actions,
      (SELECT row_to_json(l) FROM (SELECT id, visit_no, status, score, started_at, submitted_at, published_at, auditor FROM audits a WHERE a.site_id = s.id ORDER BY a.id DESC LIMIT 1) l) AS latest,
      (SELECT COALESCE(json_agg(h ORDER BY h.id), '[]') FROM (SELECT id, visit_no, score, submitted_at, status FROM audits a WHERE a.site_id = s.id AND a.status <> 'draft' ORDER BY a.id DESC LIMIT 12) h) AS history
      FROM audit_sites s WHERE s.active ORDER BY s.client, s.site`)).rows;
    res.json({ sites: rows });
  }));
  app.post('/api/audit/sites', needStaff, wrap(async (req, res) => {
    const b = req.body || {}; const client = str(b.client, 160), site = str(b.site, 160);
    if (!client) throw fail(400, 'Enter the client.');
    if (!site) throw fail(400, 'Enter the site name.');
    const r = (await db.q('INSERT INTO audit_sites (client, site, address, manager, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [client, site, str(b.address, 300) || null, str(b.manager, 160) || null, user(req).name])).rows[0];
    res.json({ id: r.id });
  }));
  app.put('/api/audit/sites/:id', needUser, wrap(async (req, res) => {
    const b = req.body || {}; const client = str(b.client, 160), site = str(b.site, 160);
    if (!client || !site) throw fail(400, 'A site needs a client and a site name.');
    await db.q('UPDATE audit_sites SET client = $2, site = $3, address = $4, manager = $5, active = $6 WHERE id = $1', [id(req), client, site, str(b.address, 300) || null, str(b.manager, 160) || null, b.active !== false]);
    res.json({ ok: true });
  }));

  // ---- audits ----
  app.get('/api/audits', needStaff, wrap(async (req, res) => {
    const rows = (await db.q(`SELECT a.id, a.visit_no, a.status, a.score, a.auditor, a.started_at, a.submitted_at, a.published_at, s.client, s.site, s.id AS site_id
      FROM audits a JOIN audit_sites s ON s.id = a.site_id ORDER BY COALESCE(a.submitted_at, a.started_at) DESC LIMIT 200`)).rows;
    res.json({ audits: rows.map(r => ({ ...r, score: r.score == null ? null : Number(r.score) })) });
  }));
  // Starting a visit: one draft per site at a time, numbered after the visits before it. Started from the schedule, the
  // site comes from Hannah's sheet (and is added here if it is new) and the visit keeps the day it was planned for.
  app.post('/api/audits', needStaff, wrap(async (req, res) => {
    const job = (req.body || {}).job ? await schedule.siteForStart(req.body.job, user(req).name) : null;
    const siteId = job ? job.site_id : Number((req.body || {}).site_id) || 0;
    const site = (await db.q('SELECT id, manager, client FROM audit_sites WHERE id = $1', [siteId])).rows[0];
    if (!site) throw fail(404, 'Pick a site first.');
    const draft = (await db.q("SELECT id FROM audits WHERE site_id = $1 AND status = 'draft'", [siteId])).rows[0];
    if (draft) { if (job && job.date) await db.q('UPDATE audits SET planned_on = $2 WHERE id = $1', [draft.id, job.date]); return res.json({ id: draft.id, resumed: true }); }
    const n = (await db.q('SELECT COALESCE(MAX(visit_no), 0)::int AS n FROM audits WHERE site_id = $1', [siteId])).rows[0].n;
    const tpl = await template();
    const data = { sections: {}, manager: site.manager || '', location: (req.body || {}).location || null };
    const r = (await db.q('INSERT INTO audits (site_id, visit_no, template_version, data, auditor, planned_on) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [siteId, n + 1, tpl.version, JSON.stringify(data), user(req).name, job ? job.date : null])).rows[0];
    res.json({ id: r.id });
  }));
  app.get('/api/audits/:id', needStaff, wrap(async (req, res) => res.json(view(await load(id(req))))));
  app.put('/api/audits/:id', needStaff, wrap(async (req, res) => {
    const x = await load(id(req)); open(x, req);
    const d = (req.body || {}).data;
    if (!d || typeof d !== 'object' || typeof d.sections !== 'object') throw fail(400, 'Nothing to save.');
    await db.q('UPDATE audits SET data = $2 WHERE id = $1', [x.a.id, JSON.stringify(d)]);
    x.a.data = d;
    res.json({ ok: true, live_score: score(x.tpl.body, d), missing: missing(x.tpl.body, d, x.photos, x.actions, x.carried) });
  }));
  app.delete('/api/audits/:id', needStaff, wrap(async (req, res) => {
    const r = await db.q("DELETE FROM audits WHERE id = $1 AND status = 'draft'", [id(req)]);
    if (!r.rowCount) throw fail(400, 'Only an audit that has not been sent can be deleted.');
    res.json({ ok: true });
  }));

  // Photos come in already shrunk by the phone.
  app.post('/api/audits/:id/photos', big, needStaff, wrap(async (req, res) => {
    const x = await load(id(req)); open(x, req);
    const b = req.body || {}; const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/s.exec(String(b.image || ''));
    if (!m) throw fail(400, 'That is not a photo.');
    const sec = x.tpl.body.sections.find(s => s.id === b.section);
    if (!sec) throw fail(400, 'Unknown section.');
    const slot = b.slot && (sec.photos || []).some(p => p.id === b.slot) ? b.slot : null;
    const bytes = Buffer.from(m[2], 'base64');
    if (bytes.length < 200 || bytes.length > 6 * 1024 * 1024) throw fail(400, 'That photo is too large.');
    const r = (await db.q('INSERT INTO audit_photos (audit_id, section, slot, mime, bytes) VALUES ($1,$2,$3,$4,$5) RETURNING id', [x.a.id, sec.id, slot, m[1], bytes])).rows[0];
    res.json({ id: r.id, section: sec.id, slot });
  }));
  app.get('/api/audit/photos/:id', needStaff, wrap(async (req, res) => {
    const p = (await db.q('SELECT mime, bytes FROM audit_photos WHERE id = $1', [id(req)])).rows[0];
    if (!p) throw fail(404, 'No such photo.');
    res.setHeader('Content-Type', p.mime); res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.send(p.bytes);
  }));
  app.delete('/api/audit/photos/:id', needStaff, wrap(async (req, res) => {
    const p = (await db.q('SELECT p.id, a.status FROM audit_photos p JOIN audits a ON a.id = p.audit_id WHERE p.id = $1', [id(req)])).rows[0];
    if (!p) throw fail(404, 'No such photo.');
    open({ a: p }, req);
    await db.q('DELETE FROM audit_photos WHERE id = $1', [p.id]);
    res.json({ ok: true });
  }));

  // Actions raised on this visit.
  app.post('/api/audits/:id/actions', needStaff, wrap(async (req, res) => {
    const x = await load(id(req)); open(x, req);
    const b = req.body || {}; const issue = str(b.issue, 1000);
    if (!issue) throw fail(400, 'Say what needs doing.');
    if (!x.tpl.body.sections.some(s => s.id === b.section)) throw fail(400, 'Unknown section.');
    const r = (await db.q('INSERT INTO audit_actions (site_id, section, issue, raised_audit) VALUES ($1,$2,$3,$4) RETURNING id', [x.a.site_id, b.section, issue, x.a.id])).rows[0];
    res.json({ id: r.id, section: b.section, issue });
  }));
  app.put('/api/audit/actions/:id', needStaff, wrap(async (req, res) => {
    const issue = str((req.body || {}).issue, 1000);
    if (!issue) throw fail(400, 'Say what needs doing.');
    const r = await db.q("UPDATE audit_actions x SET issue = $2 FROM audits a WHERE x.id = $1 AND a.id = x.raised_audit AND (a.status = 'draft' OR (a.status = 'submitted' AND $3))", [id(req), issue, user(req).role !== 'auditor']);
    if (!r.rowCount) throw fail(409, 'That action can no longer be changed.');
    res.json({ ok: true });
  }));
  app.delete('/api/audit/actions/:id', needStaff, wrap(async (req, res) => {
    const r = await db.q("DELETE FROM audit_actions x USING audits a WHERE x.id = $1 AND a.id = x.raised_audit AND (a.status = 'draft' OR (a.status = 'submitted' AND $2))", [id(req), user(req).role !== 'auditor']);
    if (!r.rowCount) throw fail(409, 'That action can no longer be removed.');
    res.json({ ok: true });
  }));

  // ---- sign-off on site: the auditor, and the site manager (or why they could not sign) ----
  const signoff = x => { const by = who => x.signed.find(s => s.who === who), need = []; if (!by('auditor')) need.push('Your signature'); if (!by('manager')) need.push('The site manager\'s signature, or why they could not sign'); return need; };
  app.post('/api/audits/:id/sign', express.json({ limit: '300kb' }), needStaff, wrap(async (req, res) => {
    const x = await load(id(req)); if (x.a.status !== 'draft') throw fail(409, 'This audit has already been sent.');
    const b = req.body || {}, who = b.who, name = str(b.name, 120), reason = str(b.reason, 300), m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image || ''));
    if (!['auditor', 'manager'].includes(who)) throw fail(400, 'Say who is signing.');
    const away = who === 'manager' && !m;
    if (away ? !reason : !m) throw fail(400, away ? 'Sign in the box, or say why they could not sign.' : 'Sign in the box first.');
    if (!away && !name) throw fail(400, 'Enter the name of the person signing.');
    const bytes = m ? Buffer.from(m[1], 'base64') : null;
    if (bytes && (bytes.length > 200 * 1024 || bytes.readUInt32BE(0) !== 0x89504e47)) throw fail(400, 'That signature could not be read. Clear it and sign again.');
    await db.q(`INSERT INTO audit_signatures (audit_id, who, name, role, image, reason) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (audit_id, who) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role, image = EXCLUDED.image, reason = EXCLUDED.reason, signed_at = NOW()`, [x.a.id, who, name || null, str(b.role, 120) || null, bytes, away ? reason : null]);
    res.json({ ok: true });
  }));
  app.delete('/api/audits/:id/sign/:who', needStaff, wrap(async (req, res) => {
    const x = await load(id(req)); if (x.a.status !== 'draft') throw fail(409, 'This audit has already been sent.');
    await db.q('DELETE FROM audit_signatures WHERE audit_id = $1 AND who = $2', [x.a.id, req.params.who]);
    res.json({ ok: true });
  }));
  app.get('/api/audits/:id/sign/:who', needStaff, wrap(async (req, res) => {
    const s = (await db.q('SELECT image FROM audit_signatures WHERE audit_id = $1 AND who = $2', [id(req), req.params.who])).rows[0];
    if (!s || !s.image) throw fail(404, 'Not signed.');
    res.set('Content-Type', 'image/png').set('Cache-Control', 'no-store').send(s.image);
  }));

  // Settling the audit: ratings go onto this visit's actions, and earlier actions are closed or left open as marked.
  async function settle(x) {
    const secs = x.a.data.sections || {};
    for (const a of x.actions) await db.q('UPDATE audit_actions SET rating = $2 WHERE id = $1', [a.id, (secs[a.section] || {}).rating || null]);
    for (const c of x.carried) {
      const d = secs[c.section] || {}; const closed = (d.carried || {})[c.id] === 'closed';
      await db.q('UPDATE audit_actions SET status = $2, closed_audit = $3, closed_note = $4 WHERE id = $1', [c.id, closed ? 'closed' : 'open', closed ? x.a.id : null, closed ? str((d.carriedNotes || {})[c.id], 500) || null : null]);
    }
  }
  app.post('/api/audits/:id/submit', needStaff, wrap(async (req, res) => {
    const x = await load(id(req));
    if (x.a.status !== 'draft') throw fail(409, 'This audit has already been sent.');
    const unsigned = signoff(x); if (unsigned.length) throw fail(400, 'Still to sign: ' + unsigned.join('; ') + '.');
    const m = missing(x.tpl.body, x.a.data, x.photos, x.actions, x.carried);
    if (m.length) return res.status(400).json({ error: 'Some sections are not finished yet.', missing: m });
    await settle(x);
    await db.q("UPDATE audits SET status = 'submitted', submitted_at = NOW(), score = $2 WHERE id = $1", [x.a.id, score(x.tpl.body, x.a.data)]);
    res.json({ ok: true });
  }));
  app.post('/api/audits/:id/return', needUser, wrap(async (req, res) => {
    const r = await db.q("UPDATE audits SET status = 'draft', submitted_at = NULL WHERE id = $1 AND status = 'submitted'", [id(req)]);
    if (!r.rowCount) throw fail(409, 'Only an audit waiting for review can be sent back.');
    await db.q("DELETE FROM audit_signatures WHERE audit_id = $1 AND who = 'auditor'", [id(req)]); // the auditor signs again for what they change
    res.json({ ok: true });
  }));
  app.post('/api/audits/:id/publish', needUser, wrap(async (req, res) => {
    const x = await load(id(req));
    if (x.a.status !== 'submitted') throw fail(409, 'Only an audit waiting for review can be published.');
    const m = missing(x.tpl.body, x.a.data, x.photos, x.actions, x.carried);
    if (m.length) return res.status(400).json({ error: 'Some sections are not finished yet.', missing: m });
    await settle(x);
    // Approved and invoiced together, or not at all.
    const client = await billing.ensure(x.site.client), tx = await db.pool.connect(); let invoice = null;
    try {
      await tx.query('BEGIN');
      const done = await tx.query("UPDATE audits SET status = 'published', published_at = NOW(), published_by = $2, score = $3 WHERE id = $1 AND status = 'submitted'", [x.a.id, user(req).name, score(x.tpl.body, x.a.data)]);
      if (!done.rowCount) throw fail(409, 'This audit has already been approved.');
      invoice = await billing.forAudit(tx, { audit: x.a, site: x.site, client });
      await tx.query('COMMIT');
    } catch (e) { await tx.query('ROLLBACK'); throw e; } finally { tx.release(); }
    res.json({ ok: true, invoice });
  }));

  app.get('/audit', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'audit.html')));
};

module.exports.migrate = async function migrate(db) {
  if (!db.pool) return;
  await db.pool.query(SCHEMA);
  await db.pool.query('ALTER TABLE audit_sites ADD COLUMN IF NOT EXISTS portal_ref TEXT'); // the site's reference on the client's own portal, e.g. GRS-001
  await db.pool.query('ALTER TABLE audits ADD COLUMN IF NOT EXISTS planned_on DATE'); // the day it was on the schedule for, if it was started from there
  await db.pool.query(`CREATE TABLE IF NOT EXISTS audit_signatures (
    audit_id INTEGER NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
    who TEXT NOT NULL CHECK (who IN ('auditor', 'manager')),
    name TEXT, role TEXT, image BYTEA, reason TEXT,
    signed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (audit_id, who)
  )`);
  if ((await db.pool.query("SELECT 1 FROM library_versions WHERE name = 'audit' LIMIT 1")).rows.length === 0) {
    const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'audit-seed.json'), 'utf8'));
    await db.pool.query("INSERT INTO library_versions (name, version, body, note, resign, published_by) VALUES ('audit', 1, $1, 'Standard General Audit: 15 sections as in the iAuditor template', FALSE, 'Safety Simplified')", [JSON.stringify(seed)]);
  }
};
module.exports.score = score;
