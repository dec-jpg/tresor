// SSIP: each client's accreditation (CHAS, SafeContractor, Constructionline and so on), when it runs out, and
// where its renewal has got to. Today lists anything running out within 60 days that has not been started, and
// any renewal that has sat at the same stage for more than 10 days. The reminder email to the client has its
// own switch on the Automations page (off to start with).
const SCHEMA = `
CREATE TABLE IF NOT EXISTS ssip (
  id SERIAL PRIMARY KEY,
  client TEXT NOT NULL,
  scheme TEXT NOT NULL,
  member_no TEXT,
  expires_on DATE,
  stage TEXT NOT NULL DEFAULT 'current',
  stage_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  contact TEXT,
  email TEXT,
  notes TEXT,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS ssip_log (
  id SERIAL PRIMARY KEY,
  ssip_id INTEGER NOT NULL REFERENCES ssip(id) ON DELETE CASCADE,
  what TEXT NOT NULL,
  by_name TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`;
const STAGES = { current: 'Current', collecting: 'Collecting documents', submitted: 'Submitted', queries: 'Assessor queries', lapsed: 'Lapsed / not renewing' };
const SCHEMES = ['CHAS', 'SafeContractor', 'Constructionline Gold', 'Constructionline Silver', 'SMAS Worksafe', 'Acclaim', 'Builders Profile', 'Achilles', 'Altius', 'Avetta', 'Veritas'];
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n || 300);
const first = n => String(n || '').trim().split(/\s+/)[0] || 'there';
const ukDate = d => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const reminder = (r, n) => ({ subject: `${r.scheme} renewal for ${r.client}`,
  body: `Hi ${first(r.contact)},\n\nYour ${r.scheme} accreditation for ${r.client} runs out on ${ukDate(r.expires_on)}${n === 2 ? ', which is now about a month away' : ''}. We'd like to get the renewal in early so there is no gap.\n\nCould you reply with anything that has changed since last time (insurance certificates, new staff, training records, any accidents or enforcement), and we will take it from there.\n\nThanks,\nSafety Simplified Ltd` });

module.exports = function ssip(app, { db, user, needUser, wrap, clients, biz }) {
  const fail = (s, m) => Object.assign(new Error(m), { status: s });
  const read = b => {
    const out = { client: str(b.client, 160), scheme: str(b.scheme, 80), member_no: str(b.member_no, 60) || null, expires_on: str(b.expires_on, 10) || null,
      contact: str(b.contact, 120) || null, email: str(b.email, 160).toLowerCase() || null, notes: str(b.notes, 2000) || null };
    if (!out.client) throw fail(400, 'Enter the client.');
    if (!out.scheme) throw fail(400, 'Enter the scheme.');
    if (out.expires_on && !/^\d{4}-\d{2}-\d{2}$/.test(out.expires_on)) throw fail(400, 'Pick the expiry date, or leave it empty.');
    if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw fail(400, 'That email address does not look right.');
    return out;
  };
  const log = (id, what, req) => db.q('INSERT INTO ssip_log (ssip_id, what, by_name) VALUES ($1,$2,$3)', [id, what, user(req).name]);

  app.get('/api/ssip', needUser, wrap(async (req, res) => {
    const rows = (await db.q(`SELECT s.*, (SELECT COALESCE(json_agg(l ORDER BY l.id DESC), '[]') FROM (SELECT id, what, by_name, at FROM ssip_log WHERE ssip_id = s.id ORDER BY id DESC LIMIT 8) l) AS log
      FROM ssip s ORDER BY (s.stage = 'lapsed'), s.expires_on NULLS LAST, s.client`)).rows;
    res.json({ stages: STAGES, schemes: SCHEMES, clients: clients.map(c => c.name), rows });
  }));
  app.post('/api/ssip', needUser, wrap(async (req, res) => {
    const v = read(req.body || {});
    const r = (await db.q('INSERT INTO ssip (client, scheme, member_no, expires_on, contact, email, notes, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
      [v.client, v.scheme, v.member_no, v.expires_on, v.contact, v.email, v.notes, user(req).name])).rows[0];
    await log(r.id, 'Added', req);
    res.json({ id: r.id });
  }));
  app.post('/api/ssip/:id', needUser, wrap(async (req, res) => {
    const v = read(req.body || {});
    const r = await db.q('UPDATE ssip SET client = $2, scheme = $3, member_no = $4, expires_on = $5, contact = $6, email = $7, notes = $8, updated_by = $9, updated_at = NOW() WHERE id = $1',
      [Number(req.params.id) || 0, v.client, v.scheme, v.member_no, v.expires_on, v.contact, v.email, v.notes, user(req).name]);
    if (!r.rowCount) throw fail(404, 'Not found.');
    res.json({ ok: true });
  }));
  // Move a renewal on. "passed" puts it back to current with the new expiry date.
  app.post('/api/ssip/:id/stage', needUser, wrap(async (req, res) => {
    const b = req.body || {}, id = Number(req.params.id) || 0;
    if (b.stage === 'passed') {
      const exp = str(b.expires_on, 10), no = str(b.member_no, 60);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(exp)) throw fail(400, 'Enter the new expiry date.');
      const r = await db.q("UPDATE ssip SET stage = 'current', stage_at = NOW(), expires_on = $2, member_no = COALESCE(NULLIF($3, ''), member_no), updated_by = $4, updated_at = NOW() WHERE id = $1", [id, exp, no, user(req).name]);
      if (!r.rowCount) throw fail(404, 'Not found.');
      await log(id, `Passed, now runs to ${ukDate(exp)}`, req);
      return res.json({ ok: true });
    }
    if (!STAGES[b.stage]) throw fail(400, 'Unknown stage.');
    const r = await db.q('UPDATE ssip SET stage = $2, stage_at = NOW(), updated_by = $3, updated_at = NOW() WHERE id = $1', [id, b.stage, user(req).name]);
    if (!r.rowCount) throw fail(404, 'Not found.');
    await log(id, `Moved to ${STAGES[b.stage]}${str(b.note, 300) ? ': ' + str(b.note, 300) : ''}`, req);
    res.json({ ok: true });
  }));
  app.post('/api/ssip/:id/delete', needUser, wrap(async (req, res) => {
    await db.q('DELETE FROM ssip WHERE id = $1', [Number(req.params.id) || 0]);
    res.json({ ok: true });
  }));

  // Reminder to the client, once at 60 days and once at 30, only while the renewal has not been started.
  // The ref carries the expiry date, so next year's renewal gets its own reminders.
  biz.addRunner(async () => {
    if (!(await biz.on('ssip_reminder'))) return;
    const rows = (await db.q("SELECT *, expires_on - CURRENT_DATE AS days FROM ssip WHERE stage = 'current' AND email IS NOT NULL AND expires_on BETWEEN CURRENT_DATE AND CURRENT_DATE + 60")).rows;
    for (const r of rows) {
      const ref = `${r.id}:${new Date(r.expires_on).toISOString().slice(0, 10)}`;
      if (r.days <= 30) await biz.queue('ssip_reminder_2', ref, r.email, reminder(r, 2));
      else await biz.queue('ssip_reminder_1', ref, r.email, reminder(r, 1));
    }
  });

  return { migrate: () => db.enabled && db.q(SCHEMA) };
};
