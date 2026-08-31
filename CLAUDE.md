# Flappy Bert

## What this is
Telegram Mini App game — tap-to-flap through pipes, collect coins, dodge JEETS enemies. Backend handles score tracking, leaderboards, tournaments, and Telegram bot commands.

## Tech stack
- **Frontend:** Single-file HTML5 Canvas game (`flappy_bert.html`) — vanilla JS, no framework
- **Backend:** Node.js + Express (`bot.js`) + better-sqlite3 (`db.js`)
- **Bot:** node-telegram-bot-api (polling mode)
- **Rendering:** `canvas` npm package for server-side leaderboard/stats card images (`leaderboard-card.js`)
- **Deploy:** Render (Docker), auto-deploys on push to `main`
- **DB:** SQLite at `/data/flappy_bert.db` (Render persistent disk) or `./flappy_bert.db` locally

## Deployment
Push to `main` on `thelegacyofbertfoundation-spec/Flappy-Bert` triggers Render auto-deploy.

```bash
git add <files> && git commit -m "message" && git push origin main
```

No manual deploy step needed. Render builds from Dockerfile.

## Key files
- `flappy_bert.html` — Entire game: HTML, CSS, Canvas rendering, game logic, shop, challenges, leaderboard UI, audio, anti-tamper (~3500 lines)
- `bot.js` — Express API server + Telegram bot commands + anti-cheat validation + tournament seeds
- `db.js` — SQLite schema, queries, leaderboard, tournaments, bans, admin functions
- `leaderboard-card.js` — Server-side Canvas rendering for leaderboard/player/tournament card images
- `render.yaml` — Render deployment config (Docker, persistent disk at `/data`)
- `Dockerfile` — Node 20 + native canvas deps (cairo, pango, etc.)

## ENV vars (set in Render dashboard)
- `BOT_TOKEN` — Telegram bot token (required)
- `WEBAPP_URL` — Public URL where the game HTML is hosted
- `PORT` — HTTP port (default 3000)
- `API_SECRET` — Required for admin endpoints. If unset, `/api/admin/*` and `/api/archive-now` return 503 (fail-closed since 2026-04-29). Set in Render dashboard with a long random value (e.g. `openssl rand -hex 32`).
- `ADMIN_IDS` — Comma-separated Telegram user IDs for admin commands

## Bot commands
- `/start` — Welcome message + play button
- `/play` — Launch Mini App
- `/leaderboard` — Weekly leaderboard card image
- `/mystats` — Personal stats card image
- `/tournament` — Tournament leaderboard card image
- `/help` — Command list
- `/ban <id>` — Admin: ban player
- `/unban <id>` — Admin: unban player
- `/removescores <id>` — Admin: wipe player's weekly scores
- `/resettournament <tournament_id> CONFIRM` — Admin: hard-DELETE a tournament's scores. Guarded since 2026-07-09 (`lib/reset-tournament-guard.js`): requires an exact known id + the literal uppercase `CONFIRM`; anything else deletes nothing and replies with usage + each tournament's current score-row count. (Previously auto-targeted the live tournament with no confirmation — a footgun during a live prize race.) This is DESTRUCTIVE and ignores the non-destructive `scoreResetAt` boundary; prefer `scoreResetAt` for score resets.

## API endpoints
- `POST /api/session` — Start anti-cheat game session
- `POST /api/score` — Submit score (REQUIRES verified Telegram initData; identity server-derived)
- `GET /api/leaderboard` — Weekly leaderboard JSON
- `GET /api/player/:id` — Player stats JSON
- `GET /api/tournament/:id` — Tournament leaderboard JSON
- `POST /api/tournament/:id/score` — Submit tournament score
- `POST /api/share` — Send score card image to Telegram chat
- `GET /api/config` — `{ botUsername }` (from `bot.getMe()`, cached at startup) so the client can build `t.me/<bot>?start=…` challenge links. Read-only.
- `GET /game` — Serves `flappy_bert.html`

## Tournaments (data-driven since 2026-04-29)
Tournament config lives in `tournaments.json` at project root, seeded into the SQLite `tournaments` table on bot startup via `tournaments-config.js` (idempotent — `INSERT OR IGNORE` on `id`). Adding a new tournament = append to the JSON and restart. No code changes.

- **Active config:** Champions Flap-off, April Fools Flap-off 2026, May The Flap Be With You, The Summer Session (Jun 1 – Sep 1 UTC) — all ended; **The Autumn Arc (Sep 1 – Dec 1 UTC, 3-month Season 5 flagship, prizes $100/60/40/30/20, fresh board — no `scoreResetAt`)**.
- **Score reset + prizes (data-driven, 2026-06-19):** a tournament config entry may carry two OPTIONAL fields — `scoreResetAt` (ISO-8601 UTC) and `prizes` (array of USD ints for places 1..N). Summer Session has `scoreResetAt: 2026-06-22T00:00:00Z` + `prizes: [100,60,40,30,20]`. The reset is **non-destructive + deterministic** (no cron, no wipe, no flag): `lib/tournament-reset.js` `effectiveResetSince(scoreResetAt, now)` returns the SQLite boundary only once `now ≥ scoreResetAt`, and `db.getTournamentLeaderboard`/`getTournamentPlayerRank` take an optional `since` → `played_at >= since`. Applied in all three reads (`GET /api/tournament/:id`, the bot `/tournament` card, the post-submit rank), each via `bot.js` `tournamentSince(id)`. Old scores stay in the DB (dormant after the boundary); reversible by removing `scoreResetAt`. The **prize ladder** is always-shown (positions 1..N render even when empty, "— up for grabs —"): `renderEntriesInto` (overlay) + `renderTournamentCard` (bot card, `options.prizes`). Prizes are **display-only** — they never touch score validation/coins/badges/rank. A tournament without these fields renders/behaves exactly as before. Spec/plan: `docs/superpowers/{specs,plans}/2026-06-19-tournament-reset-prizes*`.
- **Featured selection:** `/api/tournaments/featured` returns the prominent tournament for the home button using priority: live > upcoming<7d > recently_ended<14d. The mini-app's smart home button drives off `featured_state` (gold / silver / bronze).
- **Three-section overlay:** the tournament screen renders Live / Upcoming / Past sections with conditional rendering. Past entries are collapsible.
- **Persistent archive entry:** the menu has a "📜 PAST TOURNAMENTS" link that always opens the overlay scrolled to the past section, even when no tournament is featured.
- **Production note (RESOLVED 2026-06-19):** the prod DB carried a duplicate April row (`april-flapoff-2026`) from a prior deploy alongside the canonical `april-fools-flapoff-2026`, so PAST TOURNAMENTS showed two April entries. Now auto-removed on startup: `bot.js` calls `db.deleteTournament('april-flapoff-2026')` after seeding — idempotent + self-healing (no-op once gone, re-removes if a bad seed recreates it). NOTE: `foreign_keys` is ON with no `ON DELETE CASCADE`, so `db.deleteTournament` clears the child `tournament_scores` FIRST then the row, atomically — a bare `DELETE FROM tournaments WHERE id=…` would throw a FK error if the orphan had any scores. Mechanism proven by `tools/verify-tournament-cleanup.cjs`.

## Roadmap
Per-feature implementation history, shipped-feature changelog entries, and next-session candidates have been moved to `docs/RESEARCH_LOG.md` (newest at bottom) for context hygiene. **Open improvements are consolidated in `docs/IMPROVEMENTS.md`** (from the 2026-07-09 critique: the Sep-1-gated balance changes, high-value ops/test work, UX polish, hygiene, and post-deploy watches) — read it before planning new work.

## Game mechanics
- **Fixed 60Hz timestep (2026-07-09):** `gameLoop(ts)` drives `update()` from a fixed-timestep accumulator (`LOOP_STEP_MS = 1000/60`, catch-up capped at `LOOP_MAX_STEPS = 4`, 1ms epsilon so 60Hz jitter never double-steps) — previously one update ran per rAF frame, so 120Hz devices played a 2x-speed game and frame-throttling was a score exploit. At a steady 60Hz behavior is identical to before (exactly 1 step/frame). `resetGameLoopClock()` clears the accumulator on resume-from-pause / tab-visible so no catch-up burst kills the player. Loop state lives OUTSIDE `G` (anti-tamper setters never see it). Mirror logic: `tests/lib/fixed-timestep.js`.
- **Auto-pause on backgrounding (2026-07-09):** `visibilitychange`(hidden) + `pagehide` route through `togglePause()` while `state==='playing'` (overlay + ⏸/▶ glyph stay in sync; the landscape auto-pause now also routes through `togglePause()`, fixing its old glyph desync). Never auto-resumes.
- **Levels:** Every 10 pipes cleared = +1 level. Speed, gap, pipe interval scale with level. Season 5 curve (2026-08-31): speed 0.25/level to 5.5 at level 12, flat 12–20, then +0.1/level for 21..30 → top 6.5 at level 30 (score ~290); pipe interval floor 65 frames at level 15, dropping to 60 from level 25; gap floor 110px at level 20 (unchanged — huge-JEET fairness). Mirror: `tests/lib/difficulty-curve.js`. Level transitions fire a sweep banner + fanfare.
- **JEETS enemies:** Spawn from level 2. Cooldown system (min 3 pipes between spawns), drought ramp (5%→15%). Three sizes: normal (60%), 2x big (25%), 3x huge (15%). Unpredictable dual-wave movement with random direction changes. Spawn fires a brief red triangle warning at the right edge + low growl SFX. Dodging a JEET (it exits left without hitting) fires puff particles + whoosh. From level 4, ~30% of JEET spawns are the **homing HUNTER** variant (`type:'hunter'`, `homing:true`): magenta, size 1–2 only, slower in x; `baseY` lazily eases toward Bert (TRACK_GAIN 0.03, MAX_TRACK 1.6 px/frame) plus a small wobble, so it partially tracks on screen and is dodgeable with a late altitude change. Telegraphed by a longer magenta warning + rising sting; rendered with a targeting reticle + a lock-on tick pointing at Bert. Mirror logic: `tests/lib/homing-enemy.js`.
- **LASER JEET (Season 5, 2026-08-31):** from level 25, 25% of successful JEET spawn rolls become a laser variant: locks to Bert's row at spawn (clamped, y never changes — no wave/randomness, deliberately), drifts left at 0.35x speed, telegraphs a 75-frame charge (amber dashed warning line + rising whine + longest right-edge warning), then fires a 30-frame horizontal beam (half-height 7px) spanning left of its muzzle; one shot per enemy, then harmless. Dodge = change altitude during the charge. Beam + body hits share the shield-absorb path. Constants `LASER_CHARGE_FRAMES/LASER_FIRE_FRAMES/LASER_BEAM_HALF`; mirror: `tests/lib/laser-jeet.js`. Gives the extended curve teeth exactly where the flat endurance band was.
- **Moving pipes:** From level 8, 30% chance. Oscillate vertically.
- **Coins (Season 5 single-count law, 2026-08-31):** ALL in-run earnings accrue to `G.coinsEarned` only and bank into the wallet ONCE at game over — nothing legitimately writes `G.coins` during play (the anti-tamper setter rejects mid-run writes; mid-run badge rewards accrue to coinsEarned too). Base accrual: 1×`coinMultiplier` per pipe via `G._coinAccum` fractional accumulator (frenzy is score-only). Pipe-gap pickups ~30% chance, worth `ceil(2×coinMultiplier)`. Near-miss +3. Combo bonus every 5 pipes is a FLAT +5 (was +combo — quadratic). Mirror: `tests/lib/coin-economy.js` + source-sync greps in `tests/coin-economy.test.js`.
- **Shield:** ~5.6% chance, once per game. Absorbs one hit. Shield-hit fires cyan shockwave + shatter SFX.
- **Magnet powerup (new 2026-04-30):** ~3% chance per pipe gap from level 2, mutually exclusive with coin spawn. Pickup activates a 5-second window during which on-screen uncollected coins auto-collect with a particle trail to Bert. Refresh-on-pickup (no stacking). HUD pill (top-right) shows countdown text + bar. Bert displays three rotating purple aura arcs while active.
- **Frenzy powerup (new 2026-05-29):** 2x-score window. ~2.5% chance per pipe gap from level 3, mutually exclusive with magnet/coin/shield (spawn band 0.03–0.055). Pickup sets `scoreMultiplier = 2` for 8s (`FRENZY_DURATION_FRAMES`), restoring the prior multiplier (`G._frenzyPrevMult`) on expiry. Refresh-on-pickup (no stacking; prev mult saved only on a fresh activate). Gold HUD pill stacked below the magnet pill (`top:52px`; both can be active at once), gold "2X" pipe token, rotating golden sun-ray aura. `scoreMultiplier` stays in {1,2} (Season 5: shop multipliers moved to `coinMultiplier` ∈ {1,1.5,2}, so frenzy is the only score multiplier) so it's anti-tamper + server compliant; `gameOver` stops tracking without altering the multiplier (honest submit). Mirror logic: `tests/lib/frenzy-timer.js`.
- **SLOW-MO powerup (Season 5, 2026-08-31):** ~2% chance per pipe gap from level 5 (spawn band 0.055–0.075, mutually exclusive with magnet/frenzy/coin/shield; coin band is now 0.075–0.3). While active the WORLD runs at 0.6x: `slowmoTimeScale()` scales the wall time fed to the fixed-timestep accumulator in `gameLoop` — `G.gameSpeed` and the anti-tamper `expectedSpeed()` gate are NEVER touched, and score cadence slows, so server validation is unaffected. Duration `SLOWMO_DURATION_FRAMES = 216` world frames ≈ 6 wall seconds (frame-based timers like frenzy dilate with it — deliberate, slightly juices frenzy windows). Refresh-on-pickup. Blue clock token, blue HUD pill (top:120px under frenzy), pitch-down/up SFX. Only `state==='playing'` dilates (pause/menu at 1x). Mirror: `tests/lib/slowmo-timer.js` + `timeScale` option in `tests/lib/fixed-timestep.js`. Probe: `tools/season5-probe.cjs` (proves 36 world frames/wall-sec dilation + laser render paths in real chromium).
- **Shop:** Skins (color tints) and COIN multipliers (1.5x, 2x — Season 5: they multiply coin earning, never score; both boards are pure-skill and frenzy is the only score multiplier). Purchased with coins.
- **Daily challenges:** 3 random challenges, reset at UTC midnight.

## FX module (since 2026-04-30)
A single `FX` object in `flappy_bert.html` is the entry point for every visible/audible "moment". Each public method orchestrates particles + audio + screen shake/flash + DOM glow. `AudioSystem` carries the synth helpers (`_adsr`, `_chord`, `_sweep`, `_noiseBurst`, synth-reverb via `reverbSend`) plus per-event `fx*` methods. Particle soft-cap is `FX.PARTICLE_CAP = 150` — enforced at spawn time; the prior 80-cap render-loop FIFO was removed. Game-over flow: `FX.gameOverSequence(stats)` (sequenced reveal, skip-tap on overlay, cancel via `FX._goSeqCancel`).

## Game-over screen (since 2026-04-30)
- Markup is grouped into named `fx-go-step` sections (`title`, `hero`, `stats`, `rewards`, `actions`) revealed via a `setTimeout` chain over ~2.9s. Since 2026-07-09 the steps are RESET (`fx-go-show` removed) at sequence start — previously the class was never removed, so the reveal only sequenced on the first death of a session — and a dim `#goSkipHint` "TAP TO SKIP ▸" shows while the reveal runs (hidden on completion/skip/cancel).
- Hero score is 64px gold with `fxHeroPunch` scale-in; `new-best` adds a rainbow `fxHeroShimmer` background gradient.
- Skip-tap any pointerdown on the overlay during reveal jumps to fully shown.
- PLAY AGAIN cancels the sequence via `FX._goSeqCancel()` at the top of `startGame()`.
- Dormant ad-gated UI (`continueWithAd`, `doubleCoinsWithAd`, `goContinueBtn`, `goDoubleCoins`, `G.adContinueUsed`, `G.adInterstitialCounter`) was removed in this pass.

## Mid-tournament fix policy (The Autumn Arc, until 2026-12-01)
THE RULE (standing, per season): while a prize tournament is live, ship ONLY changes that don't make post-change runs harder than the conditions the current leader's score was set under, and never change competitive access (multipliers, economy, rate caps) mid-race. Balance changes queue for the season boundary and ship as next season's rules. Owner can grant recorded exceptions (as on 2026-07-10).

**Season 5 boundary package (shipped 2026-08-31, commit 6cb5d6d + follow-ups):** all four Summer-deferred changes landed at the boundary as Autumn Arc rules — shop multipliers now multiply COINS not score (ids/uses grandfathered; scoreMultiplier ∈ {1,2}, frenzy-only), difficulty curve extended (speed +0.1/level for 21..30 → top 6.5 at score ~290; pipe-interval floor 60 from lvl 25; gap floor 110 unchanged), coin economy single-count + flat +5 combo bonus + linear server ceiling, server rate cap 3/sec. Curve remains pinned by `tests/difficulty-curve.test.js` incl. source-sync greps of BOTH in-HTML formula sites (`updateDifficulty()` + anti-tamper `expectedSpeed()` — these must always change together); economy law pinned by `tests/coin-economy.test.js` source-sync greps. Spec: `docs/superpowers/specs/2026-08-31-season5-autumn-arc-design.md`.

**Autumn Arc gate:** nothing currently queued. Anything that raises difficulty for the 0–500 band or touches competitive access after the first prize-relevant scores land (early Sep) goes on this list for the Dec 1 boundary, not to `main`.

**Known 1ms boundary overlap (accepted, Codex round 2026-08-31):** tournament liveness is inclusive (`now <= end`), so at exactly `2026-09-01T00:00:00.000Z` both Summer and Autumn accept submits for that single millisecond. Editing the live Summer row was rejected (seeding is `INSERT OR IGNORE`; a JSON edit wouldn't propagate, and an UPDATE path mid-final-hours is riskier than the overlap). A score landing in that ms is semantically in-season.

## Anti-cheat / security
**Hardened 2026-05-29 after a multi-agent red-team audit** (report: `docs/superpowers/audit-reports/2026-05-29-anticheat-redteam.md` — kept LOCAL, not committed: it documents live exploits). The trust boundary is the SERVER only — the client HTML is fully attacker-controlled, so client anti-tamper is best-effort, not a control. Enforcement logic lives in `lib/` (`score-validation`, `badge-allowlist`, `csv-cell`, `sanitize-name`), required by `bot.js`/`db.js` AND the tests (single source, no drift).
- **Telegram initData is MANDATORY** on `/api/session`, `/api/score`, `/api/tournament/:id/score` (`requireVerifiedUser`). Identity (`telegram_id`/`first_name`/`username`) is derived ONLY from the verified payload — body fields are never trusted. HMAC keyed on `BOT_TOKEN`; `auth_date` freshness ≤24h bounds replay.
- **Score validation** (`lib/score-validation` `scoreVerdict`) — server-trusted inputs only (body `scoreMultiplier`/`shieldUsed`/`adContinueUsed` IGNORED). HARD rejects: hard cap 500, `level` 1..1000, mandatory single-use session, `too_fast` (<2s), `score_exceeds_time` at a flat **3/sec** (Season 5, 2026-08-31: was 5/sec; the fixed 60Hz timestep ended legit 2x high-refresh rates — worst-case legit cadence is ~2/sec at min pipe interval × frenzy). `coins_earned` is COSMETIC (boards rank by score) so it's CLAMPED to a generous LINEAR ceiling `n*20+1000` (Season 5: the client faucet is linear now; cached pre-Season-5 quadratic clients may clamp at very high scores — accepted, cosmetic), never rejected.
- **Game sessions** — minted only with valid initData; **single-use PER BOARD** (one weekly + one tournament submit per session, since one game over fires both `/api/score` and `/api/tournament/:id/score` with the same `_gameSession`; `validateScore(session, body, board)` checks/sets `usedWeekly`/`usedTournament` separately so both boards record but a replay to either board is rejected); 15-min TTL; `gameSessions`/`rateLimits` Maps bounded (50k, drop-oldest).
- **Render endpoints** (`/api/leaderboard/image`, `/api/player/:id/card`) — `rateLimit(20/min)` + bounded TTL `cachedRender` (closes the synchronous-canvas DoS).
- **Badges** — `allowedBadges` allowlist + score-gate + union-with-existing; `db.updatePlayerBadges` caps count/length; cleared on `/ban`. `express.json` 64KB global, 6MB only on `/api/share`.
- **CSV archive** — `csvCell` RFC-4180-quotes + formula-defangs every cell; `upsertPlayer` sanitizes names.
- **Admin** — fail-closed `authMiddleware` (503 if `API_SECRET` unset), constant-time secret compare; bot commands gated on `ADMIN_IDS` vs Telegram-authed `msg.from.id`. `/api/archives/:week` date-regex guarded.
- **Rate limiting** — per-IP: sessions 10/min, scores 10/min, shares 5/min, render 20/min, public reads (`/api/leaderboard`, `/api/player/:id`, `/api/tournament/:id`) 30/min, admin routes 10/min. (`/api/tournaments` + `/api/tournaments/featured` are intentionally unlimited — the client polls them every 5 min.)
- **Player bans** — admin command, checked on score submission against the verified id (evasion now needs a fresh phone-verified Telegram account).
- **Leaderboard tiebreak (2026-07-09)** — all 5 board/rank queries (`getWeeklyLeaderboard`, `getPlayerRank`, `getTournamentLeaderboard`, `getTournamentPlayerRank`, `archiveWeek`) order by `best_score DESC, best_at ASC` where `best_at` = earliest `played_at` at which the player reached their best score (within the same week/tournament/`since` window — a pre-`scoreResetAt` achievement can't win a post-boundary tie). The `RANK()` windows use the identical composite ordering so the caption rank always matches card row order. Shipped before anyone reached the 500 cap so no existing standings changed. Score is capped at 500 and ties WILL happen at the cap — without this, USD prize order among tied players was undefined SQLite row order.
- **Crash safety (2026-07-09)** — `process.on('unhandledRejection')` logs + keeps serving (a failed Telegram send must not kill the score API; node:20 default would exit); `uncaughtException` logs + exits 1 (Render restarts clean). Every fire-and-forget/unprotected `send*` in bot.js is wrapped in `safeSend` (`lib/safe-send.js` — logs, never throws). `bot.on('polling_error')` logs throttled to one line per error code per 30s (409 deploy-overlap storms don't spam).
- **Anti-tamper (client, best-effort)** — `gravity`/`flapForce`/`scoreMultiplier`/`score`/`coins`/… locked via `Object.defineProperty`. Assume bypassable; the server validation above is the real control.
- **Hardened again 2026-06-19 after a second multi-agent audit** (find → adversarial-verify → synthesize + independent code review). No criticals found; the 2026-05-29 controls held. Patched: rate-limited the 3 unauth read routes (synchronous-aggregation loop DoS); `?highlight` now honored only for in-board ids + LRU render cache (render-flood); terminal error handler + `NODE_ENV=production` (no stack/path leak); `level` clamped to `floor(score/10)+1` (no fake MAX LEVEL); default min-score gate on the 4 ungated achievement badges (no score-0 self-award); `/api/share` rejects banned players + validates PNG magic bytes (body limit 6→2mb); admin routes rate-limited; `nosniff`/`Referrer-Policy` headers (NOT `X-Frame-Options` — the game is framed inside Telegram's webview). The audit's "HIGH un-indexed-query DoS" was recalibrated to MEDIUM (indexes `idx_scores_week`/`idx_scores_player`/`idx_tscore_tournament` already exist).
- **Known residual / deferred:** a *verified* account can still wait ~100s on an aged session to submit the 500 cap (bounded by the cap + ban-able identity; full fix = server-side gameplay checkpoints). The 24h `auth_date`/initData replay window is **kept deliberately** (tightening to ~1h risks rejecting a legit long-open mini-app; the replay only lets you act as that already-attested user, subject to all anti-cheat). Coin totals can be farmed by repeated cap submits (coins are cosmetic — boards rank by score — so this is accepted; a per-week coin ceiling is the fix if it ever matters). Audit #7 (split the polling bot into a separate process) is deferred — the render DoS is closed by rate-limit+cache. The `web_app_data` sendData score-write was REMOVED (unvalidated, session-less; the client submits via HTTP `/api/score`).

## Important notes
- **PixelLab sprite pipeline (2026-06-19).** Character/enemy/powerup art is generated via PixelLab.ai and embedded as base64 in `flappy_bert.html` (block marked `// ===== PixelLab aesthetic pass`). Helpers: `bertFlapReady()`/`bertFlapIndex()`/`bertFlapFrames` (5-frame flap) and `PL_SPR`/`plReady(key)` (jeet, hunter, magnet, frenzy, shield, coin). EVERY sprite draw is `if (ready) drawImage(...) else <prior procedural/static draw>`, so missing art never breaks a render. Source PNGs live in `assets/pixellab/` (+ `assets/base-bert.png`, the decoded legacy sprite used as the flap seed). Regenerate with `node tools/pl-gen.mjs sprite|animate ...` (lean wrapper over bert-mmo's `lib/pixellab.mjs`, Flappy's own palette, key at `/opt/bert-mmo/scripts/.pixellab.key`), re-embed with `node tools/inject-sprites.mjs` (idempotent), and smoke-test with `node tools/render-smoke.cjs` (node-canvas composite) + `node tools/browser-smoke.cjs` (real chromium boot — needs `~/.cache/ms-playwright` chromium + playwright from `/opt/facelift/node_modules`). This pass added no unit tests (pure asset/render change, covered by the render smokes).
- `flappy_bert.html` is a single monolithic file — all game code, styles, and markup in one place. This is intentional for Telegram Mini App simplicity.
- The Ad system (`AdSystem`) is a stub — `isRewardedReady()` always returns false. Continue/double-coins UI was removed during the 2026-04-30 aesthetic pass; only `AdSystem.init()` and `AdSystem.preload()` callsites remain (both stub-safe). When a real ad SDK is wired, re-introduce the UI.
- `API_BASE` in the frontend is empty string — API calls use relative URLs, so the game HTML must be served from the same origin as the bot API (the `/game` endpoint handles this).
- Canvas font "Press Start 2P" loaded from Google Fonts. Falls back to monospace if unavailable.
- The menu season label is gold and **dynamic**: `updateSeasonLabel()` (called from `updateTournamentUI`'s 1s tick) shows `SEASON <n>` for the highest `SEASON_BOUNDARIES` entry whose start has passed (4: summer-session-2026 / Jun 1 fallback, 5: autumn-arc-2026 / Sep 1 fallback; SEASON 3 before any). Boundaries derive from each tournament's own start time when loaded; the counter never reverts. New season = append a boundary entry (HTML + mirror). Mirror logic: `tests/lib/season-label.js`.
- Never add seasonal/theme text to BertBot NFT PFP generations — breaks art style.
- The `archives/` directory contains old versions of files. Don't modify.

## Tests
`npm test` runs `node --test tests/*.test.js`. Test mirror files in `tests/lib/` are pure-JS replicas of in-HTML logic (drift risk, accepted per the 2026-04-30 spec). Current count: 163 (7 slowmo-timer + 6 laser-jeet + 24 tournaments-config + 14 score-validation + 7 badge-allowlist + 6 sanitize-name + 6 csv-cell + 6 fx-frenzy-timer + 5 ghost-challenge + 4 tournament-reset + 8 season-label + 4 homing-enemy + 4 fx-spawn-cap + 4 fx-magnet-timer + 3 fx-game-over-sequence + 8 fixed-timestep + 7 rank-nudge + 6 safe-send + 8 reset-tournament-guard + 3 leaderboard-tiebreak + 12 difficulty-curve + 11 coin-economy — the tiebreak suite drives the REAL db.js queries against an isolated temp DB via the `FLAPPY_DATA_DIR` env override in db.js; tests must NEVER touch the live `./flappy_bert.db`). The score-validation + badge-allowlist suites include the 2026-06-19 security regressions (level→score clamp, ungated-badge min-score gate); ghost-challenge covers the Beat-My-Ghost param helpers (`lib/ghost-challenge.js`); tournament-reset covers the time-boundary reset helpers (`lib/tournament-reset.js`).
