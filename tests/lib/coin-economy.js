// Season 5 coin economy — pure mirror of the in-run coin accrual and
// game-over banking in flappy_bert.html (keep in sync). The Season 5 laws:
//   1. In-run earnings accrue to coinsEarned ONLY — the wallet (coins) is
//      written ONCE, at game over (the old live-credit + re-bank
//      double-count is fixed).
//   2. Base accrual is 1 × coinMultiplier per pipe via a fractional
//      accumulator (frenzy is score-only and never touches coins).
//   3. The combo bonus is a flat +5 every 5 combo (was +combo — quadratic).
//   4. Pickup coins scale with coinMultiplier: ceil(2 × coinMultiplier).

const COMBO_BONUS = 5;
const NEAR_MISS_BONUS = 3;
const SHIELD_SURVIVAL_BONUS = 5;

function createRun(coinMultiplier = 1) {
  return { coinMultiplier, coinsEarned: 0, _coinAccum: 0, combo: 0, bestCombo: 0 };
}

// One pipe passed: base accrual + combo advance. Returns coins gained.
function pipePass(run) {
  run._coinAccum += run.coinMultiplier;
  const gain = Math.floor(run._coinAccum);
  run._coinAccum -= gain;
  run.coinsEarned += gain;
  run.combo++;
  if (run.combo > run.bestCombo) run.bestCombo = run.combo;
  if (run.combo >= 3 && run.combo % 5 === 0) run.coinsEarned += COMBO_BONUS;
  return gain;
}

function nearMiss(run) { run.coinsEarned += NEAR_MISS_BONUS; }

function coinPickup(run) {
  const bonus = Math.ceil(2 * run.coinMultiplier);
  run.coinsEarned += bonus;
  return bonus;
}

function shieldSurvival(run) { run.coinsEarned += SHIELD_SURVIVAL_BONUS; }

// Game over: end-of-run bonuses then a SINGLE bank into the wallet.
// Returns the new wallet balance.
function bankAtGameOver(run, wallet, level) {
  run.coinsEarned += (level - 1) * 5;
  if (run.bestCombo >= 5) run.coinsEarned += run.bestCombo;
  return wallet + run.coinsEarned;
}

module.exports = {
  createRun, pipePass, nearMiss, coinPickup, shieldSurvival, bankAtGameOver,
  COMBO_BONUS, NEAR_MISS_BONUS, SHIELD_SURVIVAL_BONUS,
};
