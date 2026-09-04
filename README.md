# 🐶 Flappy Bert — Telegram Mini App

A "Flap to Earn" game for Telegram: tap-to-flap through pipes, collect coins,
dodge JEETS, climb the weekly leaderboard, and race in seasonal prize
tournaments. Live at [flappy-bert.onrender.com](https://flappy-bert.onrender.com)
— **currently running SEASON 5: The Autumn Arc** (Sep 1 – Dec 1 UTC, $250 prize
ladder).

> **Working on this repo?** `CLAUDE.md` is the operational contract — game
> mechanics, anti-cheat model, tournament system, test-mirror conventions, the
> per-season fix policy, and the Season 5 art pipeline. `CHANGELOG.md` has the
> release history; `docs/IMPROVEMENTS.md` the open backlog.

## Architecture

```
┌──────────────────────────────┐
│     Telegram Mini App        │  ← flappy_bert.html (single file: game,
│  Canvas engine @ fixed 60Hz  │     shop, tournaments UI, PixelLab art
│  Shop · skins · powerups     │     embedded as base64)
│  Anti-tamper (best effort)   │
└──────────┬───────────────────┘
           │ HTTPS API (verified Telegram initData)
           ▼
┌──────────────────────────────┐
│     Node.js Bot Server       │  ← bot.js (+ lib/ shared validation)
│  Telegram Bot API (polling)  │
│  Express REST API            │
│  SQLite (WAL, /data disk)    │
│  node-canvas card renderer   │  ← leaderboard-card.js
└──────────────────────────────┘
```

## Game highlights (Season 5)

- Fixed 60Hz timestep (fair across refresh rates), progressive difficulty to
  level 30, moving pipes from level 8
- Enemies: JEETS (lvl 2+), homing HUNTER (lvl 4+), row-locking **LASER JEET**
  (lvl 25+, telegraphed beam)
- Powerups: Shield, Coin Magnet, 2x-score FRENZY, world-slowing **SLOW-MO**
- PixelLab world art: parallax city in three day-cycle bands (day/dusk/night)
  that crossfade as a run travels the cycle; every sprite renders behind a
  procedural fallback
- Shop: coin multipliers (coins only — both boards are pure-skill) + two skin
  tiers: 8 tint skins and 6 premium **animated sprite skins**
- Daily challenges, login streaks, badges, Beat-My-Ghost challenge links
- Seasonal tournaments (data-driven via `tournaments.json`) with prize
  ladders, tiebreak-by-earliest, and a season ruleset gate

## Server / anti-cheat (summary — full model in CLAUDE.md)

- Telegram initData is mandatory on all score writes; identity is
  server-derived, never trusted from the body
- Single-use-per-board game sessions, hard score cap 500, 3/sec rate ceiling,
  server-clamped cosmetic coins
- The client is assumed attacker-controlled: client anti-tamper is best
  effort, the server is the only trust boundary

## Develop

```bash
npm install        # needs node-canvas system libs (cairo, pango, ...)
npm test           # 176 tests — mirrors in tests/lib/ must stay in sync
                   #   with flappy_bert.html (source-sync greps enforce it)
node tools/browser-smoke.cjs      # real-chromium boot smoke
node tools/season5-art-shots.cjs  # per-band art judge lane (HTTP-served)
```

Art regeneration: `tools/pl-gen.mjs` (sprites),
`tools/prepare-bert-flight-seed.mjs` + `tools/lock-bert-flight-identity.mjs`
(canonical Bert tail-flight loop), `tools/gen-skins.mjs` (premium skins), and
`tools/inject-season5-art.mjs` (re-embeds the Season 5 art block). Run
`node tools/verify-bert-flight.mjs` after changing Bert. See CLAUDE.md's art
pipeline notes.

## Deploy

Push to `main` → Render auto-deploys from the Dockerfile (persistent disk at
`/data` for SQLite). ENV: `BOT_TOKEN`, `WEBAPP_URL`, `PORT`, `API_SECRET`
(admin routes are fail-closed without it), `ADMIN_IDS`.

New tournament = append to `tournaments.json` (optionally with `prizes`,
`scoreResetAt`, `minRulesVersion`) and let the restart seed it — no code
changes.

## Bot commands

`/start` `/play` `/leaderboard` `/mystats` `/tournament` `/help` + admin:
`/ban` `/unban` `/removescores` `/resettournament <id> CONFIRM`
