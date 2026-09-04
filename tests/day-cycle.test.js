const test = require('node:test');
const assert = require('node:assert/strict');
const { computeTimeOfDay, bandWeights } = require('./lib/day-cycle');

test('pre-Season-5 arc preserved: 0->1 over scores 0..40, day held to 110', () => {
  assert.equal(computeTimeOfDay(0), 0);
  assert.equal(computeTimeOfDay(20), 0.5);
  assert.equal(computeTimeOfDay(40), 1);
  assert.equal(computeTimeOfDay(75), 1);
  assert.equal(computeTimeOfDay(110), 1);
});

test('deep runs cycle: day->night over 110..270, night->day over 270..430, period 320', () => {
  assert.equal(computeTimeOfDay(190), 0.5); // dusk on the way down
  assert.equal(computeTimeOfDay(270), 0);   // night again
  assert.equal(computeTimeOfDay(350), 0.5); // dawn on the way up
  assert.equal(computeTimeOfDay(430), 1);   // full day
  assert.equal(computeTimeOfDay(430 + 320), 1); // periodic
});

test('t stays in [0,1] across the whole score range', () => {
  for (let s = 0; s <= 500; s++) {
    const t = computeTimeOfDay(s);
    assert.ok(t >= 0 && t <= 1, `t=${t} at score ${s}`);
  }
});

test('band weights: night at t=0, dusk at t=0.5, day at t=1, always summing to 1', () => {
  assert.deepEqual(bandWeights(0), { day: 0, dusk: 0, night: 1 });
  assert.deepEqual(bandWeights(1), { day: 1, dusk: 0, night: 0 });
  assert.equal(bandWeights(0.5).dusk, 1);
  for (let t = 0; t <= 1.001; t += 0.05) {
    const w = bandWeights(t);
    assert.ok(Math.abs(w.day + w.dusk + w.night - 1) < 1e-9, `weights at t=${t}`);
    for (const k of ['day', 'dusk', 'night']) assert.ok(w[k] >= 0 && w[k] <= 1);
  }
});

// --- Source-sync: the shipped HTML must carry the same cycle.
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'flappy_bert.html'), 'utf8');

test('flappy_bert.html: timeOfDay comes from computeTimeOfDay (old min(score/40,1) gone)', () => {
  assert.ok(html.includes('G.timeOfDay = computeTimeOfDay(G.score);'), 'computeTimeOfDay call missing');
  assert.ok(!html.includes('Math.min(G.score / 40, 1)'), 'stale linear timeOfDay survives');
});

test('flappy_bert.html: cycle + weight literals match the mirror', () => {
  assert.ok(html.includes('const p = (score - 110) % 320;'), 'cycle literal drift');
  assert.ok(html.includes('clamp((t - 0.6) / 0.25)'), 'day weight literal drift');
  assert.ok(html.includes('clamp((0.4 - t) / 0.25)'), 'night weight literal drift');
});

test('flappy_bert.html: upgraded world art owns the sun without a procedural duplicate', () => {
  assert.ok(
    html.includes("const worldArtOwnsSun = typeof s5WorldReady === 'function' && s5WorldReady();"),
    'world-art sun ownership guard missing',
  );
  assert.ok(
    html.includes('if (!worldArtOwnsSun && sunAlpha > 0.04)'),
    'legacy sun is not restricted to the world-art decode fallback',
  );
});
