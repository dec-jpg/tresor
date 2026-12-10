// GoCardless pay by bank (Instant Bank Pay) for Safety Simplified's own payment requests.
// Uses Tresor's own token (GC_ACCESS_TOKEN on the tresor service), never a client's.
// Hard limit, checked before anything leaves the server: create a one-off pay-by-bank request and its
// checkout link, and read back that request and its payment by id. It never lists or reads customers,
// mandates or payments it did not create, and it cannot set up or collect Direct Debits.
const base = () => process.env.GC_API_BASE || (process.env.GC_ENV === 'sandbox' ? 'https://api-sandbox.gocardless.com' : 'https://api.gocardless.com');
const ALLOWED = [
  ['POST', /^\/billing_requests$/],
  ['POST', /^\/billing_request_flows$/],
  ['GET', /^\/billing_requests\/BRQ[A-Z0-9]+$/],
  ['GET', /^\/payments\/PM[A-Z0-9]+$/],
];
const ready = () => !!process.env.GC_ACCESS_TOKEN;

async function call(method, path, body, idempotencyKey) {
  if (!ALLOWED.some(([m, re]) => m === method && re.test(path))) throw new Error(`GoCardless call not allowed: ${method} ${path}`);
  if (body && body.billing_requests && Object.keys(body.billing_requests).some(k => k !== 'payment_request' && k !== 'metadata')) throw new Error('GoCardless call not allowed: one-off payments only');
  const token = process.env.GC_ACCESS_TOKEN;
  if (!token) throw new Error('GoCardless is not connected yet (GC_ACCESS_TOKEN).');
  const headers = { Authorization: `Bearer ${token}`, 'GoCardless-Version': '2015-07-06', Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const res = await fetch(base() + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  let data = {}; try { data = JSON.parse(text); } catch (e) { /* leave empty */ }
  if (!res.ok) {
    const fields = Array.isArray(data?.error?.errors) ? data.error.errors.map(e => [e.field, e.message].filter(Boolean).join(' ')).filter(Boolean).join('; ') : '';
    throw Object.assign(new Error(`GoCardless ${res.status}: ${[data?.error?.message, fields].filter(Boolean).join(': ') || text.slice(0, 300)}`), { status: 502 });
  }
  return data;
}

async function createPayLink({ ref, amountPence, description, name, email, redirectUri, exitUri }) {
  const br = await call('POST', '/billing_requests', { billing_requests: { payment_request: { description: description.slice(0, 100), amount: amountPence, currency: 'GBP' }, metadata: { ref } } }, `tresor-br-${ref}`);
  const brId = br.billing_requests.id;
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  const prefilled = {};
  if (email) prefilled.email = email;
  if (parts[0]) prefilled.given_name = parts[0];
  if (parts.length > 1) prefilled.family_name = parts.slice(1).join(' ');
  const flow = await call('POST', '/billing_request_flows', { billing_request_flows: { redirect_uri: redirectUri, exit_uri: exitUri, links: { billing_request: brId }, prefilled_customer: prefilled } }, `tresor-flow-${ref}`);
  return { brId, payUrl: flow.billing_request_flows.authorisation_url };
}

const PAID = new Set(['confirmed', 'paid_out']);
const DEAD = new Set(['failed', 'cancelled', 'customer_approval_denied', 'charged_back']);
// -> { state: 'paid' | 'pending' | 'failed', paymentId }. "fulfilled" only means they approved it in their
// banking app; the money is in when the payment itself is confirmed.
async function check(brId) {
  const br = (await call('GET', `/billing_requests/${brId}`)).billing_requests;
  if (br.status === 'cancelled') return { state: 'failed', paymentId: null };
  const paymentId = br.links?.payment_request_payment || null;
  if (br.status !== 'fulfilled' || !paymentId) return { state: 'pending', paymentId };
  const p = (await call('GET', `/payments/${paymentId}`)).payments;
  if (PAID.has(p.status)) return { state: 'paid', paymentId };
  if (DEAD.has(p.status)) return { state: 'failed', paymentId };
  return { state: 'pending', paymentId };
}

module.exports = { ready, createPayLink, check };
