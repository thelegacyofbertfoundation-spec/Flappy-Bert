// new-game.js — The bot's client for the NEW Flappy Bert game server (/opt/flappy-bert-mobile,
// AUTH_MODE=telegram) plus the pure pieces the bot needs around it: response validation, mapping
// to the shapes leaderboard-card.js draws, and the texts of the new-game mode.
//
// "New-game mode" is ON only when BOTH env vars are set and usable:
//   NEW_GAME_API_URL      https://<host> (http only for exactly 127.0.0.1, i.e. tests); only its
//                         origin is used: every request goes to <origin>/api/...
//   NEW_GAME_ADMIN_TOKEN  the new server's ADMIN_TOKEN (bearer for /api/admin/*)
// Without them the bot behaves exactly as before (bot.js checks `client.enabled`).
//
// Safety rules kept here, in one place:
// - The admin token lives in a closure (never on an object that can be logged), is sent ONLY to
//   the configured origin, only on /api/admin/* requests, never across a redirect (redirect:
//   'error'), and never appears in an error message (errors carry a short code only).
// - Every request has a hard timeout (default 5 s) covering the body read; bodies are capped.
// - Responses are data, not trusted structure: numbers are coerced and range-checked, names are
//   cleaned and clamped, rows that do not parse are dropped. `rawFirstName` is never read.

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 1024 * 1024;
const BOARD_RE = /^[A-Za-z0-9_-]{1,64}$/;
const NAME_MAX_CODE_POINTS = 24;
const SCORE_MAX = 1000000;
const ADMIN_BOARD_MAX = 500;

// Season of the new game. Not part of the server's tournament data (which carries name, sponsor,
// prizes and dates — those are always read from the server), so it lives here.
const NEW_GAME_SEASON = 6;

const UNAVAILABLE_TEXT = 'The leaderboard is temporarily unavailable, try again in a minute.';

class NewGameError extends Error {
  constructor(code) {
    super('new game API: ' + code);
    this.name = 'NewGameError';
    this.code = code;
  }
}

// ── Config ───────────────────────────────────────────────────────────

/**
 * { enabled, origin, reason } from the environment. `reason` explains a refusal (never contains
 * the token). Both vars unset → { enabled:false, reason:null } (the silent normal case).
 */
function newGameConfig(env = {}) {
  const rawUrl = typeof env.NEW_GAME_API_URL === 'string' ? env.NEW_GAME_API_URL.trim() : '';
  const token = typeof env.NEW_GAME_ADMIN_TOKEN === 'string' ? env.NEW_GAME_ADMIN_TOKEN.trim() : '';
  if (!rawUrl && !token) return { enabled: false, origin: null, reason: null };
  if (!rawUrl) return { enabled: false, origin: null, reason: 'NEW_GAME_API_URL is not set' };
  if (!token) return { enabled: false, origin: null, reason: 'NEW_GAME_ADMIN_TOKEN is not set' };
  if (!/^[\x21-\x7e]+$/.test(token)) return { enabled: false, origin: null, reason: 'NEW_GAME_ADMIN_TOKEN has characters a header cannot carry' };
  let u;
  try { u = new URL(rawUrl); } catch { return { enabled: false, origin: null, reason: 'NEW_GAME_API_URL is not a URL' }; }
  if (u.username || u.password) return { enabled: false, origin: null, reason: 'NEW_GAME_API_URL must not carry credentials' };
  const local = u.protocol === 'http:' && u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !local) {
    return { enabled: false, origin: null, reason: 'NEW_GAME_API_URL must be https (http only for 127.0.0.1)' };
  }
  return { enabled: true, origin: u.origin, reason: null };
}

// ── Validation helpers ───────────────────────────────────────────────

/** An integer in [min, max] (numbers or digit strings), else null. */
function toInt(v, min, max) {
  let n = v;
  if (typeof v === 'string' && /^-?[0-9]{1,16}$/.test(v)) n = Number(v);
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

/** A positive safe-integer Telegram id, else null. */
function toTelegramId(v) {
  return toInt(v, 1, Number.MAX_SAFE_INTEGER);
}

/**
 * A display name as the new server's boards show it, cleaned once more here: control, format
 * (bidi overrides, zero-width), private-use, unpaired surrogate and line/paragraph separator
 * characters removed, whitespace folded, cut to 24 code points. Non-string → null (row dropped);
 * nothing visible left → 'BertPilot' (the server's own fallback).
 */
function cleanName(s, maxCodePoints = NAME_MAX_CODE_POINTS) {
  if (typeof s !== 'string') return null;
  return cleanText(s, maxCodePoints) || 'BertPilot';
}

/** A short free-text field (tournament name, sponsor): cleaned as above, clamped; '' when absent or empty. */
function cleanText(s, maxCodePoints = 64) {
  if (typeof s !== 'string') return '';
  const cleaned = s.slice(0, 1024)
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(cleaned).slice(0, maxCodePoints).join('').trim();
}

/** Prizes in whole dollars, [] when the tournament has none (same rule as the game's tournament-text). */
function tournamentPrizes(t) {
  const p = t && Array.isArray(t.prizes) ? t.prizes : [];
  return p.length > 0 && p.length <= 10 && p.every(v => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= SCORE_MAX) ? p.slice() : [];
}

// ── Response parsers (each throws NewGameError('malformed') when the shape is wrong) ──

function requireOk(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.ok !== true) throw new NewGameError('malformed');
  return payload;
}

/**
 * GET /api/admin/board → rows in the server's order: [{ rank, score, name, telegramId }].
 * Only `name` (sanitised by the server, cleaned again here) is used; `rawFirstName` is never read.
 */
function parseBoard(payload, limit = 50) {
  const p = requireOk(payload);
  if (!Array.isArray(p.entries)) throw new NewGameError('malformed');
  const out = [];
  for (const row of p.entries) {
    if (out.length >= Math.min(limit, ADMIN_BOARD_MAX)) break;
    if (!row || typeof row !== 'object') continue;
    const score = toInt(row.score, 0, SCORE_MAX);
    const name = cleanName(row.name);
    if (score === null || name === null) continue;
    const telegramId = row.telegramId == null ? null : toTelegramId(row.telegramId);
    out.push({ rank: out.length + 1, score, name, telegramId });
  }
  return out;
}

const STATUSES = new Set(['active', 'upcoming', 'ended', 'ready_for_launch']);

/** GET /api/tournaments/featured → null or { id, name, sponsor, prizes, startMs, endMs, status }. */
function parseFeatured(payload) {
  const p = requireOk(payload);
  const t = p.tournament;
  if (t === null || t === undefined) return null;
  if (typeof t !== 'object' || Array.isArray(t)) throw new NewGameError('malformed');
  if (typeof t.id !== 'string' || !BOARD_RE.test(t.id)) throw new NewGameError('malformed');
  const name = cleanText(t.name, 64);
  if (!name) throw new NewGameError('malformed');
  const startMs = Date.parse(typeof t.startTime === 'string' ? t.startTime : '');
  const endMs = Date.parse(typeof t.endTime === 'string' ? t.endTime : '');
  return {
    id: t.id,
    name,
    sponsor: cleanText(t.sponsor, 64),
    prizes: tournamentPrizes(t),
    startMs: Number.isFinite(startMs) ? startMs : null,
    endMs: Number.isFinite(endMs) ? endMs : null,
    status: STATUSES.has(t.status) ? t.status : 'unknown',
  };
}

/** GET /api/admin/player → { telegramId, banned, player: null | { name }, boards: [{ board, best, verifiedBest }] }. */
function parsePlayer(payload) {
  const p = requireOk(payload);
  const telegramId = toTelegramId(p.telegramId);
  if (telegramId === null) throw new NewGameError('malformed');
  if (p.player !== null && (typeof p.player !== 'object' || Array.isArray(p.player))) throw new NewGameError('malformed');
  const player = p.player ? { name: cleanName(p.player.name) || 'BertPilot' } : null;
  const boards = [];
  for (const b of Array.isArray(p.boards) ? p.boards : []) {
    if (!b || typeof b !== 'object' || typeof b.board !== 'string' || !BOARD_RE.test(b.board)) continue;
    boards.push({ board: b.board, best: toInt(b.best, 0, SCORE_MAX), verifiedBest: toInt(b.verifiedBest, 0, SCORE_MAX) });
  }
  return { telegramId, banned: Boolean(p.ban && typeof p.ban === 'object'), player, boards };
}

/** POST /api/admin/ban|unban → { banned, changed }. */
function parseBanAnswer(payload, wantBanned) {
  const p = requireOk(payload);
  if (p.banned !== wantBanned || toTelegramId(p.telegramId) === null) throw new NewGameError('malformed');
  return { banned: p.banned, changed: wantBanned ? p.already !== true : p.wasBanned === true };
}

/** POST /api/admin/remove-scores → { scores, bests } (counts). */
function parseRemoveAnswer(payload) {
  const p = requireOk(payload);
  const r = p.removed;
  if (!r || typeof r !== 'object') throw new NewGameError('malformed');
  const scores = toInt(r.scores, 0, Number.MAX_SAFE_INTEGER);
  const bests = toInt(r.bests, 0, Number.MAX_SAFE_INTEGER);
  if (scores === null || bests === null) throw new NewGameError('malformed');
  return { scores, bests };
}

// ── Client ───────────────────────────────────────────────────────────

const CACHE_TTL_MS = 30000;      // a board / featured / player read is reused this long
const ERROR_TTL_MS = 3000;       // a failed read is remembered this long (an outage is not hammered)
const MAX_CONCURRENT = 8;        // upstream requests in flight at once
const MAX_QUEUE = 32;            // waiting behind them; beyond that → NewGameError('busy')
const BOARD_FETCH_LIMIT = 500;   // every board is fetched once at this size and sliced per command
const MAX_SHARED_KEYS = 64;      // boards + featured (a handful by construction)
const MAX_PLAYER_KEYS = 1000;    // per-user player reads

/** A bounded TTL cache with single-flight: one upstream call per key however many callers arrive. */
function createCache({ now, ttlMs, errorTtlMs, maxKeys }) {
  const map = new Map(); // key → { pending, exp, promise }
  const prune = () => {
    if (map.size <= maxKeys) return;
    const t = now();
    for (const [k, e] of map) if (!e.pending && e.exp <= t) map.delete(k);
    for (const k of map.keys()) { if (map.size <= maxKeys) break; map.delete(k); }
  };
  return {
    get(key, fetcher) {
      const hit = map.get(key);
      if (hit && (hit.pending || hit.exp > now())) return hit.promise;
      const entry = { pending: true, exp: 0, promise: null };
      entry.promise = Promise.resolve().then(fetcher).then(
        (v) => { entry.pending = false; entry.exp = now() + ttlMs; return v; },
        (err) => { entry.pending = false; entry.exp = now() + errorTtlMs; throw err; },
      );
      entry.promise.catch(() => {}); // a remembered failure must never become an unhandled rejection
      map.delete(key);
      map.set(key, entry);
      prune();
      return entry.promise;
    },
    clear() { map.clear(); },
    size() { return map.size; },
  };
}

/**
 * createNewGameClient(env, opts) → client. `client.enabled` false = mode off; every method then
 * rejects with NewGameError('disabled') and nothing is sent anywhere. Methods reject only with
 * NewGameError (code: disabled | timeout | unreachable | http_<status> | malformed | too_large | busy |
 * invalid_id | player_not_found).
 *
 * Reads are cached (30 s; a failure 3 s) with single-flight; boards are fetched at limit 500 and
 * sliced. A successful or failed admin write clears the cache so the admin sees the effect at once.
 * At most 8 upstream requests run at once, 32 wait; beyond that a read fails fast with 'busy'.
 */
function createNewGameClient(env = {}, {
  fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS, now = Date.now,
  cacheTtlMs = CACHE_TTL_MS, errorTtlMs = ERROR_TTL_MS, maxConcurrent = MAX_CONCURRENT, maxQueue = MAX_QUEUE,
} = {}) {
  const cfg = newGameConfig(env);
  const token = cfg.enabled ? String(env.NEW_GAME_ADMIN_TOKEN).trim() : null;
  const origin = cfg.origin;
  const shared = createCache({ now, ttlMs: cacheTtlMs, errorTtlMs, maxKeys: MAX_SHARED_KEYS });
  const players = createCache({ now, ttlMs: cacheTtlMs, errorTtlMs, maxKeys: MAX_PLAYER_KEYS });

  // Concurrency ceiling: a slot per upstream request; a short queue; a queued request that waits
  // longer than the request timeout gives up with 'busy'.
  let active = 0;
  const queue = [];
  const acquire = () => {
    if (active < maxConcurrent) { active++; return Promise.resolve(); }
    if (queue.length >= maxQueue) return Promise.reject(new NewGameError('busy'));
    return new Promise((resolve, reject) => {
      const entry = { resolve };
      entry.timer = setTimeout(() => {
        const i = queue.indexOf(entry);
        if (i >= 0) queue.splice(i, 1);
        reject(new NewGameError('busy'));
      }, timeoutMs);
      queue.push(entry);
    });
  };
  const release = () => {
    const next = queue.shift();
    if (next) { clearTimeout(next.timer); next.resolve(); } else active--;
  };

  /** Reads the body, counting bytes as they arrive; past MAX_BODY_BYTES it stops and aborts. */
  async function readCapped(res, ac) {
    if (!res.body || typeof res.body.getReader !== 'function') {
      const t = await res.text();
      if (Buffer.byteLength(t, 'utf8') > MAX_BODY_BYTES) throw new NewGameError('too_large');
      return t;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        try { await reader.cancel(); } catch { /* ignore */ }
        ac.abort();
        throw new NewGameError('too_large');
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
    return Buffer.concat(chunks, total).toString('utf8');
  }

  async function request(path, { method = 'GET', query = null, body = undefined, admin = false } = {}) {
    if (!cfg.enabled) throw new NewGameError('disabled');
    const url = new URL(path, origin);
    if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    // The token goes to the configured origin only, on admin paths only.
    if (url.origin !== origin || (admin && !url.pathname.startsWith('/api/admin/'))) throw new NewGameError('bad_request');
    const headers = { Accept: 'application/json' };
    if (admin) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    await acquire();
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
    let res, text;
    try {
      try {
        res = await fetchImpl(url.href, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: ac.signal,
          redirect: 'error',
        });
      } catch {
        throw new NewGameError(timedOut ? 'timeout' : 'unreachable');
      }
      const declared = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : NaN);
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        ac.abort();
        throw new NewGameError('too_large');
      }
      try {
        text = await readCapped(res, ac);
      } catch (err) {
        if (err instanceof NewGameError) throw err;
        throw new NewGameError(timedOut ? 'timeout' : 'unreachable');
      }
    } finally {
      clearTimeout(timer);
      release();
    }
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    if (res.status === 404 && json && json.error === 'player_not_found') throw new NewGameError('player_not_found');
    if (res.status !== 200) throw new NewGameError('http_' + (toInt(res.status, 100, 599) || 'unknown'));
    if (json === null) throw new NewGameError('malformed');
    return json;
  }

  const idOrThrow = (telegramId) => {
    const id = toTelegramId(telegramId);
    if (id === null) throw new NewGameError('invalid_id');
    return id;
  };

  /** One board (fetched at 500, cached), sliced to `limit`. */
  const board = async (boardName, scope, limit) => {
    if (typeof boardName !== 'string' || !BOARD_RE.test(boardName)) throw new NewGameError('malformed');
    const rows = await shared.get(`board:${boardName}:${scope}`, async () =>
      parseBoard(await request('/api/admin/board', { admin: true, query: { board: boardName, scope, limit: BOARD_FETCH_LIMIT } }), BOARD_FETCH_LIMIT));
    return rows.slice(0, Math.max(0, Math.min(limit, BOARD_FETCH_LIMIT)));
  };

  /** An admin write; the cache is cleared afterwards whatever the outcome (it may have landed). */
  const write = async (fn) => {
    try { return await fn(); } finally { shared.clear(); players.clear(); }
  };

  return {
    enabled: cfg.enabled,
    origin,
    reason: cfg.reason,
    /** Weekly board of the new game (board `global`, scope `weekly`). */
    weeklyBoard(limit = 50) { return board('global', 'weekly', limit); },
    /** All-time global board. */
    allTimeBoard(limit = 50) { return board('global', 'alltime', limit); },
    /** A tournament's board (all-time scope = the whole tournament). */
    tournamentBoard(id, limit = 50) { return board(id, 'alltime', limit); },
    /** The featured tournament (public endpoint; no token sent). */
    featured() {
      return shared.get('featured', async () => parseFeatured(await request('/api/tournaments/featured')));
    },
    async player(telegramId) {
      const id = idOrThrow(telegramId);
      return players.get(`player:${id}`, async () => parsePlayer(await request('/api/admin/player', { admin: true, query: { telegramId: id } })));
    },
    async ban(telegramId, reason = 'banned by admin (bot)') {
      const id = idOrThrow(telegramId);
      return write(async () => parseBanAnswer(await request('/api/admin/ban', { method: 'POST', admin: true, body: { telegramId: id, reason } }), true));
    },
    async unban(telegramId) {
      const id = idOrThrow(telegramId);
      return write(async () => parseBanAnswer(await request('/api/admin/unban', { method: 'POST', admin: true, body: { telegramId: id } }), false));
    },
    /** Removes one player's rows on ONE board (the API has no per-week removal). */
    async removeScores(telegramId, boardName) {
      const id = idOrThrow(telegramId);
      if (typeof boardName !== 'string' || !BOARD_RE.test(boardName)) throw new NewGameError('malformed');
      return write(async () => parseRemoveAnswer(await request('/api/admin/remove-scores', { method: 'POST', admin: true, body: { telegramId: id, board: boardName } })));
    },
    /** Drops every cached read (tests; admin writes do it themselves). */
    clearCache() { shared.clear(); players.clear(); },
  };
}

// ── Mapping to leaderboard-card.js shapes ────────────────────────────

/**
 * Fits a name into `maxUnits` UTF-16 code units without splitting a character (the card renderers
 * cut with .slice/.substring, which could split an emoji's surrogate pair); '…' marks a cut.
 */
function fitName(name, maxUnits) {
  const s = String(name);
  if (s.length <= maxUnits) return s;
  let out = '';
  for (const ch of s) {
    if (out.length + ch.length > maxUnits - 1) break;
    out += ch;
  }
  return out + '…';
}

// renderLeaderboardCard cuts names longer than 18 units; renderTournamentCard cuts prefix+name at
// 14 (prize rows) or 18 units, the prefix being '▶ ' (2 units) on the caller's own row.
const LB_NAME_UNITS = 18;
const TOURNEY_PRIZE_NAME_UNITS = 14;
const TOURNEY_NAME_UNITS = 18;
const HIGHLIGHT_PREFIX_UNITS = 2;

/** Board rows → renderLeaderboardCard entries. */
function toLeaderboardEntries(rows) {
  return rows.map(r => ({
    telegram_id: r.telegramId,
    first_name: fitName(r.name, LB_NAME_UNITS),
    username: null,
    best_score: r.score,
    skin: 'default',
    badges: null,
  }));
}

/** Board rows → renderTournamentCard entries (names fitted to the prize/non-prize row widths and the caller's '▶ '). */
function toTournamentEntries(rows, prizes = [], highlightId = null) {
  const n = Array.isArray(prizes) ? prizes.length : 0;
  return rows.map((r, i) => ({
    telegram_id: r.telegramId,
    first_name: fitName(r.name, (i < n ? TOURNEY_PRIZE_NAME_UNITS : TOURNEY_NAME_UNITS)
      - (highlightId !== null && r.telegramId === highlightId ? HIGHLIGHT_PREFIX_UNITS : 0)),
    username: null,
    best_score: r.score,
    skin: 'default',
  }));
}

/** The caller's place on a parsed board, or null. */
function findRow(rows, telegramId) {
  return rows.find(r => r.telegramId !== null && r.telegramId === telegramId) || null;
}

// ── Texts (plain text: never sent with parse_mode) ───────────────────

const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th'];

/** "Prizes: 1st $100 · 2nd $60 · …" or null for a tournament without prizes. */
function prizeLadderText(t) {
  const p = tournamentPrizes(t);
  return p.length ? `Prizes: ${p.map((v, i) => `${ORDINALS[i]} $${v}`).join(' · ')}` : null;
}

function durationText(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${m % 60}m`;
}

/** The status line for the card and caption. Contains 'LIVE' only for a running tournament. */
function tournamentStatusText(t, nowMs) {
  if (t.status === 'active') return t.endMs ? `🔴 LIVE — Ends in ${durationText(t.endMs - nowMs)}` : '🔴 LIVE';
  if (t.status === 'upcoming') return t.startMs ? `⏳ Starts in ${durationText(t.startMs - nowMs)}` : '⏳ Starting soon';
  if (t.status === 'ended') return '🏁 Tournament ended';
  return '⏳ Coming soon';
}

/** Sponsor line or null (no sponsor → no line; a tournament without prizes shows no "$" anywhere). */
function sponsorLine(t) {
  return t && t.sponsor ? `Sponsored by ${t.sponsor}` : null;
}

/** /tournament caption. */
function tournamentCaption(t, { nowMs, rank = null } = {}) {
  const lines = [`🏟 ${t.name}`];
  const sp = sponsorLine(t);
  if (sp) lines.push(sp);
  lines.push('', tournamentStatusText(t, nowMs));
  if (rank) lines.push(`🏅 Your rank: #${rank}`);
  lines.push('', prizeLadderText(t) || 'No prizes · practice board');
  lines.push('', t.status === 'ended' ? 'Use /play to keep flapping.' : 'Use /play to compete!');
  return lines.join('\n');
}

const NO_TOURNAMENT_TEXT = '🏟 No tournament in the game right now. Use /play to keep flapping!';

/** The tournament bullet of the /start welcome (featured may be null: unknown or none). */
function welcomeTournamentLine(t) {
  if (!t) return '🏟 Tournaments: see /tournament';
  const parts = [];
  if (t.status === 'active') parts.push(`🏟 ${t.name} is live`);
  else if (t.status === 'upcoming') parts.push(`🏟 ${t.name} is coming`);
  else parts.push(`🏟 ${t.name}`);
  const sp = sponsorLine(t);
  if (sp) parts.push(sp);
  parts.push(prizeLadderText(t) || 'practice board, no prizes');
  return parts.join(' — ');
}

/** /start welcome in new-game mode. `classic`: is /classic configured (only then is it mentioned)? */
function welcomeText(firstName, featured, { classic = false } = {}) {
  const name = cleanName(firstName) || 'there';
  return [
    `🐕 Welcome to Flappy Bert — Season ${NEW_GAME_SEASON}!`,
    '',
    `Hey ${name}! Ready to flap?`,
    '',
    'Tap to fly Bert through the pipes, dodge the JEETS and climb the boards.',
    '',
    '🏆 Weekly leaderboard — resets every Monday 00:00 UTC',
    welcomeTournamentLine(featured),
    ...(classic ? ['🕹 The Season 5 game is still at /classic'] : []),
    '',
    'Hit the button below to jump in 👇',
  ].join('\n');
}

/** /help in new-game mode. `classic`: is /classic configured (only then is it listed)? */
function helpText({ classic = false } = {}) {
  return [
    `🐕 Flappy Bert Commands (Season ${NEW_GAME_SEASON})`,
    '',
    '🎮 /play — Launch the game',
    '🏆 /leaderboard — Weekly top 50 card',
    '📊 /mystats — Your best scores and ranks',
    '🏟 /tournament — The current tournament (/tournament <name> for a past Season 5 one)',
    ...(classic ? ['🕹 /classic — The Season 5 game (Autumn Arc prize codes)'] : []),
    '🎁 /claim — Your Autumn Arc prize claim code (winners, private chat)',
    '📁 /history — Past weekly leaderboard CSVs (Season 5 game)',
    '❓ /help — This message',
    '',
    'How It Works:',
    '• Tap to make Bert flap through pipes',
    '• Every run is checked by the server before it ranks',
    '• Leaderboard resets every Monday 00:00 UTC',
  ].join('\n');
}

/** /leaderboard caption (no names in it). */
function leaderboardCaption({ weekLabel, resetIn }) {
  return ['🏆 Weekly Leaderboard', `📅 ${weekLabel}`, `⏱ Resets in ${resetIn}`, '', 'Use /play to compete!'].join('\n');
}

const MYSTATS_NONE_TEXT = '📊 No scores in the game yet. Use /play to fly your first run!';
const MYSTATS_BANNED_TEXT = '📊 This account cannot rank in the game.';

/** /mystats caption (the name is the server's sanitised `name`; plain text). */
function mystatsCaption(name, weeklyRank) {
  return [`📊 Stats for ${name}`, `🏅 Weekly Rank: ${weeklyRank ? '#' + weeklyRank : 'Unranked'}`, '', 'Use /play to improve your score!'].join('\n');
}

/** /classic text. `claimNames`: names of tournaments that hand out prize claim codes in the classic game. */
function classicText(claimNames = []) {
  const lines = ['🕹 Flappy Bert Classic — the Season 5 game. Tap below to open it.'];
  if (claimNames.length) {
    lines.push('', `🎁 ${claimNames.join(' / ')} winners: your prize claim code is in the classic game's menu (🎁 CLAIM YOUR PRIZE), or send /claim to this bot in a private chat.`);
  }
  return lines.join('\n');
}

const CLASSIC_NOT_CONFIGURED_TEXT = 'The classic game is not configured right now.';
const CLASSIC_GROUP_TEXT = '🕹 Open a private chat with me and send /classic there to get the classic game.';

/**
 * New-game mode: the ending of a PAST tournament's caption (/tournament <name>), instead of the old
 * "No tournament running… app coming soon" (the app is here now). Sent with parse_mode Markdown by
 * the old handler, so it holds none of Markdown's specials.
 */
const PAST_TOURNAMENT_TAIL = 'This is a past Season 5 board. Send /tournament for the current tournament.';

/**
 * A usable CLASSIC_WEBAPP_URL: https, or http on exactly 127.0.0.1 (tests), no credentials.
 * Returns { url, problem }: url null when unset or refused; problem says why it was refused.
 */
function classicUrlConfig(env = {}) {
  const raw = typeof env.CLASSIC_WEBAPP_URL === 'string' ? env.CLASSIC_WEBAPP_URL.trim() : '';
  if (!raw) return { url: null, problem: null };
  let u;
  try { u = new URL(raw); } catch { return { url: null, problem: 'not a URL' }; }
  if (u.username || u.password) return { url: null, problem: 'must not carry credentials' };
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && u.hostname === '127.0.0.1')) {
    return { url: null, problem: 'must be https (http only for 127.0.0.1)' };
  }
  return { url: u.href, problem: null };
}

/** The admin's warning after a new-mode /ban while classic prize claims are open (names from data). */
function classicClaimWarning(openClaimNames) {
  if (!Array.isArray(openClaimNames) || openClaimNames.length === 0) return null;
  return `⚠️ This also removed their classic scores, incl. ${openClaimNames.join(' / ')}, which has open prize claims: check /prizecodes.`;
}

/** Short reason for an admin reply (the error code only; never the token or the URL). */
function failReason(err) {
  return err && err.name === 'NewGameError' ? err.code : 'error';
}

module.exports = {
  NEW_GAME_SEASON,
  DEFAULT_TIMEOUT_MS,
  UNAVAILABLE_TEXT,
  NO_TOURNAMENT_TEXT,
  MYSTATS_NONE_TEXT,
  MYSTATS_BANNED_TEXT,
  CLASSIC_NOT_CONFIGURED_TEXT,
  CLASSIC_GROUP_TEXT,
  PAST_TOURNAMENT_TAIL,
  NewGameError,
  classicUrlConfig,
  classicClaimWarning,
  newGameConfig,
  createNewGameClient,
  cleanName,
  toInt,
  toTelegramId,
  tournamentPrizes,
  parseBoard,
  parseFeatured,
  parsePlayer,
  parseBanAnswer,
  parseRemoveAnswer,
  fitName,
  toLeaderboardEntries,
  toTournamentEntries,
  findRow,
  prizeLadderText,
  tournamentStatusText,
  tournamentCaption,
  welcomeText,
  welcomeTournamentLine,
  helpText,
  leaderboardCaption,
  mystatsCaption,
  classicText,
  failReason,
};
