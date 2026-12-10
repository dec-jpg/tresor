// The Google receiver (google/Code.gs, an Apps Script web app): emails go out from Safety Simplified's Google account.
// Variables: GOOGLE_RECEIVER_URL and GOOGLE_RECEIVER_SECRET. Without them, emails wait in the outbox.
const ready = () => !!process.env.GOOGLE_RECEIVER_URL;
async function call(payload) {
  if (!ready()) return { ok: false, off: true, error: 'Emailing is not connected yet.' };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 45000);
  try {
    const r = await fetch(process.env.GOOGLE_RECEIVER_URL, { method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...payload, secret: process.env.GOOGLE_RECEIVER_SECRET || '' }), signal: ctl.signal });
    const j = await r.json().catch(() => null);
    return j && j.ok ? j : { ok: false, error: (j && j.error) || `Google receiver answered ${r.status}` };
  } catch (e) { return { ok: false, error: e.name === 'AbortError' ? 'Google receiver did not answer in time' : 'Could not reach the Google receiver' }; }
  finally { clearTimeout(t); }
}
module.exports = { ready, call };
