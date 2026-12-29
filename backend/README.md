# CrateTrail guest rankings

Guests play without an account. For shared rankings, this Worker issues CrateTrail guest identities: a nickname is public, optional and not unique. A private recovery code moves the same ranked identity to another browser. The static GitHub Pages game works without this service. Deploy this separate Cloudflare Worker only when the owner is ready. An unconfigured/failed API is not a working global leaderboard. There is no GitHub access token, GitHub secret, or database credential in the game.

## Production deployment on the existing Cloudflare account

Use the **Workers Free** plan. Do not upgrade billing or create another worker or database for this installation. Workers and D1 have account-wide free quotas, shared with other applications; the local game continues to work if the ranking service reaches its quota.

The dedicated production configuration lives in `backend/wrangler.toml`:

| Resource | Value |
| --- | --- |
| Worker | `cratetrail-rankings-306e5751c71a61b7` |
| API origin | `https://cratetrail-rankings-306e5751c71a61b7.bilal-inbox-test.workers.dev` |
| Frontend | `https://bilalmesk.github.io/cratetrail/` |
| D1 binding | `DB`, database `cratetrail-rankings-306e5751c71a61b7` |
| D1 database ID | `c8d159f1-e5e8-4b69-9768-e5aeb978a83a` |

Do not bind this service to another application's database. The D1 identifier and allowed origins are configuration, not secret credentials. The frontend URL includes its project path and final slash; the API URL is an HTTPS origin with no path.

### 1. Check migrations and the production secret

The database and Worker have already been provisioned. Confirm the dedicated database has all three versioned migrations in `backend/migrations/` before publishing the API:

- `0001_init.sql`: initial ranking tables.
- `0002_guests.sql`: guest identities and recovery storage.
- `0003_guest_restore_receipts.sql`: bounded recovery receipts for interrupted transfers.

Apply only pending migrations through Wrangler's migration tracker. With an already authorized Cloudflare CLI, from `backend/`:

```sh
npx --yes wrangler@4.177.0 d1 migrations list DB --remote
npx --yes wrangler@4.177.0 d1 migrations apply DB --remote
```

On Windows use `npx.cmd` in place of `npx`. Do not recreate tables, manually reapply completed SQL or reset the database; upgrades must retain existing scores, identities and outstanding recovery codes.

In the dedicated Worker settings, set `RATE_KEY` as an encrypted **runtime secret** under Variables and Secrets if it has not already been set. Use a cryptographically random key (at least 32 bytes; for example, 64 hexadecimal characters). Keep the existing key across ordinary deployments. `[secrets].required` in Wrangler declares its name, not its value. Do not put it in build environment variables, a plain-text variable, command arguments, the repository, the Pages frontend or chat. The API refuses operation when this secret or the D1 binding is missing. Keep observability and preview URLs off. No OAuth credentials or GitHub sign-in are required for guest rankings.

### 2. Connect Git Builds to the dedicated Worker

In the Worker’s **Settings → Builds**, connect the existing GitHub repository and use the following production settings:

| Git Builds field | Value |
| --- | --- |
| Repository | `Bilalmesk/cratetrail` |
| Production branch | `main` |
| Root directory | Repository root (leave blank if the UI uses the repository root by default) |
| Build command | `cd backend && npm test` |
| Deploy command | `cd backend && npx --yes wrangler@4.177.0 deploy --strict` |
| Non-production branch deployments | Off |

Use Node 22.13 or newer (Node 24 recommended). The test suite uses Node's built-in SQLite and the application's real SQL; it does not need production data or the runtime secret. Wrangler bundles the shared `engine.js`, `levels.js`, and `daily.js` from the root of the same checkout. Strict deploy refuses conflicting remote changes; resolve genuine conflicts with the documented production configuration rather than bypassing it. If the first connection did not start a production build, use the Build dashboard's retry/build control when available. Check the build logs and deployed version's commit before activating the frontend. Do not use Git Builds to apply remote migrations automatically.

### 3. Verify the running API

From Windows Command Prompt or PowerShell (use `curl` instead of `curl.exe` on macOS/Linux):

```cmd
curl.exe -i -H "Origin: https://bilalmesk.github.io" "https://cratetrail-rankings-306e5751c71a61b7.bilal-inbox-test.workers.dev/api/session"
curl.exe -i "https://cratetrail-rankings-306e5751c71a61b7.bilal-inbox-test.workers.dev/api/leaderboard?levelId=trail-001&revision=eae35c566ef3b064e90c1da3a12e5148247c6c57a2446f5c6cdd942e366b03e0"
curl.exe -i -H "Origin: https://unrelated.example" "https://cratetrail-rankings-306e5751c71a61b7.bilal-inbox-test.workers.dev/api/session"
```

Expect **401** JSON `sign_in_required` with the exact allowed CORS origin, **200** board JSON (empty entries and null first solver only on a fresh database), and **403** for the unrelated origin without an allow-origin header. A default Hello World response is not the rankings API; inspect Git Builds and the deployed version. Any unexpected response or configuration failure means stop and verify deployment, D1 migrations, origins and the runtime secret.

Enable the root Pages `cratetrail-api` meta tag only after the deployed API has been verified. Its value must be the exact verified HTTPS origin, and the Pages CSP `connect-src` must allow only `'self'` and that origin. To return to local-only mode, clear the meta tag's content and remove the API origin from `connect-src`. Keep scripts local and retain `object-src 'none'` and `base-uri 'self'`. After publishing, test with two independent browser profiles: same nickname but separate ranked identities, one explicitly consented verified attempt each, all three ranking categories, first accepted submission, player count and own position. Verify private transfer invalidates only the transferred identity's previous bearer. Print no bearer or recovery code. Do not advertise production rankings until these checks pass.

## Daily challenges (UTC)

`GET /api/daily` takes no parameters and needs no account. It returns only the current challenge:
`date`, `levelId`, `revision`, `serverNow`, `opensAt`, `endsAt` (timestamps are Unix milliseconds), and `mode`.
Use the server clock for ranked play. This prevents opening tomorrow’s competition; the publicly shipped game catalog is not secret.

For a daily, include its `dailyDate` (YYYY-MM-DD) alongside the usual board fields in `POST /api/attempts/start`, `POST /api/scores` and `GET /api/leaderboard`. The start and leaderboard responses echo it. Omitting the field selects the ordinary catalog board. On the expert schedule, scores, first finisher, and personal rank are specific to that date; ordinary play, imported saves and repeat appearances of the same board do not populate it.

The service admits new daily starts only for today’s exact board revision. The server timer ends after four hours or at the next UTC midnight, whichever comes first. An unfinished run cannot enter the board after that deadline. A run already accepted before close can retry the identical receipt for the usual 24 hours without submitting a second score.

Through **2026-12-29 UTC**, keep the published puzzle and its existing level-wide rankings; outstanding ordinary attempts retain their original deadline. Starting **2026-12-30 UTC**, a frozen 22-day Expert rotation uses six-crate Expedition puzzles with independently verified minimums of 40–53 pushes. The included solutions also change which crate is pushed at least ten times; this is a property of those routes, not a claim about every solution or every player’s experience. No database migration or rewriting of existing scores is required.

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

From `backend/`: `npm test` (Node 22.13+/24 built-in SQLite, no npm dependency installation). Tests use in-memory real SQL from the migration and mocked GitHub/OAuth responses, with exact shared engine. They cover state/PKCE, restricted scope, ticket attempts/expiry, origin checks, invalid replays, per-account identity, server time, independent boards, first acceptance order, idempotent completion and deletion/logout races. They also exercise duplicate guest names, private transfer rotation and replay, migration with populated pre-guest score rows, and personal placement outside the top 50. This is not deployed D1 or live end-to-end evidence. For local integration tests, use `npx --yes wrangler@4.177.0 d1 migrations apply DB --local` and `npx --yes wrangler@4.177.0 dev --local`; use only dummy local secrets, never production secrets in a public checkout.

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
