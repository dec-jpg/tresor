// Running Safety Simplified: Today, SSIP, Inspections, Money, Outbox and Automations.
// Uses the helpers in index.html ($, esc, api, frame, fmtDate, ago), which exist by the time any page is drawn.
const gbp = p => '£' + (p / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const isoToday = () => new Date().toISOString().slice(0, 10);
const daysTo = d => Math.round((new Date(String(d).slice(0, 10)) - new Date(isoToday())) / 864e5);
const dueText = d => { const n = daysTo(d); return n < 0 ? `${-n} day${n === -1 ? '' : 's'} overdue` : n === 0 ? 'due today' : `in ${n} day${n === 1 ? '' : 's'}`; };
const failed = e => { $('#content').innerHTML = `<div class="note err">${esc(e.message)}</div>`; };
const section = (title, inner, sub) => `<div class="section"><h2>${title}${sub ? ` <span class="muted small" style="font-weight:500">${sub}</span>` : ''}</h2>${inner}</div>`;
const table = (heads, rows, empty) => rows.length ? `<table><thead><tr>${heads.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>` : `<div class="empty">${empty}</div>`;
const options = (list, pick) => list.map(v => `<option${v === pick ? ' selected' : ''}>${esc(v)}</option>`).join('');

// ---- Today ----
async function today() {
  frame('Today', 'What needs doing, across SSIP, inspections, money, packs and emails.');
  let d; try { d = await api('/api/today'); } catch (e) { return failed(e); }
  const overdue = d.unpaid.filter(r => r.due_on && daysTo(r.due_on) < 0);
  const tiles = `<div class="totals">
    <div class="stat ${d.ssip.length ? 'warn' : ''}"><div class="k">SSIP to act on</div><div class="n">${d.ssip.length}</div></div>
    <div class="stat ${d.inspections.some(i => daysTo(i.next_due) < 0) ? 'bad' : d.inspections.length ? 'warn' : ''}"><div class="k">Inspections due, 7 days</div><div class="n">${d.inspections.length}</div></div>
    <div class="stat ${d.audits.length ? 'warn' : ''}"><div class="k">Audits to review</div><div class="n">${d.audits.length}</div></div>
    <div class="stat ${overdue.length ? 'bad' : ''}"><div class="k">Unpaid requests</div><div class="n">${d.unpaid.length}</div></div>
    <div class="stat ${d.packs.length ? 'warn' : ''}"><div class="k">Packs not signed</div><div class="n">${d.packs.length}</div></div>
    <div class="stat ${d.outbox.stuck ? 'bad' : ''}"><div class="k">Emails waiting</div><div class="n">${d.outbox.waiting}</div></div></div>`;
  const ssip = section('SSIP', table(['Client', 'Scheme', 'Where it is', ''], d.ssip.map(s => `<tr><td><b>${esc(s.client)}</b></td><td>${esc(s.scheme)}</td>
      <td>${s.stage === 'current' ? `<span style="color:${daysTo(s.expires_on) < 0 ? 'var(--bad)' : 'var(--warn)'};font-weight:600">${daysTo(s.expires_on) < 0 ? 'Expired' : 'Runs out'} ${fmtDate(s.expires_on)}</span> · renewal not started` : `${esc(s.stage === 'collecting' ? 'Collecting documents' : s.stage === 'queries' ? 'Assessor queries' : 'Submitted')} since ${fmtDate(s.stage_at)}`}</td>
      <td><a href="#/ssip">Open</a></td></tr>`), 'Nothing running out in the next 60 days, and no renewal stuck.'), 'running out within 60 days, or stuck at a stage for 10+ days');
  const insp = section('Inspections', table(['Client', 'Site', 'Due', 'Last visit'], d.inspections.map(i => `<tr><td><span class="tag">${esc(i.client)}</span></td><td>${esc(i.site)}${i.drafts ? ' <span class="small muted">· visit started</span>' : ''}</td>
      <td style="color:${daysTo(i.next_due) < 0 ? 'var(--bad)' : 'var(--warn)'};font-weight:600">${fmtDate(i.next_due)} · ${dueText(i.next_due)}</td><td class="muted">${i.last_visit ? fmtDate(i.last_visit) : 'Not visited yet'}</td></tr>`), 'No planned visits due in the next 7 days.'), 'planned visits due in the next 7 days');
  const audits = d.audits.length ? section('Audits sent in, to review and publish', table(['Client', 'Site', 'Visit', 'Sent'], d.audits.map(a => `<tr><td><span class="tag">${esc(a.client)}</span></td><td>${esc(a.site)}</td><td>Visit ${a.visit_no} · ${esc(a.auditor || '')}</td><td>${fmtDate(a.submitted_at)} · <a href="/audit">Review</a></td></tr>`), '')) : '';
  const money = section('Money waiting', table(['Client', 'For', 'Amount', 'Due'], d.unpaid.map(r => `<tr><td><b>${esc(r.client)}</b></td><td>${esc(r.description)}${r.invoice_no ? ` <span class="small muted">inv ${esc(r.invoice_no)}</span>` : ''}</td><td>${gbp(r.amount_pence)}</td>
      <td>${r.due_on ? `<span style="color:${daysTo(r.due_on) < 0 ? 'var(--bad)' : 'inherit'}">${fmtDate(r.due_on)} · ${dueText(r.due_on)}</span>` : `<span class="muted">sent ${ago(r.created_at)}</span>`}</td></tr>`), 'Nothing unpaid.'), '<a href="#/money">Money</a>')
    + (d.paid.length ? section('Paid in the last 7 days', table(['Client', 'For', 'Amount', 'Paid'], d.paid.map(r => `<tr><td>${esc(r.client)}</td><td>${esc(r.description)}</td><td>${gbp(r.amount_pence)}</td><td class="muted">${fmtDate(r.paid_at)} · ${esc(r.paid_how || '')}</td></tr>`), '')) : '');
  const packs = d.packs.length ? section('Policy packs not signed after 3 days', table(['Company', 'Signer', 'Sent'], d.packs.map(p => `<tr><td><b>${esc(p.company)}</b></td><td>${esc(p.signer)}<div class="small muted">${esc(p.email || 'no email')}</div></td><td>${ago(p.sent_at)} · <a href="#/packs">Packs</a></td></tr>`), '')) : '';
  const setup = [!d.gocardless && 'GoCardless is not connected, so payment requests have no pay link yet.', !d.google && 'Emailing is not connected, so emails wait in the outbox.', d.outbox.stuck && `${d.outbox.stuck} email${d.outbox.stuck === 1 ? '' : 's'} could not be sent. See the Outbox.`].filter(Boolean);
  $('#content').innerHTML = (setup.length ? `<div class="note warnn" style="margin-bottom:1rem">${setup.map(esc).join('<br>')}</div>` : '') + tiles + ssip + insp + audits + money + packs;
}

// ---- SSIP ----
async function ssipPage(flash, editId) {
  frame('SSIP', 'Every client accreditation, when it runs out, and where each renewal has got to.', '<button class="btn" id="ss-new">Add an accreditation</button>');
  let d; try { d = await api('/api/ssip'); } catch (e) { return failed(e); }
  $('#ss-new').onclick = () => ssipPage('', 'new');
  const live = d.rows.filter(r => r.stage !== 'lapsed');
  const stageSel = r => `<select data-stage="${r.id}" style="font:inherit;padding:.3rem;border:1px solid var(--line);border-radius:8px">${Object.entries(d.stages).map(([k, v]) => `<option value="${k}"${k === r.stage ? ' selected' : ''}>${esc(v)}</option>`).join('')}<option value="passed">Passed, enter new expiry…</option></select>`;
  const expiry = r => { if (!r.expires_on) return '<span class="muted">No date</span>'; const n = daysTo(r.expires_on);
    return `<span style="color:${n < 0 ? 'var(--bad)' : n < 60 ? 'var(--warn)' : 'inherit'};font-weight:${n < 60 ? 600 : 400}">${fmtDate(r.expires_on)}</span><div class="small muted">${n < 0 ? 'expired' : `${n} days left`}</div>`; };
  const row = r => `<tr><td><b>${esc(r.client)}</b><div class="small muted">${esc(r.contact || '')}${r.email ? ' · ' + esc(r.email) : ''}</div></td><td>${esc(r.scheme)}<div class="small muted">${esc(r.member_no || '')}</div></td><td>${expiry(r)}</td>
    <td>${stageSel(r)}<div class="small muted">since ${fmtDate(r.stage_at)}</div></td><td class="small">${esc(r.notes || '')}${r.log.length ? `<div class="muted" style="margin-top:.3rem">${esc(r.log[0].what)}, ${fmtDate(r.log[0].at)} by ${esc(r.log[0].by_name || '')}</div>` : ''}</td>
    <td style="white-space:nowrap"><button class="linkbtn" data-edit="${r.id}">Edit</button></td></tr>`;
  const e = editId === 'new' ? {} : d.rows.find(r => r.id === editId);
  const form = e ? section(editId === 'new' ? 'Add an accreditation' : `Edit ${esc(e.client)}, ${esc(e.scheme)}`, `<div class="packform">
      <div class="two"><div><label style="margin-top:0">Client</label><input id="ss-client" list="ss-clients" value="${esc(e.client || '')}"><datalist id="ss-clients">${options(d.clients)}</datalist></div>
      <div><label style="margin-top:0">Scheme</label><input id="ss-scheme" list="ss-schemes" value="${esc(e.scheme || '')}" placeholder="e.g. CHAS"><datalist id="ss-schemes">${options(d.schemes)}</datalist></div></div>
      <div class="two"><div><label>Membership number</label><input id="ss-no" value="${esc(e.member_no || '')}"></div><div><label>Runs out on</label><input id="ss-exp" type="date" value="${esc(String(e.expires_on || '').slice(0, 10))}"></div></div>
      <div class="two"><div><label>Client contact</label><input id="ss-contact" value="${esc(e.contact || '')}"></div><div><label>Their email (for renewal reminders)</label><input id="ss-email" type="email" value="${esc(e.email || '')}"></div></div>
      <label>Notes</label><textarea id="ss-notes" rows="2">${esc(e.notes || '')}</textarea>
      <div id="ss-msg" style="margin-top:.9rem"></div>
      <p style="margin:1rem 0 0"><button class="btn" id="ss-save">Save</button> <button class="btn ghost" id="ss-cancel">Cancel</button>${editId !== 'new' ? ' <button class="linkbtn" id="ss-del" style="margin-left:1rem">Remove</button>' : ''}</p></div>`) : '';
  $('#content').innerHTML = (flash || '') + form + section('Accreditations', table(['Client', 'Scheme', 'Runs out', 'Renewal', 'Notes', ''], live.map(row), 'Nothing added yet. Add each client accreditation with its expiry date, and Today will tell you when a renewal is coming.'))
    + (d.rows.length > live.length ? section('Lapsed or not renewing', table(['Client', 'Scheme', 'Ran out', 'Renewal', 'Notes', ''], d.rows.filter(r => r.stage === 'lapsed').map(row), '')) : '');
  if (e) {
    $('#ss-cancel').onclick = () => ssipPage();
    $('#ss-save').onclick = async () => { try { await api(editId === 'new' ? '/api/ssip' : `/api/ssip/${editId}`, { client: $('#ss-client').value, scheme: $('#ss-scheme').value, member_no: $('#ss-no').value, expires_on: $('#ss-exp').value, contact: $('#ss-contact').value, email: $('#ss-email').value, notes: $('#ss-notes').value }); ssipPage(); } catch (x) { $('#ss-msg').innerHTML = `<div class="note err">${esc(x.message)}</div>`; } };
    if ($('#ss-del')) $('#ss-del').onclick = async () => { if (confirm('Remove this accreditation from Tresor?')) { await api(`/api/ssip/${editId}/delete`, {}); ssipPage(); } };
    $('#ss-client').focus();
  }
  document.querySelectorAll('[data-edit]').forEach(b => { b.onclick = () => ssipPage('', Number(b.dataset.edit)); });
  document.querySelectorAll('[data-stage]').forEach(s => { s.onchange = async () => {
    const body = { stage: s.value };
    if (s.value === 'passed') { const exp = prompt('New expiry date (YYYY-MM-DD)?', ''); if (!exp) return ssipPage(); body.expires_on = exp.trim(); body.member_no = prompt('New membership number? (leave empty to keep the old one)', '') || ''; }
    else if (s.value !== 'current') body.note = prompt('Any note for this step? (optional)', '') || '';
    try { await api(`/api/ssip/${s.dataset.stage}/stage`, body); ssipPage(); } catch (x) { alert(x.message); ssipPage(); }
  }; });
}

// ---- Inspections ----
async function inspectionsPage() {
  frame('Inspections', 'How often each site should be visited. The last visit comes from the audit tool, so nothing is typed twice.', '<a class="btn ghost" href="/audit">Open the audit tool</a>');
  let d; try { d = await api('/api/inspections'); } catch (e) { return failed(e); }
  const sel = r => `<select data-every="${r.site_id}" style="font:inherit;padding:.3rem;border:1px solid var(--line);border-radius:8px"><option value="0">Not planned</option>${d.every.map(([n, t]) => `<option value="${n}"${n === r.every_days ? ' selected' : ''}>${t}</option>`).join('')}${r.every_days && !d.every.some(([n]) => n === r.every_days) ? `<option value="${r.every_days}" selected>Every ${r.every_days} days</option>` : ''}</select>`;
  const due = r => !r.every_days ? '<span class="muted">-</span>' : `<span style="color:${daysTo(r.next_due) < 0 ? 'var(--bad)' : daysTo(r.next_due) <= 7 ? 'var(--warn)' : 'inherit'};font-weight:600">${fmtDate(r.next_due)}</span><div class="small muted">${dueText(r.next_due)}</div>`;
  const planned = d.rows.filter(r => r.every_days), not = d.rows.filter(r => !r.every_days);
  const row = r => `<tr><td><span class="tag">${esc(r.client)}</span></td><td><b>${esc(r.site)}</b>${r.drafts ? '<div class="small muted">Visit started</div>' : ''}</td><td>${sel(r)}</td><td class="muted">${r.any_visit ? fmtDate(r.any_visit) : 'Not visited yet'}</td><td>${due(r)}</td></tr>`;
  $('#content').innerHTML = `<div class="totals"><div class="stat bad"><div class="k">Overdue</div><div class="n">${planned.filter(r => daysTo(r.next_due) < 0).length}</div></div>
      <div class="stat warn"><div class="k">Due in 7 days</div><div class="n">${planned.filter(r => daysTo(r.next_due) >= 0 && daysTo(r.next_due) <= 7).length}</div></div>
      <div class="stat"><div class="k">Sites planned</div><div class="n">${planned.length}</div></div><div class="stat"><div class="k">Not planned</div><div class="n">${not.length}</div></div></div>`
    + section('Planned visits', table(['Client', 'Site', 'How often', 'Last visit', 'Next due'], planned.map(row), 'No visits planned yet. Pick how often for each site below.'), 'soonest first')
    + section('Sites with no plan', table(['Client', 'Site', 'How often', 'Last visit', ''], not.map(row), 'Every site has a plan.'), 'sites come from the audit tool and the client portals');
  document.querySelectorAll('[data-every]').forEach(s => { s.onchange = async () => { try { await api(`/api/inspections/${s.dataset.every}`, { every_days: Number(s.value) }); inspectionsPage(); } catch (x) { alert(x.message); } }; });
}

// ---- Money ----
async function moneyPage(flash) {
  frame('Money', 'Payment requests with a pay-by-bank link. Marked paid by themselves once GoCardless confirms the money.');
  let d; try { d = await api('/api/money'); } catch (e) { return failed(e); }
  const unpaid = d.requests.filter(r => r.status === 'unpaid');
  // Turnover figures are deliberately left blank for now.
  const tiles = `<div class="totals"><div class="stat"><div class="k">Turnover this month</div><div class="n muted">-</div></div><div class="stat"><div class="k">Turnover this year</div><div class="n muted">-</div></div>
    <div class="stat ${unpaid.length ? 'warn' : ''}"><div class="k">Waiting to be paid</div><div class="n">${unpaid.length ? gbp(unpaid.reduce((a, r) => a + r.amount_pence, 0)) : '£0'}</div></div>
    <div class="stat ${unpaid.some(r => r.due_on && daysTo(r.due_on) < 0) ? 'bad' : ''}"><div class="k">Overdue</div><div class="n">${unpaid.filter(r => r.due_on && daysTo(r.due_on) < 0).length}</div></div></div>`;
  const state = r => r.status === 'paid' ? `<span class="pill ok">Paid ${fmtDate(r.paid_at)}</span><div class="small muted">${esc(r.paid_how || '')}</div>` : r.status === 'cancelled' ? '<span class="pill off">Cancelled</span>'
    : `<span class="pill ${r.due_on && daysTo(r.due_on) < 0 ? 'bad' : 'warn'}">Unpaid${r.due_on ? ', ' + dueText(r.due_on) : ''}</span>${r.link_error ? `<div class="small" style="color:var(--bad)">${esc(r.link_error)}</div>` : ''}`;
  const acts = r => r.status !== 'unpaid' ? '' : [r.pay_url && `<button class="linkbtn" data-copy="${esc(r.pay_url)}">Copy pay link</button>`, r.pay_url && `<button class="linkbtn" data-check="${r.id}">Check now</button>`, `<button class="linkbtn" data-paid="${r.id}">Mark paid</button>`, `<button class="linkbtn" data-cancel="${r.id}">Cancel</button>`].filter(Boolean).join(' · ');
  const row = r => `<tr><td><b>${esc(r.client)}</b><div class="small muted">${esc(r.contact || '')}${r.email ? ' · ' + esc(r.email) : ''}</div></td><td>${esc(r.description)}<div class="small muted">${r.invoice_no ? 'Invoice ' + esc(r.invoice_no) + ' · ' : ''}Ref ${esc(r.ref)} · ${fmtDate(r.created_at)} by ${esc(r.created_by || '')}</div></td>
    <td><b>${gbp(r.amount_pence)}</b></td><td>${state(r)}</td><td style="white-space:nowrap">${acts(r)}</td></tr>`;
  $('#content').innerHTML = (flash || '') + (d.gocardless ? '' : '<div class="note warnn" style="margin-bottom:1rem">GoCardless is not connected yet (GC_ACCESS_TOKEN on the tresor service, Safety Simplified\'s own token). Requests can still be made and marked paid by hand.</div>') + tiles
    + section('New payment request', `<div class="packform">
      <div class="two"><div><label style="margin-top:0">Client</label><input id="m-client" list="m-clients" placeholder="Pick or type a client"><datalist id="m-clients">${options(d.clients)}</datalist></div><div><label style="margin-top:0">Amount (£)</label><input id="m-amount" inputmode="decimal" placeholder="e.g. 450.00"></div></div>
      <label>What it is for</label><input id="m-desc" placeholder="e.g. CHAS renewal, December site inspections, policy pack">
      <div class="two"><div><label>Contact name</label><input id="m-contact"></div><div><label>Their email (optional)</label><input id="m-email" type="email"></div></div>
      <div class="two"><div><label>Your invoice number (optional)</label><input id="m-inv"></div><div><label>Due by (optional)</label><input id="m-due" type="date"></div></div>
      <div id="m-msg" style="margin-top:.9rem"></div><p style="margin:1rem 0 0"><button class="btn" id="m-go">Make the request</button></p>
      <p class="small muted" style="margin:.8rem 0 0">This makes a pay-by-bank link. It is emailed to them only if "Payment request emails" is switched on in the Outbox; otherwise copy the link and send it yourself.</p></div>`)
    + section('Payment requests', table(['Client', 'For', 'Amount', 'Status', ''], d.requests.map(row), 'No payment requests yet.'));
  $('#m-go').onclick = async () => { const b = $('#m-go'); b.disabled = true;
    try { const r = await api('/api/money', { client: $('#m-client').value, amount: $('#m-amount').value, description: $('#m-desc').value, contact: $('#m-contact').value, email: $('#m-email').value, invoiceNo: $('#m-inv').value, due: $('#m-due').value });
      window.__payLink = r.payUrl || '';
      moneyPage(`<div class="note ${r.payUrl ? 'ok' : 'warnn'}" style="margin-bottom:1rem">${r.payUrl ? `Request ${esc(r.ref)} made.${r.queued ? ' The pay link is in the outbox to be emailed.' : ' Send them this link:'}<div class="linkout" style="margin:.5rem 0;word-break:break-all">${esc(r.payUrl)}</div><button class="btn ghost" onclick="navigator.clipboard.writeText(window.__payLink);this.textContent='Copied'">Copy pay link</button>` : `Request ${esc(r.ref)} saved. ${esc(r.linkError || '')}`}</div>`);
    } catch (e) { b.disabled = false; $('#m-msg').innerHTML = `<div class="note err">${esc(e.message)}</div>`; } };
  document.querySelectorAll('[data-copy]').forEach(b => { b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); } catch (e) { prompt('Copy this:', b.dataset.copy); } b.textContent = 'Copied'; }; });
  document.querySelectorAll('[data-check]').forEach(b => { b.onclick = async () => { b.textContent = 'Checking…'; try { const r = await api(`/api/money/${b.dataset.check}/check`, {}); r.status === 'paid' ? moneyPage() : (b.textContent = 'Not paid yet'); } catch (e) { alert(e.message); b.textContent = 'Check now'; } }; });
  document.querySelectorAll('[data-paid]').forEach(b => { b.onclick = async () => { const how = prompt('How did they pay?', 'Bank transfer'); if (how === null) return; try { await api(`/api/money/${b.dataset.paid}/paid`, { how }); moneyPage(); } catch (e) { alert(e.message); } }; });
  document.querySelectorAll('[data-cancel]').forEach(b => { b.onclick = async () => { if (!confirm('Cancel this payment request? Any reminders waiting in the outbox are cancelled too.')) return; try { await api(`/api/money/${b.dataset.cancel}/cancel`, {}); moneyPage(); } catch (e) { alert(e.message); } }; });
}

// ---- Outbox and Automations ----
async function outboxPage() {
  frame('Outbox', 'Every email Tresor writes, and the switches that decide what it writes on its own.', '<button class="btn ghost" id="ob-run">Run automations now</button>');
  let a, o; try { [a, o] = await Promise.all([api('/api/automations'), api('/api/outbox')]); } catch (e) { return failed(e); }
  $('#ob-run').onclick = async () => { $('#ob-run').textContent = 'Running…'; try { await api('/api/automations/run', {}); } catch (e) { alert(e.message); } outboxPage(); };
  const sw = x => `<tr><td><b>${esc(x.name)}</b><div class="small muted">${esc(x.what)}</div></td><td style="white-space:nowrap"><label class="inline" style="display:flex;gap:.5rem;align-items:center;margin:0;font-weight:600"><input type="checkbox" data-auto="${x.key}" ${x.on ? 'checked' : ''} style="width:auto">${x.on ? 'On' : 'Off'}</label>${x.changed_by ? `<div class="small muted">${esc(x.changed_by)}, ${fmtDate(x.changed_at)}</div>` : ''}</td></tr>`;
  const st = m => m.status === 'sent' ? `<span class="pill ok">Sent ${fmtDate(m.sent_at)}</span>` : m.status === 'cancelled' ? '<span class="pill off">Not sent</span>' : `<span class="pill ${m.error ? 'bad' : 'warn'}">Waiting</span>${m.error ? `<div class="small" style="color:var(--bad)">${esc(m.error)}</div>` : ''}`;
  const msg = m => `<tr><td class="muted">${fmtDate(m.created_at)}</td><td>${esc(m.to_email)}</td><td><details><summary>${esc(m.subject)}</summary><pre style="white-space:pre-wrap;font:inherit;font-size:.85rem;margin:.5rem 0 0">${esc(m.body)}</pre></details></td><td>${st(m)}</td><td>${m.status === 'waiting' ? `<button class="linkbtn" data-hold="${m.id}">Don't send</button>` : ''}</td></tr>`;
  $('#content').innerHTML = (o.google ? '' : '<div class="note warnn" style="margin-bottom:1rem">Emailing is not connected yet (GOOGLE_RECEIVER_URL). Emails wait here until it is, and nothing goes to a client before then.</div>')
    + section('Automations', table(['What', ''], a.automations.map(sw), ''), 'all start switched off')
    + section('Emails', table(['Written', 'To', 'Subject', 'Status', ''], o.messages.map(msg), 'No emails yet.') + (o.messages.some(m => m.status === 'waiting') && o.google ? '<div class="empty"><button class="btn ghost" id="ob-send">Send waiting emails now</button></div>' : ''));
  document.querySelectorAll('[data-auto]').forEach(c => { c.onchange = async () => { try { await api('/api/automations', { key: c.dataset.auto, on: c.checked }); } catch (e) { alert(e.message); } outboxPage(); }; });
  document.querySelectorAll('[data-hold]').forEach(b => { b.onclick = async () => { await api(`/api/outbox/${b.dataset.hold}/hold`, {}); outboxPage(); }; });
  if ($('#ob-send')) $('#ob-send').onclick = async () => { await api('/api/outbox/send', {}); outboxPage(); };
}
