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

A client can carry out audits of their own sites with the same audit tool, and see the published results in their own portal. GRS is the first.

- **Doing audits.** Their portal signs a pass with `TRESOR_KEY` (who it is, which client, one minute, one use) and the browser posts it to `/api/portal/enter`. That opens `/audit` as a client auditor: their own client's sites and audits only, no questions editor, no publishing, and nothing else in Tresor. They never have a Tresor login. They finish a visit and send it to Safety Simplified, who review and publish as usual.
- **Seeing results.** Portals read `/api/portal/audits?client=<id>` (keyed, read only): published audits only, with scores, open actions, reports and photos.

- **Their sites.** For a client marked `"portalSites": true` in `clients.json`, the audit tool brings in the sites from their own portal (`/api/tresor/sites`, reference and name) each time the site list is opened, at most every five minutes. New sites are added, a renamed site follows its new name, and a site typed in earlier with the same name is tied to its reference instead of being doubled. Nothing is removed.

An audit site belongs to a client when the client typed on the site matches the client's name in `clients.json` (with or without Ltd), its id, or a name listed under `"audits"` for that client.

## Running Safety Simplified

The Elevate portal's way of working, shaped for the consultancy: things are only recorded as paid once the bank confirms, emails are written into an outbox and sent from there, every automation has its own switch, and one page says what needs doing.

- **Today** (`#/today`): SSIP running out within 60 days or stuck at a stage for 10+ days, planned inspections due within 7 days, audits sent in to review, unpaid payment requests, policy packs not signed after 3 days, and emails waiting.
- **SSIP** (`#/ssip`): each client's accreditations (CHAS, SafeContractor, Constructionline and so on), membership number, expiry and renewal stage (current, collecting documents, submitted, assessor queries, lapsed). "Passed" puts it back to current with the new expiry date. Each change is logged.
- **Inspections** (`#/inspections`): how often each site should be visited. The last visit is the latest audit sent or published in the audit tool, so the next due date keeps itself up to date.
- **Money** (`#/money`): payment requests with a GoCardless pay-by-bank link. The request is marked paid by itself once GoCardless confirms the payment (webhook, a sweep every 5 minutes, and a check when the client lands back from their bank). It can also be marked paid by hand (for a bank transfer). Turnover figures are left blank for now.
- **Outbox** (`#/outbox`): every email Tresor writes, and the switches: payment request emails, payment reminders (7 and 14 days), payment received, policy pack reminders (5 and 12 days), SSIP renewal reminders (60 and 30 days). **All start switched off.** A reminder is dropped if, by the time it would go, it no longer applies.

Variables (on the tresor service):

| Variable | What |
| --- | --- |
| `GC_ACCESS_TOKEN` | Safety Simplified's own GoCardless token. Without it, requests have no pay link but can still be marked paid. Access is limited in `lib/gocardless.js` to creating a one-off pay-by-bank request and reading it back. |
| `GC_WEBHOOK_SECRET` | Secret of the webhook endpoint made in GoCardless. Endpoint URL: `https://app.tresorhq.com/webhooks/gocardless`. Optional; the 5-minute sweep covers it. |
| `GC_ENV` | `sandbox` to try it against the GoCardless sandbox first. |
| `GOOGLE_RECEIVER_URL`, `GOOGLE_RECEIVER_SECRET` | As for policy packs. The outbox uses the new `mail` action, so paste the updated `google/Code.gs` into the Apps Script and deploy a new version. Until then, emails wait in the outbox. |
| `PUBLIC_URL` | `https://app.tresorhq.com`, used in links in emails. |
