// Run audit (/audit) — lib/run-audit.js driven against the REAL db.js queries
// on an ISOLATED temp DB (FLAPPY_DATA_DIR). Must never touch ./flappy_bert.db.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'flappy-runaudit-'));
process.env.FLAPPY_DATA_DIR = TMP;

const db = require('../db');
const dbh = db.init();
assert.ok(fs.existsSync(path.join(TMP, 'flappy_bert.db')), 'temp DB created in isolated dir');

const ra = require('../lib/run-audit');
const curve = require('./lib/difficulty-curve');
const { LIMITS } = require('../lib/score-validation');

const ROOT = path.join(__dirname, '..');
const NOW = Date.parse('2026-12-01T00:05:00Z');

// ── timing floors ───────────────────────────────────────────────
test('pipeIntervalAtLevel mirrors the game difficulty curve at every level', () => {
  for (let lvl = 1; lvl <= 120; lvl++) {
    assert.equal(ra.pipeIntervalAtLevel(lvl), curve.pipeIntervalAtLevel(lvl), 'level ' + lvl);
  }
});

test('hard floor: known values, and it grows with the score', () => {
  assert.equal(ra.minPlaySeconds(0), 0);
  assert.equal(ra.minPlaySeconds(2), Math.round(107 / 60)); // one pipe at level 1 = 107 frames
  assert.equal(ra.minPlaySeconds(498), 285);
  assert.equal(ra.plainPlaySeconds(498), 571);
  let prev = 0;
  for (let s = 10; s <= 500; s += 10) {
    assert.ok(ra.minPlaySeconds(s) > prev, 'monotonic at ' + s);
    assert.ok(ra.plainPlaySeconds(s) > ra.minPlaySeconds(s), 'no-frenzy slower than permanent frenzy at ' + s);
    prev = ra.minPlaySeconds(s);
  }
});

test('the proof window exists: the server accepts a score sooner than the game can produce it', () => {
  // The server's only time check is score <= elapsed * MAX_SCORE_PER_SECOND.
  // If this ever stops holding, IMPOSSIBLE can no longer be reached by a
  // forged submit and the flag is dead weight.
  for (const s of [100, 300, 498, 500]) {
    assert.ok(Math.ceil(s / LIMITS.MAX_SCORE_PER_SECOND) < ra.minPlaySeconds(s), 'score ' + s);
  }
});

// ── folding twin rows ───────────────────────────────────────────
const row = (board, score, playedAt, coins) => ({ board, score, level: 1, coins_earned: coins || 0, played_at: playedAt });

test('foldGames: a weekly + tournament pair from one game over is ONE game', () => {
  const g = ra.foldGames([
    row('cup', 120, '2026-11-30 10:00:01', 300),
    row('weekly', 120, '2026-11-30 10:00:00', 310),
  ]);
  assert.equal(g.length, 1);
  assert.deepEqual(g[0].boards, ['weekly', 'cup']);
  assert.equal(g[0].coins, 310);
});

test('foldGames: same score is NOT folded when far apart, on the same board, or a different score', () => {
  assert.equal(ra.foldGames([row('weekly', 50, '2026-11-30 10:00:00'), row('cup', 50, '2026-11-30 10:00:06')]).length, 2, '6s apart');
  assert.equal(ra.foldGames([row('cup', 50, '2026-11-30 10:00:00'), row('cup', 50, '2026-11-30 10:00:01')]).length, 2, 'same board twice');
  assert.equal(ra.foldGames([row('weekly', 50, '2026-11-30 10:00:00'), row('cup', 51, '2026-11-30 10:00:00')]).length, 2, 'different score');
});

test('foldGames: sorts by time and drops rows with an unreadable timestamp', () => {
  const g = ra.foldGames([row('cup', 9, '2026-11-30 12:00:00'), row('cup', 7, 'garbage'), row('cup', 8, '2026-11-30 11:00:00')]);
  assert.deepEqual(g.map((x) => x.score), [8, 9]);
  assert.deepEqual(ra.foldGames(null), []);
});

// ── flags ───────────────────────────────────────────────────────
function gamesWithGap(score, gapSec) {
  const t0 = Date.parse('2026-11-30T10:00:00Z');
  const fmt = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  return ra.analyseGames(ra.foldGames([row('cup', 5, fmt(t0)), row('cup', score, fmt(t0 + gapSec * 1000))]));
}

test('analyseGames: a 498 submitted 170s after the previous game is IMPOSSIBLE', () => {
  const g = gamesWithGap(498, 170);
  assert.equal(g[0].flag, '', 'first game has no gap to judge');
  assert.equal(g[0].gap_sec, null);
  assert.equal(g[1].gap_sec, 170);
  assert.equal(g[1].flag, 'IMPOSSIBLE');
});

test('analyseGames: flag boundaries sit exactly on the floors', () => {
  assert.equal(gamesWithGap(498, 284)[1].flag, 'IMPOSSIBLE');
  assert.equal(gamesWithGap(498, 285)[1].flag, 'FAST', 'at the hard floor it is no longer provable');
  assert.equal(gamesWithGap(498, 570)[1].flag, 'FAST');
  assert.equal(gamesWithGap(498, 571)[1].flag, '');
  assert.equal(gamesWithGap(498, 3600)[1].flag, '');
});

test('analyseGames: tiny scores are never flagged (a quick death right after a game is normal)', () => {
  assert.equal(gamesWithGap(19, 1)[1].flag, '');
  assert.equal(gamesWithGap(20, 1)[1].flag, 'IMPOSSIBLE');
});

// ── command surface ─────────────────────────────────────────────
const ADMINS = [900];
const m = (fromId, chatType) => ({ from: { id: fromId }, chat: { id: 1, type: chatType } });

test('auditGate: non-admins get silence everywhere; admins only in a private chat', () => {
  assert.equal(ra.auditGate(m(901, 'private'), ADMINS), 'silent');
  assert.equal(ra.auditGate(m(901, 'group'), ADMINS), 'silent');
  assert.equal(ra.auditGate(m(900, 'group'), ADMINS), 'group');
  assert.equal(ra.auditGate(m(900, 'supergroup'), ADMINS), 'group');
  assert.equal(ra.auditGate(m(900, 'private'), ADMINS), 'ok');
  assert.equal(ra.auditGate(m(900, 'private'), []), 'silent', 'empty admin list = nobody');
  assert.equal(ra.auditGate(m(900, 'private'), undefined), 'silent');
  assert.equal(ra.auditGate({ chat: { id: 1, type: 'private' } }, ADMINS), 'silent', 'no sender');
  assert.equal(ra.auditGate(null, ADMINS), 'silent');
});

test('AUDIT_CMD_RE: /audit, optional @bot and one optional tournament id', () => {
  assert.equal(ra.AUDIT_CMD_RE.exec('/audit')[2], undefined);
  assert.equal(ra.AUDIT_CMD_RE.exec('/audit autumn-arc-2026')[2], 'autumn-arc-2026');
  const at = ra.AUDIT_CMD_RE.exec('/audit@FlappyBot cup');
  assert.equal(at[1], 'FlappyBot');
  assert.equal(at[2], 'cup');
  assert.equal(ra.AUDIT_CMD_RE.exec('/auditx'), null);
  assert.equal(ra.AUDIT_CMD_RE.exec('/audit a b'), null);
  assert.equal(ra.AUDIT_CMD_RE.exec('say /audit'), null);
});

test('pickTournament: default is the most recently ENDED one; live and future are skipped', () => {
  const rows = [
    { id: 'future', end_time: '2027-03-01T00:00:00Z' },
    { id: 'autumn', end_time: '2026-12-01T00:00:00Z' },
    { id: 'summer', end_time: '2026-09-01T00:00:00Z' },
    { id: 'broken', end_time: 'nope' },
  ];
  assert.equal(ra.pickTournament(rows, undefined, NOW).id, 'autumn');
  assert.equal(ra.pickTournament(rows, 'summer', NOW).id, 'summer');
  assert.equal(ra.pickTournament(rows, 'future', NOW).id, 'future', 'a named one is audited even while live');
  assert.equal(ra.pickTournament(rows, 'missing', NOW), null);
  assert.equal(ra.pickTournament(rows, undefined, Date.parse('2026-01-01T00:00:00Z')), null);
  assert.equal(ra.pickTournament(null, undefined, NOW), null);
});

// ── end to end on the real DB ───────────────────────────────────
db.createTournament('cup', 'The Test Cup', 'S', '2026-09-01T00:00:00Z', '2026-12-01T00:00:00Z');
db.upsertPlayer(201, 'Fair', 'fair_player');
db.upsertPlayer(202, '=HYPERLINK("x")', null);
db.upsertPlayer(203, 'Gone', 'gone');
const addT = (id, score, at, coins) => dbh.prepare(
  'INSERT INTO tournament_scores (tournament_id, telegram_id, score, level, coins_earned, played_at) VALUES (?, ?, ?, ?, ?, ?)',
).run('cup', id, score, Math.floor(score / 10) + 1, coins || 0, at);
const addW = (id, score, at, coins) => dbh.prepare(
  'INSERT INTO scores (telegram_id, score, level, coins_earned, week_start, played_at) VALUES (?, ?, ?, ?, ?, ?)',
).run(id, score, Math.floor(score / 10) + 1, coins || 0, '2026-11-30', at);

// 201: a believable day — 40 then, twenty minutes later, 300 (both boards).
addT(201, 40, '2026-11-30 18:00:00', 90); addW(201, 40, '2026-11-30 18:00:00', 90);
addT(201, 300, '2026-11-30 18:20:00', 1200); addW(201, 300, '2026-11-30 18:20:01', 1200);
// 202: a 3 then a 498 exactly 170 seconds later — cannot have been played.
addT(202, 3, '2026-11-30 23:00:00', 5);
addT(202, 498, '2026-11-30 23:02:50', 2100);
// 203: banned, single game.
addT(203, 120, '2026-11-29 09:00:00', 300);
db.banPlayer(203, 'test');

const deps = { db };
const report = () => ra.auditReport(db.getAllTournaments(), undefined, NOW, deps);

test('getPlayerRuns: every stored run from both boards, oldest first', () => {
  const runs = db.getPlayerRuns(201);
  assert.equal(runs.length, 4);
  assert.deepEqual(runs.map((r) => r.score), [40, 40, 300, 300]);
  assert.deepEqual([...new Set(runs.map((r) => r.board))].sort(), ['cup', 'weekly']);
  assert.deepEqual(db.getPlayerRuns(999999), []);
});

test('auditReport: ranks the board, flags the impossible run, clears the fair one', () => {
  const r = report();
  assert.equal(r.filename, 'run-audit-cup.csv');
  const lines = r.csv.trim().split('\n');
  assert.equal(lines[0], 'rank,telegram_id,name,username,first_seen,game_no,played_at,score,level,coins,boards,gap_sec,min_play_sec,plain_play_sec,flag');
  const cells = lines.slice(1).map((l) => l.split(','));
  const of = (id) => cells.filter((c) => c[1] === String(id));
  // 202 leads with 498; its second game is the impossible one.
  assert.equal(of(202)[0][0], '1');
  assert.equal(of(202).length, 2);
  assert.equal(of(202)[1].slice(-4).join(','), '170,285,571,IMPOSSIBLE');
  // 201: two games (twin rows folded), 1200s gap for a 300 — no flag.
  assert.equal(of(201).length, 2);
  assert.equal(of(201)[1][10], 'cup+weekly');
  assert.equal(of(201)[1].slice(-4).join(','), '1200,186,373,');
  assert.match(r.text, /#1 .* id 202/);
  assert.match(r.text, /🚩 1 IMPOSSIBLE gap\(s\)/);
  assert.match(r.text, /#2 Fair \(@fair_player\) — id 201/);
  assert.match(r.text, /best 300 at 2026-11-30 18:20:00 — 1200s after their previous submit \(hard floor 186s, no-frenzy 373s\)/);
  assert.match(r.text, /No flag is NOT proof of fair play/);
});

test('auditReport: banned players are still listed, and marked', () => {
  const r = report();
  assert.match(r.text, /id 203 \[BANNED\]/);
  assert.match(r.csv, /\n3,203,Gone,gone,/);
});

test('auditReport: a formula-shaped name cannot execute in a spreadsheet', () => {
  const r = report();
  assert.ok(!/,=HYPERLINK/.test(r.csv), 'raw formula never starts a cell');
  assert.match(r.csv, /,"'=HYPERLINK\(""x""\)",/);
});

test('auditReport: unknown tournament → null; summary stays under the Telegram limit', () => {
  assert.equal(ra.auditReport(db.getAllTournaments(), 'missing', NOW, deps), null);
  const many = [];
  for (let i = 0; i < 400; i++) many.push({ rank: i + 1, telegram_id: i, first_name: 'N'.repeat(60), username: 'u'.repeat(30), created_at: 'x', rows: [] });
  const text = ra.auditSummaryText('T', ra.buildAudit(many));
  assert.ok(text.length < 4096);
  assert.match(text, /truncated/);
});

test('auditReport: only the top AUDIT_TOP_N of the board are exported', () => {
  for (let i = 0; i < 15; i++) { db.upsertPlayer(300 + i, 'P' + i, null); addT(300 + i, 10 + i, '2026-11-01 10:00:00'); }
  const ids = new Set(report().csv.trim().split('\n').slice(1).map((l) => l.split(',')[1]));
  assert.equal(ids.size, ra.AUDIT_TOP_N);
});

test('parseAuditArg: a bare number is a place count (1..50); anything else is a tournament id', () => {
  assert.deepEqual(ra.parseAuditArg(undefined), { id: undefined, topN: 10 });
  assert.deepEqual(ra.parseAuditArg('25'), { id: undefined, topN: 25 });
  assert.deepEqual(ra.parseAuditArg('0'), { id: undefined, topN: 1 });
  assert.deepEqual(ra.parseAuditArg('999'), { id: undefined, topN: 50 });
  assert.deepEqual(ra.parseAuditArg('autumn-arc-2026'), { id: 'autumn-arc-2026', topN: 10 });
  assert.deepEqual(ra.parseAuditArg('2026cup'), { id: '2026cup', topN: 10 });
});

test('auditReport: "/audit 14" exports the top 14 of the latest ended tournament', () => {
  const r = ra.auditReport(db.getAllTournaments(), '14', NOW, deps);
  assert.equal(r.filename, 'run-audit-cup.csv');
  const ids = new Set(r.csv.trim().split('\n').slice(1).map((l) => l.split(',')[1]));
  assert.equal(ids.size, 14);
});

// ── wiring ──────────────────────────────────────────────────────
test('bot.js: /audit asks the gate before it reads anything, and never uses parse_mode', () => {
  const src = fs.readFileSync(path.join(ROOT, 'bot.js'), 'utf8');
  const start = src.indexOf('bot.onText(runAudit.AUDIT_CMD_RE');
  assert.ok(start > 0, 'handler registered on the lib regex');
  const body = src.slice(start, src.indexOf('// ── Handle WebApp data', start));
  const gate = body.indexOf('runAudit.auditGate(msg, ADMIN_IDS)');
  const read = body.indexOf('runAudit.auditReport(');
  assert.ok(gate > 0 && read > gate, 'gate first, then the report');
  assert.match(body, /if \(gate === 'silent'\) return;/);
  assert.ok(!body.includes('parse_mode'), 'plain text: player names may contain Markdown characters');
});
