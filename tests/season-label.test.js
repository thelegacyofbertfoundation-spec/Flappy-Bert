const test = require('node:test');
const assert = require('node:assert/strict');
const { seasonLabel, SEASON_BOUNDARIES } = require('./lib/season-label');

const ms = (iso) => Date.parse(iso);
const TOURNAMENTS = [
  { id: 'summer-session-2026', startTime: '2026-06-01T00:00:00Z', endTime: '2026-09-01T00:00:00Z' },
  { id: 'autumn-arc-2026', startTime: '2026-09-01T00:00:00Z', endTime: '2026-12-01T00:00:00Z' },
];

test('SEASON 3 one second before the Summer Session starts', () => {
  assert.equal(seasonLabel(ms('2026-05-31T23:59:59Z'), TOURNAMENTS), 'SEASON 3');
});

test('SEASON 4 exactly at the Summer Session start (Jun 1 00:00 UTC)', () => {
  assert.equal(seasonLabel(ms('2026-06-01T00:00:00Z'), TOURNAMENTS), 'SEASON 4');
});

test('SEASON 4 one second before the Autumn Arc starts', () => {
  assert.equal(seasonLabel(ms('2026-08-31T23:59:59Z'), TOURNAMENTS), 'SEASON 4');
});

test('SEASON 5 exactly at the Autumn Arc start (Sep 1 00:00 UTC)', () => {
  assert.equal(seasonLabel(ms('2026-09-01T00:00:00Z'), TOURNAMENTS), 'SEASON 5');
});

test('still SEASON 5 after the Autumn Arc ends (counter does not revert)', () => {
  assert.equal(seasonLabel(ms('2026-12-15T00:00:00Z'), TOURNAMENTS), 'SEASON 5');
});

test('derives each boundary from the tournament start time when it differs from the fallback', () => {
  const shifted = [
    { id: 'summer-session-2026', startTime: '2026-06-01T00:00:00Z' },
    { id: 'autumn-arc-2026', startTime: '2026-09-15T00:00:00Z' },
  ];
  // Config moved the Autumn start later: label must follow the config, not the constant.
  assert.equal(seasonLabel(ms('2026-09-10T00:00:00Z'), shifted), 'SEASON 4');
  assert.equal(seasonLabel(ms('2026-09-15T00:00:00Z'), shifted), 'SEASON 5');
});

test('falls back to the constants when tournament data is unavailable', () => {
  const s4 = SEASON_BOUNDARIES.find(b => b.n === 4);
  const s5 = SEASON_BOUNDARIES.find(b => b.n === 5);
  assert.equal(seasonLabel(s4.fallbackMs - 1, undefined), 'SEASON 3');
  assert.equal(seasonLabel(s4.fallbackMs, []), 'SEASON 4');
  assert.equal(seasonLabel(s5.fallbackMs - 1, []), 'SEASON 4');
  assert.equal(seasonLabel(s5.fallbackMs, undefined), 'SEASON 5');
});

test('a malformed tournament startTime falls back to that boundary constant', () => {
  const bad = [
    { id: 'summer-session-2026', startTime: 'not-a-date' },
    { id: 'autumn-arc-2026', startTime: 'also-bad' },
  ];
  const s5 = SEASON_BOUNDARIES.find(b => b.n === 5);
  assert.equal(seasonLabel(s5.fallbackMs, bad), 'SEASON 5');
  assert.equal(seasonLabel(s5.fallbackMs - 1, bad), 'SEASON 4');
});
