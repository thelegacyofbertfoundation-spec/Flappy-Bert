// Season label logic — mirror of updateSeasonLabel() in flappy_bert.html.
// The menu label is SEASON <n> for the highest boundary whose start has
// passed (SEASON 3 before any boundary). Each boundary derives its start
// from the matching tournament's own startTime when available and falls
// back to the constant otherwise. The season counter only goes up — it
// does NOT revert after a tournament ends.
const SEASON_BOUNDARIES = [
  { n: 4, id: 'summer-session-2026', fallbackMs: Date.parse('2026-06-01T00:00:00Z') },
  { n: 5, id: 'autumn-arc-2026', fallbackMs: Date.parse('2026-09-01T00:00:00Z') },
];

function seasonLabel(nowMs, tournaments) {
  let season = 3;
  for (const b of SEASON_BOUNDARIES) {
    let startMs = b.fallbackMs;
    if (Array.isArray(tournaments)) {
      const t = tournaments.find(t => t && t.id === b.id);
      if (t && !Number.isNaN(Date.parse(t.startTime))) startMs = Date.parse(t.startTime);
    }
    if (nowMs >= startMs) season = b.n;
  }
  return 'SEASON ' + season;
}

module.exports = { seasonLabel, SEASON_BOUNDARIES };
