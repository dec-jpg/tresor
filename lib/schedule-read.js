// Reading Hannah's audit schedule: turns the rows of her monthly Google Sheet into days and jobs.
// The sheet is laid out for people, not computers, so this is forgiving about it:
//  - a day starts at a heading such as "MONDAY 4TH JANUARY" or "WEDNESDAY 6TH" (the month comes from the file's name);
//  - the "CLIENT, ADDRESS, SITE CONTACT, NOTES, CONFIRMATION" row under it says which column is which, as columns move;
//  - a row with a client is a job; a row with no client is a note about the job above it, or the day if there is none;
//  - a postcode typed under SITE CONTACT is moved back to the address;
//  - "Frank to complete" (on the job's row or the line under it) gives that job to Frank, and "Frank to complete jobs
//    below" gives him the rest of that day. A column headed AUDITOR or WHO wins over both. Otherwise the job is Mick's.
// Nothing here guesses silently: anything it cannot place comes back in `undated` or `warnings`.
const crypto = require('crypto');

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;
const USUAL = 'Mick';

const tidy = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const key = s => tidy(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const postcode = s => { const m = POSTCODE.exec(String(s || '')); return m ? `${m[1]} ${m[2]}`.toUpperCase() : ''; };
// Headings typed all in capitals read better on a report in normal case. Mixed case is left as typed.
const SMALL = new Set(['in', 'of', 'the', 'and', 'on', 'at', 'off', 'to', 'le', 'under', 'upon', 'with']);
const nice = s => tidy(s).split(/\b/).some(w => /[a-z]{2}/.test(w)) ? tidy(s)
  : tidy(s).toLowerCase().replace(/[a-z][a-z']*/g, (w, at) => (at > 0 && SMALL.has(w) ? w : w[0].toUpperCase() + w.slice(1)));
// Segment by segment, so "Standish - PEPPER LANE" comes out evenly; the postcode stays in capitals.
const niceAddress = s => tidy(s).split(',').map(p => nice(p)).filter(Boolean).join(', ').replace(POSTCODE, (m, a, b) => `${a} ${b}`.toUpperCase());
const note = s => tidy(String(s || '').replace(/\*+/g, ' '));

function monthOf(fileName) {
  const m = /(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})/i.exec(String(fileName || ''));
  return m ? { month: MONTHS.indexOf(m[1].toLowerCase()), year: Number(m[2]) } : null;
}
const iso = (y, m, d) => { const t = new Date(Date.UTC(y, m, d)); return t.getUTCMonth() === ((m % 12) + 12) % 12 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null; };
const weekday = date => new Date(date + 'T00:00:00Z').getUTCDay();

// "MONDAY 30TH NOVEMBER" in the December file is 30 November; "FRIDAY 18TH" is the 18th of the file's own month, unless
// the day of the week only fits the month either side (the first or last week of a month).
function headingDate(text, file) {
  const m = /^\s*(sun|mon|tues|wednes|thurs|fri|satur)day\b[\s,]*(\d{1,2})\s*(?:st|nd|rd|th)?\b[\s,]*([a-z]+)?/i.exec(tidy(text));
  if (!m) return null;
  const wd = DAYS.findIndex(d => d.startsWith(m[1].toLowerCase())), day = Number(m[2]), named = MONTHS.indexOf(String(m[3] || '').toLowerCase());
  if (!file) return { date: null, wd };
  const at = k => iso(file.year, file.month + k, day);
  if (named >= 0) { let k = named - file.month; if (k > 6) k -= 12; if (k < -6) k += 12; const date = at(k); return { date, wd, wrong: !date || weekday(date) !== wd }; }
  if (at(0) && weekday(at(0)) === wd) return { date: at(0), wd };
  const near = (day <= 7 ? [1] : day >= 24 ? [-1] : []).map(at).find(d => d && weekday(d) === wd);
  return near ? { date: near, wd } : { date: at(0), wd, wrong: true };
}

const contact = s => { const t = tidy(s), tel = (/(\+?\d[\d\s]{8,}\d)/.exec(t) || [])[1] || ''; return { name: nice(t.replace(tel, '').replace(/[\s\-:–]+$/, '')), tel: tel.replace(/\s+/g, '') }; };
// "Frank to complete", "FRANK TO COMPLETE", "Frank to compete", "*** Frank to complete jobs below ***"
const handed = s => { const m = /^(frank|mick|dec|declan|hannah)\s+to\s+(?:complete|compete|do|cover)\b(.*)$/i.exec(note(s)); return m ? { who: nice(m[1].toLowerCase().replace(/^./, c => c.toUpperCase())), below: /\bbelow\b/i.test(m[2]) } : null; };
// A visit that is not happening, or did not: "No audit done", "Unable to complete", "Moved to Monday", "Replan for 1st week".
// "Moved from 28.10" and "Replan from week earlier" are the other end of a move, and are going ahead.
const off = s => /\bno audit (?:was )?(?:done|completed|carried out)\b|\bunable to (?:complete|do|attend)\b|\bmoved to\b|\breplan(?:ned)? (?:for|to)\b|\b(?:job|audit|visit) cancelled\b|^\W*cancelled\b/i.test(s) && !/\b(?:moved|replan(?:ned)?) from\b/i.test(s);

// The site's name for the audit: the start of the address, without the postcode.
function siteName(address) {
  const pc = postcode(address);
  const parts = tidy(address).split(',').map(tidy).filter(p => p && key(p) !== key(pc)).map(p => tidy(pc ? p.replace(POSTCODE, '') : p)).filter(Boolean);
  return nice(parts.slice(0, 2).join(', ')) || nice(address);
}

function readFile(file) {
  const when = monthOf(file.name), days = [], undated = [], warnings = [];
  if (!when) return { days, undated, warnings: [`"${file.name}" was left out: its name needs the month and year, such as "Audit Schedule - JANUARY 2027".`] };
  const usual = { client: 0, address: 1, contact: 2, notes: 3, confirmation: 4 };
  for (const tab of file.tabs || []) {
    let day = null, cols = usual, last = null, rest = null; // rest: whoever has been given the remainder of the day
    for (const raw of tab.rows || []) {
      const row = raw.map(tidy);
      if (!row.some(Boolean)) continue;
      const h = headingDate(row[0], when);
      if (h) {
        if (!h.date) { warnings.push(`${tidy(tab.name)}: "${row[0]}" is not a date, so the jobs under it are not on the list.`); day = { date: null, items: [] }; }
        else {
          if (h.wrong) warnings.push(`${tidy(tab.name)}: "${row[0]}" does not match the calendar. It has been read as ${DAYS[weekday(h.date)].replace(/^./, c => c.toUpperCase())} ${Number(h.date.slice(8))} ${MONTHS[Number(h.date.slice(5, 7)) - 1].replace(/^./, c => c.toUpperCase())}.`);
          day = days.find(d => d.date === h.date); if (!day) days.push(day = { date: h.date, items: [] });
        }
        last = null; rest = null; cols = usual; continue;
      }
      if (key(row[0]) === 'client') {
        const find = (...names) => row.findIndex(c => names.includes(key(c)));
        const seen = { client: 0, address: find('address', 'site', 'site address'), contact: find('site contact', 'contact'), notes: find('notes', 'note'), confirmation: find('confirmation', 'confirmed'), who: find('auditor', 'who', 'by') };
        cols = { ...seen, address: seen.address < 0 ? 1 : seen.address }; continue;
      }
      const cell = i => (i == null || i < 0 ? '' : row[i] || '');
      if (!row[0]) { // no client: a note
        const texts = row.filter(Boolean).map(note).filter(Boolean);
        for (const t of texts) {
          const g = handed(t);
          if (g && (g.below || !last)) { rest = g.who; continue; }
          if (g) { last.who = g.who; continue; }
          if (last && off(t)) { last.off = t; continue; }
          if (day) day.items.push({ type: 'note', text: t, about: last ? last.key_hint : null });
        }
        continue;
      }
      if (!cell(cols.address)) { // a heading such as "WEEK 1 - JANUARY", or a client with nowhere to go
        if (day && day.date) warnings.push(`${tidy(tab.name)}: "${row[0]}" has no address, so it is not on the list.`);
        continue;
      }
      const who = cell(cols.who), job = { type: 'job', client: tidy(row[0]), address: cell(cols.address), contact: cell(cols.contact), tel: '', who: who ? nice(who) : rest || USUAL, notes: [], confirmation: cell(cols.confirmation), off: '', tab: tidy(tab.name) };
      const pc = postcode(job.contact);
      if (pc) { if (!postcode(job.address)) job.address = `${job.address.replace(/[\s,]+$/, '')}, ${pc}`; job.contact = tidy(job.contact.replace(POSTCODE, '')); }
      // Anything typed after the postcode is a remark, not part of the address.
      const tail = /^(.*?\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b)[\s)]*(.+)$/i.exec(job.address);
      if (tail && note(tail[2]).replace(/[^a-z]/gi, '').length > 2) { job.address = tail[1]; const t = note(tail[2]).replace(/^[\s\-:–(]+|[\s)]+$/g, ''); if (off(t)) job.off = t; else job.notes.push(t); }
      if (off(job.confirmation)) job.off = note(job.confirmation);
      if (off(job.contact)) { job.off = job.off || note(job.contact); job.contact = ''; }
      const c = contact(job.contact); job.contact = c.name; job.tel = c.tel;
      job.address = niceAddress(job.address); job.postcode = postcode(job.address); job.name = siteName(job.address);
      // Everything else on the row, including a column with no heading, is a note unless it says who is doing it.
      row.forEach((t, i) => { if (!t || [cols.client, cols.address, cols.contact, cols.confirmation, cols.who].includes(i)) return; const g = handed(t); if (g && !who) job.who = g.who; else if (off(t)) job.off = note(t); else job.notes.push(note(t)); });
      job.key_hint = `${key(job.client)}|${job.postcode || key(job.address)}`;
      last = job;
      if (day && day.date) day.items.push(job); else undated.push(job);
    }
  }
  return { days, undated, warnings };
}

// Every file together, in date order, each job with a key that stays the same while its day, client and place do.
function read(files) {
  const days = new Map(), undated = [], warnings = [];
  for (const f of files || []) {
    const r = readFile(f);
    for (const d of r.days) { if (!days.has(d.date)) days.set(d.date, { date: d.date, items: [] }); days.get(d.date).items.push(...d.items); }
    undated.push(...r.undated.map(j => ({ ...j, file: f.name }))); warnings.push(...r.warnings.map(w => ({ file: f.name, text: w })));
  }
  const used = new Map();
  const mark = (j, date) => { const base = `${date || 'undated'}|${j.key_hint}`, n = (used.get(base) || 0) + 1; used.set(base, n); j.key = crypto.createHash('sha1').update(n > 1 ? `${base}|${n}` : base).digest('hex').slice(0, 16); };
  const out = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const d of out) for (const i of d.items) if (i.type === 'job') { mark(i, d.date); i.date = d.date; }
  for (const j of undated) { mark(j, null); j.date = null; }
  return { days: out, undated, warnings };
}

module.exports = { read, key, postcode, nice, siteName, headingDate, monthOf, USUAL };
