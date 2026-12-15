// Tresor's Google side: the Apps Script web app (google/Code.gs) that emails clients from Hannah's account and
// files signed documents in Drive. Variables: GOOGLE_RECEIVER_URL and GOOGLE_RECEIVER_SECRET. Off without them.
const RECEIVER = process.env.GOOGLE_RECEIVER_URL || '';
const RECEIVER_SECRET = process.env.GOOGLE_RECEIVER_SECRET || '';
const clean = s => String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
const two = n => String(n).padStart(2, '0');
const ukDate = d => `${two(d.getDate())}-${two(d.getMonth() + 1)}-${d.getFullYear()}`;

async function google(payload) {
  if (!RECEIVER) return { ok: false, off: true };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 45000);
  try {
    const r = await fetch(RECEIVER, { method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...payload, secret: RECEIVER_SECRET }), signal: ctl.signal });
    const j = await r.json().catch(() => null);
    return j && j.ok ? j : { ok: false, error: (j && j.error) || `Google receiver answered ${r.status}` };
  } catch (e) { return { ok: false, error: e.name === 'AbortError' ? 'Google receiver did not answer in time' : 'Could not reach the Google receiver' }; }
  finally { clearTimeout(t); }
}
module.exports = { google, clean, ukDate, connected: !!RECEIVER };
