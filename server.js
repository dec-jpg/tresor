// Tresor: Safety Simplified's own side. One page showing every client portal, read from each portal's Tresor feed.
// Variables: TRESOR_KEY (same key as on the portals), SESSION_SECRET (any long string), optional PORT.
// Everyone has their own login and chooses their own password from a one-use link (lib/staff.js); there is no shared
// password. TRESOR_USERS ("dec@...:Dec;frank@...:Frank") only names the first people. Clients are listed in clients.json.
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const db = require('./lib/db');

const clients = JSON.parse(fs.readFileSync(process.env.CLIENTS_FILE || path.join(__dirname, 'clients.json'), 'utf8'));
const KEY = process.env.TRESOR_KEY || '';
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const USERS = Object.fromEntries((process.env.TRESOR_USERS || 'dec@safety-simplified.com:Dec').split(';').map(s => s.trim()).filter(Boolean)
  .map(s => { const [email, name] = s.split(':'); return [email.trim().toLowerCase(), (name || email).trim()]; }));

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
const json = express.json();
app.use((req, res, next) => (req.path.startsWith('/api/sign/') || /^\/api\/audits\/\d+\/(photos|sign)$/.test(req.path) || /^\/api\/audit-clients\/\d+\/logo$/.test(req.path) ? next() : json(req, res, next))); // signed PDFs and audit photos are large and have their own limit

// ---- staff logins: each person has their own password, chosen from a one-use link (lib/staff.js) ----
const staff = require('./lib/staff')({ db, secret: SECRET, envUsers: USERS });
const user = staff.user;
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ---- the overview: every portal's feed, fetched side by side, cached for a minute ----
let cache = { at: 0, data: null };
async function feed(c) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(c.url + '/api/tresor/summary', { headers: { 'x-tresor-key': KEY }, signal: ctl.signal });
    if (!r.ok) return { ...c, ok: false, error: `Portal answered ${r.status}` };
    const out = { ...c, ok: true, ...(await r.json()) };
    // Where we audit the client's sites, their open findings are our open audit actions, not the portal's own count.
    const open = await auditFeed.openActions(c);
    if (open != null && out.counts) out.counts.open_findings = open;
    if (out.kind === 'audits') out.audits = await auditFeed.board(c); // a portal with audits only: the board shows audit figures
    return out;
  } catch (e) { return { ...c, ok: false, error: e.name === 'AbortError' ? 'Portal did not answer in time' : 'Could not reach the portal' }; }
  finally { clearTimeout(t); }
}
app.get('/api/overview', (req, res, next) => needUser(req, res, next), async (req, res) => {
  if (req.query.fresh || Date.now() - cache.at > 60000) cache = { at: Date.now(), data: await Promise.all(clients.map(feed)) };
  res.json({ clients: cache.data, at: new Date(cache.at).toISOString() });
});

// ---- libraries: what Safety Simplified keeps once for every client ----
// needStaff: anyone with a login, which is all the audit tool asks for. needUser: the office, for everything else.
const needStaff = (req, res, next) => (user(req) ? next() : res.status(401).json({ error: 'Log in first.' }));
const needUser = (req, res, next) => needStaff(req, res, () => (user(req).role === 'auditor' ? res.status(403).json({ error: 'Your login is for audits only.' }) : next()));
const needKey = (req, res, next) => { const g = req.get('x-tresor-key') || ''; if (!KEY || g.length !== KEY.length || !safeEq(g, KEY)) return res.status(401).json({ error: 'Not authorised.' }); next(); };
const wrap = fn => (req, res) => fn(req, res).catch(e => res.status(e.status || 500).json({ error: e.message }));

// Portals pull the current published version with this (keyed, no login).
app.get('/api/library/:name', needKey, wrap(async (req, res) => {
  const v = (await db.q('SELECT version, body, note, resign, published_at FROM library_versions WHERE name = $1 ORDER BY version DESC LIMIT 1', [req.params.name])).rows[0];
  if (!v) return res.status(404).json({ error: 'No published version.' });
  res.json(v);
}));
// The editor works on the draft; publishing snapshots it as the next version.
app.get('/api/libraries/:name', needUser, wrap(async (req, res) => {
  const draft = (await db.q('SELECT body, updated_by, updated_at FROM library_drafts WHERE name = $1', [req.params.name])).rows[0] || null;
  const versions = (await db.q('SELECT version, note, resign, published_by, published_at FROM library_versions WHERE name = $1 ORDER BY version DESC', [req.params.name])).rows;
  res.json({ draft, versions, enabled: db.enabled });
}));
app.put('/api/libraries/:name', needUser, wrap(async (req, res) => {
  const body = (req.body || {}).body;
  if (!body || typeof body !== 'object') return res.status(400).json({ error: 'Nothing to save.' });
  await db.q('INSERT INTO library_drafts (name, body, updated_by, updated_at) VALUES ($1,$2,$3,NOW()) ON CONFLICT (name) DO UPDATE SET body = EXCLUDED.body, updated_by = EXCLUDED.updated_by, updated_at = NOW()', [req.params.name, JSON.stringify(body), user(req).name]);
  res.json({ ok: true });
}));
app.post('/api/libraries/:name/publish', needUser, wrap(async (req, res) => {
  const draft = (await db.q('SELECT body FROM library_drafts WHERE name = $1', [req.params.name])).rows[0];
  if (!draft) return res.status(400).json({ error: 'Save a draft first.' });
  const prev = (await db.q('SELECT version FROM library_versions WHERE name = $1 ORDER BY version DESC LIMIT 1', [req.params.name])).rows[0];
  const version = prev ? prev.version + 1 : 1;
  const b = req.body || {};
  await db.q('INSERT INTO library_versions (name, version, body, note, resign, published_by) VALUES ($1,$2,$3,$4,$5,$6)', [req.params.name, version, JSON.stringify(draft.body), String(b.note || '').slice(0, 300), b.resign !== false, user(req).name]);
  cache = { at: 0, data: null };
  res.json({ version });
}));

staff.routes(app, { needUser, needStaff, wrap });
app.get('/set-password', (req, res) => res.set('Referrer-Policy', 'no-referrer').sendFile(path.join(__dirname, 'public', 'set-password.html')));

// ---- clients do not carry out audits: only Safety Simplified does ----
// Portals used to send their own people into the audit tool here. A portal that still has the button gets this page.
app.use('/api/portal/enter', (req, res) => res.status(403).type('html').send('<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Site audits</title><body style="font-family:system-ui,sans-serif;background:#f4f1ea;color:#18201b;display:grid;place-items:center;min-height:100vh;margin:0"><div style="background:#fff;border:1px solid #e2ddd2;border-radius:16px;padding:2rem;max-width:420px"><h1 style="font-size:1.2rem;margin:0 0 .5rem">Site audits</h1><p style="margin:0;color:#4b5550">Audits are carried out by Safety Simplified. Your finished reports are on the Audits page of your own portal.</p></div></body></html>'));
app.get('/api/audit/me', (req, res) => { const u = user(req); res.json({ user: u ? { name: u.name, email: u.email, role: u.role } : null }); });

// ---- policy packs: signing links for clients who are not on a portal ----
require('./lib/packs')(app, { db, user, needUser, wrap });

// ---- site audits: done on site section by section, reviewed and published here ----
const audits = require('./lib/audits');
// A client portal's own list of sites (reference and name), for the audit tool to bring in. Null if it cannot be read.
async function portalSites(c) {
  const get = async path => { const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 6000); try { return await fetch(c.url + path, { headers: { 'x-tresor-key': KEY }, signal: ctl.signal }); } finally { clearTimeout(t); } };
  let r = await get('/api/tresor/sites');
  if (r.status === 404) r = await get('/api/tresor/summary'); // a portal without the full list yet: the summary carries its busiest sites
  if (!r.ok) return null;
  const list = (await r.json()).sites;
  return Array.isArray(list) ? list : null;
}
const billing = require('./lib/billing')(app, { db, user, needUser, needStaff, wrap, clients });
const schedule = require('./lib/schedule')(app, { db, user, needUser, needStaff, wrap, billing });
audits(app, { db, user, needStaff, needUser, wrap, clients, portalSites, billing, schedule });

// ---- published audits, for each client's own portal to show (keyed, read only) ----
const auditFeed = require('./lib/audit-feed')(app, { db, needKey, wrap, clients });

app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: 0 }));
app.get('/healthz', (req, res) => res.json({ ok: true }));
db.migrate().then(() => staff.migrate()).then(() => audits.migrate(db)).then(() => billing.migrate()).then(() => schedule.migrate()).then(() => schedule.start()).then(() => app.listen(process.env.PORT || 3000, () => console.log('Tresor listening on', process.env.PORT || 3000))).catch(e => { console.error('Startup failed:', e); process.exit(1); });
