// Season 5 day-cycle — mirror of computeTimeOfDay()/bandWeights() in
// flappy_bert.html (keep in sync). Purely cosmetic (sky gradient + which
// world-art band renders); never touches difficulty or anti-tamper state.
//
// t (timeOfDay): 0 = night, 1 = day. Pre-Season-5 behavior preserved for the
// first arc: rises 0→1 over scores 0..40, holds day to 110 (the speed-cap
// score). Then the sky CYCLES: down to night over 110..270, back to day over
// 270..430, period 320 — deep runs travel through dusk and night again.
function computeTimeOfDay(score) {
  if (score <= 40) return score / 40;
  if (score <= 110) return 1;
  const p = (score - 110) % 320;
  return p <= 160 ? 1 - p / 160 : (p - 160) / 160;
}

// Crossfade weights for the three world-art bands. Sums to 1.
function bandWeights(t) {
  const clamp = (v) => Math.min(Math.max(v, 0), 1);
  const day = clamp((t - 0.6) / 0.25);
  const night = clamp((0.4 - t) / 0.25);
  return { day, dusk: 1 - day - night, night };
}

module.exports = { computeTimeOfDay, bandWeights };
