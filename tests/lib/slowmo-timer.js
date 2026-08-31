// SLOW-MO powerup (Season 5, 2026-08-31) — mirror of the in-HTML logic.
// While active, the WORLD runs at 0.6x: gameLoop scales the elapsed wall time
// fed to the fixed-timestep accumulator (see tests/lib/fixed-timestep.js
// timeScale option) — G.gameSpeed and the anti-tamper expectedSpeed() gate are
// NEVER touched, and score cadence slows, so server validation is unaffected.
// Expiry runs on update()-frames (world frames), which are dilated: 216 world
// frames at 0.6x ≈ 6 wall seconds. Refresh-on-pickup, no stacking.
const SLOWMO_TIME_SCALE = 0.6;
const SLOWMO_DURATION_FRAMES = 216; // world frames ≈ 6s of wall time at 0.6x

function createSlowmoState() {
  return { powerups: { slowmo: { active: false, expiresAt: 0 } }, state: 'playing' };
}

function slowmoActivate(G, frameCount) {
  G.powerups.slowmo.active = true;
  G.powerups.slowmo.expiresAt = frameCount + SLOWMO_DURATION_FRAMES;
}

// Returns true if slow-mo just expired this tick.
function slowmoTick(G, frameCount) {
  if (G.powerups.slowmo.active && frameCount >= G.powerups.slowmo.expiresAt) {
    G.powerups.slowmo.active = false;
    return true;
  }
  return false;
}

// The wall-time scale factor gameLoop applies this frame. Only playing state
// dilates — pause/menu/game-over run the loop clock at 1x.
function slowmoTimeScale(G) {
  return (G.powerups.slowmo.active && G.state === 'playing') ? SLOWMO_TIME_SCALE : 1;
}

module.exports = {
  createSlowmoState, slowmoActivate, slowmoTick, slowmoTimeScale,
  SLOWMO_TIME_SCALE, SLOWMO_DURATION_FRAMES,
};
