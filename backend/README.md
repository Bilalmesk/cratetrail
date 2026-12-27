# CrateTrail global scores and GitHub sign-in

The static GitHub Pages game works without this service. Deploy this separate Cloudflare Worker only when the owner is ready. An unconfigured/failed API is not a working global leaderboard. There is no GitHub access token, GitHub secret, or database credential in the game.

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
   The first deployment is intentionally unavailable for authentication until the public client ID and two secrets are configured. Record the actual Worker URL printed. Keep `API_ORIGIN` in `wrangler.toml` equal to its HTTPS origin, without a path. The example uses the previously established account subdomain; if Cloudflare reports a different URL, use the reported URL. Do not invent a URL.
3. Open [GitHub Developer Settings](https://github.com/settings/developers), then **OAuth Apps → New OAuth App**. Register a new dedicated app, not an existing app with broader grants:
   - Application name: `CrateTrail`
   - Homepage URL: `https://bilalmesk.github.io/cratetrail/`
   - Authorization callback URL: **exactly** the actual Worker URL + `/auth/callback` (example: `https://cratetrail-api.bilal-inbox-test.workers.dev/auth/callback`)
   - Device Flow: off. The app uses the web authorization-code flow with S256 PKCE. It requests no private scopes, no email, repository, or organization access.
   Copy the app's public **Client ID** into `GITHUB_CLIENT_ID` in `wrangler.toml`. Generate a client secret in GitHub, then enter it only in the Wrangler hidden input:
   ```cmd
   npx.cmd wrangler@4 secret put GITHUB_CLIENT_SECRET
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))" | npx.cmd wrangler@4 secret put RATE_KEY
   npx.cmd wrangler@4 deploy
   ```
   If the pipe is unavailable, generate the random RATE_KEY locally and paste it into the hidden prompt for `npx.cmd wrangler@4 secret put RATE_KEY`. Never paste either secret into chat, GitHub, a Pages file, `wrangler.toml`, or an issue. Check Cloudflare dashboard Worker Settings → Variables and Secrets confirms both names exist. Keep observability/request logs off for this Worker.
4. Verify the **actual** deployed endpoint before enabling online UI. Replace the example Worker URL in these commands if Cloudflare printed a different one.
   ```cmd
   curl.exe -i -H "Origin: https://bilalmesk.github.io" "https://cratetrail-api.bilal-inbox-test.workers.dev/api/session"
   curl.exe -i "https://cratetrail-api.bilal-inbox-test.workers.dev/api/leaderboard?levelId=trail-001&revision=eae35c566ef3b064e90c1da3a12e5148247c6c57a2446f5c6cdd942e366b03e0"
   curl.exe -i -H "Origin: https://unrelated.example" "https://cratetrail-api.bilal-inbox-test.workers.dev/api/session"
   ```
   Expect **401** `sign_in_required` and exact CORS origin (not 503); **200** board JSON with an empty entries list/firstSolver=null on a newly created database; **403** foreign origin with no CORS allow-origin header. Any 503/config error means stop and check D1 binding, migration, API origin and secrets. The static game is still usable.
5. Set the public `<meta name="cratetrail-api" content="...">` in the root `index.html` to that verified HTTPS Worker origin. Publish the updated Pages file through the normal repo workflow. Restrict Pages scripts to reviewed local code (CSP `script-src 'self'`, `connect-src 'self' <verified-worker-origin>`, `object-src 'none'`, `base-uri 'self'`; adapt other directives only to actual game assets). Test real GitHub sign-in on the final Pages URL, preferably in private browsing/mobile too; explicitly start a ranked attempt, submit a real test completion, verify both independent categories and logout. Do not advertise global scores as live until this passes.

## How the API works

- `/auth/github?challenge=<browser-S256>`: top-level navigation, no arbitrary return URL. The Worker exchanges a distinct GitHub authorization code using its own server PKCE verifier, validates state and the exact empty scope, reads only GitHub ID/login, and attempts to revoke the just-used GitHub token. The app never stores or forwards that token. A broader inherited OAuth grant is refused rather than used.
- One-time 2-minute redirect ticket in the fixed Pages fragment must match the browser's original verifier. The game strips the fragment before making an exchange request. The resulting 12-hour CrateTrail bearer is an **app-owned** token, not a GitHub access token. It can expire or be revoked by logout. There are no third-party cookies. Explicit bearer auth is required for private APIs, plus exact-origin CORS; malicious forms cannot attach it. GitHub Pages paths on the same `bilalmesk.github.io` origin are not isolated origins, so never add untrusted scripts to that origin. Prefer a separate HTTPS origin for any future unrelated/untrusted pages.
- POST `/api/attempts/start` with bearer and `{levelId,revision}` gives a new four-hour opaque attempt ID and server timestamp. Start before making moves. Guest/offline runs are not online attempts.
- POST `/api/scores` with bearer and `{levelId,revision,attemptId,moves,consent:true}` accepts only a legal first-win replay using the shared immutable level and exact rules. The server measures elapsed time between admitted start and accepted completion, including offline gaps, replay/submit processing, and interruptions; client duration is never accepted. A conditional single-use SQL write and its trigger update all ranking categories atomically. Identical retries return the same result and best snapshot for 24 hours; different/expired attempts fail.
- Public GET `/api/leaderboard?levelId=...&revision=...&category=moves|pushes|time` (category defaults to moves) returns up to 50 ranked public GitHub usernames and scores; **first verified submission** is ordered by database acceptance sequence, not a local timer or a potentially regressing wall clock. A fresh catalog revision is a separate board.
- `POST /api/scores/delete` with bearer and `{confirm:true}` removes this account's score history and active/retry attempts atomically. No other account is affected. Logout alone does not erase a previously consented public score.

### What records prove

A global score proves a syntactically valid, legal Sokoban solution to the exact board, with elapsed time recorded by the service. Anyone can use preknowledge, a public reference solution, or a solver. It is **not** proof of manual play, anti-cheat enforcement, fastest human, or mathematical optimality. Use the labels “First verified submission” and “Fastest recorded online attempt”, not “first person ever” or “world record”.

Only public GitHub usernames, verified moves/pushes, completion timestamps and server elapsed times are shown. No user IDs, email addresses, avatar requests, profile details, client IPs, tokens or raw move sequences are published. Transient authorization records and hashed bearer tickets expire; a bounded hourly cleanup removes expired records. The game rate-limits authentication/writes with atomic D1 counters, conservative launch-day global budgets and per-user/IP limits (IP HMAC-pseudonymized); public reads are bounded and also approximately throttled per Worker isolate. These application limits are not DDoS protection or a guarantee of availability under distributed abuse. The Workers Free service can fail closed at its quota.

## Verification and sources

From `backend/`: `npm test` (Node 22.13+/24 built-in SQLite, no npm dependency installation). Tests use in-memory real SQL from the migration and mocked GitHub/OAuth responses, with exact shared engine. They cover state/PKCE, restricted scope, ticket attempts/expiry, origin checks, invalid replays, per-account identity, server time, independent boards, first acceptance order, idempotent completion and deletion/logout races. This is not deployed D1 or real GitHub end-to-end evidence. Before live deployment, a Worker/D1 local run can additionally apply migrations with `wrangler@4 d1 migrations apply cratetrail --local` and start `wrangler@4 dev --local`; use only dummy local secrets, never production secrets in a public checkout.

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
