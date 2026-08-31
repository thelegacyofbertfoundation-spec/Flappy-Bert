// LASER JEET (Season 5, 2026-08-31) — mirror of the in-HTML state machine.
// From level 25, a JEET spawn roll can become a laser variant: it locks to a
// row (its y never changes), drifts left slowly, telegraphs a charge for
// LASER_CHARGE_FRAMES (warning line + rising SFX), then fires a horizontal
// beam spanning from its muzzle to the left screen edge for LASER_FIRE_FRAMES.
// One shot per enemy; after firing it drifts off harmlessly. Dodged by
// changing altitude out of the row during the charge — the telegraph is the
// fairness contract (no wave/random motion on this type).
const LASER_CHARGE_FRAMES = 75; // 1.25s telegraph at 60fps
const LASER_FIRE_FRAMES = 30;   // 0.5s active beam
const LASER_BEAM_HALF = 7;      // beam half-height in px

// A laser enemy is created in 'charge' phase with its row locked.
function createLaser(y, spawnAge = 0) {
  return { type: 'laser', phase: 'charge', y, age: spawnAge, phaseAge: 0 };
}

// Advance one frame. Returns the (possibly new) phase.
function laserTick(l) {
  l.age++;
  l.phaseAge++;
  if (l.phase === 'charge' && l.phaseAge >= LASER_CHARGE_FRAMES) {
    l.phase = 'fire';
    l.phaseAge = 0;
  } else if (l.phase === 'fire' && l.phaseAge >= LASER_FIRE_FRAMES) {
    l.phase = 'done';
    l.phaseAge = 0;
  }
  return l.phase;
}

function beamActive(l) {
  return l.phase === 'fire';
}

// A spent laser is fully harmless: after 'done' neither the beam nor the
// emitter body can hit (it drifts off as scenery). On narrow viewports the
// slow drift can reach Bert's x within the lifecycle, so this matters.
function bodyLethal(l) {
  return l.phase !== 'done';
}

// Beam hit test: only while firing, only in the locked row, only left of the
// muzzle (beam spans [0, muzzleX]).
function beamHits(l, muzzleX, bertX, bertY, hitR) {
  if (!beamActive(l)) return false;
  if (bertX > muzzleX) return false;
  return Math.abs(bertY - l.y) < LASER_BEAM_HALF + hitR;
}

module.exports = {
  createLaser, laserTick, beamActive, beamHits, bodyLethal,
  LASER_CHARGE_FRAMES, LASER_FIRE_FRAMES, LASER_BEAM_HALF,
};
