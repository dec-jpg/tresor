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
app.use((req, res, next) => (req.path.startsWith('/api/sign/') || /^\/api\/audits\/\d+\/photos$/.test(req.path) ? next() : json(req, res, next))); // signed PDFs and audit photos are large and have their own limit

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
    return { ...c, ok: true, ...(await r.json()) };
  } catch (e) { return { ...c, ok: false, error: e.name === 'AbortError' ? 'Portal did not answer in time' : 'Could not reach the portal' }; }
  finally { clearTimeout(t); }
}
app.get('/api/overview', async (req, res) => {
  if (!user(req)) return res.status(401).json({ error: 'Log in first.' });
  if (req.query.fresh || Date.now() - cache.at > 60000) cache = { at: Date.now(), data: await Promise.all(clients.map(feed)) };
  res.json({ clients: cache.data, at: new Date(cache.at).toISOString() });
});

// ---- into a portal: for clients marked "sso" in clients.json, "Open portal" goes through here. ----
// Tresor signs a pass with TRESOR_KEY (who it is, which portal it is for, good for one minute and one use) and
// the browser posts it to the portal, which logs that person in under their own name. No second password.
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
app.get('/go/:id', (req, res) => {
  const me = user(req), c = clients.find(x => x.id === req.params.id);
  if (!me) return res.redirect('/');
  if (!c || !c.sso || !KEY) return res.redirect(c ? c.url + '/admin' : '/');
  const body = Buffer.from(JSON.stringify({ email: me.email, name: me.name, aud: new URL(c.url).host, exp: Date.now() + 60 * 1000, id: crypto.randomBytes(12).toString('hex') })).toString('base64url');
  const pass = body + '.' + crypto.createHmac('sha256', KEY).update('tresor-pass.' + body).digest('base64url');
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Opening ${esc(c.name)}</title></head>
<body style="font-family:system-ui,sans-serif;background:#f4f1ea;color:#4b5550;display:grid;place-items:center;min-height:100vh;margin:0"><form id="f" method="post" action="${esc(c.url)}/api/tresor/enter"><input type="hidden" name="pass" value="${esc(pass)}"><p>Opening ${esc(c.name)}…</p><noscript><button>Continue</button></noscript></form><script>document.getElementById('f').submit()</script></body></html>`);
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

// ---- policy packs: signing links for clients who are not on a portal ----
require('./lib/packs')(app, { db, user, needUser, wrap });

// ---- site audits: done on site section by section, reviewed and published here ----
const audits = require('./lib/audits');
audits(app, { db, user, needUser, wrap });

app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: 0 }));
app.get('/healthz', (req, res) => res.json({ ok: true }));
db.migrate().then(() => staff.migrate()).then(() => audits.migrate(db)).then(() => app.listen(process.env.PORT || 3000, () => console.log('Tresor listening on', process.env.PORT || 3000))).catch(e => { console.error('Startup failed:', e); process.exit(1); });
