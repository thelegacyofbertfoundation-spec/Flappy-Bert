// Hardened score-validation logic — shared module required by bot.js
// (validateScore) and the test suite. Single source of truth (no drift).
// Pure decision function so it can be unit-tested without Date.now()/sessions.
//
// Security model: server-trusted inputs only — body-supplied scoreMultiplier /
// shieldUsed / adContinueUsed are IGNORED (they were attacker-controlled rate
// inflators). score / level / session / time are HARD rejects. COINS are
// cosmetic (leaderboards rank by score, never coins), so coins NEVER reject a
// score — they are CLAMPED to a generous ceiling. This stops absurd self-credit
// (e.g. 1e9) WITHOUT false-rejecting the quadratic combo-bonus earnings of a
// legitimate clean run (combo bonus adds +combo every 5 pipes).
const LIMITS = {
  MAX_ABSOLUTE_SCORE: 500,    // hard cap
  MAX_SCORE_PER_SECOND: 3,    // Season 5 (2026-08-31): was 5. The fixed 60Hz timestep
                              // (2026-07-09) ended legit 2x rates on high-refresh
                              // displays; worst-case legit cadence is ~2/s (min pipe
                              // interval 60 frames × frenzy 2x). Mirror:
                              // tests/difficulty-curve.test.js cadence guard.
  MIN_GAME_DURATION_MS: 2000,
  MAX_LEVEL: 1000,            // legit max ~51 at the 500 cap; 1000 rejects garbage like 9.2e18
};

// Generous cosmetic ceiling for coins. Season 5 (2026-08-31): the client coin
// faucet is LINEAR now (flat +5 combo bonus, ~≤9n worst-case for a score-n
// run), so the quadratic term is gone — n*20+1000 keeps >2x headroom. Cached
// pre-Season-5 clients (quadratic combo faucet) may exceed this at very high
// scores and get clamped — coins are cosmetic, accepted as transitional.
function coinCeiling(n) {
  return Math.ceil(n * 20 + 1000);
}

// inputs: { score, level, coins, hasSession, sessionUsed, elapsedMs }
// elapsedMs is server-measured (Date.now() - session.startedAt); 0 if no session.
function scoreVerdict(input, L = LIMITS) {
  const n = Number(input.score);
  if (!Number.isInteger(n) || n < 0) return { valid: false, reason: 'invalid_score' };
  if (n > L.MAX_ABSOLUTE_SCORE) return { valid: false, reason: 'exceeds_cap' };

  const lvl = input.level == null ? 1 : Number(input.level);
  if (!Number.isInteger(lvl) || lvl < 1 || lvl > L.MAX_LEVEL) return { valid: false, reason: 'invalid_level' };

  // Session is mandatory and single-use; time checks use server-measured elapsed.
  if (!input.hasSession) return { valid: false, reason: 'no_session' };
  if (input.sessionUsed) return { valid: false, reason: 'session_reused' };

  const elapsedMs = Number(input.elapsedMs) || 0;
  if (elapsedMs < L.MIN_GAME_DURATION_MS && n > 5) return { valid: false, reason: 'too_fast' };

  const maxScoreForTime = Math.ceil((elapsedMs / 1000) * L.MAX_SCORE_PER_SECOND);
  if (n > maxScoreForTime) return { valid: false, reason: 'score_exceeds_time' };

  // Coins are cosmetic — CLAMP to a generous ceiling, never reject the score.
  const rawCoins = Number(input.coins);
  const coins = (Number.isInteger(rawCoins) && rawCoins > 0) ? Math.min(rawCoins, coinCeiling(n)) : 0;

  // Level is client-reported and decoupled from score; clamp it to what the
  // score could legitimately produce (~1 level per 10 pipes/score, +1 base) so a
  // fabricated level (e.g. 1000 at score 1) can't render a fake MAX LEVEL on the
  // public cards. Score grows at least as fast as pipes (combo/near-miss bonuses
  // inflate score, not level), so a legit run is never clamped.
  const cappedLevel = Math.min(lvl, Math.floor(n / 10) + 1);

  return { valid: true, level: cappedLevel, coins };
}

module.exports = { scoreVerdict, LIMITS, coinCeiling };
