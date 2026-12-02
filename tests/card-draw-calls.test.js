// Mode-OFF cards are pinned to main (bd6ef9c): every drawing call the three renderers make for fixed
// inputs, WITHOUT the new options (scoreOnly, cells), must equal the log recorded from main's
// leaderboard-card.js (tests/fixtures/card-draw-calls.json). The renderer runs against a recording
// `canvas` stub (tests/lib/card-recorder.js), so this is exact on any machine: no fonts or cairo
// involved. A changed label, column, colour, coordinate or text cut in the old path fails here.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { recordCards } = require('./lib/card-recorder');
const FIXTURE = require('./fixtures/card-draw-calls.json');

const CARD = path.join(__dirname, '..', 'leaderboard-card.js');

test('mode-OFF cards: every draw call equals main\'s renderer on the same inputs', () => {
  const now = recordCards(CARD);
  assert.deepEqual(Object.keys(now), Object.keys(FIXTURE.scenarios));
  for (const name of Object.keys(FIXTURE.scenarios)) {
    assert.deepEqual(now[name], FIXTURE.scenarios[name], `scenario ${name}`);
  }
});

test('the recorder sees what matters (the LEVEL/GAMES columns and the player-card labels are in the log)', () => {
  const texts = (calls) => calls.filter(c => c[0] === 'fillText').map(c => c[1]);
  const lb = texts(FIXTURE.scenarios.leaderboard);
  assert.ok(lb.includes('LEVEL') && lb.includes('GAMES') && lb.includes('12') && lb.includes('9'));
  const pl = texts(FIXTURE.scenarios.player);
  for (const label of ['WEEKLY BEST', 'WEEKLY RANK', 'GAMES PLAYED', 'MAX LEVEL', 'ALL-TIME BEST', 'TOTAL COINS']) assert.ok(pl.includes(label), label);
});
