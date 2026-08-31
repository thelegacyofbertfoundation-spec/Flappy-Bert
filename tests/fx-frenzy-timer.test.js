const test = require('node:test');
const assert = require('node:assert/strict');
const { createFrenzyState, frenzyActivate, frenzyTick, FRENZY_DURATION_FRAMES, VALID_MULTS } = require('./lib/frenzy-timer');

// Season 5 (2026-08-31): shop multipliers moved to COINS, so scoreMultiplier
// is 1 outside a frenzy window and 2 inside — VALID_MULTS is {1, 2}. The
// save/restore machinery is kept (prev is defensively clamped on restore).

test('VALID_MULTS is the Season 5 set {1, 2} (shop 1.5x no longer touches score)', () => {
  assert.deepEqual(VALID_MULTS, [1, 2]);
});

test('frenzyActivate sets mult=2, active, expiresAt, saves prev', () => {
  const G = createFrenzyState();
  frenzyActivate(G, 100);
  assert.equal(G.scoreMultiplier, 2);
  assert.equal(G.powerups.frenzy.active, true);
  assert.equal(G.powerups.frenzy.expiresAt, 100 + FRENZY_DURATION_FRAMES);
  assert.equal(G._frenzyPrevMult, 1);
});

test('frenzyTick before expiry keeps mult=2', () => {
  const G = createFrenzyState(); frenzyActivate(G, 0);
  assert.equal(frenzyTick(G, FRENZY_DURATION_FRAMES - 1), false);
  assert.equal(G.scoreMultiplier, 2);
});

test('frenzyTick at expiry restores mult=1 and clears active', () => {
  const G = createFrenzyState(); frenzyActivate(G, 0);
  assert.equal(frenzyTick(G, FRENZY_DURATION_FRAMES), true);
  assert.equal(G.powerups.frenzy.active, false);
  assert.equal(G.scoreMultiplier, 1);
});

test('re-activate while active keeps original prev (no stacking the prev)', () => {
  const G = createFrenzyState(); frenzyActivate(G, 0);
  frenzyActivate(G, 60); // refresh; prev must stay 1, not become 2
  assert.equal(G._frenzyPrevMult, 1);
  assert.equal(G.powerups.frenzy.expiresAt, 60 + FRENZY_DURATION_FRAMES);
});

test('legacy/tampered prev mult (e.g. 1.5 from an old save, or 99) restores to 1', () => {
  for (const bad of [1.5, 99]) {
    const G = createFrenzyState(); frenzyActivate(G, 0);
    G._frenzyPrevMult = bad;
    frenzyTick(G, FRENZY_DURATION_FRAMES);
    assert.equal(G.scoreMultiplier, 1, `prev=${bad} must restore to 1`);
  }
});
