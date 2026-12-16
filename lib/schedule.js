// The audit schedule on the dashboard. Hannah keeps planning in her Google Sheet; Tresor reads it (google/Schedule.gs)
// and never writes to it. Each job is matched to its site in the audit tool so the audit opens with everything filled in.
// Variable: SCHEDULE_URL, the line printed by "link" in google/Schedule.gs (web address and key together).
const { read, key, postcode, monthOf } = require('./schedule-read');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schedule_files (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT,
  updated TIMESTAMPTZ,
  tabs JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS schedule_reads (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  read_at TIMESTAMPTZ,
  error TEXT,
  since DATE -- the day the schedule was first read: jobs before it were done the old way
);
CREATE TABLE IF NOT EXISTS schedule_sites (
  place TEXT PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES audit_sites(id) ON DELETE CASCADE,
  set_by TEXT
);`;
const FRESH = 3 * 60 * 1000, EVERY = 15 * 60 * 1000;
const fail = (status, message) => Object.assign(new Error(message), { status });
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

module.exports = function schedule(app, { db, user, needUser, needStaff, wrap, billing }) {
  const source = () => { const raw = process.env.SCHEDULE_URL || ''; if (!raw) return null; try { const u = new URL(raw), k = u.searchParams.get('key'); u.search = ''; return k ? { url: u.href, key: k } : null; } catch (e) { return null; } };
  // Last month to two months ahead, as the sheets are named.
  const months = () => { const [y, m] = today().split('-').map(Number); return [-1, 0, 1, 2].map(k => new Date(Date.UTC(y, m - 1 + k, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).toUpperCase()); };

  // ---- reading the sheet: kept in the database, so a day's jobs are still there if Google cannot be reached ----
  let parsed = null, tried = 0, busy = null;
  async function fetchSheet() {
    const s = source(); if (!s) return;
    const want = months(); let files, error = null;
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 40000);
    try {
      const r = await fetch(s.url, { method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ key: s.key, months: want }), signal: ctl.signal });
      const j = await r.json().catch(() => null);
      if (!j || !j.ok || !Array.isArray(j.files)) error = (j && j.error) || 'Google did not give the schedule.';
      else files = j.files;
    } catch (e) { error = e.name === 'AbortError' ? 'Google took too long to answer.' : 'Google could not be reached.'; }
    finally { clearTimeout(t); }
    if (!error && !files.length) error = 'No sheet named "Audit Schedule" was found for this month or the next two.';
    if (error) return db.q('INSERT INTO schedule_reads (id, error) VALUES (1,$1) ON CONFLICT (id) DO UPDATE SET error = EXCLUDED.error', [error]);
    const c = await db.pool.connect();
    try {
      await c.query('BEGIN');
      // Months outside the ones asked for are kept as they were last read; the ones asked for are replaced.
      const old = (await c.query('SELECT id, name FROM schedule_files')).rows.filter(f => want.some(m => f.name.toUpperCase().replace(/\s+/g, ' ').includes(m))).map(f => f.id);
      await c.query('DELETE FROM schedule_files WHERE id = ANY($1) OR id = ANY($2)', [old, files.map(f => String(f.id))]);
      for (const f of files) await c.query('INSERT INTO schedule_files (id, name, url, updated, tabs) VALUES ($1,$2,$3,$4,$5)', [String(f.id), String(f.name), /^https:\/\/docs\.google\.com\//.test(f.url) ? f.url : null, f.updated || null, JSON.stringify(f.tabs || [])]);
      await c.query('INSERT INTO schedule_reads (id, read_at, error, since) VALUES (1, NOW(), NULL, $1) ON CONFLICT (id) DO UPDATE SET read_at = NOW(), error = NULL, since = COALESCE(schedule_reads.since, EXCLUDED.since)', [today()]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    parsed = null;
  }
  const refresh = () => (busy = busy || fetchSheet().catch(e => console.error('Schedule:', e.message)).finally(() => { tried = Date.now(); busy = null; }));
  async function current(force) {
    // The first person to look after a few minutes gets a fresh read; if Google is slow they get the last one instead.
    if (source() && (force || Date.now() - tried > FRESH)) { const r = refresh(); await (force ? r : Promise.race([r, new Promise(ok => setTimeout(ok, 6000))])); }
    if (!parsed) { const files = (await db.q('SELECT id, name, url, updated, tabs FROM schedule_files ORDER BY name')).rows; parsed = { files, ...read(files) }; }
    return parsed;
  }

  // ---- matching a job to its site in the audit tool ----
  const placeOf = (job, client) => `${client ? 'c' + client.id : key(job.client)}|${job.postcode || key(job.address)}`;
  const PLAIN = new Set(['the', 'and', 'off', 'road', 'lane', 'street', 'way', 'avenue', 'site', 'phase', 'homes', 'land', 'ltd', 'town', 'park']);
  function siteFor(job, client, sites, links) {
    const linked = links.get(placeOf(job, client)); if (linked) { const s = sites.find(x => x.id === linked); if (s) return s; }
    if (!client) return null;
    const own = sites.filter(s => s.billing && s.billing.id === client.id);
    const only = list => (list.length === 1 ? list[0] : null);
    if (job.postcode) { const hit = only(own.filter(s => postcode(`${s.address || ''} ${s.site}`) === job.postcode)); if (hit) return hit; }
    // No postcode on the site: every word of its name that means something has to be in the address, and only one site may fit.
    const words = new Set(key(job.address).split(' '));
    return only(own.filter(s => { const pc = postcode(`${s.address || ''} ${s.site}`); if (pc && job.postcode && pc !== job.postcode) return false;
      const w = key(s.site).split(' ').filter(x => x.length > 2 && !PLAIN.has(x)); return w.length && w.every(x => words.has(x)); }));
  }
  async function context() {
    const clients = await billing.all();
    const sites = (await db.q('SELECT id, client, site, address, manager FROM audit_sites WHERE active ORDER BY client, site')).rows.map(s => ({ ...s, billing: billing.match(clients, s.client) }));
    const links = new Map((await db.q('SELECT place, site_id FROM schedule_sites')).rows.map(r => [r.place, r.site_id]));
    return { clients, sites, links };
  }
  const day = d => (d == null ? null : d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d).slice(0, 10));

  async function dress(jobs, office, since) {
    if (!jobs.length) return new Map();
    for (const name of new Set(jobs.map(j => j.client))) if (!billing.match(await billing.all(), name)) await billing.ensure(name); // a client new to the sheet
    const { clients, sites, links } = await context();
    const audits = (await db.q(`SELECT a.id, a.site_id, a.status, a.score, a.auditor, a.planned_on, (a.started_at AT TIME ZONE 'Europe/London')::date AS started_on, i.seq, i.status AS invoice, i.amount_pence
      FROM audits a LEFT JOIN audit_invoices i ON i.audit_id = a.id ORDER BY a.id`)).rows.map(a => ({ ...a, on: day(a.planned_on) || day(a.started_on) }));
    const out = new Map();
    for (const j of jobs) {
      const client = billing.match(clients, j.client), site = siteFor(j, client, sites, links);
      const mine = site ? audits.filter(a => a.site_id === site.id) : [];
      const a = mine.filter(x => x.on === j.date).pop() || null;
      // A visit already under way at this site is carried on, not started twice. It does not reach back to older jobs.
      const open = !a && j.date && !(since && j.date < since) && mine.find(x => x.status === 'draft' && Date.parse(x.on) - Date.parse(j.date) <= 7 * 864e5);
      const v = { type: 'job', key: j.key, date: j.date, client: client ? client.name : j.client, name: site ? site.site : j.name, address: j.address, contact: j.contact, tel: j.tel, who: j.who, notes: j.notes, off: j.off,
        site_id: site ? site.id : null, audit_id: a ? a.id : open ? open.id : null, status: a ? a.status : j.off ? 'off' : open ? 'draft' : j.date && since && j.date < since ? 'before' : 'planned', auditor: a ? a.auditor : null, score: a && a.score != null ? Number(a.score) : null };
      if (office) Object.assign(v, { confirmation: j.confirmation, invoice: a && a.seq ? { number: billing.number(a.seq), status: a.invoice, rate: a.amount_pence != null } : null, no_rate: !client || client.rate_pence == null });
      out.set(j.key, v);
    }
    return out;
  }
  const jobsIn = days => days.flatMap(d => d.items.filter(i => i.type === 'job'));

  app.get('/api/schedule', needStaff, wrap(async (req, res) => {
    const me = user(req), office = me.role !== 'auditor', from = isDate(req.query.from) ? req.query.from : today(), to = isDate(req.query.to) ? req.query.to : from;
    const p = await current(false), days = p.days.filter(d => d.date >= from && d.date <= to);
    const back = new Date(Date.parse(today() + 'T00:00:00Z') - 14 * 864e5).toISOString().slice(0, 10);
    const late = req.query.late ? p.days.filter(d => d.date >= back && d.date < today()) : [];
    const loose = office ? p.undated : [];
    const last = (await db.q('SELECT read_at, error, since FROM schedule_reads WHERE id = 1')).rows[0] || {};
    const v = await dress([...jobsIn(days), ...jobsIn(late), ...loose], office, day(last.since));
    res.json({ today: today(), connected: !!source(), read_at: last.read_at || null, error: last.error || null,
      days: days.map(d => ({ date: d.date, items: d.items.map(i => (i.type === 'job' ? v.get(i.key) : { type: 'note', text: i.text })) })),
      late: jobsIn(late).map(j => v.get(j.key)).filter(j => j.status === 'planned' || j.status === 'draft'),
      ...(office ? { undated: loose.map(j => ({ ...v.get(j.key), tab: j.tab })), warnings: p.warnings, files: p.files.map(f => ({ name: f.name, url: f.url, month: monthOf(f.name) })) } : {}) });
  }));
  app.post('/api/schedule/refresh', needStaff, wrap(async (req, res) => { if (Date.now() - tried > 10000) await current(true); res.json({ ok: true }); }));

  const find = async k => { const p = await current(false), j = [...jobsIn(p.days), ...p.undated].find(x => x.key === String(k || '')); if (!j) throw fail(404, 'That job is no longer on the schedule. Refresh and look again.'); return j; };
  // The site for a job, made from the sheet if the audit tool does not have it yet. Used when an audit is started.
  async function siteForStart(k, name) {
    const job = await find(k), client = await billing.ensure(job.client), { sites, links } = await context();
    let site = siteFor(job, client, sites, links);
    if (!site) site = (await db.q('INSERT INTO audit_sites (client, site, address, created_by) VALUES ($1,$2,$3,$4) RETURNING *', [client.name, job.name, job.address, `${name}, from the schedule`])).rows[0];
    else if (!site.address) await db.q('UPDATE audit_sites SET address = $2 WHERE id = $1', [site.id, job.address]);
    await db.q('INSERT INTO schedule_sites (place, site_id, set_by) VALUES ($1,$2,$3) ON CONFLICT (place) DO NOTHING', [placeOf(job, client), site.id, name]);
    return { site_id: site.id, date: job.date };
  }
  // The office can say which site a job is, when the sheet and the audit tool call it different things.
  app.post('/api/schedule/site', needUser, wrap(async (req, res) => {
    const job = await find((req.body || {}).key), client = await billing.ensure(job.client), id = Number((req.body || {}).site_id) || 0;
    if (!(await db.q('SELECT 1 FROM audit_sites WHERE id = $1 AND active', [id])).rows.length) throw fail(404, 'Pick a site.');
    await db.q('INSERT INTO schedule_sites (place, site_id, set_by) VALUES ($1,$2,$3) ON CONFLICT (place) DO UPDATE SET site_id = EXCLUDED.site_id, set_by = EXCLUDED.set_by', [placeOf(job, client), id, user(req).name]);
    res.json({ ok: true });
  }));

  return {
    migrate: () => db.enabled && db.q(SCHEMA), siteForStart,
    start: () => { if (db.enabled && source()) { refresh(); setInterval(refresh, EVERY).unref(); } }
  };
};
