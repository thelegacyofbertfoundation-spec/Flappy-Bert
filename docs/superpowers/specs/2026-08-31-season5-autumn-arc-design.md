# Season 5 — The Autumn Arc: rollover, balance package, premium art uplift, dynamics refresh

**Date:** 2026-08-31 (Summer Session ends 2026-09-01T00:00:00Z — tonight)
**Owner approval:** design approved in-session 2026-08-31 (all four workstreams, all-recommended
options + "surprise me" dynamics latitude + Figma MCP for the menu + Codex MCP review loop).
PixelLab spend explicitly authorized by owner (overrides the Farmhalla earmark; 1,132 gens
remaining, refills 2026-09-17).

## Goals

1. Roll the game into Season 5 with a new 3-month flagship tournament before players notice the gap.
2. Ship the four balance changes deferred (per CLAUDE.md policy) to exactly this boundary,
   announced as Season 5 rules.
3. An aggressive, premium-bar graphics uplift: sprite world art (PixelLab), environment bands,
   a redesigned menu (Figma-first), and a premium sprite-skin catalog that doubles as the
   recurring coin sink.
4. Dynamics refresh: LASER JEET (lvl 25+), SLOW-MO powerup, environment-band level transitions.

Non-goals: raising the 500 score cap; payout automation (owner pays out-of-band); changing the
anti-cheat trust model; touching `archives/`.

---

## Workstream A — Season rollover (ships tonight, before/at the boundary)

### A1. New tournament config
Append to `tournaments.json` (data-driven, no code changes):

```json
{
  "id": "autumn-arc-2026",
  "name": "The Autumn Arc",
  "sponsor": "Dr. Inker LABS",
  "startTime": "2026-09-01T00:00:00Z",
  "endTime": "2026-12-01T00:00:00Z",
  "prizes": [100, 60, 40, 30, 20]
}
```

No `scoreResetAt` — the board is fresh from day one. Seeding is idempotent
(`INSERT OR IGNORE`); featured selection flips it live at the boundary automatically.

### A2. Season label SEASON 4 → SEASON 5
Generalize `updateSeasonLabel()` (flappy_bert.html:4267-4281) + mirror
(`tests/lib/season-label.js`) from a single boundary to an ordered boundary list:

- `SEASON_BOUNDARIES = [{n:4, id:'summer-session-2026', fallbackMs: Jun 1}, {n:5, id:'autumn-arc-2026', fallbackMs: Sep 1}]`
- Label = `SEASON <max n whose start has passed>`, else `SEASON 3`. Start times derived from
  `ALL_TOURNAMENTS` when loaded (fallback constants otherwise), counter never reverts.
- Mirror + tests updated the same way (TDD: tests first). Autumn-themed label color can ride
  with Workstream C's menu pass (label stays gold for tonight's ship — color is not gated).

### A3. Summer close-out (after the boundary passes)
Pull final Summer Session standings (respecting the Jun-22 `scoreResetAt` boundary + tiebreak)
and hand the owner the top-5 payout list. Display-only; no code.

## Workstream B — Season 5 balance package (ships ASAP after boundary, days not weeks)

### B1. Shop multipliers become COIN multipliers
- `MULTIPLIERS` entries (flappy_bert.html:882-885) rename to `1.5X COINS` / `2X COINS`
  (same prices 200/750); effect moves from `G.scoreMultiplier` to a new `G.coinMultiplier`
  applied to coin *earning* sites only. Score submits carry `scoreMultiplier ∈ {1, 2}`
  (1 baseline, 2 only during FRENZY — the equal-access in-run pickup keeps score 2x).
- Grandfather: previously purchased remaining `uses` convert 1:1 to the coin variant
  (same localStorage keys where possible; migration is client-side and lossless).
- Frenzy interaction: `_frenzyPrevMult` logic simplifies (prev is always 1 now); frenzy
  restore path re-tested.
- Server: body multiplier was already ignored; `scoreVerdict` unchanged except B4.
- Anti-tamper: `scoreMultiplier` setter allowlist tightens {1,1.5,2} → {1,2};
  new `coinMultiplier` locked the same way ({1,1.5,2}).

### B2. Difficulty curve past level 20
- Speed: current curve to lvl 12 cap 5.5 unchanged; NEW gentle ramp +0.1/level for
  levels 21..30 → top speed 6.5 at lvl 30 (score ~290). Flat above 30.
- Pipe interval: floor 65 → 60 frames from lvl 25 (worst-case legit score cadence still
  ≲2/sec with frenzy — under the new 3/sec cap with headroom).
- Gap floor STAYS 110px (huge-JEET fairness — deliberate).
- Score cap stays 500.
- BOTH formula sites change atomically (`updateDifficulty()` + anti-tamper `expectedSpeed()`),
  mirror `tests/lib/difficulty-curve.js` + source-sync greps re-pinned to the new curve.

### B3. Coin economy rebalance
- Fix double-count: near-miss/combo/magnet/shield coins credited live are NO LONGER banked
  again at game over (`G.coins += G.coinsEarned` reconciled to single-count everything;
  `coinsEarned` remains the honest per-run stat shown/submitted).
- Combo faucet: linear (flat +5/combo bonus) with a per-run bonus-coin ceiling (~150),
  replacing the quadratic growth; the anti-tamper coins setter's silent >10 drop is fixed
  alongside (floater must never lie).
- Recurring sink = Workstream C4 premium skin catalog (500–2,000 coin tiers).
  Balance target: full catalog exhaustion takes weeks of play.
- `coins_earned` server clamp: keep clamped-not-rejected; revisit ceiling constant so it
  tracks the new linear faucet (generous 2x headroom).

### B4. Server score-rate cap 5/sec → 3/sec
`lib/score-validation` flat rate constant 5 → 3. Fixed-timestep client shipped 2026-07-09
(7+ weeks rollout ≫ 2-week guard). Max legit ≈1.85/sec. Tests updated.

## Workstream C — Premium graphics uplift (PixelLab ~300–400 gens + Figma menu)

All in-game art follows the June-pass load-safe law: every sprite draw sits behind its
existing procedural fallback (`if (ready) drawImage(...) else <old draw>`); a failed decode
can never break a render. Pipeline: `tools/pl-gen.mjs` → curate/judge → `tools/inject-sprites.mjs`
→ `tools/render-smoke.cjs` + `tools/browser-smoke.cjs`.

### C1. Sprite world set (replaces procedural sine mountains / rect buildings)
- Pipes: cap + vertically tileable body sprite (drawn at `G.pipeWidth`, gradient fallback kept).
- Parallax: 2–3 horizontally tileable city/skyline strips at the existing scroll factors.
- Ground: tileable strip. Sky: gradient + celestial bodies per band (see C2).

### C2. Environment bands ("day arc")
World set generated in 3 palettes — DAY (lvl 1–7) → DUSK (8–14) → NIGHT (15+) — crossfaded
at level transitions (~1.5s alpha blend, piggybacking the existing level sweep banner).
Legibility guard: playfield contrast (Bert/enemies/pickups vs background) is a judged
criterion per band, not an afterthought.

### C3. Menu redesign — Figma-first
- Design the menu screen as a Figma artboard (Figma MCP `generate_figma_design`), iterate
  against the premium bar there (owner can eyeball in Figma), THEN implement in
  flappy_bert.html HTML/CSS + PixelLab-generated art (hero/menu background, panel chrome,
  logo/wordmark treatment). Autumn-gold Season 5 label styling lands here.
- Shop panel gets the same chrome + animated skin previews (real sprite idle/flap loop,
  fixing "flat circle undersells").
- Final visual QA at R3+ per routing floors (Bert visual work).

### C4. Premium sprite-skin catalog (the recurring sink)
- 6–8 NEW skins as real 5-frame animated sprite variants (PixelLab per-skin generation or
  judged palette-swap of the base frames where quality holds), priced 500–2,000 coins.
- Existing 8 tint skins remain as the budget tier (prices unchanged).
- Shop data model extends `SKINS` with `{sprite: true, frames: ...}` entries; render path
  reuses `bertFlapFrames` machinery per skin.

Budget guard: ~300–400 gens total including judge/retry loops; hard stop + owner check-in
if a workstream would push past ~600.

## Workstream D — Dynamics refresh

### D1. LASER JEET (lvl 25+)
New enemy type `'laser'`: locks to a row, ~1s telegraphed charge (warning line + rising SFX
via FX module), then fires a horizontal beam (~0.5s active) spanning the screen row; dodged
by altitude change. Spawn shares the JEET cooldown ladder (a laser spawn replaces a normal
spawn roll at lvl 25+, ~25% of rolls). PixelLab sprite + beam FX. Mirror logic
`tests/lib/laser-jeet.js` (charge/fire/hitbox timing).

### D2. SLOW-MO powerup (lvl 5+, ~2% spawn band, mutually exclusive with the others)
Time-scale at the fixed-timestep accumulator: while active, world updates consume
1 step per 1/0.6 accumulated steps (~0.6x speed) for 6s. `G.gameSpeed` and the anti-tamper
`expectedSpeed()` gate are NEVER touched; score cadence slows, so server validation is
unaffected. Blue HUD pill (stacks under magnet/frenzy), tick-tock SFX, refresh-on-pickup.
Mirror logic `tests/lib/slowmo-timer.js`.

### D3. Environment-band crossfade as the level-transition payoff (see C2).

## Sequencing

1. **Tonight (A):** tournaments.json + season label → test → commit → Codex review → push
   (Render auto-deploys).
2. **Sep 1–2 (B + D):** subagent-driven TDD, per-task review; forged-HMAC HTTP verification
   for B4/B1 server surface; Playwright browser smoke for client changes. Codex reviews each
   committed chunk (terra@high rounds, sol@xhigh pre-deploy recon).
3. **Sep 1–4 (C):** Figma menu design → owner eyeball → implement; PixelLab world/skins
   generate-and-judge; adversarial cohesion panel before embedding; render + browser smokes.
4. Docs: CLAUDE.md policy section rewritten for Season 5 (fresh mid-tournament gate),
   CHANGELOG, RESEARCH_LOG, IMPROVEMENTS.md gated-section retired; Telegram announcement
   copy drafted for the owner.

## Verification

- `npm test` green (mirrors updated per TDD; new suites: laser-jeet, slowmo-timer,
  coin-economy, updated: difficulty-curve, season-label, score-validation, frenzy-timer).
- Forged-HMAC HTTP drive: session mint → dual-board submit at new rate cap → replay/tamper
  rejection (reuse the 2026-07-09 driver spec).
- `tools/render-smoke.cjs` + `tools/browser-smoke.cjs` for every art embed.
- Playwright play-through smoke at lvl 1 / lvl 8 band / menu + shop.
- Codex MCP adversarial review per committed chunk; sol@xhigh pre-deploy recon before the
  balance-package push and before the art-package push.
- Post-deploy watches: Render logs (polling_error, unhandled rejection lines), first
  Autumn board entries record on both boards, season label flip observed live.

## Risks / notes

- Boundary tonight: A must deploy before ~23:59 UTC; if Render deploy lags, the label
  fallback constant still flips client-side on time (label derives from config when loaded).
- B1 grandfathering touches localStorage save shape — client-side migration, lossless,
  tested; per QA doctrine, saves get a drift-guard test.
- Slow-mo + frenzy stacking: frenzy timer runs on wall-frames, slow-mo scales world steps —
  frenzy duration is unaffected (deliberate: slow-mo makes frenzy windows slightly more
  valuable; accepted, judged in playtest).
- Huge-JEET fairness item from IMPROVEMENTS stays open (gap floor kept at 110 partly for it);
  laser JEET design avoids adding wave-travel randomness.
