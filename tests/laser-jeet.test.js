const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createLaser, laserTick, beamActive, beamHits, bodyLethal,
  LASER_CHARGE_FRAMES, LASER_FIRE_FRAMES, LASER_BEAM_HALF,
} = require('./lib/laser-jeet');

test('phases run charge -> fire -> done on the pinned timings', () => {
  const l = createLaser(200);
  for (let f = 1; f < LASER_CHARGE_FRAMES; f++) assert.equal(laserTick(l), 'charge');
  assert.equal(laserTick(l), 'fire');
  for (let f = 1; f < LASER_FIRE_FRAMES; f++) assert.equal(laserTick(l), 'fire');
  assert.equal(laserTick(l), 'done');
  assert.equal(laserTick(l), 'done'); // one shot per enemy — never re-arms
});

test('the row is locked: y never changes across the whole lifecycle', () => {
  const l = createLaser(140);
  for (let f = 0; f < LASER_CHARGE_FRAMES + LASER_FIRE_FRAMES + 10; f++) laserTick(l);
  assert.equal(l.y, 140);
});

test('beam is active only during fire', () => {
  const l = createLaser(200);
  assert.equal(beamActive(l), false); // charging
  for (let f = 0; f < LASER_CHARGE_FRAMES; f++) laserTick(l);
  assert.equal(beamActive(l), true);
  for (let f = 0; f < LASER_FIRE_FRAMES; f++) laserTick(l);
  assert.equal(beamActive(l), false); // done
});

test('beamHits: row + horizontal-span geometry', () => {
  const l = createLaser(200);
  for (let f = 0; f < LASER_CHARGE_FRAMES; f++) laserTick(l); // now firing
  const hitR = 12;
  // in the row, left of the muzzle -> hit
  assert.equal(beamHits(l, 300, 100, 200, hitR), true);
  // just outside the beam band -> miss
  assert.equal(beamHits(l, 300, 100, 200 + LASER_BEAM_HALF + hitR + 1, hitR), false);
  assert.equal(beamHits(l, 300, 100, 200 - LASER_BEAM_HALF - hitR - 1, hitR), false);
  // behind the muzzle (right of the enemy) -> miss
  assert.equal(beamHits(l, 300, 320, 200, hitR), false);
  // while charging: never hits
  const c = createLaser(200);
  assert.equal(beamHits(c, 300, 100, 200, hitR), false);
});

test('a full altitude change during the charge telegraph always dodges', () => {
  // Fairness contract: charge lasts 75 frames; escaping the beam band needs
  // |dy| > LASER_BEAM_HALF + hitR ≈ 19px — trivially reachable in 75 frames
  // (Bert's flap moves multiple px/frame). Pin the telegraph length so a
  // future tuning change can't silently make the laser unfair.
  assert.ok(LASER_CHARGE_FRAMES >= 60, 'telegraph shorter than 1s is unfair');
  assert.ok(LASER_BEAM_HALF <= 10, 'beam too tall to dodge reliably');
});

test('a spent laser is fully harmless — body included (narrow-viewport drift case)', () => {
  const l = createLaser(200);
  assert.equal(bodyLethal(l), true); // charging emitter is a physical hazard
  for (let f = 0; f < LASER_CHARGE_FRAMES; f++) laserTick(l);
  assert.equal(bodyLethal(l), true); // firing emitter too
  for (let f = 0; f < LASER_FIRE_FRAMES; f++) laserTick(l);
  assert.equal(l.phase, 'done');
  assert.equal(bodyLethal(l), false); // spent = scenery
  assert.equal(beamHits(l, 300, 100, 200, 12), false);
});

// --- Source-sync: the shipped HTML must carry the laser at the pinned timings.
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'flappy_bert.html'), 'utf8');

test('flappy_bert.html: laser constants + spawn gate present', () => {
  assert.ok(html.includes('LASER_CHARGE_FRAMES = 75'), 'charge frames literal');
  assert.ok(html.includes('LASER_FIRE_FRAMES = 30'), 'fire frames literal');
  assert.ok(/G\.level >= 25 && Math\.random\(\) < 0\.25/.test(html), 'lvl-25+ 25% spawn gate');
  assert.ok(/e\.type === 'laser' && e\.phase === 'done'/.test(html),
    'body-collision gate for a spent laser (bodyLethal mirror) missing');
});
