# CrateTrail

A browser-based Sokoban puzzle game with **1,000 original, replay-verified levels** across six collections. Push crates onto targets, learn the layouts, and explore at your own pace.

- Keyboard: arrow keys or WASD. U/Z undoes, R restarts, H shows one step of the reference guide when your position matches.
- Mobile: use the direction pad or swipe on the board.
- Choose a collection from Levels or the sidebar. Finish a puzzle to unlock its successor; the first puzzle in each collection is available immediately.
- Guest play requires no account. Best local results, unfinished attempts and settings stay in your browser; they are not synchronized between devices. Clearing browser storage removes them.
- Daily mode selects a level from the catalog deterministically using the UTC date. Local daily results are saved by date.
- Midnight and Daybreak themes, optional timer and reduced motion.
- Hints use a verified reference route, not a guaranteed shortest path. Published level data contains reference solutions.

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

The page works in guest mode without an account service. To connect optional GitHub sign-in and global rankings, deploy the separate API backend first and place its approved HTTPS origin in the `cratetrail-api` meta tag in `index.html`. Follow the backend's instructions for GitHub OAuth configuration and secrets. Never put GitHub credentials into the static site.

## Ranked attempts

A signed-in player can explicitly start a fresh ranked run and consent to submit the completed replay. The server issues an attempt, validates the replay and measures the elapsed time from its own start to completion submission. Pauses and network delay count against that time. Fastest verified online attempt, fewest moves, fewest pushes and first verified solve are separate global comparisons. Hints retire the active ranked run in the interface; offline or resumed local runs do not become ranked attempts retroactively. Rankings validate legal replays, not whether a human played without assistance, and do not prove optimality. Guest progress and local timers are separate from the public leaderboard. Signed-in players can remove their public scores from Settings after explicit confirmation; local puzzle progress stays unchanged.

Until the API has been deployed and real sign-in tested, the interface honestly reports that accounts and rankings are unavailable; it does not generate fake global results.

## Tests and level generation

```sh
node --test tests/engine.test.mjs tests/levels.test.mjs
node tools/generate-levels.mjs --check
```

The catalog is generated from independently designed procedural layouts. All reference solutions replay to the first solved state. Keep stable IDs and revisions for published levels. To run the browser smoke test, install Playwright as a development dependency and set CHROMIUM_PATH to a local Chromium executable if needed:

```sh
npm install --no-save playwright
CHROMIUM_PATH=/path/to/chromium node tests/ui-smoke.mjs
CHROMIUM_PATH=/path/to/chromium node tests/ranked-ui.test.mjs
```

The ranked UI test uses synthetic local API responses, not a real GitHub sign-in or deployed leaderboard.

CrateTrail is an independently developed game based on the classic Sokoban puzzle rules. Its artwork, styling, code, and all 1,000 puzzle layouts were created specifically for CrateTrail.
