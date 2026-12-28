# CrateTrail

A browser-based Sokoban puzzle game with **1,000 original, replay-verified levels** across six collections. Push crates onto targets, learn the layouts, and explore at your own pace.

- Keyboard: arrow keys or WASD. U/Z undoes, R restarts, H shows one step of the reference guide when your position matches.
- Mobile: use the direction pad or swipe on the board.
- Choose a collection from Levels or the sidebar. Finish a puzzle to unlock its successor; the first puzzle in each collection is available immediately.
- Start immediately as a guest. Add an optional name under **Guest profile**. Your active trail, best runs, daily results and settings are saved in this browser.
- Daily mode selects a level from the catalog deterministically using the UTC date. Local daily results are saved by date.
- Midnight and Daybreak themes, optional timer and reduced motion.
- Hints use a verified reference route, not a guaranteed shortest path. Published level data contains reference solutions.

## Take your trail with you

1. Open **Guest profile → Export trail** to download a portable JSON save.
2. On another device, open **Guest profile → Import trail** and choose that file. The preview shows the puzzle, moves, time and completed trails before anything changes.
3. Choose **Continue saved trail** to restore the exact board, or **Replay this puzzle** to start the same puzzle from zero while keeping your records. Import replaces this browser’s progress; export its current trail first if you want both.

A normal save is a local practice record, not proof of an online score. It includes your nickname but no credential. If verified rankings are connected and you also want the **same public ranking identity**, use **Move your online ranking identity** to create a separate private key file. Never share that file: whoever restores it can control that identity. Restoring consumes the key and ends the old ranking session. Use a secure browser that supports Web Locks. If the response is lost, retry the pending transfer in Guest profile on that browser; it reuses the same locally stored proof. Puzzle history is carried by the ordinary save, not the key.

## Play locally

Serve the project directory. ES modules cannot reliably load from a file:// URL.

```sh
python3 -m http.server 8080
```

Open http://localhost:8080/ in a browser. There is no frontend build step and no external runtime asset or font dependency.

## GitHub Pages

1. Put these static files in the repository's publishing source (for example, main at the repository root).
2. In Settings → Pages, choose Deploy from a branch, main, and /(root), or use a reviewed Pages workflow.
3. Open the Pages URL after GitHub completes deployment. Relative asset paths support project subpaths such as /cratetrail/.

The static site works on its own without a sign-in service. To connect shared rankings, deploy the backend and then put its approved HTTPS origin in the `cratetrail-api` meta tag. Leaving it blank keeps the game local. No server secrets belong in the static site.

## Ranked attempts

Choose **Rankings** to see the local best for this puzzle. If the ranking service is connected, you can compare fastest recorded online time, fewest moves, fewest pushes, the first verified submission, and your place among all ranked players. Guest names are public display labels, not unique identities.

**Start ranked run** starts a fresh attempt and consents to submitting the completed replay. The server validates the moves and measures elapsed time including pauses and network delay. Imported progress, hints and resumed practice runs never earn a global score on their own. A verified replay is not proof of manual play or optimality. Use **Settings → Remove my public scores** to remove public results without clearing local progress.

## Tests and level generation

```sh
node --test tests/engine.test.mjs tests/levels.test.mjs tests/profile.test.mjs
node tools/generate-levels.mjs --check
```

The catalog is generated from independently designed procedural layouts. All reference solutions replay to the first solved state. Keep stable IDs and revisions for published levels. To run the browser smoke test, install Playwright as a development dependency and set CHROMIUM_PATH to a local Chromium executable if needed:

```sh
npm install --no-save playwright
CHROMIUM_PATH=/path/to/chromium node tests/ui-smoke.mjs
CHROMIUM_PATH=/path/to/chromium node tests/ranked-ui.test.mjs
CHROMIUM_PATH=/path/to/chromium node tests/portable-ui.mjs
```

The ranked UI test uses synthetic local API responses, not a deployed leaderboard.

CrateTrail is an independently developed game based on the classic Sokoban puzzle rules. Its artwork, styling, code, and all 1,000 puzzle layouts were created specifically for CrateTrail.
