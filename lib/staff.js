// Staff logins: each person at Safety Simplified has their own login and chooses their own password
// from a one-use link, the same way the Elevate portal does it. Nobody else ever sets or sees it.
//
// People already listed in TRESOR_USERS are carried over on first start. Until they choose their own
// password they can still get in with the shared TRESOR_PASSWORD; once they have chosen one, the
// shared password stops working for them. Without a database, Tresor falls back to the shared password.
const crypto = require('crypto');

const LINK_DAYS = 14;
const SESSION_DAYS = 30;
const MIN_LENGTH = 10;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS staff (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  invite_token TEXT,
  invite_expires TIMESTAMPTZ,
  session_version INTEGER NOT NULL DEFAULT 0,
  added_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login TIMESTAMPTZ
);`;

const hashPassword = pw => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 64).toString('hex'); };
const checkPassword = (pw, stored) => {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash || salt === 'unset') return false;
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64), want = Buffer.from(hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
};
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const isEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;
const fail = (status, message) => Object.assign(new Error(message), { status });

module.exports = function staff({ db, secret, sharedPassword, envUsers }) {
  // Everyone who can log in, keyed by email. Kept in memory so checking a login cookie needs no database call;
  // reloaded after every change. Without a database it is just the TRESOR_USERS list on the shared password.
  let people = new Map(Object.entries(envUsers).map(([email, name]) => [email, { id: null, email, name, password_hash: 'shared', session_version: 0 }]));
  const load = async () => { people = new Map((await db.q('SELECT * FROM staff ORDER BY id')).rows.map(r => [r.email, r])); };

  async function migrate() {
    if (!db.enabled) return console.log('Tresor: no DATABASE_URL, staff logins stay on the shared password');
    await db.q(SCHEMA);
    // First start only, so that someone removed later does not come back at the next restart.
    if ((await db.q('SELECT 1 FROM staff LIMIT 1')).rows.length === 0) for (const [email, name] of Object.entries(envUsers)) {
      await db.q("INSERT INTO staff (email, name, password_hash, added_by) VALUES ($1,$2,'shared','Tresor') ON CONFLICT (email) DO NOTHING", [email, name]);
    }
    await load();
  }

  // ---- sessions: a signed cookie holding the email and that person's session number. Changing a password
  // moves the number on, which signs them out everywhere else. ----
  const sign = v => v + '.' + crypto.createHmac('sha256', secret).update(v).digest('base64url');
  const unsign = s => { if (!s) return null; const i = s.lastIndexOf('.'); if (i < 0) return null; const v = s.slice(0, i); return safeEq(sign(v), s) ? v : null; };
  const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => { try { return [k, decodeURIComponent(v.join('='))]; } catch (e) { return [k, '']; } }));
  const user = req => {
    const v = unsign(cookies(req).tresor); if (!v) return null;
    const [email, n] = v.split('|'); const p = people.get(email);
    return p && Number(n || 0) === p.session_version ? { id: p.id, email: p.email, name: p.name } : null;
  };
  const setCookie = (res, p) => res.setHeader('Set-Cookie', `tresor=${encodeURIComponent(sign(`${p.email}|${p.session_version}`))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * SESSION_DAYS}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);

  // A few wrong guesses and that address waits ten minutes.
  const tries = new Map();
  const limited = (req, res, next) => {
    const now = Date.now(), k = req.ip || 'x', t = (tries.get(k) || []).filter(at => now - at < 10 * 60 * 1000);
    if (t.length >= 20) return res.status(429).json({ error: 'Too many tries. Wait ten minutes and try again.' });
    t.push(now); tries.set(k, t); if (tries.size > 5000) tries.clear();
    next();
  };

  function routes(app, { needUser, wrap }) {
    const base = req => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    const live = p => !!p.invite_token && new Date(p.invite_expires) > new Date();
    const status = p => (p.password_hash === 'shared' ? 'shared' : p.password_hash.startsWith('unset:') ? 'waiting' : 'own');

    app.get('/api/me', (req, res) => res.json({ user: user(req) }));
    app.post('/api/login', limited, wrap(async (req, res) => {
      const email = String((req.body || {}).email || '').trim().toLowerCase(), pw = String((req.body || {}).password || '');
      const p = people.get(email);
      const ok = p && pw && (p.password_hash === 'shared' ? !!sharedPassword && safeEq(pw, sharedPassword) : checkPassword(pw, p.password_hash));
      if (!ok) throw fail(401, 'Email or password not right.');
      if (db.enabled) db.q('UPDATE staff SET last_login = NOW() WHERE id = $1', [p.id]).catch(() => {});
      setCookie(res, p);
      res.json({ user: { id: p.id, email: p.email, name: p.name } });
    }));
    app.post('/api/logout', (req, res) => { res.setHeader('Set-Cookie', 'tresor=; Path=/; Max-Age=0'); res.json({ ok: true }); });

    // The one-use link: the page asks for a new password, this saves it and signs them in.
    app.get('/api/set-password', limited, wrap(async (req, res) => {
      const p = (await db.q('SELECT name, email FROM staff WHERE invite_token = $1 AND invite_expires > NOW()', [String(req.query.token || '')])).rows[0];
      if (!p || !req.query.token) throw fail(404, 'This link has been used or has run out. Ask for a new one.');
      res.json({ name: p.name, email: p.email });
    }));
    app.post('/api/set-password', limited, wrap(async (req, res) => {
      const token = String((req.body || {}).token || ''), pw = String((req.body || {}).password || '');
      if (pw.length < MIN_LENGTH) throw fail(400, `Use at least ${MIN_LENGTH} characters.`);
      if (sharedPassword && safeEq(pw, sharedPassword)) throw fail(400, 'Choose one that is different from the old shared password.');
      const p = (await db.q('UPDATE staff SET password_hash = $2, invite_token = NULL, invite_expires = NULL, session_version = session_version + 1, last_login = NOW() WHERE invite_token = $1 AND invite_expires > NOW() RETURNING *', [token, hashPassword(pw)])).rows[0];
      if (!p || !token) throw fail(400, 'This link has been used or has run out. Ask for a new one.');
      await load(); setCookie(res, p);
      res.json({ ok: true });
    }));

    // Change your own password while logged in.
    app.post('/api/password', needUser, limited, wrap(async (req, res) => {
      const me = people.get(user(req).email), now = String((req.body || {}).current || ''), next = String((req.body || {}).next || '');
      if (!db.enabled) throw fail(503, 'Tresor has no database yet (DATABASE_URL).');
      if (next.length < MIN_LENGTH) throw fail(400, `Use at least ${MIN_LENGTH} characters.`);
      if (sharedPassword && safeEq(next, sharedPassword)) throw fail(400, 'Choose one that is different from the old shared password.');
      if (!(me.password_hash === 'shared' ? !!sharedPassword && safeEq(now, sharedPassword) : checkPassword(now, me.password_hash))) throw fail(401, 'Current password not right.');
      const p = (await db.q('UPDATE staff SET password_hash = $2, invite_token = NULL, invite_expires = NULL, session_version = session_version + 1 WHERE id = $1 RETURNING *', [me.id, hashPassword(next)])).rows[0];
      await load(); setCookie(res, p);
      res.json({ ok: true });
    }));

    // ---- people who can log in ----
    app.get('/api/staff', needUser, wrap(async (req, res) => {
      if (db.enabled) await load();
      const me = user(req);
      res.json({ enabled: db.enabled, linkDays: LINK_DAYS, staff: [...people.values()].map(p => ({ id: p.id, email: p.email, name: p.name, you: p.email === me.email, status: status(p), last_login: p.last_login || null,
        link: live(p) ? `${base(req)}/set-password?token=${p.invite_token}` : '', link_expires: live(p) ? p.invite_expires : null })) });
    }));
    // Add someone, or make a fresh link for someone already on the list. Either way the answer is a link to send them.
    app.post('/api/staff', needUser, wrap(async (req, res) => {
      const email = String((req.body || {}).email || '').trim().toLowerCase(), name = String((req.body || {}).name || '').trim().slice(0, 80);
      if (!isEmail(email)) throw fail(400, 'That email does not look right.');
      const token = crypto.randomBytes(24).toString('hex'), had = people.get(email);
      if (had) await db.q(`UPDATE staff SET invite_token = $2, invite_expires = NOW() + INTERVAL '${LINK_DAYS} days', name = COALESCE(NULLIF($3, ''), name) WHERE id = $1`, [had.id, token, name]);
      else {
        if (!name) throw fail(400, 'Add their name too.');
        await db.q(`INSERT INTO staff (email, name, password_hash, invite_token, invite_expires, added_by) VALUES ($1,$2,$3,$4, NOW() + INTERVAL '${LINK_DAYS} days', $5)`, [email, name, 'unset:' + crypto.randomBytes(16).toString('hex'), token, user(req).name]);
      }
      await load();
      res.json({ ok: true, existed: !!had, link: `${base(req)}/set-password?token=${token}` });
    }));
    app.post('/api/staff/:id/remove', needUser, wrap(async (req, res) => {
      const id = Number(req.params.id);
      if (id === user(req).id) throw fail(400, 'You cannot remove yourself.');
      await db.q('DELETE FROM staff WHERE id = $1', [id]);
      await load();
      res.json({ ok: true });
    }));
  }

  return { migrate, user, routes };
};
