// Run audit — admin-only evidence export for suspected score cheating.
//
// The server stores every accepted run (scores + tournament_scores:
// score / level / coins_earned / played_at) but NOT how long the run took.
// What CAN be proven from stored data: two submits by the same account that
// are closer together than the game can physically produce the later score.
// (The known residual: a verified account opens a session, waits score/3
// seconds, and submits — see CLAUDE.md "Known residual".)
//
// Pure functions; bot.js only gates, reads the DB and sends what these return.

const { csvCell } = require('./csv-cell');

// Mirror of pipeIntervalAtLevel() in flappy_bert.html / tests/lib/difficulty-curve.js
// (tests/run-audit.test.js pins the two against each other).
function pipeIntervalAtLevel(lvl) {
  return Math.max(110 - lvl * 3, lvl >= 25 ? 60 : 65);
}

const FPS = 60;

// Seconds a run needs to reach `score` when every pipe is worth `perPipe`.
// One pipe spawns per interval; level = floor(score / 10) + 1.
function playSeconds(score, perPipe) {
  const target = Number(score);
  if (!Number.isFinite(target) || target <= 0) return 0;
  let s = 0;
  let frames = 0;
  while (s < target) {
    frames += pipeIntervalAtLevel(Math.floor(s / 10) + 1);
    s += perPipe;
  }
  return Math.round(frames / FPS);
}

// HARD floor: every single pipe at 2x (permanent FRENZY) — unreachable in real
// play, so a gap below this is physically impossible, not merely unlikely.
function minPlaySeconds(score) { return playSeconds(score, 2); }

// No FRENZY at all (1 per pipe) — the slow end of a normal run.
function plainPlaySeconds(score) { return playSeconds(score, 1); }

// SQLite datetime('now') → epoch seconds ("YYYY-MM-DD HH:MM:SS", UTC).
function toEpoch(playedAt) {
  const ms = Date.parse(String(playedAt).replace(' ', 'T') + 'Z');
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

const TWIN_WINDOW_SEC = 5;

// One game over fires a weekly AND a tournament submit with the same score a
// moment apart: fold those twin rows into one game. Rows: { board, score,
// level, coins_earned, played_at }, any order.
function foldGames(rows) {
  const sorted = (rows || [])
    .map((r) => ({ ...r, t: toEpoch(r.played_at) }))
    .filter((r) => r.t !== null)
    .sort((a, b) => a.t - b.t || String(a.board).localeCompare(String(b.board)));
  const games = [];
  for (const r of sorted) {
    const last = games[games.length - 1];
    if (last && last.score === r.score && r.t - last.t <= TWIN_WINDOW_SEC && !last.boards.includes(r.board)) {
      last.boards.push(r.board);
      last.coins = Math.max(last.coins, r.coins_earned || 0);
      continue;
    }
    games.push({ t: r.t, played_at: r.played_at, score: r.score, level: r.level, coins: r.coins_earned || 0, boards: [r.board] });
  }
  return games;
}

// Adds to each game: gap_sec since the same account's previous submit (null for
// the first), the floors for its score, and a flag:
//   IMPOSSIBLE — gap is under the hard floor: the run cannot have been played.
//   FAST       — gap is under the no-frenzy time: needs a lot of FRENZY luck.
function analyseGames(games) {
  return games.map((g, i) => {
    const gap = i === 0 ? null : g.t - games[i - 1].t;
    const min = minPlaySeconds(g.score);
    const plain = plainPlaySeconds(g.score);
    let flag = '';
    if (gap !== null && g.score >= 20) {
      if (gap < min) flag = 'IMPOSSIBLE';
      else if (gap < plain) flag = 'FAST';
    }
    return { ...g, gap_sec: gap, min_play_sec: min, plain_play_sec: plain, flag };
  });
}

// players: [{ rank, telegram_id, first_name, username, created_at, banned, rows }]
function buildAudit(players) {
  return (players || []).map((p) => {
    const games = analyseGames(foldGames(p.rows));
    const best = games.reduce((b, g) => (b === null || g.score > b.score ? g : b), null);
    return {
      rank: p.rank,
      telegram_id: p.telegram_id,
      first_name: p.first_name || '',
      username: p.username || '',
      created_at: p.created_at || '',
      banned: !!p.banned,
      games,
      best,
      impossible: games.filter((g) => g.flag === 'IMPOSSIBLE').length,
      fast: games.filter((g) => g.flag === 'FAST').length,
    };
  });
}

const CSV_HEADER = 'rank,telegram_id,name,username,first_seen,game_no,played_at,score,level,coins,boards,gap_sec,min_play_sec,plain_play_sec,flag';

function auditCsv(audit) {
  const lines = [CSV_HEADER];
  for (const p of audit) {
    p.games.forEach((g, i) => {
      lines.push([
        p.rank, p.telegram_id, p.first_name, p.username, p.created_at, i + 1,
        g.played_at, g.score, g.level, g.coins, g.boards.join('+'),
        g.gap_sec === null ? '' : g.gap_sec, g.min_play_sec, g.plain_play_sec, g.flag,
      ].map(csvCell).join(','));
    });
  }
  return lines.join('\n') + '\n';
}

const MAX_TEXT = 3900; // Telegram message limit is 4096

function auditSummaryText(tournamentName, audit) {
  const out = ['🔎 Run audit — ' + tournamentName, ''];
  for (const p of audit) {
    const who = (p.first_name || 'Player') + (p.username ? ' (@' + p.username + ')' : '');
    out.push('#' + p.rank + ' ' + who + ' — id ' + p.telegram_id + (p.banned ? ' [BANNED]' : ''));
    out.push('   first seen ' + (p.created_at || '?') + ' · ' + p.games.length + ' games');
    if (p.best) {
      const gap = p.best.gap_sec === null ? 'no earlier game' : p.best.gap_sec + 's after their previous submit';
      out.push('   best ' + p.best.score + ' at ' + p.best.played_at + ' — ' + gap
        + ' (hard floor ' + p.best.min_play_sec + 's, no-frenzy ' + p.best.plain_play_sec + 's)');
    }
    out.push('   ' + (p.impossible ? '🚩 ' + p.impossible + ' IMPOSSIBLE gap(s)' : 'no impossible gaps')
      + (p.fast ? ' · ' + p.fast + ' fast' : ''));
  }
  out.push('');
  out.push('IMPOSSIBLE = submitted sooner after the previous game than the game can produce that score. '
    + 'No flag is NOT proof of fair play: a patient cheat leaves long gaps. Full run list attached.');
  const text = out.join('\n');
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '\n…(truncated — see the attached file)' : text;
}

// The tournament to audit: the named one, else the most recently ended.
// rows = db.getAllTournaments() (snake_case end_time).
function pickTournament(rows, arg, nowMs) {
  const list = Array.isArray(rows) ? rows : [];
  if (arg) return list.find((t) => t.id === arg) || null;
  const ended = list
    .map((t) => ({ t, end: Date.parse(t.end_time) }))
    .filter((x) => !Number.isNaN(x.end) && x.end <= nowMs)
    .sort((a, b) => b.end - a.end);
  return ended.length ? ended[0].t : null;
}

const AUDIT_CMD_RE = /^\/audit(?:@(\w+))?(?:\s+(\S+))?\s*$/;
const AUDIT_TOP_N = 10;
const AUDIT_MAX_N = 50;

// The one optional argument is either a tournament id or how many places to
// export ("/audit 25"). Tournament ids are never bare numbers.
function parseAuditArg(arg) {
  if (typeof arg === 'string' && /^\d{1,3}$/.test(arg)) {
    return { id: undefined, topN: Math.min(Math.max(parseInt(arg, 10), 1), AUDIT_MAX_N) };
  }
  return { id: arg || undefined, topN: AUDIT_TOP_N };
}
const AUDIT_GROUP_TEXT = 'Admin: send me /audit in a private chat.';

// Gate for /audit. Returns 'silent' (non-admin: no reply at all, like the other
// admin commands), 'group' (admin outside a private chat) or 'ok'.
function auditGate(msg, adminIds) {
  if (!msg || !msg.from || !msg.chat) return 'silent';
  if (!Array.isArray(adminIds) || !adminIds.includes(msg.from.id)) return 'silent';
  if (msg.chat.type !== 'private') return 'group';
  return 'ok';
}

// deps: { db, since(tournamentId) }. Returns null (no such tournament) or
// { text, csv, filename }.
function auditReport(tournamentRows, arg, nowMs, deps) {
  const { id, topN } = parseAuditArg(arg);
  const t = pickTournament(tournamentRows, id, nowMs);
  if (!t) return null;
  const board = deps.db.getTournamentLeaderboard(t.id, topN, deps.since ? deps.since(t.id) : null);
  const players = board.map((row, i) => {
    const p = deps.db.getPlayer(row.telegram_id) || {};
    return {
      rank: i + 1,
      telegram_id: row.telegram_id,
      first_name: row.first_name,
      username: row.username,
      created_at: p.created_at,
      banned: deps.db.isBanned(row.telegram_id),
      rows: deps.db.getPlayerRuns(row.telegram_id),
    };
  });
  const audit = buildAudit(players);
  return {
    text: auditSummaryText(t.name || t.id, audit),
    csv: auditCsv(audit),
    filename: 'run-audit-' + String(t.id).replace(/[^A-Za-z0-9_-]/g, '_') + '.csv',
  };
}

module.exports = {
  pipeIntervalAtLevel,
  minPlaySeconds,
  plainPlaySeconds,
  foldGames,
  analyseGames,
  buildAudit,
  auditCsv,
  auditSummaryText,
  pickTournament,
  AUDIT_CMD_RE,
  AUDIT_TOP_N,
  AUDIT_MAX_N,
  parseAuditArg,
  AUDIT_GROUP_TEXT,
  auditGate,
  auditReport,
};
