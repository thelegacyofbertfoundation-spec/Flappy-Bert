// new-game-bot.js — What the bot's commands do in new-game mode (lib/new-game.js holds the client
// and the texts). Each flow builds a reply descriptor from the new server's data and sends it with
// safeSend; every exported flow returns a promise that NEVER rejects (no unhandled rejection, no
// crash) and never falls back to the old database's boards: when the new server is down, slow
// (5 s timeout), refuses or answers garbage, the chat gets the short "temporarily unavailable" text.
//
// Nothing here is sent with parse_mode: names, tournament names and sponsors are plain text.

const ng = require('./new-game');
const { safeSend } = require('./safe-send');

const log = (...a) => console.error(...a);

/** Sends a reply descriptor: { kind:'photo', png, caption, filename } | { kind:'text', text, keyboard? }. */
function sendReply(bot, chatId, reply, label) {
  if (reply.kind === 'photo') {
    return safeSend(bot.sendPhoto(chatId, reply.png, { caption: reply.caption }, {
      filename: reply.filename,
      contentType: 'image/png',
    }), label);
  }
  const opts = reply.keyboard ? { reply_markup: { inline_keyboard: reply.keyboard } } : {};
  return safeSend(bot.sendMessage(chatId, reply.text, opts), label);
}

const unavailable = () => ({ kind: 'text', text: ng.UNAVAILABLE_TEXT });

/** Logs a failed flow with its error code only (never a token, never a response body). */
function logFail(label, err) {
  log(`⚠️  new-game ${label}: ${ng.failReason(err)}`);
}

// ── Reply builders (exported for tests; async, may reject) ───────────

async function leaderboardReply({ client, render, highlightId, weekLabel, resetIn }) {
  const rows = await client.weeklyBoard(50);
  const png = render.renderLeaderboardCard(ng.toLeaderboardEntries(rows), { highlightId, resetIn, weekLabel, scoreOnly: true });
  return { kind: 'photo', png, caption: ng.leaderboardCaption({ weekLabel, resetIn }), filename: 'leaderboard.png' };
}

async function tournamentReply({ client, render, highlightId, nowMs }) {
  const t = await client.featured();
  if (!t) return { kind: 'text', text: ng.NO_TOURNAMENT_TEXT };
  const rows = await client.tournamentBoard(t.id, 50);
  const prizes = ng.tournamentPrizes(t);
  const status = ng.tournamentStatusText(t, nowMs);
  const png = render.renderTournamentCard(ng.toTournamentEntries(rows, prizes, highlightId), {
    name: t.name,
    sponsor: t.sponsor || null,
    status,
    highlightId,
    prizes: prizes.length ? prizes : null,
    scoreOnly: true,
  });
  const mine = ng.findRow(rows, highlightId);
  return { kind: 'photo', png, caption: ng.tournamentCaption(t, { nowMs, rank: mine ? mine.rank : null }), filename: 'tournament.png' };
}

/**
 * /mystats: the caller's standing as the new server's boards show it (top 500 of each board). Weekly
 * best and rank come from the weekly board; all-time and tournament from their boards, or, below
 * the top 500, the best the player API reports (rank unknown).
 */
async function mystatsReply({ client, render, userId }) {
  const info = await client.player(userId);
  if (!info.player) return { kind: 'text', text: ng.MYSTATS_NONE_TEXT };
  if (info.banned) return { kind: 'text', text: ng.MYSTATS_BANNED_TEXT };
  const [weekly, allTime, featured] = await Promise.all([client.weeklyBoard(500), client.allTimeBoard(500), client.featured()]);
  const cup = featured ? await client.tournamentBoard(featured.id, 500) : null;
  const w = ng.findRow(weekly, userId);
  const a = ng.findRow(allTime, userId);
  const c = cup ? ng.findRow(cup, userId) : null;
  const bestOf = (board) => {
    const b = info.boards.find(x => x.board === board);
    return b ? (b.verifiedBest ?? null) : null;
  };
  const cell = (row, fallback) => (row ? row.score : (fallback ?? 0));
  const cells = [
    { label: 'WEEKLY BEST', value: w ? w.score : 0 },
    { label: 'WEEKLY RANK', value: w ? `#${w.rank}` : '—' },
    { label: 'ALL-TIME BEST', value: cell(a, bestOf('global')) },
    { label: 'ALL-TIME RANK', value: a ? `#${a.rank}` : '—' },
    { label: 'TOURNAMENT BEST', value: featured ? cell(c, bestOf(featured.id)) : '—' },
    { label: 'TOURNAMENT RANK', value: c ? `#${c.rank}` : '—' },
  ];
  const png = render.renderPlayerCard({ first_name: info.player.name, skin: 'default', badges: null }, {}, w ? w.rank : null, { cells });
  return {
    kind: 'photo', png, caption: ng.mystatsCaption(info.player.name, w ? w.rank : null), filename: 'stats.png',
    // for tests and the e2e: what the card shows
    stats: { name: info.player.name, weekly: w, allTime: a, tournament: c, cells },
  };
}

async function welcomeReply({ client, firstName, webappUrl }) {
  let featured = null;
  try { featured = await client.featured(); } catch (err) { logFail('/start featured', err); }
  return {
    kind: 'text',
    text: ng.welcomeText(firstName, featured),
    keyboard: [[{ text: '🎮 Play Flappy Bert', web_app: { url: webappUrl } }]],
  };
}

// ── Flows (send; never reject) ───────────────────────────────────────

function guarded(label, build, bot, chatId) {
  return (async () => {
    let reply;
    try {
      reply = await build();
    } catch (err) {
      logFail(label, err);
      reply = unavailable();
    }
    return sendReply(bot, chatId, reply, label);
  })().catch((err) => { logFail(label + ' send', err); });
}

const sendLeaderboard = (bot, chatId, deps) => guarded('/leaderboard', () => leaderboardReply(deps), bot, chatId);
const sendTournament = (bot, chatId, deps) => guarded('/tournament', () => tournamentReply(deps), bot, chatId);
const sendMyStats = (bot, chatId, deps) => guarded('/mystats', () => mystatsReply(deps), bot, chatId);
const sendWelcome = (bot, chatId, deps) => guarded('/start', () => welcomeReply(deps), bot, chatId);

/** The admin's report for /ban and /unban: both outcomes, honestly. */
function banReportText({ action, targetId, name, classic, newGame }) {
  const verb = action === 'ban' ? 'banned' : 'unbanned';
  const head = action === 'ban' ? `🚫 /ban ${targetId}` : `✅ /unban ${targetId}`;
  const classicLine = classic.ok
    ? `${verb} in classic: yes${action === 'ban' ? ' (all classic scores removed, future submissions blocked)' : ''}`
    : `${verb} in classic: FAILED (${classic.error})`;
  const newLine = newGame.ok
    ? `${verb} in new game: yes${newGame.changed ? '' : (action === 'ban' ? ' (was already banned)' : ' (was not banned)')}`
    : `${verb} in new game: FAILED (${newGame.error})`;
  return [`${head}${name ? ` (${name})` : ''}`, classicLine, newLine].join('\n');
}

/**
 * /ban or /unban in new-game mode: `classicOp()` updates the old database as before and returns the
 * player's classic name (or throws); the new server is called regardless; one plain-text report.
 */
function adminBan(bot, chatId, { action, targetId, client, classicOp }) {
  return (async () => {
    let classic;
    let name = null;
    try {
      name = classicOp();
      classic = { ok: true };
    } catch (err) {
      classic = { ok: false, error: 'error' };
      log(`⚠️  ${action} classic: ${err && err.message}`);
    }
    let newGame;
    try {
      const r = action === 'ban' ? await client.ban(targetId) : await client.unban(targetId);
      newGame = { ok: true, changed: r.changed };
    } catch (err) {
      logFail('/' + action, err);
      newGame = { ok: false, error: ng.failReason(err) };
    }
    return sendReply(bot, chatId, { kind: 'text', text: banReportText({ action, targetId, name, classic, newGame }) }, '/' + action + ' report');
  })().catch((err) => { logFail(action + ' send', err); });
}

/** The admin's report for /removescores (new game, board `global`). */
function removeReportText(targetId, outcome) {
  const head = `🗑 /removescores ${targetId}`;
  const note = 'Classic boards are not touched by this command; the new game\'s tournament boards are not touched either.';
  if (outcome.ok) {
    return [head,
      `new game: removed from the global board, this week AND all-time (${outcome.scores} score row(s), ${outcome.bests} all-time best row(s)); the API has no per-week removal.`,
      note].join('\n');
  }
  if (outcome.error === 'player_not_found') return [head, 'new game: no player with that Telegram id; nothing removed.', note].join('\n');
  return [head, `new game: FAILED (${outcome.error}); nothing confirmed removed.`, note].join('\n');
}

function adminRemoveScores(bot, chatId, { targetId, client }) {
  return (async () => {
    let outcome;
    try {
      const r = await client.removeScores(targetId, 'global');
      outcome = { ok: true, ...r };
    } catch (err) {
      logFail('/removescores', err);
      outcome = { ok: false, error: ng.failReason(err) };
    }
    return sendReply(bot, chatId, { kind: 'text', text: removeReportText(targetId, outcome) }, '/removescores report');
  })().catch((err) => { logFail('removescores send', err); });
}

/**
 * The classic game's web_app URL for /classic: CLASSIC_WEBAPP_URL if set; with new-game mode off,
 * else today's WEBAPP_URL (the classic game IS the Play button then); with it on and no
 * CLASSIC_WEBAPP_URL, null (not configured: WEBAPP_URL points at the new game).
 */
function classicWebappUrl(env, newGameEnabled, webappUrl) {
  const v = typeof env.CLASSIC_WEBAPP_URL === 'string' ? env.CLASSIC_WEBAPP_URL.trim() : '';
  if (v) return v;
  return newGameEnabled ? null : webappUrl;
}

/** /classic reply. `claimNames`: tournaments with prize claim codes (from tournaments.json). */
function classicReply(url, claimNames) {
  if (!url) return { kind: 'text', text: ng.CLASSIC_NOT_CONFIGURED_TEXT };
  return {
    kind: 'text',
    text: ng.classicText(claimNames),
    keyboard: [[{ text: '🕹 Open Flappy Bert Classic', web_app: { url } }]],
  };
}

module.exports = {
  sendReply,
  leaderboardReply,
  tournamentReply,
  mystatsReply,
  welcomeReply,
  sendLeaderboard,
  sendTournament,
  sendMyStats,
  sendWelcome,
  banReportText,
  adminBan,
  removeReportText,
  adminRemoveScores,
  classicWebappUrl,
  classicReply,
};
