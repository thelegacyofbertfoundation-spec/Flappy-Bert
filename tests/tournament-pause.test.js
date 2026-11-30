const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../lib/tournament-pause');
const { loadTournamentsFromFile } = require('../tournaments-config');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'flappy_bert.html'), 'utf8');
const ms = (iso) => Date.parse(iso);

// Pull the SHIPPING client copy out of the game HTML and evaluate it, so the
// cases below run against the code players actually load (not a mirror).
function clientTournamentsPaused() {
  const m = HTML.match(/\/\/ tournament-pause:start[\s\S]*?(function tournamentsPaused\([\s\S]*?\n\})\n\/\/ tournament-pause:end/);
  assert.ok(m, 'tournament-pause markers + function present in flappy_bert.html');
  return { fn: new Function('return ' + m[1])(), src: m[1] };
}

const IMPLS = [
  ['lib', lib.tournamentsPaused],
  ['client HTML', clientTournamentsPaused().fn],
];

const API_ROWS = [
  { id: 'summer-session-2026', start_time: '2026-06-01T00:00:00Z', end_time: '2026-09-01T00:00:00Z', status: 'ended' },
  { id: 'autumn-arc-2026', start_time: '2026-09-01T00:00:00Z', end_time: '2026-12-01T00:00:00Z', status: 'live' },
];

for (const [label, paused] of IMPLS) {
  test(`[${label}] not paused while the Autumn Arc is still running`, () => {
    assert.equal(paused(API_ROWS, ms('2026-11-30T23:59:59.999Z')), false);
  });

  test(`[${label}] paused from the Autumn Arc end instant, even with a stale 'live' status`, () => {
    assert.equal(paused(API_ROWS, ms('2026-12-01T00:00:00Z')), true);
    assert.equal(paused(API_ROWS, ms('2027-03-01T00:00:00Z')), true);
  });

  test(`[${label}] a scheduled or live future tournament switches the pause off`, () => {
    const withNext = API_ROWS.concat([{ id: 'next', start_time: '2027-01-01T00:00:00Z', end_time: '2027-02-01T00:00:00Z' }]);
    assert.equal(paused(withNext, ms('2026-12-10T00:00:00Z')), false); // scheduled
    assert.equal(paused(withNext, ms('2027-01-15T00:00:00Z')), false); // live
    assert.equal(paused(withNext, ms('2027-02-01T00:00:00Z')), true);  // ended again
  });

  test(`[${label}] a device clock that is behind still pauses once the server says every tournament ended`, () => {
    const ended = API_ROWS.map((t) => ({ ...t, status: 'ended' }));
    assert.equal(paused(ended, ms('2026-11-30T20:00:00Z')), true);
    // ...but one row the server still calls live keeps it off on that slow clock.
    assert.equal(paused(API_ROWS, ms('2026-11-30T20:00:00Z')), false);
  });

  test(`[${label}] accepts the config row shape (endTime)`, () => {
    const cfg = [{ id: 'a', startTime: '2026-09-01T00:00:00Z', endTime: '2026-12-01T00:00:00Z' }];
    assert.equal(paused(cfg, ms('2026-11-30T00:00:00Z')), false);
    assert.equal(paused(cfg, ms('2026-12-01T00:00:00Z')), true);
  });

  test(`[${label}] unknown data is never "paused" (no notice rather than a wrong one)`, () => {
    const now = ms('2026-12-10T00:00:00Z');
    assert.equal(paused([], now), false);
    assert.equal(paused(undefined, now), false);
    assert.equal(paused(null, now), false);
    assert.equal(paused([{ id: 'x', end_time: 'not-a-date' }], now), false);
    assert.equal(paused([null], now), false);
    assert.equal(paused(API_ROWS.concat([{ id: 'x' }]), now), false);
  });
}

test('client copy is byte-identical to the lib function source', () => {
  assert.equal(clientTournamentsPaused().src, lib.tournamentsPaused.toString());
});

test('the game HTML carries both notice elements and toggles each off tournamentsPaused', () => {
  assert.match(HTML, /id="appSoonNote"[^>]*display:none/);
  assert.match(HTML, /id="tournamentSectionPaused"[^>]*display:none/);
  assert.equal((HTML.match(/FLAPPY BERT APP COMING SOON/g) || []).length, 2);
  assert.match(HTML, /appSoonEl\.style\.display = tournamentsPaused\(ALL_TOURNAMENTS, Date\.now\(\)\) \? '' : 'none'/);
  assert.match(HTML, /pausedEl\.style\.display = tournamentsPaused\(ALL_TOURNAMENTS, Date\.now\(\)\) \? '' : 'none'/);
});

// Owner decision 2026-11-30: no Telegram tournament follows The Autumn Arc —
// the next season is the Flappy Bert app. This pins the real config so a new
// entry cannot slip in unnoticed; starting one again is a deliberate edit here.
test('tournaments.json: nothing is live or scheduled after the Autumn Arc ends', () => {
  const all = loadTournamentsFromFile(path.join(ROOT, 'tournaments.json'));
  assert.ok(all.length >= 5, 'config loaded');
  const boundary = ms('2026-12-01T00:00:00Z');
  for (const t of all) {
    assert.ok(Date.parse(t.endTime) <= boundary, `${t.id} ends after the Autumn Arc boundary`);
  }
  assert.equal(lib.tournamentsPaused(all, boundary), true);
  assert.equal(lib.tournamentsPaused(all, boundary - 1), false);
});

test('bot copy: /tournament caption tail', () => {
  assert.equal(lib.tournamentCaptionTail(false), 'Use /play to compete!');
  const tail = lib.tournamentCaptionTail(true);
  assert.match(tail, /No tournament running right now\./);
  assert.match(tail, /Flappy Bert app coming soon/);
  assert.match(tail, /\/play to keep flapping for fun/);
  assert.doesNotMatch(tail, /compete/);
  assert.doesNotMatch(tail, /[_*`\[]/, 'no Markdown control characters (caption is parse_mode Markdown)');
});

test('bot copy: /start competitions line', () => {
  assert.equal(lib.welcomeCompetitionLine(false), '🎁 Regular Flap to Earn competitions');
  assert.match(lib.welcomeCompetitionLine(true), /Flappy Bert app coming soon/);
  assert.doesNotMatch(lib.welcomeCompetitionLine(true), /[_*`\[]/);
});

test('bot.js uses the shared helpers at both sites (no stale hard-coded copy)', () => {
  const bot = fs.readFileSync(path.join(ROOT, 'bot.js'), 'utf8');
  assert.match(bot, /welcomeCompetitionLine\(tournamentsPaused\(db\.getAllTournaments\(\), Date\.now\(\)\)\)/);
  assert.match(bot, /tournamentCaptionTail\(tournamentsPaused\(tournaments, Date\.now\(\)\)\)/);
  assert.doesNotMatch(bot, /Regular Flap to Earn competitions/);
});
