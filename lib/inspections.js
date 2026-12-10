// Inspections: how often each site should be visited, and when each is next due. The last visit is the latest
// audit sent or published for that site in the audit tool, so nothing has to be entered twice. A site with a
// frequency and no visit yet is due now.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS inspection_plans (
  site_id INTEGER PRIMARY KEY REFERENCES audit_sites(id) ON DELETE CASCADE,
  every_days INTEGER NOT NULL CHECK (every_days BETWEEN 1 AND 400),
  note TEXT,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`;
// Every planned, active site with its last visit and next due date.
const INSPECTIONS_DUE = `SELECT s.id AS site_id, s.client, s.site, p.every_days, p.note,
    l.last_visit, COALESCE((l.last_visit AT TIME ZONE 'Europe/London')::date + p.every_days, CURRENT_DATE) AS next_due,
    (SELECT COUNT(*)::int FROM audits d WHERE d.site_id = s.id AND d.status = 'draft') AS drafts
  FROM inspection_plans p JOIN audit_sites s ON s.id = p.site_id
  LEFT JOIN LATERAL (SELECT MAX(COALESCE(a.submitted_at, a.started_at)) AS last_visit FROM audits a WHERE a.site_id = s.id AND a.status <> 'draft') l ON TRUE
  WHERE s.active`;
const EVERY = [[7, 'Weekly'], [14, 'Every 2 weeks'], [28, 'Every 4 weeks'], [30, 'Monthly'], [42, 'Every 6 weeks'], [61, 'Every 2 months'], [91, 'Quarterly'], [182, 'Every 6 months'], [365, 'Yearly']];

function inspections(app, { db, user, needUser, wrap }) {
  app.get('/api/inspections', needUser, wrap(async (req, res) => {
    const rows = (await db.q(`SELECT s.id AS site_id, s.client, s.site, p.every_days, p.note, d.last_visit, d.next_due, d.drafts,
        (SELECT MAX(COALESCE(a.submitted_at, a.started_at)) FROM audits a WHERE a.site_id = s.id AND a.status <> 'draft') AS any_visit
      FROM audit_sites s LEFT JOIN inspection_plans p ON p.site_id = s.id LEFT JOIN (${INSPECTIONS_DUE}) d ON d.site_id = s.id
      WHERE s.active ORDER BY (p.every_days IS NULL), d.next_due NULLS LAST, s.client, s.site`)).rows;
    res.json({ every: EVERY, rows });
  }));
  app.post('/api/inspections/:siteId', needUser, wrap(async (req, res) => {
    const id = Number(req.params.siteId) || 0, days = Number((req.body || {}).every_days) || 0;
    const note = String((req.body || {}).note || '').trim().slice(0, 300) || null;
    if (!days) { await db.q('DELETE FROM inspection_plans WHERE site_id = $1', [id]); return res.json({ ok: true }); }
    if (days < 1 || days > 400) return res.status(400).json({ error: 'Pick how often.' });
    await db.q(`INSERT INTO inspection_plans (site_id, every_days, note, updated_by) VALUES ($1,$2,$3,$4)
      ON CONFLICT (site_id) DO UPDATE SET every_days = EXCLUDED.every_days, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [id, days, note, user(req).name]);
    res.json({ ok: true });
  }));
  return { migrate: () => db.enabled && db.q(SCHEMA) };
}
module.exports = inspections;
module.exports.INSPECTIONS_DUE = INSPECTIONS_DUE;
