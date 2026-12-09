// Published audits for a client's own portal. A portal asks with the shared TRESOR_KEY and its client id
// (as in clients.json) and gets that client's published audits only: never drafts, never audits waiting for
// review, never another client's. The portal shows them to the client; nothing here can be changed from there.
//
// An audit site belongs to a client when the client typed on the site in Tresor matches the client's name in
// clients.json (with or without Ltd), its id, or one of its "audits" names, e.g. "audits": ["GRS Groundworks"].
const norm = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\b(ltd|limited)\b/g, ' ').replace(/\s+/g, ' ').trim();

// Does an audit site (by the client typed on it) belong to this client from clients.json?
const belongs = (c, siteClient) => new Set([c.name, c.id, ...(c.audits || [])].map(norm).filter(Boolean)).has(norm(siteClient));

module.exports = function auditFeed(app, { db, needKey, wrap, clients }) {
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const names = c => new Set([c.name, c.id, ...(c.audits || [])].map(norm).filter(Boolean));
  const client = req => { const c = clients.find(x => x.id === String(req.query.client || '')); if (!c) throw fail(404, 'Unknown client.'); return c; };
  const sitesOf = async c => { const set = names(c); return (await db.q('SELECT id, client, site, address, manager, portal_ref FROM audit_sites WHERE active ORDER BY site')).rows.filter(s => set.has(norm(s.client))); };
  const num = v => (v == null ? null : Number(v));
  const titles = async () => { const out = {}; for (const t of (await db.q("SELECT version, body FROM library_versions WHERE name = 'audit'")).rows) out[t.version] = Object.fromEntries(t.body.sections.map(s => [s.id, s.title])); return out; };

  async function summary(c) {
    const sites = await sitesOf(c), ids = sites.map(s => s.id);
    if (!ids.length) return { sites: [], actions: [] };
    const audits = (await db.q("SELECT id, site_id, visit_no, score, auditor, published_at, COALESCE(submitted_at, started_at) AS visited_at FROM audits WHERE site_id = ANY($1) AND status = 'published' ORDER BY id DESC", [ids])).rows;
    const t = await titles();
    const actions = (await db.q(`SELECT x.id, x.site_id, x.section, x.issue, x.rating, r.visit_no, r.template_version, COALESCE(r.submitted_at, r.started_at) AS raised_at
      FROM audit_actions x JOIN audits r ON r.id = x.raised_audit WHERE x.site_id = ANY($1) AND x.status = 'open' AND r.status = 'published' ORDER BY x.id`, [ids])).rows;
    const out = sites.map(s => {
      const mine = audits.filter(a => a.site_id === s.id).map(a => ({ id: a.id, visit_no: a.visit_no, score: num(a.score), auditor: a.auditor, visited_at: a.visited_at, published_at: a.published_at }));
      return { id: s.id, site: s.site, portal_ref: s.portal_ref, address: s.address, manager: s.manager, latest: mine[0] || null, history: mine, open_actions: actions.filter(x => x.site_id === s.id).length };
    }).filter(s => s.latest);
    const shown = new Set(out.map(s => s.id));
    return { sites: out, actions: actions.filter(x => shown.has(x.site_id)).map(x => ({ id: x.id, site_id: x.site_id, site: sites.find(s => s.id === x.site_id).site, section: x.section,
      section_title: (t[x.template_version] || {})[x.section] || x.section, issue: x.issue, rating: x.rating, visit_no: x.visit_no, raised_at: x.raised_at })) };
  }

  app.get('/api/portal/audits', needKey, wrap(async (req, res) => {
    const c = client(req);
    res.json({ client: { id: c.id, name: c.name }, ...(await summary(c)), at: new Date().toISOString() });
  }));

  // One published audit in full, as the report shows it.
  app.get('/api/portal/audits/:id', needKey, wrap(async (req, res) => {
    const c = client(req), ids = (await sitesOf(c)).map(s => s.id), id = Number(req.params.id) || 0;
    const a = (await db.q("SELECT * FROM audits WHERE id = $1 AND status = 'published' AND site_id = ANY($2)", [id, ids])).rows[0];
    if (!a) throw fail(404, 'That audit is not here.');
    const site = (await db.q('SELECT id, client, site, address, manager FROM audit_sites WHERE id = $1', [a.site_id])).rows[0];
    const tpl = (await db.q("SELECT version, body FROM library_versions WHERE name = 'audit' AND version = $1", [a.template_version])).rows[0];
    const photos = (await db.q('SELECT id, section, slot FROM audit_photos WHERE audit_id = $1 ORDER BY id', [a.id])).rows;
    const actions = (await db.q('SELECT id, section, issue, rating, status FROM audit_actions WHERE raised_audit = $1 ORDER BY id', [a.id])).rows;
    // Actions from earlier visits that were still open when this visit happened (closed on it, or later, or not yet).
    const carried = (await db.q(`SELECT x.id, x.section, x.issue, x.rating, x.status, x.closed_audit, x.closed_note, r.visit_no
      FROM audit_actions x JOIN audits r ON r.id = x.raised_audit
      WHERE x.site_id = $1 AND r.id < $2 AND r.status = 'published' AND (x.status = 'open' OR x.closed_audit >= $2) ORDER BY x.id`, [a.site_id, a.id])).rows;
    const previous = (await db.q("SELECT id, visit_no, score FROM audits WHERE site_id = $1 AND id < $2 AND status = 'published' ORDER BY id DESC LIMIT 6", [a.site_id, a.id])).rows;
    res.json({ audit: { id: a.id, visit_no: a.visit_no, data: a.data, auditor: a.auditor, score: num(a.score), visited_at: a.submitted_at || a.started_at, published_at: a.published_at, published_by: a.published_by },
      site, template: tpl.body, photos, actions, carried, previous: previous.map(p => ({ ...p, score: num(p.score) })) });
  }));

  app.get('/api/portal/audit-photos/:id', needKey, wrap(async (req, res) => {
    const c = client(req), ids = (await sitesOf(c)).map(s => s.id);
    const p = (await db.q("SELECT p.mime, p.bytes FROM audit_photos p JOIN audits a ON a.id = p.audit_id WHERE p.id = $1 AND a.status = 'published' AND a.site_id = ANY($2)", [Number(req.params.id) || 0, ids])).rows[0];
    if (!p) throw fail(404, 'No such photo.');
    res.setHeader('Content-Type', p.mime); res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(p.bytes);
  }));

  // For Tresor's own board: how many audit actions a client has open, or null if we have not audited them.
  // Also for the board: the audit figures for a client whose portal is audits only (sites audited, average of each
  // site's latest score, when the last audit was).
  const board = async c => { if (!db.enabled) return null; try { const s = await summary(c), scores = s.sites.map(x => x.latest.score).filter(v => v != null);
    return { sites: s.sites.length, published: s.sites.reduce((a, x) => a + x.history.length, 0), average: scores.length ? Math.round(scores.reduce((a, v) => a + v, 0) / scores.length * 10) / 10 : null,
      open: s.actions.length, high: s.actions.filter(x => x.rating === 'high').length, latest_at: s.sites.map(x => x.latest.visited_at).sort((a, b) => new Date(a) - new Date(b)).pop() || null }; } catch (e) { return null; } };
  return { board, openActions: async c => { if (!db.enabled) return null; try { const s = await summary(c); return s.sites.length ? s.actions.length : null; } catch (e) { return null; } } };
};
module.exports.belongs = belongs;
module.exports.norm = norm;
