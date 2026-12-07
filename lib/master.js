// One policy master. The 'policies' library is the single set of wording for every client: portals pull it as it
// is, and signing links (lib/packs.js) turn it into the form the signing page and signed PDF are drawn from.
//
// Master form (what the editor saves and the portals read):
//   { key, title, blocks: [ {t:'h', text} | {t:'p', text, lead?} | {t:'ul', items:[...]} ] }
//   "lead" is how many characters at the start of a paragraph are a bold lead-in ("Risk assessment."). Portals
//   ignore it and show the paragraph plain.
// Pack form (what public/pack/app.js draws):
//   { id, title, blocks: [ {k:'h', lvl:2, runs} | {k:'p', runs} | {k:'li', runs} | {k:'sign'} ] }

const text = runs => (runs || []).map(r => r.t).join(' ');

// Pack form to master form. The sign-off block is dropped: every policy gets one when it is drawn for signing.
function fromPack(p) {
  const blocks = [];
  for (const b of p.blocks || []) {
    if (b.k === 'h') blocks.push({ t: 'h', text: text(b.runs) });
    else if (b.k === 'li') { const last = blocks[blocks.length - 1]; if (last && last.t === 'ul') last.items.push(text(b.runs)); else blocks.push({ t: 'ul', items: [text(b.runs)] }); }
    else if (b.k === 'p') {
      const runs = b.runs || [], out = { t: 'p', text: text(runs) };
      if (runs.length > 1 && runs[0].b) out.lead = runs[0].t.length;
      blocks.push(out);
    }
  }
  return { key: p.id, title: p.title, blocks };
}

// Master form to pack form, for the signing page and the signed PDF.
function toPack(p) {
  const run = t => [{ t: String(t || ''), b: false }];
  const blocks = [];
  for (const b of p.blocks || []) {
    if (b.t === 'h') blocks.push({ k: 'h', lvl: 2, runs: run(b.text) });
    else if (b.t === 'ul') for (const item of b.items || []) blocks.push({ k: 'li', runs: run(item) });
    else {
      const t = String(b.text || ''), lead = Number(b.lead) || 0;
      blocks.push({ k: 'p', runs: lead > 0 && lead < t.length ? [{ t: t.slice(0, lead), b: true }, { t: t.slice(lead).trim(), b: false }] : run(t) });
    }
  }
  blocks.push({ k: 'sign' });
  return { id: p.key, title: p.title, blocks };
}

// Policies in the old portal library that the pack wording already covers under another name.
const COVERED_BY = { 'migrant-workers': 'right-to-work' };

// The single master: the full pack wording, plus anything the old portal library held that the pack does not
// (the Privacy Policy, and any policy added since). Nothing is carried twice and nothing is dropped unless the
// pack has its own version of it.
function build(pack, old) {
  const policies = (pack.policies || []).map(fromPack);
  const have = new Set(policies.map(p => p.key));
  const extra = ((old && old.policies) || []).filter(p => p && p.key && !have.has(p.key) && !have.has(COVERED_BY[p.key]));
  // Extras sit just before the closing communication procedure, which stays last.
  const at = policies.findIndex(p => p.key === 'policy-communication');
  policies.splice(at < 0 ? policies.length : at, 0, ...extra);
  return { master: true, policies };
}

// Portals fill in {{company}} and {{about}} only. Where the wording names the person signing, a portal gets
// "The Director" in its place, so no raw {{signer}} reaches a client.
const plain = s => String(s == null ? '' : s).replace(/\{\{\s*signer\s*\}\},\s*\{\{\s*role\s*\}\},?/g, 'The Director').replace(/\{\{\s*signer\s*\}\}/g, 'the Director').replace(/\{\{\s*role\s*\}\}/g, 'Director');
function forPortals(body) {
  if (!body || !Array.isArray(body.policies)) return body;
  return { ...body, policies: body.policies.map(p => ({ ...p, title: plain(p.title), blocks: (p.blocks || []).map(b => (b.t === 'ul' ? { ...b, items: (b.items || []).map(plain) } : { ...b, text: plain(b.text) })) })) };
}

module.exports = { fromPack, toPack, build, forPortals };
