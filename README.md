# Tresor

Safety Simplified's own side: every client portal in one place, read from each portal's Tresor feed.

Hosted on Railway (Node.js and Postgres). Variables: `TRESOR_KEY` (same key as the portals), `SESSION_SECRET`, `DATABASE_URL`. Clients are listed in `clients.json`.

## Staff logins

Each person has their own login and chooses their own password, the same way the Elevate portal does it. On the Staff page, add someone (or press "Make a link" beside their name) and send them the link. It works once and lasts 14 days: they open it, choose a password of 10 characters or more, and they are in. Passwords are stored hashed, and nobody else sets or sees them. "Reset password link" is the way back in for anyone who forgets theirs.

`TRESOR_USERS` (`email:Name;email:Name`) and `TRESOR_PASSWORD` are only the starting point: the people listed are carried onto the Staff page the first time it runs, and can keep using the shared password until they choose their own. Once everyone shows "Own password", `TRESOR_PASSWORD` can be deleted from Railway.

## Policy packs

For clients who are not on a portal. From the Policy packs page, Safety Simplified enters the company and the person signing and sends them their own link (`/sign/<token>`). The client reads the policies, signs once, and the signed PDF is stored here against the pack.

The wording lives in the `pack` library (seeded from `lib/pack-seed.json`): the 18-policy Business Policy Pack as issued to ECR Construction, with the tax evasion procedures from the DDG pack and three mental health actions from the PandaDoc pack added. It opens with the Health and Safety Policy Statement of Intent from the portal policy library. `{{company}}`, `{{about}}`, `{{signer}}` and `{{role}}` are filled in for each client. Each signed PDF carries the library version it was signed against.

Optional variables: `GOOGLE_RECEIVER_URL` and `GOOGLE_RECEIVER_SECRET` connect the Apps Script in `google/Code.gs`, which emails the client from Hannah's account and files each signed pack in Google Drive. Without them, Tresor gives the link and the email text to send by hand, and signed packs are still stored here. `PUBLIC_URL` sets the address used in signing links.
