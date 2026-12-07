# Tresor

Safety Simplified's own side: every client portal in one place, read from each portal's Tresor feed.

Hosted on Railway (Node.js and Postgres). Variables: `TRESOR_KEY` (same key as the portals), `SESSION_SECRET`, `DATABASE_URL`. Clients are listed in `clients.json`.

## Staff logins

Each person has their own login and chooses their own password, the same way the Elevate portal does it. On the Staff page, add someone (or press "Make a link" beside their name) and send them the link. It works once and lasts 14 days: they open it, choose a password of 10 characters or more, and they are in. Passwords are stored hashed, and nobody else sets or sees them. "Reset password link" is the way back in for anyone who forgets theirs.

There is no shared password. `TRESOR_USERS` (`email:Name;email:Name`) only names the first people: the first time this runs, each of them gets a one-use link, printed once in the Railway start-up log. Everyone after that is added from the Staff page. `TRESOR_PASSWORD` is no longer used.

## The policy master

One set of policy wording for every client, kept on the Policies page (the `policies` library): edit the draft, then publish. Portals pull the published version (`/api/library/policies`) and signing links are drawn from the same version, so a change is made once.

The master is the Business Policy Pack as issued to ECR Construction (health and safety statement of intent plus 18 policies, with the tax evasion procedures from the DDG pack and three mental health actions from the PandaDoc pack), plus the Privacy Policy from the old portal library. It is drafted automatically the first time this version starts (`lib/master.js`), and the draft it replaces is kept as `policies-before-master`. Nothing reaches a client until it is published: until then portals stay on the last published version and signing links stay on the old `pack` library.

Portals fill in `{{company}}` and `{{about}}` only, so where the wording names the person signing, a portal is sent "The Director".

## Policy packs

For clients who are not on a portal. From the Policy packs page, Safety Simplified enters the company and the person signing and sends them their own link (`/sign/<token>`). The client reads the policies, signs once, and the signed PDF is stored here against the pack.

The wording is the one policy master (below). `{{company}}`, `{{about}}`, `{{signer}}` and `{{role}}` are filled in for each client. Each signed PDF carries the version it was signed against, and a link already sent keeps the wording it was sent with.

Optional variables: `GOOGLE_RECEIVER_URL` and `GOOGLE_RECEIVER_SECRET` connect the Apps Script in `google/Code.gs`, which emails the client from Hannah's account and files each signed pack in Google Drive. Without them, Tresor gives the link and the email text to send by hand, and signed packs are still stored here. `PUBLIC_URL` sets the address used in signing links.

## Audits with a client

A client can carry out audits of their own sites with the same audit tool, and see the published results in their own portal. GRS is the first.

- **Doing audits.** Their portal signs a pass with `TRESOR_KEY` (who it is, which client, one minute, one use) and the browser posts it to `/api/portal/enter`. That opens `/audit` as a client auditor: their own client's sites and audits only, no questions editor, no publishing, and nothing else in Tresor. They never have a Tresor login. They finish a visit and send it to Safety Simplified, who review and publish as usual.
- **Seeing results.** Portals read `/api/portal/audits?client=<id>` (keyed, read only): published audits only, with scores, open actions, reports and photos.

- **Their sites.** For a client marked `"portalSites": true` in `clients.json`, the audit tool brings in the sites from their own portal (`/api/tresor/sites`, reference and name) each time the site list is opened, at most every five minutes. New sites are added, a renamed site follows its new name, and a site typed in earlier with the same name is tied to its reference instead of being doubled. Nothing is removed.

An audit site belongs to a client when the client typed on the site matches the client's name in `clients.json` (with or without Ltd), its id, or a name listed under `"audits"` for that client.
