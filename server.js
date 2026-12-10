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
app.use((req, res, next) => (req.path.startsWith('/api/sign/') || req.path.startsWith('/webhooks/') || /^\/api\/audits\/\d+\/photos$/.test(req.path) ? next() : json(req, res, next))); // signed PDFs and audit photos are large and have their own limit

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
app.get('/api/overview', async (req, res) => {
  if (!user(req)) return res.status(401).json({ error: 'Log in first.' });
  if (req.query.fresh || Date.now() - cache.at > 60000) cache = { at: Date.now(), data: await Promise.all(clients.map(feed)) };
  res.json({ clients: cache.data, at: new Date(cache.at).toISOString() });
});

// ---- libraries: what Safety Simplified keeps once for every client ----
const needUser = (req, res, next) => (user(req) ? next() : res.status(401).json({ error: 'Log in first.' }));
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

staff.routes(app, { needUser, wrap });
app.get('/set-password', (req, res) => res.set('Referrer-Policy', 'no-referrer').sendFile(path.join(__dirname, 'public', 'set-password.html')));

// ---- client auditors: someone from a client (GRS first) doing audits of their own sites with our audit tool ----
// They come in from their own portal, never with a Tresor login: the portal signs a pass with TRESOR_KEY (who it
// is, which client, one minute, one use) and the browser posts it here. That opens the audit tool only, and only
// for that client's sites. Everything else in Tresor stays behind a staff login.
const guestSign = v => v + '.' + crypto.createHmac('sha256', SECRET).update('guest.' + v).digest('base64url');
const cookieOf = (req, name) => { const m = (req.headers.cookie || '').split(';').map(c => c.trim()).find(c => c.startsWith(name + '=')); try { return m ? decodeURIComponent(m.slice(name.length + 1)) : ''; } catch (e) { return ''; } };
function guest(req) {
  const raw = cookieOf(req, 'tresor_guest'), i = raw.lastIndexOf('.');
  if (i < 0 || !safeEq(guestSign(raw.slice(0, i)), raw)) return null;
  let g; try { g = JSON.parse(Buffer.from(raw.slice(0, i), 'base64url').toString()); } catch (e) { return null; }
  const c = clients.find(x => x.id === g.client);
  return c && g.exp > Date.now() ? { name: g.name, email: g.email, guest: true, scope: c } : null;
}
// Whoever is using the audit tool: one of us (everything), or a client auditor (their own client's sites only).
const auditor = req => { const u = user(req); return u ? { ...u, scope: null } : guest(req); };
const needAuditor = (req, res, next) => (auditor(req) ? next() : res.status(401).json({ error: 'Log in first.' }));
const usedPasses = new Map();
app.post('/api/portal/enter', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
  const sorry = () => res.status(401).type('html').send('<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>That did not work</title><body style="font-family:system-ui,sans-serif;background:#f4f1ea;color:#18201b;display:grid;place-items:center;min-height:100vh;margin:0"><div style="background:#fff;border:1px solid #e2ddd2;border-radius:16px;padding:2rem;max-width:420px"><h1 style="font-size:1.2rem;margin:0 0 .5rem">That did not work</h1><p style="margin:0;color:#4b5550">This way in lasts a minute and works once. Go back to your portal and open Audits again.</p></div>');
  const pass = String((req.body || {}).pass || ''), [body, mac] = pass.split('.');
  if (!KEY || !body || !mac || !safeEq(String(mac), crypto.createHmac('sha256', KEY).update('portal-pass.' + body).digest('base64url'))) return sorry();
  let p; try { p = JSON.parse(Buffer.from(body, 'base64url').toString()); } catch (e) { return sorry(); }
  for (const [k, exp] of usedPasses) if (exp < Date.now()) usedPasses.delete(k);
  const c = p && clients.find(x => x.id === p.client);
  if (!c || typeof p.name !== 'string' || typeof p.email !== 'string' || typeof p.id !== 'string' || !(p.exp > Date.now()) || p.exp > Date.now() + 5 * 60 * 1000
    || String(p.aud || '').toLowerCase() !== String(req.get('host') || '').toLowerCase() || usedPasses.has(p.id)) return sorry();
  usedPasses.set(p.id, p.exp);
  const v = Buffer.from(JSON.stringify({ client: c.id, name: p.name.trim().slice(0, 100), email: p.email.trim().toLowerCase().slice(0, 160), exp: Date.now() + 12 * 60 * 60 * 1000 })).toString('base64url');
  console.log('Client auditor in:', p.name, `<${p.email}>`, 'for', c.name);
  res.setHeader('Set-Cookie', `tresor_guest=${encodeURIComponent(guestSign(v))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${12 * 60 * 60}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
  res.redirect(303, '/audit');
});
app.get('/api/audit/me', (req, res) => { const a = auditor(req); res.json({ user: a ? { name: a.name, email: a.email, guest: !!a.guest, client: a.scope ? { name: a.scope.name, url: a.scope.url } : null } : null }); });
app.post('/api/audit/leave', (req, res) => { res.setHeader('Set-Cookie', 'tresor_guest=; Path=/; Max-Age=0'); res.json({ ok: true }); });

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
audits(app, { db, auditor, needAuditor, needUser, wrap, clients, portalSites });

// ---- published audits, for each client's own portal to show (keyed, read only) ----
const auditFeed = require('./lib/audit-feed')(app, { db, needKey, wrap, clients });

// ---- running Safety Simplified: Today, billing, SSIP, inspections, outbox and automations ----
const biz = require('./lib/business')(app, { db, user, needUser, wrap, clients });
const ssip = require('./lib/ssip')(app, { db, user, needUser, wrap, clients, biz });
const inspections = require('./lib/inspections')(app, { db, user, needUser, wrap });

app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: 0 }));
app.get('/healthz', (req, res) => res.json({ ok: true }));
db.migrate().then(() => staff.migrate()).then(() => audits.migrate(db)).then(() => biz.migrate()).then(() => ssip.migrate()).then(() => inspections.migrate()).then(() => { biz.start(); }).then(() => app.listen(process.env.PORT || 3000, () => console.log('Tresor listening on', process.env.PORT || 3000))).catch(e => { console.error('Startup failed:', e); process.exit(1); });
