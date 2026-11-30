// prize-claim.js — prize claim codes for tournament winners.
//
// A tournament config entry may carry OPTIONAL
//   "prizeClaim": { "xHandle": "@account", "payoutNote": "…" }
// (requires "prizes"). Once that tournament has ENDED, every player currently
// in a prize place can fetch a unique claim code and is told to message it to
// the X account to claim. The owner checks codes received on X against the
// admin list (/prizecodes).
//
// Rules that matter:
//   * A code belongs to (tournament, player), is random (no secret to rotate,
//     nothing to guess from an id), and is stored on first issue — the same
//     player always gets the same code back.
//   * Who is a winner is read from the LIVE final board every time (same query,
//     same tiebreak, same score-reset boundary as the board players see). If an
//     admin removes or bans a cheater, that player stops being shown a code and
//     the next player moves up and gets one — nothing to re-issue by hand.
//   * Codes are only ever returned for a cryptographically verified Telegram
//     identity (the HTTP route) or the sender of a private chat (bot commands).
//     This module trusts the telegramId it is handed; callers do the verifying.

const crypto = require('node:crypto');

// Crockford base32 without I, L, O, U — nothing that reads as another glyph
// when a winner retypes the code into an X message.
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_RE = /^BERT-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

// 8 symbols x 5 bits = 40 random bits. 256 % 32 === 0, so `byte % 32` is unbiased.
function generateClaimCode(randomBytes) {
  const bytes = (randomBytes || crypto.randomBytes)(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[bytes[i] % 32];
  return 'BERT-' + s.slice(0, 4) + '-' + s.slice(4);
}

const X_HANDLE_RE = /^@[A-Za-z0-9_]{1,15}$/;

function validatePrizeClaim(pc) {
  if (!pc || typeof pc !== 'object' || Array.isArray(pc)) return false;
  if (typeof pc.xHandle !== 'string' || !X_HANDLE_RE.test(pc.xHandle)) return false;
  if (typeof pc.payoutNote !== 'string' || pc.payoutNote.length === 0 || pc.payoutNote.length > 200) return false;
  return true;
}

// Config entries whose claim window is open: prizeClaim + prizes present and
// the tournament is over. Strictly after the end — the server still accepts
// score submits AT the end instant (liveness is inclusive).
function claimableTournaments(configs, nowMs) {
  if (!Array.isArray(configs)) return [];
  return configs.filter((t) => {
    if (!t || !validatePrizeClaim(t.prizeClaim)) return false;
    if (!Array.isArray(t.prizes) || t.prizes.length === 0) return false;
    const endMs = Date.parse(t.endTime);
    return !Number.isNaN(endMs) && nowMs > endMs;
  });
}

// The final prize places of one tournament: [{ rank, prize, telegram_id,
// first_name, username, best_score }]. Banned players are skipped and do not
// hold a place (the next player moves up), so the board is read past the prize
// count to refill.
function prizePlaces(t, deps) {
  const n = t.prizes.length;
  const rows = deps.db.getTournamentLeaderboard(t.id, n + 50, deps.since ? deps.since(t.id) : null);
  const places = [];
  for (const row of rows) {
    if (places.length >= n) break;
    if (deps.db.isBanned(row.telegram_id)) continue;
    places.push({
      rank: places.length + 1,
      prize: t.prizes[places.length],
      telegram_id: row.telegram_id,
      first_name: row.first_name,
      username: row.username,
      best_score: row.best_score,
    });
  }
  return places;
}

// Fetch the stored code for (tournament, player), creating it on first use.
// Retries on the (astronomically unlikely) UNIQUE collision with another code.
function getOrCreateCode(db, tournamentId, telegramId, randomBytes) {
  const existing = db.getPrizeClaimCode(tournamentId, telegramId);
  if (existing) return existing;
  for (let attempt = 0; attempt < 8; attempt++) {
    const stored = db.createPrizeClaimCode(tournamentId, telegramId, generateClaimCode(randomBytes));
    if (stored) return stored;
  }
  throw new Error('could not allocate a unique prize claim code');
}

// What ONE player may claim right now. Returns [] for anyone who is not in a
// prize place of an ended prizeClaim tournament.
// deps: { db, since?(id), randomBytes? }
function claimsForPlayer(configs, nowMs, telegramId, deps) {
  const out = [];
  if (telegramId == null) return out;
  for (const t of claimableTournaments(configs, nowMs)) {
    const place = prizePlaces(t, deps).find((p) => String(p.telegram_id) === String(telegramId));
    if (!place) continue;
    out.push({
      tournament_id: t.id,
      tournament_name: t.name,
      rank: place.rank,
      prize: place.prize,
      score: place.best_score,
      code: getOrCreateCode(deps.db, t.id, place.telegram_id, deps.randomBytes),
      xHandle: t.prizeClaim.xHandle,
      payoutNote: t.prizeClaim.payoutNote,
    });
  }
  return out;
}

// Admin view: every current prize place of every claimable tournament, with
// its code (issued here if the winner has not fetched it yet, so the owner has
// the full list to check X messages against from minute one).
function adminClaimList(configs, nowMs, deps) {
  return claimableTournaments(configs, nowMs).map((t) => ({
    tournament_id: t.id,
    tournament_name: t.name,
    xHandle: t.prizeClaim.xHandle,
    places: prizePlaces(t, deps).map((p) => ({
      ...p,
      code: getOrCreateCode(deps.db, t.id, p.telegram_id, deps.randomBytes),
    })),
  }));
}

const ordinal = (n) => '#' + n;

// Plain-text bot reply for /claim (sent WITHOUT parse_mode — handles and names
// may contain Markdown control characters).
function claimReplyText(claims) {
  if (!claims || claims.length === 0) {
    return '🏟 No prize to claim on this account.\n\nPrize claim codes go to the players who finished in a prize place once a tournament has ended. Use /tournament to see the final results.';
  }
  return claims.map((c) => [
    `🏆 You finished ${ordinal(c.rank)} in ${c.tournament_name} — $${c.prize} prize!`,
    '',
    `Your prize claim code: ${c.code}`,
    '',
    `To claim, send this code in a DM (direct message) to ${c.xHandle} on X.`,
    c.payoutNote,
    '',
    'Keep the code private — it is unique to you. Do not post it publicly or share a screenshot of it.',
  ].join('\n')).join('\n\n———\n\n');
}

// Plain-text admin reply for /prizecodes.
function adminListText(lists) {
  if (!lists || lists.length === 0) {
    return '🏟 No prize claims open. Codes exist once a tournament with a prizeClaim config entry has ended.';
  }
  return lists.map((l) => [
    `🏆 ${l.tournament_name} (${l.tournament_id}) — claim via ${l.xHandle}`,
    ...(l.places.length === 0 ? ['(no scores)'] : l.places.map((p) =>
      `${ordinal(p.rank)}  $${p.prize}  ${p.code}  ${p.first_name || '?'}${p.username ? ' @' + p.username : ''}  id ${p.telegram_id}  score ${p.best_score}`)),
  ].join('\n')).join('\n\n');
}

// Plain-text admin reply for `/prizecodes <CODE>` — the check to run when a
// code arrives on X. `lists` = adminClaimList(...) (current prize places).
function adminLookupText(code, lists, db) {
  const hit = db.findPrizeClaimByCode(code);
  if (!hit) return `❌ ${code} is not a code this bot issued.`;
  const list = (lists || []).find((l) => l.tournament_id === hit.tournament_id);
  const place = list && list.places.find((p) => String(p.telegram_id) === String(hit.telegram_id));
  const player = db.getPlayer(hit.telegram_id);
  const who = `${(player && player.first_name) || '?'}${player && player.username ? ' @' + player.username : ''} (id ${hit.telegram_id})`;
  if (!place) {
    return `⚠️ ${hit.code} was issued to ${who} for ${hit.tournament_id}, but that player is NOT currently in a prize place (scores removed, banned, or the claim is closed). Do not pay on this code.`;
  }
  return `✅ ${hit.code} is valid.\n${list.tournament_name}: ${ordinal(place.rank)}, $${place.prize}, score ${place.best_score}\nPlayer: ${who}`;
}

// ── Bot command decisions (pure: bot.js only sends what these return) ──
// `msg` is the Telegram message; identity is its Telegram-authenticated sender.

// Command patterns (bot.js registers exactly these). Group 1 = an optional
// "@BotName" suffix; PRIZECODES group 2 = the optional code to look up.
const CLAIM_CMD_RE = /^\/claim(?:@(\w+))?\s*$/;
const PRIZECODES_CMD_RE = /^\/prizecodes(?:@(\w+))?(?:\s+(\S+))?\s*$/;

// "/claim@SomeOtherBot" in a shared group is not for us. Unknown own username
// (getMe not back yet) → answer rather than drop a real command.
function isForOtherBot(mention, botUsername) {
  if (!mention || !botUsername) return false;
  return String(mention).toLowerCase() !== String(botUsername).toLowerCase();
}

const CLAIM_GROUP_TEXT ='🎁 Prize claim codes are private — message me directly and send /claim there.';
const ADMIN_GROUP_TEXT = '🔒 /prizecodes only works in a private chat with me.';

// /claim → reply text, or null to stay silent. A code is only ever produced
// for the sender of a PRIVATE chat. (A banned sender holds no prize place —
// prizePlaces skips them — so they get the no-prize text.)
function claimCommandReply(msg, configs, nowMs, deps) {
  if (!msg || !msg.from || !msg.chat) return null;
  if (msg.chat.type !== 'private') return CLAIM_GROUP_TEXT;
  return claimReplyText(claimsForPlayer(configs, nowMs, msg.from.id, deps));
}

// /prizecodes [CODE] → reply text, or null to stay silent (non-admins get no
// reply at all, like the other admin commands). Admins only, private chat only.
function adminCommandReply(msg, arg, adminIds, configs, nowMs, deps) {
  if (!msg || !msg.from || !msg.chat) return null;
  if (!Array.isArray(adminIds) || !adminIds.includes(msg.from.id)) return null;
  if (msg.chat.type !== 'private') return ADMIN_GROUP_TEXT;
  const lists = adminClaimList(configs, nowMs, deps);
  return arg ? adminLookupText(arg, lists, deps.db) : adminListText(lists);
}

// One public line for the /tournament caption of an ended prizeClaim
// tournament (no code, no handle — safe in group chats).
function winnersCaptionLine(t, nowMs) {
  if (claimableTournaments([t], nowMs).length === 0) return '';
  return '🏆 Winners: open the game, or send me /claim in a private chat, for your prize claim code. ' + t.prizeClaim.payoutNote;
}

module.exports = {
  CODE_RE,
  generateClaimCode,
  validatePrizeClaim,
  claimableTournaments,
  prizePlaces,
  claimsForPlayer,
  adminClaimList,
  claimReplyText,
  adminListText,
  adminLookupText,
  CLAIM_CMD_RE,
  PRIZECODES_CMD_RE,
  isForOtherBot,
  claimCommandReply,
  adminCommandReply,
  winnersCaptionLine,
};
