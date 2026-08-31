const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createRun, pipePass, nearMiss, coinPickup, shieldSurvival, bankAtGameOver,
  COMBO_BONUS,
} = require('./lib/coin-economy');

test('base accrual: 1 coin per pipe at coinMultiplier 1', () => {
  const run = createRun(1);
  for (let i = 0; i < 4; i++) pipePass(run);
  assert.equal(run.coinsEarned, 4);
});

test('base accrual: fractional 1.5x multiplier accrues via the accumulator (no rounding loss)', () => {
  const run = createRun(1.5);
  let total = 0;
  for (let i = 0; i < 4; i++) total += pipePass(run);
  assert.equal(total, 6); // 1.5 * 4 = 6, delivered as 1,2,1,2
  assert.equal(run._coinAccum, 0);
});

test('combo bonus is a FLAT +5 every 5 combo (no quadratic growth)', () => {
  const run = createRun(1);
  for (let i = 0; i < 20; i++) pipePass(run);
  // 20 base + 4 combo bonuses (at 5,10,15,20) * flat 5 = 40
  assert.equal(run.coinsEarned, 20 + 4 * COMBO_BONUS);
});

test('pickup coins scale with coinMultiplier: ceil(2 × mult)', () => {
  assert.equal(coinPickup(createRun(1)), 2);
  assert.equal(coinPickup(createRun(1.5)), 3);
  assert.equal(coinPickup(createRun(2)), 4);
});

test('game-over banks the run ONCE: wallet = old + coinsEarned (incl. end bonuses)', () => {
  const run = createRun(1);
  for (let i = 0; i < 10; i++) pipePass(run); // 10 base + 2×5 combo = 20
  nearMiss(run);                              // +3
  shieldSurvival(run);                        // +5
  // level 2 → +5 level bonus; bestCombo 10 ≥ 5 → +10
  const wallet = bankAtGameOver(run, 100, 2);
  assert.equal(run.coinsEarned, 20 + 3 + 5 + 5 + 10);
  assert.equal(wallet, 100 + run.coinsEarned);
});

test('a score-100-equivalent run earns linear coins (economy sanity)', () => {
  // 100 pipes, no pickups/near-misses: 100 base + 20 flat combo bonuses
  // (at 5,10,…,100) × 5 = 100 + 50 level bonus (lvl 11) + 100 bestCombo
  // = 350. The OLD quadratic faucet paid ~1,400 for the same run.
  const run = createRun(1);
  for (let i = 0; i < 100; i++) pipePass(run);
  const wallet = bankAtGameOver(run, 0, 11);
  assert.equal(wallet, 350);
});

// --- Source-sync: the shipped HTML must carry the Season 5 economy laws.
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'flappy_bert.html'), 'utf8');

test('flappy_bert.html: combo bonus is flat 5', () => {
  assert.ok(/const comboBonus = 5;/.test(html), 'flat comboBonus literal missing');
  assert.ok(!/const comboBonus = G\.combo;/.test(html), 'quadratic comboBonus survives');
});

test('flappy_bert.html: both pickup sites scale with coinMultiplier', () => {
  const hits = html.match(/Math\.ceil\(2 \* G\.coinMultiplier\)/g) || [];
  assert.equal(hits.length, 2, `expected 2 pickup sites, found ${hits.length}`);
  assert.ok(!/Math\.ceil\(2 \* G\.scoreMultiplier\)/.test(html), 'scoreMultiplier pickup site survives');
});

test('flappy_bert.html: no live wallet credits during a run (single-count law)', () => {
  for (const stale of ['G.coins += nearBonus', 'G.coins += comboBonus', 'G.coins += bonus', 'G.coins += 5']) {
    assert.ok(!html.includes(stale), `live wallet credit survives: "${stale}"`);
  }
  // the ONE legitimate wallet credit: banking at game over
  const bank = html.match(/G\.coins \+= G\.coinsEarned;/g) || [];
  assert.equal(bank.length, 1, 'exactly one game-over banking site');
});

test('flappy_bert.html: mid-run shield badge reward accrues to coinsEarned, not the wallet', () => {
  // checkShieldBadge() fires DURING play (shield-hit paths) — a direct
  // G.coins write there is silently swallowed by the Season 5 setter while
  // the badge is still saved as earned = permanently lost reward.
  // (checkBadges() runs at game over, where its wallet write is legitimate.)
  const start = html.indexOf('function checkShieldBadge');
  assert.ok(start > 0, 'checkShieldBadge not found');
  const body = html.slice(start, html.indexOf('function', start + 10));
  assert.ok(!/G\.coins \+= badge\.reward/.test(body), 'in-run wallet write survives in checkShieldBadge');
  assert.ok(/G\.coinsEarned \+= badge\.reward/.test(body), 'badge reward must accrue to coinsEarned');
});

test('flappy_bert.html: base accrual uses the coin accumulator with coinMultiplier', () => {
  assert.ok(/G\._coinAccum = \(G\._coinAccum \|\| 0\) \+ G\.coinMultiplier;/.test(html));
});
