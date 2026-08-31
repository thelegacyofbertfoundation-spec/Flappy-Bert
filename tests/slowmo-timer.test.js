const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createSlowmoState, slowmoActivate, slowmoTick, slowmoTimeScale,
  SLOWMO_TIME_SCALE, SLOWMO_DURATION_FRAMES,
} = require('./lib/slowmo-timer');
const { stepAccumulator } = require('./lib/fixed-timestep');

test('activate sets active + expiresAt; refresh-on-pickup extends (no stacking)', () => {
  const G = createSlowmoState();
  slowmoActivate(G, 100);
  assert.equal(G.powerups.slowmo.active, true);
  assert.equal(G.powerups.slowmo.expiresAt, 100 + SLOWMO_DURATION_FRAMES);
  slowmoActivate(G, 150); // refresh
  assert.equal(G.powerups.slowmo.expiresAt, 150 + SLOWMO_DURATION_FRAMES);
});

test('tick before expiry stays active; at expiry clears and reports once', () => {
  const G = createSlowmoState();
  slowmoActivate(G, 0);
  assert.equal(slowmoTick(G, SLOWMO_DURATION_FRAMES - 1), false);
  assert.equal(G.powerups.slowmo.active, true);
  assert.equal(slowmoTick(G, SLOWMO_DURATION_FRAMES), true);
  assert.equal(G.powerups.slowmo.active, false);
  assert.equal(slowmoTick(G, SLOWMO_DURATION_FRAMES + 1), false);
});

test('timeScale is 0.6 only while active AND playing (pause/menu run at 1x)', () => {
  const G = createSlowmoState();
  assert.equal(slowmoTimeScale(G), 1);
  slowmoActivate(G, 0);
  assert.equal(slowmoTimeScale(G), SLOWMO_TIME_SCALE);
  G.state = 'paused';
  assert.equal(slowmoTimeScale(G), 1);
  G.state = 'playing';
  G.powerups.slowmo.active = false;
  assert.equal(slowmoTimeScale(G), 1);
});

test('under the fixed timestep, 0.6x wall-time scaling yields ~0.6 steps/frame at 60Hz', () => {
  // Feed 100 frames of perfect 60Hz timestamps with the slow-mo scale applied
  // to the elapsed time — the accumulator must deliver ~60 steps, never
  // bursting past 1 step/frame.
  let state = { acc: 0, lastTs: null };
  let total = 0;
  for (let f = 0; f <= 100; f++) {
    const r = stepAccumulator(state, f * (1000 / 60), { timeScale: SLOWMO_TIME_SCALE });
    if (f > 0) {
      total += r.steps;
      assert.ok(r.steps <= 1, `burst of ${r.steps} steps at frame ${f}`);
    }
    state = r;
  }
  assert.ok(total >= 58 && total <= 62, `expected ~60 steps over 100 frames, got ${total}`);
});

test('timeScale 1 (default) leaves the accumulator behavior byte-identical', () => {
  let a = { acc: 0, lastTs: null };
  let b = { acc: 0, lastTs: null };
  for (let f = 0; f <= 20; f++) {
    const ra = stepAccumulator(a, f * 16.667);
    const rb = stepAccumulator(b, f * 16.667, { timeScale: 1 });
    assert.equal(ra.steps, rb.steps);
    assert.equal(ra.acc, rb.acc);
    a = ra; b = rb;
  }
});

// --- Source-sync: the shipped HTML must scale the loop clock, never gameSpeed.
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'flappy_bert.html'), 'utf8');

test('flappy_bert.html: gameLoop scales elapsed wall time by slowmoTimeScale()', () => {
  assert.ok(/\(ts - _loopLastTs\) \* slowmoTimeScale\(\)/.test(html),
    'gameLoop must multiply the rAF delta by slowmoTimeScale()');
});

test('flappy_bert.html: slow-mo never writes gameSpeed (anti-tamper gate untouched)', () => {
  assert.ok(!/slowmo[\s\S]{0,80}G\.gameSpeed\s*=/i.test(html), 'slow-mo path writes G.gameSpeed');
});
