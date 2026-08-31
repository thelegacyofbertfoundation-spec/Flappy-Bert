const test = require('node:test');
const assert = require('node:assert/strict');
const { levelForScore, speedAtLevel, gapAtLevel, pipeIntervalAtLevel } = require('./lib/difficulty-curve');

test('levelForScore: floor(score/10)+1', () => {
  assert.equal(levelForScore(0), 1);
  assert.equal(levelForScore(9), 1);
  assert.equal(levelForScore(10), 2);
  assert.equal(levelForScore(110), 12);
  assert.equal(levelForScore(190), 20);
  assert.equal(levelForScore(500), 51);
});

test('speed ramps +0.25/level below the first cap', () => {
  assert.equal(speedAtLevel(1), 2.75);
  assert.equal(speedAtLevel(6), 4.0);
  assert.equal(speedAtLevel(11), 5.25);
});

test('speed plateaus at 5.5 for levels 12..20 (unchanged band)', () => {
  assert.equal(speedAtLevel(12), 5.5);
  assert.equal(speedAtLevel(13), 5.5);
  assert.equal(speedAtLevel(20), 5.5);
});

test('Season 5: speed resumes +0.1/level for levels 21..30, capping at 6.5', () => {
  assert.equal(speedAtLevel(21), 5.6);
  assert.equal(speedAtLevel(25), 6.0);
  assert.equal(speedAtLevel(30), 6.5);
  assert.equal(speedAtLevel(31), 6.5);
  assert.equal(speedAtLevel(60), 6.5);
});

test('speed-at-score matches the Season 5 spec table', () => {
  const speedAtScore = (s) => speedAtLevel(levelForScore(s));
  assert.equal(speedAtScore(0), 2.75);
  assert.equal(speedAtScore(50), 4.0);
  assert.equal(speedAtScore(110), 5.5);
  assert.equal(speedAtScore(190), 5.5);
  assert.equal(speedAtScore(200), 5.6);
  assert.equal(speedAtScore(290), 6.5);
  assert.equal(speedAtScore(500), 6.5);
});

test('gap schedule is UNCHANGED: 190 - 4/level, floor 110 at level 20', () => {
  assert.equal(gapAtLevel(1), 186);
  assert.equal(gapAtLevel(19), 114);
  assert.equal(gapAtLevel(20), 110);
  assert.equal(gapAtLevel(60), 110);
});

test('pipe interval: 110 - 3/level, floor 65 through level 24, floor 60 from level 25', () => {
  assert.equal(pipeIntervalAtLevel(1), 107);
  assert.equal(pipeIntervalAtLevel(15), 65);
  assert.equal(pipeIntervalAtLevel(24), 65);
  assert.equal(pipeIntervalAtLevel(25), 60);
  assert.equal(pipeIntervalAtLevel(60), 60);
});

test('speed never decreases, gap never increases, interval never increases across levels 1..60', () => {
  for (let lvl = 2; lvl <= 60; lvl++) {
    assert.ok(speedAtLevel(lvl) >= speedAtLevel(lvl - 1), `speed dip at level ${lvl}`);
    assert.ok(gapAtLevel(lvl) <= gapAtLevel(lvl - 1), `gap rise at level ${lvl}`);
    assert.ok(pipeIntervalAtLevel(lvl) <= pipeIntervalAtLevel(lvl - 1), `interval rise at level ${lvl}`);
  }
});

test('worst-case legit score cadence stays under the 3/sec server cap', () => {
  // Fastest cadence: min pipe interval (60 frames @ 60Hz = 1 pipe/sec) with
  // FRENZY 2x score. 2/sec must clear the Season 5 server cap of 3/sec.
  const fastestPipesPerSec = 60 / pipeIntervalAtLevel(60);
  assert.ok(fastestPipesPerSec * 2 < 3, `cadence ${fastestPipesPerSec * 2}/sec too close to cap`);
});

// --- Source-sync: the two in-HTML speed-formula sites must both carry the new
// curve. updateDifficulty() writes G.gameSpeed; the anti-tamper expectedSpeed()
// gates that write (rejects values above expected+0.5). If they drift, mid-game
// speed-ups are silently discarded — so we grep the shipped HTML itself.
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'flappy_bert.html'), 'utf8');

test('flappy_bert.html carries the Season 5 formula at BOTH sites (updateDifficulty + expectedSpeed)', () => {
  const lit = /Math\.min\(lvl \* 0\.25, 3\) \+ Math\.min\(Math\.max\(lvl - 20, 0\) \* 0\.1, 1\)/g;
  const hits = html.match(lit) || [];
  assert.equal(hits.length, 2, `expected exactly 2 sites, found ${hits.length}`);
});

test('flappy_bert.html carries the Season 5 pipe-interval formula', () => {
  const hits = html.match(/Math\.max\(110 - G\.level \* 3, G\.level >= 25 \? 60 : 65\)/g) || [];
  assert.equal(hits.length, 1, `expected exactly 1 site, found ${hits.length}`);
});

test('no stale capped-at-5.5-only speed formula remains in flappy_bert.html', () => {
  const stale = html.match(/Math\.min\(lvl \* 0\.25, 3\)(?! \+ Math\.min)/g) || [];
  assert.equal(stale.length, 0, `found ${stale.length} stale speed-formula site(s)`);
});
