// Difficulty curve — pure mirror of updateDifficulty() and the anti-tamper
// expectedSpeed()/expectedGap() closures in flappy_bert.html (keep in sync;
// the source-sync tests in tests/difficulty-curve.test.js grep the HTML for
// the exact speed-formula literal, so drift fails the suite).
const BASE_SPEED = 2.5;
const BASE_PIPE_GAP = 190;
const SPEED_PER_LEVEL = 0.25;  // 2026-07-10: was 0.15 — owner-approved mid-tournament pacing change
const SPEED_CAP_BONUS = 3;     // first plateau 2.5 + 3 = 5.5, reached at level 12 (score 110)
const S5_RAMP_START = 20;      // Season 5 (2026-08-31): speed resumes past the old plateau…
const S5_SPEED_PER_LEVEL = 0.1;
const S5_CAP_BONUS = 1;        // …+0.1/level for 21..30, top speed 6.5 at level 30 (score 290)
const GAP_PER_LEVEL = 4;
const MIN_GAP = 110;           // gap floor unchanged (huge-JEET fairness)
const PIPE_INTERVAL_BASE = 110;
const PIPE_INTERVAL_PER_LEVEL = 3;
const S5_INTERVAL_FLOOR_LEVEL = 25;  // Season 5: floor 65 → 60 frames from level 25

function levelForScore(score) {
  return Math.floor(score / 10) + 1;
}

function speedAtLevel(lvl) {
  return BASE_SPEED + Math.min(lvl * SPEED_PER_LEVEL, SPEED_CAP_BONUS)
    + Math.min(Math.max(lvl - S5_RAMP_START, 0) * S5_SPEED_PER_LEVEL, S5_CAP_BONUS);
}

function gapAtLevel(lvl) {
  return Math.max(BASE_PIPE_GAP - lvl * GAP_PER_LEVEL, MIN_GAP);
}

function pipeIntervalAtLevel(lvl) {
  return Math.max(PIPE_INTERVAL_BASE - lvl * PIPE_INTERVAL_PER_LEVEL,
    lvl >= S5_INTERVAL_FLOOR_LEVEL ? 60 : 65);
}

module.exports = { levelForScore, speedAtLevel, gapAtLevel, pipeIntervalAtLevel };
