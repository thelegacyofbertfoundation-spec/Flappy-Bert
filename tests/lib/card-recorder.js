// card-recorder.js — Loads a leaderboard-card.js with the `canvas` package replaced by a recording
// stub and returns every drawing call (method + arguments, property writes) the renderers make for a
// fixed set of inputs. The log depends only on our renderer code, not on fonts, cairo or the
// machine, so it can be compared exactly across machines (a PNG hash cannot: text rasterisation
// differs with installed fonts). Used by tests/card-draw-calls.test.js; the fixture
// tests/fixtures/card-draw-calls.json was recorded from bd6ef9c's leaderboard-card.js (main).

const Module = require('module');
const path = require('path');

function recordingCanvas(log) {
  const round = (v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v);
  const ctx = new Proxy({}, {
    get(_, prop) {
      if (prop === 'measureText') return (t) => { log.push(['measureText', String(t)]); return { width: String(t).length * 7 }; };
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return (...a) => { log.push([prop, ...a.map(round)]); return { addColorStop: (...b) => log.push(['addColorStop', ...b.map(round)]) }; };
      }
      return (...a) => { log.push([String(prop), ...a.map(round)]); };
    },
    set(_, prop, v) { log.push(['set', String(prop), typeof v === 'object' ? '[gradient]' : round(v)]); return true; },
  });
  return {
    createCanvas: (w, h) => { log.push(['createCanvas', w, h]); return { getContext: () => ctx, toBuffer: () => Buffer.from('stub') }; },
    registerFont: () => {},
  };
}

/** Fixed inputs covering every branch the old (mode-OFF) callers use. */
const ENTRIES = [
  { telegram_id: 1, first_name: 'Alice', best_score: 120, max_level: 12, games_played: 9, skin: 'neon', badges: '["legend"]' },
  { telegram_id: 2, first_name: 'Ёжик 🐕 with a very long name here', best_score: 99, max_level: 10, games_played: 3 },
  { telegram_id: 3, username: 'carl', best_score: 7 },
  { telegram_id: 4, first_name: '*Bold* _x_', best_score: 5, max_level: 2, games_played: 1, skin: 'fire', badges: ['rookie'] },
];
const SCENARIOS = [
  ['leaderboard', 'renderLeaderboardCard', [ENTRIES, { highlightId: null, resetIn: '1d 2h 3m', weekLabel: 'Nov 30 – Dec 6, 2026' }]],
  ['leaderboard-highlight', 'renderLeaderboardCard', [ENTRIES, { highlightId: 2, resetIn: '1d 2h 3m', weekLabel: 'Nov 30 – Dec 6, 2026' }]],
  ['leaderboard-empty', 'renderLeaderboardCard', [[], {}]],
  ['tournament', 'renderTournamentCard', [ENTRIES, { name: 'The Autumn Arc', sponsor: 'X', status: '🏁 Tournament ended', highlightId: 3, prizes: null }]],
  ['tournament-prizes', 'renderTournamentCard', [ENTRIES.slice(0, 2), { name: 'The Autumn Arc', sponsor: 'X', status: '🔴 LIVE — Ends in 1h 2m', highlightId: 1, prizes: [100, 60, 40, 30, 20] }]],
  ['player', 'renderPlayerCard', [{ first_name: 'Alice', coins: 5, skin: 'golden', badges: '["rookie","legend"]' }, { best_score: 5, games_played: 2, max_level: 1, all_time_best: 9 }, 3]],
  ['player-unranked', 'renderPlayerCard', [{ username: 'u', coins: 0 }, {}, null]],
];

/** { scenarioName: [calls…] } for the card module at `cardPath`. */
function recordCards(cardPath) {
  const abs = path.resolve(cardPath);
  const log = [];
  const stub = recordingCanvas(log);
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'canvas') return stub;
    return origLoad.apply(this, arguments);
  };
  let cards;
  try {
    delete require.cache[abs];
    cards = require(abs);
  } finally {
    Module._load = origLoad;
    delete require.cache[abs];
  }
  const out = {};
  for (const [name, fn, args] of SCENARIOS) {
    log.length = 0;
    cards[fn](...JSON.parse(JSON.stringify(args)));
    out[name] = log.slice();
  }
  return out;
}

module.exports = { recordCards, SCENARIOS };
