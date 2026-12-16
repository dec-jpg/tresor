# Tresor

Safety Simplified's own side: every client portal in one place, read from each portal's Tresor feed.

Hosted on Railway (Node.js and Postgres). Variables: `TRESOR_KEY` (same key as the portals), `SESSION_SECRET`, `DATABASE_URL`. Clients are listed in `clients.json`.

## Staff logins

Each person has their own login and chooses their own password, the same way the Elevate portal does it. On the Staff page, add someone (or press "Make a link" beside their name) and send them the link. It works once and lasts 14 days: they open it, choose a password of 10 characters or more, and they are in. Passwords are stored hashed, and nobody else sets or sees them. "Reset password link" is the way back in for anyone who forgets theirs.

There is no shared password. `TRESOR_USERS` (`email:Name;email:Name`) only names the first people: the first time this runs, each of them gets a one-use link, printed once in the Railway start-up log. Everyone after that is added from the Staff page. `TRESOR_PASSWORD` is no longer used.

## Policy packs

For clients who are not on a portal. From the Policy packs page, Safety Simplified enters the company and the person signing and sends them their own link (`/sign/<token>`). The client reads the policies, signs once, and the signed PDF is stored here against the pack.

The wording lives in the `pack` library (seeded from `lib/pack-seed.json`): the 18-policy Business Policy Pack as issued to ECR Construction, with the tax evasion procedures from the DDG pack and three mental health actions from the PandaDoc pack added. It opens with the Health and Safety Policy Statement of Intent from the portal policy library. `{{company}}`, `{{about}}`, `{{signer}}` and `{{role}}` are filled in for each client. Each signed PDF carries the library version it was signed against.

Optional variables: `GOOGLE_RECEIVER_URL` and `GOOGLE_RECEIVER_SECRET` connect the Apps Script in `google/Code.gs`, which emails the client from Hannah's account and files each signed pack in Google Drive. Without them, Tresor gives the link and the email text to send by hand, and signed packs are still stored here. `PUBLIC_URL` sets the address used in signing links.

## Audits with a client

Safety Simplified carry out the audits. A client sees the approved ones in their own portal (GRS and DXI so far) and cannot start one.

- **Seeing results.** Portals read `/api/portal/audits?client=<id>` (keyed, read only): published audits only, with scores, open actions, reports and photos.

- **Their sites.** For a client marked `"portalSites": true` in `clients.json`, the audit tool brings in the sites from their own portal (`/api/tresor/sites`, reference and name) each time the site list is opened, at most every five minutes. New sites are added, a renamed site follows its new name, and a site typed in earlier with the same name is tied to its reference instead of being doubled. Nothing is removed.

An audit site belongs to a client when the client typed on the site matches the client's name in `clients.json` (with or without Ltd), its id, or a name listed under `"audits"` for that client.

## Plan, audit, invoice

1. **Plan.** Hannah keeps planning in her Google Sheet. Tresor reads it every 15 minutes, and again when someone opens it after a few minutes or presses "Read it again". It never writes to the sheet.
2. **Audit.** Mick logs in and lands on today's jobs. "Start audit" opens the audit with the client, site and address filled in. He and the site manager sign on his phone (or he says why the manager could not), and it goes to Frank.
3. **Check.** Frank opens it from the dashboard, changes anything that needs it or sends it back, then approves it.
4. **Invoice.** Approving makes the invoice from the client's rate. Hannah downloads the invoice and the report from Invoices, sends them, and marks it sent. Tresor does not email clients.

**Logins.** On Staff, "Audits only" gives someone the audit tool and nothing else. Jobs are matched to people by first name, so Mick's login needs to start with "Mick".

**How the sheet is read** (`lib/schedule-read.js`):

- The file is named "Audit Schedule - MONTH YEAR". A day starts at a heading such as "MONDAY 4TH JANUARY" or "WEDNESDAY 6TH".
- A job is Mick's unless the sheet says "Frank to complete", on its row or the line under it. "Frank to complete jobs below" covers the rest of the day. A column headed AUDITOR or WHO also works.
- "No audit done", "Unable to complete", "Moved to", "Replan for" and "Cancelled" show the job as not going ahead.
- Moving a job in the sheet moves it in Tresor. An audit already started stays with its site.
- A day that does not match the calendar, or a job with no address, is listed at the top of the Schedule page.

**Clients and rates.** A client appears the first time it is on the schedule. Set the rate, billing address and logo on Rates. If the sheet writes a client two ways (DXI, DXI Regen), add the other name under "Also written on the sheet as". A rate of 0 means no invoice. Invoices run AUD-0001 on, apart from the accounts package's own numbers. Once marked sent, an invoice is kept as it went.

### Connecting the schedule

`google/Schedule.gs` is a small read-only script that hands Tresor the sheet. The steps are at the top of the file. It ends with one variable on the tresor service:

| Variable | What |
| --- | --- |
| `SCHEDULE_URL` | The line the script's `link` function prints. It holds the key, so treat it like a password. |

Until it is set, audits can still be started from Sites. If Google cannot be reached, the schedule stays as last read and says so.
