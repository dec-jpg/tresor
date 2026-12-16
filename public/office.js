// The office side of audits on the dashboard: Hannah's schedule, the invoices to send, and each client's rate and logo.
// Uses $, esc, api, frame, fmtDate and me from index.html.
const put = (p, body) => fetch(p, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; });
const pounds = p => '£' + (p / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plusDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const mondayOf = d => plusDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
const dayName = (d, o) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', o || { weekday: 'long', day: 'numeric', month: 'long' });
const clock = s => new Date(s).toLocaleString('en-GB', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });
const londonToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const oops = e => { $('#content').innerHTML = `<div class="note err">${esc(e.message)}</div>`; };

function auditState(j) {
  const inv = j.invoice;
  if (j.status === 'off') return '<span class="pill warn">Not going ahead</span>';
  if (j.status === 'draft') return `<span class="pill warn">${esc(j.auditor || j.who)} has started</span>`;
  if (j.status === 'submitted') return '<span class="pill bad">To check</span>';
  if (j.status === 'published') return !inv ? '<span class="pill ok">Approved, no charge</span>' : inv.status === 'sent' ? '<span class="pill ok">Sent</span>' : inv.status === 'cancelled' ? '<span class="pill ok">Approved</span>' : '<span class="pill bad">To send</span>';
  if (j.status === 'before') return '<span class="muted small">Before Tresor</span>';
  return '<span class="muted small">Planned</span>';
}
const jobRow = (j, when) => `<tr class="${j.status === 'off' ? 'dim' : ''}">${when ? `<td>${when}</td>` : ''}<td style="width:17%"><b>${esc(j.client)}</b></td>
  <td><b>${esc(j.name)}</b><div class="small muted">${esc(j.address)}</div>${[j.off, ...j.notes].filter(Boolean).map(n => `<div class="small">${esc(n)}</div>`).join('')}</td>
  <td style="width:9%">${esc(j.who)}</td><td style="width:19%">${auditState(j)}${j.invoice && j.invoice.status !== 'cancelled' ? `<div class="small muted">Invoice ${esc(j.invoice.number)}</div>` : ''}</td>
  <td style="width:13%;white-space:nowrap">${j.audit_id ? `<a href="/audit#/a/${j.audit_id}">${j.status === 'submitted' ? 'Check it' : 'Open audit'}</a>` : j.status === 'before' ? '' : `<button class="linkbtn" data-site="${esc(j.key)}" data-now="${j.site_id || ''}" data-client="${esc(j.client)}">${j.site_id ? 'Change site' : 'New site'}</button>`}</td></tr>`;

// ---- the front page: today's audits, and what is waiting on Frank and Hannah ----
async function auditStrip() {
  const t = londonToday(), [d, i, a] = await Promise.all([api('/api/schedule?late=1'), api('/api/audit-invoices'), api('/api/audits')]);
  if (!d.connected && !d.read_at && !i.invoices.length) return '';
  const jobs = (d.days[0] || { items: [] }).items.filter(x => x.type === 'job'), check = a.audits.filter(x => x.status === 'submitted').length, send = i.invoices.filter(x => x.status === 'ready').length;
  return `<div class="section"><h2><span>Audits today <span class="muted small" style="font-weight:500">${dayName(t)}</span></span><span class="small" style="font-weight:500;display:flex;gap:1rem">
    ${check ? `<a href="/audit">${check} for Frank to check</a>` : ''}${send ? `<a href="#/invoices">${send} invoice${send === 1 ? '' : 's'} to send</a>` : ''}${d.late.length ? `<a href="#/schedule">${d.late.length} not finished from earlier</a>` : ''}<a href="#/schedule">Schedule</a></span></h2>
    ${jobs.length ? `<table><tbody>${jobs.map(j => jobRow(j)).join('')}</tbody></table>` : '<div class="empty">No audits planned today.</div>'}</div>`;
}

// ---- the schedule, a week at a time ----
let weekOf = null;
async function schedulePage(fresh) {
  const from = weekOf || mondayOf(londonToday()), to = plusDays(from, 6);
  frame('Audit schedule', 'Loading…', `<button class="btn ghost" id="wk-back" aria-label="Week before">‹</button> <button class="btn ghost" id="wk-now">This week</button> <button class="btn ghost" id="wk-on" aria-label="Week after">›</button>`);
  const go = d => { weekOf = d; schedulePage(); };
  $('#wk-back').onclick = () => go(plusDays(from, -7)); $('#wk-on').onclick = () => go(plusDays(from, 7)); $('#wk-now').onclick = () => go(null);
  let d; try { if (fresh) await api('/api/schedule/refresh', {}); d = await api(`/api/schedule?from=${from}&to=${to}&late=1`); } catch (e) { return oops(e); }
  if (!$('#wk-back')) return;
  const sheet = d.files.filter(f => f.month && [from, to].some(x => Number(x.slice(0, 4)) === f.month.year && Number(x.slice(5, 7)) - 1 === f.month.month));
  $('#asof').innerHTML = `Week of ${dayName(from, { day: 'numeric', month: 'long', year: 'numeric' })}. ${d.read_at ? `Read from Hannah's sheet, ${clock(d.read_at)}.` : ''} ${d.connected ? '<button class="linkbtn" id="wk-read">Read it again</button>' : ''} ${sheet.filter(f => f.url).map(f => `· <a href="${esc(f.url)}" target="_blank" rel="noopener">Open ${esc(f.name.replace(/audit schedule\s*-?\s*/i, ''))} sheet</a>`).join(' ')}`;
  const said = [!d.connected ? '<div class="note warnn" style="margin-bottom:1rem">Hannah\'s sheet is not connected yet, so there is nothing to show. See "Connecting the schedule" in the README.</div>' : '', d.error ? `<div class="note err" style="margin-bottom:1rem">${esc(d.error)} This is the schedule as last read.</div>` : '',
    d.warnings.length ? `<div class="note warnn" style="margin-bottom:1rem"><b>Worth a look in the sheet</b>${d.warnings.map(w => `<div>${esc(w.file.replace(/audit schedule\s*-?\s*/i, ''))}, ${esc(w.text)}</div>`).join('')}</div>` : ''].join('');
  const days = d.days.filter(x => x.items.length);
  const jobs = days.flatMap(x => x.items).filter(x => x.type === 'job'), rates = [...new Set(jobs.filter(j => j.no_rate).map(j => j.client))];
  $('#content').innerHTML = said + (rates.length ? `<div class="note warnn" style="margin-bottom:1rem">No audit rate yet for ${esc(rates.join(', '))}. <a href="#/rates">Set rates</a></div>` : '')
    + (d.late.length && !weekOf ? `<div class="section"><h2>Not finished from earlier</h2><table><tbody>${d.late.map(j => jobRow(j, dayName(j.date, { weekday: 'short', day: 'numeric', month: 'short' }))).join('')}</tbody></table></div>` : '')
    + (days.length ? days.map(x => `<div class="section"><h2><span>${dayName(x.date)}${x.date === d.today ? ' <span class="tag">Today</span>' : ''}</span><span class="muted small" style="font-weight:500">${x.items.filter(i => i.type === 'job').length || 'No'} audit${x.items.filter(i => i.type === 'job').length === 1 ? '' : 's'}</span></h2>
      <table><tbody>${x.items.map(i => (i.type === 'note' ? `<tr><td colspan="5" class="small muted">${esc(i.text)}</td></tr>` : jobRow(i))).join('')}</tbody></table></div>`).join('') : d.read_at ? '<div class="section"><div class="empty">Nothing on the sheet for this week.</div></div>' : '')
    + (d.undated.length ? `<div class="section"><h2>No date yet</h2><table><tbody>${d.undated.map(j => jobRow(j, esc(j.tab))).join('')}</tbody></table></div>` : '');
  $('#wk-read') && ($('#wk-read').onclick = e => { e.target.textContent = 'Reading…'; schedulePage(true); });
  // Which site in the audit tool a job is. Left alone, a job at a new address makes its own site when the audit starts.
  document.querySelectorAll('[data-site]').forEach(b => b.onclick = async () => {
    const { sites } = await api('/api/audit/sites'), cell = b.parentNode;
    const mine = sites.filter(s => s.client === b.dataset.client), rest = sites.filter(s => s.client !== b.dataset.client), opt = s => `<option value="${s.id}" ${String(s.id) === b.dataset.now ? 'selected' : ''}>${esc(s.client)}: ${esc(s.site)}</option>`;
    cell.innerHTML = `<select aria-label="Which site is this?" style="font:inherit;max-width:220px;padding:.4rem"><option value="">${b.dataset.now ? 'Pick a site' : 'New, made when started'}</option>${mine.map(opt).join('')}${rest.map(opt).join('')}</select>`;
    cell.querySelector('select').onchange = async e => { if (!e.target.value) return; try { await api('/api/schedule/site', { key: b.dataset.site, site_id: Number(e.target.value) }); schedulePage(); } catch (x) { alert(x.message); } };
  });
}

// ---- invoices: one for each approved audit, for Hannah to send ----
async function invoicesPage(flash) {
  frame('Audit invoices', 'One is made each time an audit is approved. Download it with the report, send them, then mark it sent.');
  let d; try { d = await api('/api/audit-invoices'); } catch (e) { return oops(e); }
  const of = s => d.invoices.filter(i => i.status === s), ready = of('ready').reverse(), sent = of('sent'), off = of('cancelled');
  const row = i => `<tr><td style="width:13%"><b>${esc(i.number)}</b><div class="small muted">${fmtDate(i.date)}</div></td><td><b>${esc(i.to.client)}</b><div class="small muted">${esc(i.site)}, visit ${i.visit_no}</div></td>
    <td style="width:17%">${i.net == null ? '<a href="#/rates">Needs a rate</a>' : `<b>${pounds(i.total)}</b><div class="small muted">${pounds(i.net)} + VAT</div>`}${i.po ? `<div class="small muted">PO ${esc(i.po)}</div>` : ''}</td>
    <td style="width:30%">${i.net == null ? '' : `<button class="linkbtn" data-pdf="${i.id}">Invoice PDF</button> · `}<a href="/audit#/a/${i.audit_id}/report" target="_blank" rel="noopener">Report PDF</a>${i.status === 'ready' ? ` · <button class="linkbtn" data-edit="${i.id}">Change</button> · <button class="linkbtn" data-to="cancelled" data-id="${i.id}">Don't invoice</button>` : ''}
      ${i.status === 'sent' ? `<div class="small muted">Sent ${fmtDate(i.sent_at)} by ${esc(i.sent_by)} · <button class="linkbtn" data-to="ready" data-id="${i.id}">Undo</button></div>` : ''}${i.status === 'cancelled' ? ` · <button class="linkbtn" data-to="ready" data-id="${i.id}">Put it back</button>` : ''}</td>
    <td style="width:12%">${i.status === 'ready' ? `<button class="btn" data-to="sent" data-id="${i.id}" ${i.net == null || d.lacking.length ? 'disabled' : ''}>Mark sent</button>` : ''}</td></tr>`;
  const table = list => `<table><tbody>${list.map(row).join('')}</tbody></table>`;
  $('#content').innerHTML = `${flash || ''}${d.lacking.length ? `<div class="note warnn" style="margin-bottom:1rem">Add our ${esc(d.lacking.join(' and '))} on <a href="#/rates">Clients and rates</a> before the first invoice goes out.</div>` : ''}
    <div class="section"><h2>Ready to send</h2>${ready.length ? table(ready) : '<div class="empty">Nothing waiting.</div>'}</div>
    ${sent.length ? `<div class="section"><h2>Sent</h2>${table(sent)}</div>` : ''}${off.length ? `<div class="section"><h2>Not invoiced</h2>${table(off)}</div>` : ''}`;
  const get = id => d.invoices.find(i => i.id === Number(id));
  document.querySelectorAll('[data-pdf]').forEach(b => b.onclick = () => invoicePDF(get(b.dataset.pdf)).catch(e => alert(e.message)));
  document.querySelectorAll('[data-to]').forEach(b => b.onclick = async () => { b.disabled = true; try { await api(`/api/audit-invoices/${b.dataset.id}/status`, { status: b.dataset.to }); invoicesPage(); } catch (e) { alert(e.message); b.disabled = false; } });
  document.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => {
    const i = get(b.dataset.edit), tr = b.closest('tr');
    tr.innerHTML = `<td colspan="5"><b>${esc(i.number)}, ${esc(i.to.client)}</b><div class="packform" style="padding:0"><label for="iv-d">What it is for</label><textarea id="iv-d" rows="3">${esc(i.details)}</textarea>
      <div class="two"><div><label for="iv-a">Amount before VAT (£)</label><input id="iv-a" inputmode="decimal" value="${i.net == null ? '' : (i.net / 100).toFixed(2)}"></div><div><label for="iv-p">Their PO number (optional)</label><input id="iv-p" value="${esc(i.po)}"></div></div>
      <div id="iv-msg" style="margin-top:.6rem"></div><p style="margin:.8rem 0 0"><button class="btn" id="iv-go">Save</button> <button class="btn ghost" id="iv-no">Cancel</button></p></div></td>`;
    $('#iv-no').onclick = () => invoicesPage();
    $('#iv-go').onclick = async () => { try { await put('/api/audit-invoices/' + i.id, { details: $('#iv-d').value, amount: $('#iv-a').value, po: $('#iv-p').value }); invoicesPage(); } catch (e) { $('#iv-msg').innerHTML = `<div class="note err">${esc(e.message)}</div>`; } };
  });
}

// The invoice itself, laid out as the ones Safety Simplified already sends.
async function invoicePDF(i) {
  if (!window.jspdf) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = '/pack/jspdf.umd.min.js'; s.onload = ok; s.onerror = () => no(new Error('The PDF could not be made. Refresh and try again.')); document.head.append(s); });
  const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' }), L = 10, R = 200, X = 134, us = i.to.us;
  const t = (s, x, y, o = {}) => { doc.setFont('helvetica', o.b ? 'bold' : 'normal'); doc.setFontSize(o.s || 9.5); doc.setTextColor(...(o.c || [20, 20, 20])); doc.text(s, x, y, o.r ? { align: 'right' } : {}); };
  const lines = s => String(s || '').split('\n').map(x => x.trim()).filter(Boolean), rule = (x, y, x2, c) => { doc.setDrawColor(c || 205); doc.setLineWidth(c === 0 ? .4 : .2); doc.line(x, y, x2, y); };
  const im = await new Promise(ok => { const p = new Image(); p.onload = () => { const c = document.createElement('canvas'); c.width = p.width; c.height = p.height; c.getContext('2d').drawImage(p, 0, 0); ok({ d: c.toDataURL('image/png'), r: p.height / p.width }); }; p.onerror = () => ok(null); p.src = '/brand/safety-simplified.png'; });
  if (im) doc.addImage(im.d, 'PNG', L, 12, 78, 78 * im.r);
  let y = 14; t('Safety Simplified Ltd', X, y, { b: 1 }); for (const a of [...lines(us.address), us.vat_no ? `VAT: ${us.vat_no}` : ''].filter(Boolean)) t(a, X, y += 4.6);
  const top = Math.max(y + 8, 39); rule(L, top, 97); rule(X, top, R);
  y = top + 6; for (const a of [i.to.contact, i.to.client, ...lines(i.to.address)].filter(Boolean)) { for (const l of doc.splitTextToSize(a, 85)) { t(l, L, y); y += 4.6; } }
  let z = top + 7; t(`INVOICE ${i.number}`, X, z, { b: 1, s: 13.5 }); t(new Date(i.date + 'T12:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' }), X, z += 6, { b: 1, s: 10.5 });
  if (us.terms) t(`Payment Terms: ${us.terms}`, X, z += 5, { b: 1, s: 9, c: [100, 108, 116] }); if (i.po) t(`PO: ${i.po}`, X, z += 5, { b: 1, s: 9 });
  y = Math.max(y, z) + 6; doc.setFillColor(0, 0, 0); doc.rect(L, y, 190, 7.5, 'F');
  const white = { b: 1, s: 9, c: [255, 255, 255] }; t('Quantity', L + 1.5, y + 5, white); t('Details', 37, y + 5, white); t('Unit Price (£)', 148, y + 5, { ...white, r: 1 }); t('VAT', 164.5, y + 5, { ...white, r: 1 }); t('Net Subtotal (£)', R - 1.5, y + 5, { ...white, r: 1 });
  const num = p => (p / 100).toLocaleString('en-GB', { minimumFractionDigits: 2 }), what = lines(i.details).flatMap(l => doc.setFontSize(9.5) && doc.splitTextToSize(l, 84)), h = what.length * 4.6 + 4;
  y += 7.5; doc.setFillColor(243, 243, 243); doc.rect(L, y, 190, h, 'F'); t('1', L + 1.5, y + 5.5); what.forEach((l, k) => t(l, 37, y + 5.5 + k * 4.6)); t(num(i.net), 148, y + 5.5, { r: 1 }); t(`${i.vat_rate}%`, 164.5, y + 5.5, { r: 1 }); t(num(i.net), R - 1.5, y + 5.5, { r: 1 });
  y += h; rule(L, y, R); t('Net Total', 164.5, y + 5.5, { r: 1 }); t(num(i.net), R - 1.5, y + 5.5, { r: 1 }); y += 8; rule(L, y, R); t('VAT', 164.5, y + 5.5, { r: 1 }); t(num(i.vat), R - 1.5, y + 5.5, { r: 1 }); y += 8; rule(L, y, R, 0);
  t('GBP Total', 164.5, y + 6, { b: 1, s: 12, r: 1 }); t(`£${num(i.total)}`, R - 1.5, y + 6, { b: 1, s: 12, r: 1 });
  y += 22; rule(L, y, 97); rule(128, y, R); t('Payment Details', L, y + 6, { b: 1, s: 10.5 }); t('Other Information', 128, y + 6, { b: 1, s: 10.5 });
  const pair = (k, v, x, yy) => { if (!v) return; t(`${k}: `, x, yy, { b: 1 }); const w = doc.getTextWidth(`${k}: `); t(v, x + w, yy); };
  let p = y + 14.5; if (us.bank) { t(us.bank, L, p); p += 4.6; } pair('Bank/Sort Code', us.sort_code, L, p); pair('Account Number', us.account, L, p += 4.6); pair('Payment Reference', i.number, L, p += 4.6); pair('Company Registration Number', us.company_no, 128, y + 14.5);
  doc.save(`Safety Simplified Ltd - Invoice ${i.number} - ${i.to.client.replace(/[\\/:*?"<>|&]+/g, ' ').replace(/\s+/g, ' ').trim()}.pdf`);
}

// ---- clients: rate, billing details, logo ----
async function ratesPage(flash) {
  frame('Clients and rates', 'What each client is charged for an audit, who the invoice goes to, and the logo on their reports.');
  let d; try { d = await api('/api/audit-clients'); } catch (e) { return oops(e); }
  const s = d.settings, f = (k, l, v, area) => `<div><label for="us-${k}">${l}</label>${area ? `<textarea id="us-${k}" rows="4">${esc(v)}</textarea>` : `<input id="us-${k}" value="${esc(v)}" autocomplete="off">`}</div>`;
  $('#content').innerHTML = `${flash || ''}<div class="section"><h2>Clients</h2>${d.clients.length ? `<table><thead><tr><th>Logo</th><th>Client</th><th>Audit rate</th><th>Invoice goes to</th><th></th></tr></thead><tbody>${d.clients.map(c => `<tr data-row="${c.id}"><td style="width:130px">${c.logo ? `<img src="/api/audit-clients/${c.id}/logo?v=${c.logo}" alt="${esc(c.name)} logo" style="max-width:110px;max-height:40px;display:block">` : '<span class="small muted">No logo</span>'}</td>
      <td><b>${esc(c.name)}</b>${c.aliases.length ? `<div class="small muted">Also ${esc(c.aliases.join(', '))}</div>` : ''}</td><td>${c.rate_pence == null ? '<span class="pill warn">Not set</span>' : c.rate_pence === 0 ? 'Not charged' : `<b>${pounds(c.rate_pence)}</b> + VAT`}</td>
      <td class="small">${esc(c.contact)}${c.contact && c.address ? '<br>' : ''}${esc(c.address).replace(/\n/g, '<br>') || (c.contact ? '' : '<span class="muted">No address yet</span>')}</td><td style="text-align:right"><button class="linkbtn" data-c="${c.id}">Edit</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">Clients appear here once they are on the schedule or in the audit tool.</div>'}</div>
    <div class="section"><h2>Our details on invoices</h2><div class="packform"><div class="two">${f('address', 'Our address, one line each', s.address, true)}<div>${f('terms', 'Payment terms', s.terms)}${f('bank', 'Bank', s.bank)}</div>${f('sort_code', 'Sort code', s.sort_code)}${f('account', 'Account number', s.account)}${f('vat_no', 'VAT number', s.vat_no)}${f('company_no', 'Company registration number', s.company_no)}</div>
      <div id="us-msg" style="margin-top:.9rem"></div><p style="margin:1rem 0 0"><button class="btn" id="us-go">Save our details</button></p></div></div>`;
  $('#us-go').onclick = async () => { try { await put('/api/audit-settings', Object.fromEntries(['address', 'terms', 'bank', 'sort_code', 'account', 'vat_no', 'company_no'].map(k => [k, $('#us-' + k).value]))); ratesPage('<div class="note ok" style="margin-bottom:1rem">Saved.</div>'); } catch (e) { $('#us-msg').innerHTML = `<div class="note err">${esc(e.message)}</div>`; } };
  document.querySelectorAll('[data-c]').forEach(b => b.onclick = () => {
    const c = d.clients.find(x => x.id === Number(b.dataset.c)), tr = b.closest('tr');
    tr.innerHTML = `<td colspan="5"><div class="packform" style="padding:0"><div class="two"><div><label for="cl-n">Name on the invoice and report</label><input id="cl-n" value="${esc(c.name)}"></div><div><label for="cl-r">Audit rate before VAT (£). 0 means not charged.</label><input id="cl-r" inputmode="decimal" value="${c.rate_pence == null ? '' : c.rate_pence / 100}"></div>
      <div><label for="cl-c">Invoice for the attention of</label><input id="cl-c" value="${esc(c.contact)}"></div><div><label for="cl-a">Also written on the sheet as (commas between)</label><input id="cl-a" value="${esc(c.aliases.join(', '))}"></div>
      <div><label for="cl-ad">Their address, one line each</label><textarea id="cl-ad" rows="4">${esc(c.address)}</textarea></div><div><label for="cl-l">Logo (PNG or JPG)</label><input id="cl-l" type="file" accept="image/png,image/jpeg"></div></div>
      <div id="cl-msg" style="margin-top:.6rem"></div><p style="margin:.8rem 0 0"><button class="btn" id="cl-go">Save</button> <button class="btn ghost" id="cl-no">Cancel</button></p></div></td>`;
    $('#cl-no').onclick = () => ratesPage();
    $('#cl-go').onclick = async () => {
      try {
        const file = $('#cl-l').files[0];
        await put('/api/audit-clients/' + c.id, { name: $('#cl-n').value, rate: $('#cl-r').value.trim(), contact: $('#cl-c').value, address: $('#cl-ad').value, aliases: $('#cl-a').value.split(',') });
        if (file) await api(`/api/audit-clients/${c.id}/logo`, { image: await logoImage(file) });
        ratesPage(`<div class="note ok" style="margin-bottom:1rem">${esc($('#cl-n').value)} saved.</div>`);
      } catch (e) { $('#cl-msg').innerHTML = `<div class="note err">${esc(e.message)}</div>`; }
    };
  });
}
// A logo is kept at a sensible size, with any see-through background left alone.
const logoImage = file => new Promise((ok, no) => { const u = URL.createObjectURL(file), p = new Image(); p.onload = () => { const k = Math.min(1, 900 / Math.max(p.width, p.height)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(p.width * k)); c.height = Math.max(1, Math.round(p.height * k)); c.getContext('2d').drawImage(p, 0, 0, c.width, c.height); URL.revokeObjectURL(u); ok(c.toDataURL('image/png')); }; p.onerror = () => no(new Error('That file could not be read as a picture.')); p.src = u; });
