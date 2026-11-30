// tournament-pause.js — "is there any tournament still to play?"
//
// Telegram tournaments stopped after The Autumn Arc (ended 2026-12-01 UTC);
// the next season lives in the Flappy Bert app. Nothing here is date-pinned:
// the pause is simply "every configured tournament has ended". Add a
// tournament to tournaments.json and the pause (and its "app coming soon"
// copy) switches itself off.
//
// tournamentsPaused() is duplicated verbatim in flappy_bert.html between the
// `tournament-pause:start/end` markers; tests/tournament-pause.test.js runs the
// SAME cases against both copies (it evaluates the function out of the HTML),
// so the two cannot drift silently.

// True only when tournament data is present AND every tournament's end time
// is at or before `nowMs`. Accepts both row shapes (API/DB `end_time`, config
// `endTime`). Unknown data (empty list, unparseable end) is never "paused" —
// we would rather show no notice than a wrong one.
function tournamentsPaused(list, nowMs) {
  if (!Array.isArray(list) || list.length === 0) return false;
  return list.every(function (t) {
    if (t && t.status === 'ended') return true;
    const endMs = Date.parse(t && (t.end_time || t.endTime));
    return !Number.isNaN(endMs) && endMs <= nowMs;
  });
}

// Player-facing copy. One place, so the bot replies stay in step.
const APP_SOON_LINE = '📱 Flappy Bert app coming soon!';

// Caption tail for the bot's /tournament card. Unchanged while any tournament
// is live or still to come.
function tournamentCaptionTail(paused) {
  if (!paused) return 'Use /play to compete!';
  return 'No tournament running right now.\n' + APP_SOON_LINE +
    '\n\nUse /play to keep flapping for fun.';
}

// The competitions bullet in the /start welcome.
function welcomeCompetitionLine(paused) {
  return paused ? APP_SOON_LINE : '🎁 Regular Flap to Earn competitions';
}

module.exports = { tournamentsPaused, tournamentCaptionTail, welcomeCompetitionLine, APP_SOON_LINE };
