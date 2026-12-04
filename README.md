# Tresor

Safety Simplified's own side: every client portal in one place, read from each portal's Tresor feed.

Hosted on Railway (Node.js and Postgres). Variables: `TRESOR_KEY` (same key as the portals), `SESSION_SECRET`, `DATABASE_URL`. Clients are listed in `clients.json`.

## Staff logins

Each person has their own login and chooses their own password, the same way the Elevate portal does it. On the Staff page, add someone (or press "Make a link" beside their name) and send them the link. It works once and lasts 14 days: they open it, choose a password of 10 characters or more, and they are in. Passwords are stored hashed, and nobody else sets or sees them. "Reset password link" is the way back in for anyone who forgets theirs.

There is no shared password. `TRESOR_USERS` (`email:Name;email:Name`) only names the first people: the first time this runs, each of them gets a one-use link, printed once in the Railway start-up log. Everyone after that is added from the Staff page. `TRESOR_PASSWORD` is no longer used.

## Into a portal without a second login

For a client marked `"sso": true` in `clients.json`, "Open portal" takes whoever is logged in to Tresor straight into that portal under their own name with Safety Simplified access. Tresor signs a pass with `TRESOR_KEY` (one minute, one use, for that portal only) and the portal checks it at `/api/tresor/enter`. Only mark a client once its portal has that route. Removing someone on the Staff page stops them opening any portal this way.

## Policy packs

For clients who are not on a portal. From the Policy packs page, Safety Simplified enters the company and the person signing and sends them their own link (`/sign/<token>`). The client reads the policies, signs once, and the signed PDF is stored here against the pack.

The wording lives in the `pack` library (seeded from `lib/pack-seed.json`): the 18-policy Business Policy Pack as issued to ECR Construction, with the tax evasion procedures from the DDG pack and three mental health actions from the PandaDoc pack added. It opens with the Health and Safety Policy Statement of Intent from the portal policy library. `{{company}}`, `{{about}}`, `{{signer}}` and `{{role}}` are filled in for each client. Each signed PDF carries the library version it was signed against.

Optional variables: `GOOGLE_RECEIVER_URL` and `GOOGLE_RECEIVER_SECRET` connect the Apps Script in `google/Code.gs`, which emails the client from Hannah's account and files each signed pack in Google Drive. Without them, Tresor gives the link and the email text to send by hand, and signed packs are still stored here. `PUBLIC_URL` sets the address used in signing links.
