# CrateTrail guest rankings

Guests play without an account. For shared rankings, this Worker issues CrateTrail guest identities: a nickname is public, optional and not unique. A private recovery code moves the same ranked identity to another browser. The static GitHub Pages game works without this service. Deploy this separate Cloudflare Worker only when the owner is ready. An unconfigured/failed API is not a working global leaderboard. There is no GitHub access token, GitHub secret, or database credential in the game.

## One-time setup on the existing Cloudflare account

Use the **Workers Free** plan; do not upgrade a plan or change billing to host this game. Free D1 and Workers have daily quotas, shared with other resources on the same account. Monitor usage; when quotas are reached, online features can be temporarily unavailable while local gameplay still works.

These commands use the existing Wrangler workflow. On Windows Command Prompt or PowerShell use `npx.cmd`; on macOS/Linux use `npx`. Node 22.13+ (Node 24 recommended) and Git are needed. Once the repository is published, clone it or download its source; run the commands from the **backend** subdirectory. The Worker bundles the same root `engine.js` and `levels.js` as the game.

1. Check the existing login:
   ```cmd
   npx.cmd wrangler@4 whoami
   ```
   If it is not logged in, run `npx.cmd wrangler@4 login` and authorize the existing Cloudflare account in the browser. Do not create another account.
2. Create a new, dedicated D1 database (do **not** reuse the inbox database):
   ```cmd
   npx.cmd wrangler@4 d1 create cratetrail
   ```
   Copy only the returned database ID into the `database_id` field of `wrangler.toml`. Leave the binding name `DB` and database name `cratetrail` unchanged.
   ```cmd
   npx.cmd wrangler@4 d1 migrations apply cratetrail --remote
   npx.cmd wrangler@4 deploy
   ```
   The first deployment should fail closed until its origin and rate-limit secret are set. Record the **actual** Worker URL printed by Wrangler. Set `API_ORIGIN` in `wrangler.toml` to that HTTPS origin, without a path. Keep `FRONTEND_URL` equal to the full Pages project URL including the final slash. On an existing deployment apply **all** pending versioned migrations: `0002_guests.sql` adds guest storage; `0003_guest_restore_receipts.sql` adds bounded private restore receipts. Neither migration resets scores, identities, outstanding recovery codes, or first-solver order.
3. Generate the rate-limit secret locally and send it to Wrangler without printing it in chat. No GitHub OAuth app, GitHub client ID, or GitHub secret is needed for guest creation, recovery, or rankings.
   ```cmd
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))" | npx.cmd wrangler@4 secret put RATE_KEY
   npx.cmd wrangler@4 deploy
   ```
   Keep observability/request logs off, and keep secrets out of the repository, Pages, issue trackers, and chat. Optional backwards-compatible GitHub sign-in can be enabled separately with a dedicated OAuth App, an exact `<worker-origin>/auth/callback`, the public `GITHUB_CLIENT_ID` var, and `npx.cmd wrangler@4 secret put GITHUB_CLIENT_SECRET`. It requests no scopes. Without these, only the legacy OAuth routes return `503 github_not_configured`.
4. Verify the **actual** deployed endpoint before enabling online UI. Replace the example Worker URL in these commands if Cloudflare printed a different one.
   ```cmd
   curl.exe -i -H "Origin: https://bilalmesk.github.io" "https://cratetrail-api.bilal-inbox-test.workers.dev/api/session"
   curl.exe -i "https://cratetrail-api.bilal-inbox-test.workers.dev/api/leaderboard?levelId=trail-001&revision=eae35c566ef3b064e90c1da3a12e5148247c6c57a2446f5c6cdd942e366b03e0"
   curl.exe -i -H "Origin: https://unrelated.example" "https://cratetrail-api.bilal-inbox-test.workers.dev/api/session"
   ```
   Expect **401** `sign_in_required` and exact CORS origin (not 503); **200** board JSON with an empty entries list/firstSolver=null on a newly created database; **403** foreign origin with no CORS allow-origin header. Any 503/config error means stop and check D1 binding, migration, API origin and secrets. The static game is still usable.
5. Set the public `<meta name="cratetrail-api" content="...">` in the root `index.html` to that verified HTTPS Worker origin. Publish the updated Pages file through the normal repo workflow. Restrict Pages scripts to reviewed local code (CSP `script-src 'self'`, `connect-src 'self' <verified-worker-origin>`, `object-src 'none'`, `base-uri 'self'`; adapt other directives only to actual game assets). Test the guest flow from two independent browser profiles on the final Pages URL. Use the same nickname in both; explicitly start and submit one verified attempt each. Check the three categories, first recorded submission, player count and each guest’s position. Privately transfer one guest and verify only its old bearer loses access. Do not print tokens or recovery codes in test output. Do not advertise global scores as live until this passes.

## Guest profile and private transfer

Guest routes require JSON, an exact allowed Origin, and (where stated) an app bearer in the `Authorization` header. Never put an app bearer or recovery code in a URL, leaderboard, or shareable replay.

| Action | API | Result |
| --- | --- | --- |
| Choose a guest identity | `POST /api/guest` with `{}` or `{nickname}` | 201 `{token, expiresAt, user:{id, login, kind:"guest"}}`. `id` is generated by the service; two players choosing the same nickname stay separate. |
| Rename | `POST /api/guest/name` with bearer and `{nickname}` | Updates the same guest’s public display name and returns `{user}`. |
| Make a private transfer | `POST /api/guest/recovery` with bearer and `{}` | Returns `{recoveryCode}` once and invalidates any earlier unredeemed code. The active browser remains signed in until redemption. |
| Restore that ranked identity | `POST /api/guest/restore` with `{recoveryCode,replacementToken}` | Returns the receiver’s new bearer, expiry, and the same user. Redemption consumes the code **and** revokes the previous bearer in one transaction. To create the next private transfer, explicitly request a new code. |

Before sending a restore request, the receiver generates `replacementToken` with a cryptographic random generator (32 fresh random bytes, base64url without padding, 43 characters) and saves it in its private browser storage. Never derive the replacement bearer from a recovery code, name or public ID; never export or log it. If the response is lost, retry the **same** pair for up to ten minutes. The Worker stores only hashes of both credentials. Matching retries return the same active bearer/expiry without rotating or extending it; a consumed code with an unrelated replacement never gets a session. After the retry receipt expires, a successful earlier restore can still be recognized by making `GET /api/session` with the retained replacement bearer. Logout, a subsequent transfer, or a replacement recovery code invalidates the old receipt. Only discard the locally pending receiver bearer after confirming the outcome; an ambiguous network error is not proof that the code remains unused.

Names default to `Guest`; names are trimmed, normalized to NFC and limited to 32 Unicode code points. Controls, bidi overrides, angle brackets and invisible-only names are not valid. Treat names as plain text when rendering. Guest sessions last up to one year; a private code remains valid until rotated or consumed, including after logout. Whoever holds it can take over that guest: keep it separate from ordinary replay sharing. No recovery by nickname or email. Local saves/replays contain personal practice data, not verified public records; the server does not accept imported metrics.

## How ranking works

- `/auth/github?challenge=<browser-S256>`: top-level navigation, no arbitrary return URL. The Worker exchanges a distinct GitHub authorization code using its own server PKCE verifier, validates state and the exact empty scope, reads only GitHub ID/login, and attempts to revoke the just-used GitHub token. The app never stores or forwards that token. A broader inherited OAuth grant is refused rather than used.
- One-time 2-minute redirect ticket in the fixed Pages fragment must match the browser's original verifier. The game strips the fragment before making an exchange request. The resulting 12-hour CrateTrail bearer is an **app-owned** token, not a GitHub access token. It can expire or be revoked by logout. There are no third-party cookies. Explicit bearer auth is required for private APIs, plus exact-origin CORS; malicious forms cannot attach it. GitHub Pages paths on the same `bilalmesk.github.io` origin are not isolated origins, so never add untrusted scripts to that origin. Prefer a separate HTTPS origin for any future unrelated/untrusted pages.
- POST `/api/attempts/start` with bearer and `{levelId,revision}` gives a new four-hour opaque attempt ID and server timestamp. Start before making moves. Local-only and imported runs are not online attempts. A newly started authenticated **guest** run is eligible.
- POST `/api/scores` with bearer and `{levelId,revision,attemptId,moves,consent:true}` accepts only a legal first-win replay using the shared immutable level and exact rules. The server measures elapsed time between admitted start and accepted completion, including offline gaps, replay/submit processing, and interruptions; client duration is never accepted. A conditional single-use SQL write and its trigger update all ranking categories atomically. Identical retries return the same result and best snapshot for 24 hours; different/expired attempts fail.
- Public GET `/api/leaderboard?levelId=...&revision=...&category=moves|pushes|time` (category defaults to moves) returns up to 50 ranked display names and scores, the exact number of ranked players (`totalPlayers`), and, with an active app bearer, `myEntry` even outside the top 50. Without a bearer or a verified entry, `myEntry` is null; **first verified submission** is ordered by database acceptance sequence, not a local timer or a potentially regressing wall clock. A fresh catalog revision is a separate board.
- `POST /api/scores/delete` with bearer and `{confirm:true}` removes this account's score history and active/retry attempts atomically. No other account is affected. Logout alone does not erase a previously consented public score.

### What records prove

A global score proves a syntactically valid, legal Sokoban solution to the exact board, with elapsed time recorded by the service. Anyone can use preknowledge, a public reference solution, or a solver. It is **not** proof of manual play, anti-cheat enforcement, fastest human, or mathematical optimality. Use the labels “First verified submission” and “Fastest recorded online attempt”, not “first person ever” or “world record”.

Only public display names, verified moves/pushes, completion timestamps and server elapsed times are shown. No user IDs, email addresses, avatar requests, profile details, client IPs, tokens or raw move sequences are published. Only hashes of guest credentials are stored; transient authorization records and hashed bearer tickets expire; a bounded hourly cleanup removes expired records. The game rate-limits authentication/writes with atomic D1 counters, conservative launch-day global budgets and per-user/IP limits (IP HMAC-pseudonymized); public reads are bounded and also approximately throttled per Worker isolate. These application limits are not DDoS protection or a guarantee of availability under distributed abuse. The Workers Free service can fail closed at its quota.

## Verification and sources

From `backend/`: `npm test` (Node 22.13+/24 built-in SQLite, no npm dependency installation). Tests use in-memory real SQL from the migration and mocked GitHub/OAuth responses, with exact shared engine. They cover state/PKCE, restricted scope, ticket attempts/expiry, origin checks, invalid replays, per-account identity, server time, independent boards, first acceptance order, idempotent completion and deletion/logout races. They also exercise duplicate guest names, private transfer rotation and replay, migration with populated pre-guest score rows, and personal placement outside the top 50. This is not deployed D1 or live end-to-end evidence. Before live deployment, a Worker/D1 local run can additionally apply migrations with `wrangler@4 d1 migrations apply cratetrail --local` and start `wrangler@4 dev --local`; use only dummy local secrets, never production secrets in a public checkout.

Official references:
- [GitHub OAuth registration](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)
- [GitHub authorization flow and PKCE](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)
- [No-scope OAuth grants](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)
- [GitHub authenticated user endpoint](https://docs.github.com/en/rest/users/users#get-the-authenticated-user)
- [Revoking an app token](https://docs.github.com/en/rest/apps/oauth-applications#delete-an-app-token)
- [Cloudflare D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)
- [D1 SQL transactions and prepared operations](https://developers.cloudflare.com/d1/sql-api/sql-statements/)
- [Workers secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
- [Workers and D1 Free quotas](https://developers.cloudflare.com/workers/platform/limits/) and [D1 pricing and usage](https://developers.cloudflare.com/d1/platform/pricing/)
