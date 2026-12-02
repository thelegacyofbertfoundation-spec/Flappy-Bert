// lib/new-game.js + lib/new-game-bot.js — the client for the new game server and the bot's
// new-game-mode flows. A small local HTTP server stands in for the new server (the real one is
// driven end to end by tools/new-game-e2e.cjs). No database, no Telegram.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const ng = require('../lib/new-game');
const ngBot = require('../lib/new-game-bot');

const TOKEN = 'admin-token-for-tests-0123456789abcdef-XYZ';

/** A stand-in server: `routes[path](req, url, body) → { status, json } | 'hang' | 'garbage'`. Records every request. */
async function fakeServer(routes = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      seen.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization || null, body });
      const h = routes[url.pathname];
      const out = h ? h(req, url, body ? JSON.parse(body) : null) : { status: 404, json: { ok: false, error: 'not_found' } };
      if (out === 'hang') return; // never answers
      if (out === 'garbage') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('<html>oops'); }
      if (out && out.redirect) { res.writeHead(302, { Location: out.redirect }); return res.end(); }
      res.writeHead(out.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.json));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin, seen,
    close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }),
  };
}

const env = (origin, token = TOKEN) => ({ NEW_GAME_API_URL: origin, NEW_GAME_ADMIN_TOKEN: token });
const WW = { id: 'winter-wonderland-2026', name: 'Winter Wonderland', sponsor: 'Radmoors Socks', prizes: [100, 60, 40, 30, 20], startTime: '2026-12-07T00:00:00Z', endTime: '2027-03-01T00:00:00Z', status: 'active', description: 'Season 6 tournament' };
const TESTER = { id: 'tester-round-2026-12', name: 'Tester Round', description: 'practice', startTime: '2026-12-01T00:00:00Z', endTime: '2026-12-07T00:00:00Z', status: 'active' };
const row = (rank, score, name, telegramId, extra = {}) => ({ rank, score, name, playerId: 'plr_' + telegramId, telegramId, username: null, rawFirstName: '*RAW*' + name, verdict: 'verified', scoreId: rank, sessionId: 's' + rank, achievedAt: 1, ...extra });
const BOARD = [row(1, 120, 'Ёжик', 7001), row(2, 80, 'Carl', 7003), row(3, 40, 'Dee', 7004)];

const assertNoToken = (err) => {
  for (const s of [String(err && err.message), String(err && err.stack), JSON.stringify(err), String(err)]) {
    assert.ok(!s.includes(TOKEN), 'the admin token must never appear in an error');
  }
};

// ── config gating ───────────────────────────────────────────────────
test('config: both vars unset → off and silent; one missing → off with a reason', () => {
  assert.deepEqual(ng.newGameConfig({}), { enabled: false, origin: null, reason: null });
  assert.equal(ng.createNewGameClient({}).enabled, false);
  assert.match(ng.newGameConfig({ NEW_GAME_API_URL: 'https://x.test' }).reason, /NEW_GAME_ADMIN_TOKEN/);
  assert.match(ng.newGameConfig({ NEW_GAME_ADMIN_TOKEN: TOKEN }).reason, /NEW_GAME_API_URL/);
  assert.equal(ng.newGameConfig({ NEW_GAME_API_URL: '  ', NEW_GAME_ADMIN_TOKEN: '  ' }).enabled, false);
});

test('config: https anywhere or http on exactly 127.0.0.1; any other http refused; only the origin is kept', () => {
  assert.deepEqual(ng.newGameConfig(env('https://new-game.example.com/some/path?q=1')), { enabled: true, origin: 'https://new-game.example.com', reason: null });
  assert.equal(ng.newGameConfig(env('http://127.0.0.1:8788')).enabled, true);
  for (const bad of ['http://new-game.example.com', 'http://localhost:8788', 'http://127.0.0.2', 'http://[::1]:80', 'ftp://x.test', 'javascript:alert(1)', 'not a url', 'https://user:pw@x.test']) {
    const c = ng.newGameConfig(env(bad));
    assert.equal(c.enabled, false, bad);
    assert.ok(c.reason && !c.reason.includes(TOKEN), bad);
  }
  assert.equal(ng.newGameConfig(env('https://x.test', 'tok en')).enabled, false, 'a token a header cannot carry is refused');
  assert.equal(ng.newGameConfig(env('https://x.test', 'tok\nen')).enabled, false);
});

test('a disabled client sends nothing: every method rejects with "disabled" and fetch is never called', async () => {
  let called = 0;
  const c = ng.createNewGameClient({ NEW_GAME_API_URL: 'http://evil.test', NEW_GAME_ADMIN_TOKEN: TOKEN }, { fetchImpl: () => { called++; } });
  for (const p of [c.weeklyBoard(), c.featured(), c.player(5), c.ban(5), c.unban(5), c.removeScores(5, 'global')]) {
    await assert.rejects(p, (e) => e.code === 'disabled');
  }
  assert.equal(called, 0);
});

// ── requests: token only to the configured origin, admin paths only ──
test('the admin token goes only to the configured origin, only on /api/admin/*, never on the public featured read', async () => {
  const s = await fakeServer({
    '/api/admin/board': () => ({ status: 200, json: { ok: true, entries: BOARD } }),
    '/api/tournaments/featured': () => ({ status: 200, json: { ok: true, tournament: WW, entries: [] } }),
  });
  try {
    const c = ng.createNewGameClient(env(s.origin));
    await c.weeklyBoard(50);
    await c.featured();
    const [board, featured] = s.seen;
    assert.equal(board.path, '/api/admin/board');
    assert.deepEqual(board.query, { board: 'global', scope: 'weekly', limit: '500' }, 'one fetch at 500, sliced per command');
    assert.equal(board.auth, 'Bearer ' + TOKEN);
    assert.equal(featured.path, '/api/tournaments/featured');
    assert.equal(featured.auth, null, 'no token on a public path');
  } finally { await s.close(); }
});

test('a redirect is never followed (the token cannot be forwarded to another origin)', async () => {
  const other = await fakeServer({ '/api/admin/board': () => ({ status: 200, json: { ok: true, entries: BOARD } }) });
  const s = await fakeServer({ '/api/admin/board': () => ({ redirect: other.origin + '/api/admin/board' }) });
  try {
    const c = ng.createNewGameClient(env(s.origin));
    await assert.rejects(c.weeklyBoard(), (e) => { assertNoToken(e); return e.code === 'unreachable'; });
    assert.equal(other.seen.length, 0, 'the other origin received nothing');
  } finally { await s.close(); await other.close(); }
});

// ── failures: timeout, unreachable, non-200, malformed ─────────────
test('timeout: a server that never answers → NewGameError("timeout") after the client timeout; default is 5 s', { timeout: 15000 }, async () => {
  assert.equal(ng.DEFAULT_TIMEOUT_MS, 5000);
  const s = await fakeServer({ '/api/admin/board': () => 'hang' });
  try {
    const c = ng.createNewGameClient(env(s.origin), { timeoutMs: 300 });
    const t0 = Date.now();
    await assert.rejects(c.weeklyBoard(), (e) => { assertNoToken(e); return e.name === 'NewGameError' && e.code === 'timeout'; });
    const took = Date.now() - t0;
    assert.ok(took >= 280 && took < 3000, `took ${took} ms`);
  } finally { await s.close(); }
});

test('unreachable, non-200 and malformed answers reject with a short code; the token is in no error', async () => {
  const dead = await fakeServer();
  const deadOrigin = dead.origin;
  await dead.close();
  const c0 = ng.createNewGameClient(env(deadOrigin), { timeoutMs: 2000 });
  await assert.rejects(c0.weeklyBoard(), (e) => { assertNoToken(e); return e.code === 'unreachable'; });

  const s = await fakeServer({
    '/api/admin/board': (req, url) => {
      const b = url.searchParams.get('board');
      if (b === 'e500') return { status: 500, json: { ok: false } };
      if (b === 'e404') return { status: 404, json: { ok: false, error: 'not_found' } };
      if (b === 'garbage') return 'garbage';
      if (b === 'notok') return { status: 200, json: { ok: false, entries: BOARD } };
      if (b === 'noentries') return { status: 200, json: { ok: true, entries: 'nope' } };
      return { status: 200, json: [] };
    },
    '/api/tournaments/featured': () => ({ status: 200, json: { ok: true, tournament: { id: '../x', name: 'Bad' } } }),
  });
  try {
    const c = ng.createNewGameClient(env(s.origin));
    const cases = { e500: 'http_500', e404: 'http_404', garbage: 'malformed', notok: 'malformed', noentries: 'malformed', arr: 'malformed' };
    for (const [board, code] of Object.entries(cases)) {
      await assert.rejects(c.tournamentBoard(board), (e) => { assertNoToken(e); return e.code === code; }, board);
    }
    await assert.rejects(c.featured(), (e) => e.code === 'malformed');
    await assert.rejects(c.player('12abc'), (e) => e.code === 'invalid_id');
    await assert.rejects(c.ban(2 ** 60), (e) => e.code === 'invalid_id');
  } finally { await s.close(); }
});

// ── parsing ──────────────────────────────────────────────────────────
test('board rows: name from `name` only (never rawFirstName), numbers coerced, bad rows dropped, ranks renumbered', () => {
  const rows = ng.parseBoard({ ok: true, entries: [
    row(1, 120, 'Ёжик', 7001),
    row(2, 'lots', 'BadScore', 7002),
    row(3, '80', 'Carl', '7003'),
    { rank: 4, score: 70, name: 42, telegramId: 7005 },
    null,
    row(5, -1, 'Negative', 7006),
    row(6, 40, 'Bidi‮evil​ name', 7004),
    row(7, 30, 'NoId', null),
    row(8, 20, 'BadId', -3),
  ] });
  assert.deepEqual(rows.map(r => [r.rank, r.score, r.name, r.telegramId]), [
    [1, 120, 'Ёжик', 7001], [2, 80, 'Carl', 7003], [3, 40, 'Bidievil name', 7004], [4, 30, 'NoId', null], [5, 20, 'BadId', null],
  ]);
  assert.ok(rows.every(r => !r.name.includes('RAW')), 'rawFirstName never used');
  assert.equal(ng.parseBoard({ ok: true, entries: BOARD }, 2).length, 2, 'limit');
});

test('names: cleaned and cut to 24 code points; a 24-code-point name with an emoji survives whole', () => {
  const name24 = 'Wolfgang 🐕 Amadeus Bertr';
  assert.equal(Array.from(name24).length, 24);
  assert.equal(ng.cleanName(name24), name24);
  assert.equal(Array.from(ng.cleanName(name24 + 'XYZ')).length, 24);
  assert.equal(ng.cleanName('\u0000‮​'), 'BertPilot');
  assert.equal(ng.cleanName('a\uD800b'), 'ab', 'unpaired surrogate removed');
  assert.equal(ng.cleanName(null), null);
});

test('fitName never splits a character; card entries fit the renderers\' cuts (18 / 12 prize rows / 16)', () => {
  const name24 = 'Wolfgang 🐕 Amadeus Bertr';
  for (const max of [12, 16, 18]) {
    const f = ng.fitName(name24, max);
    assert.ok(f.length <= max, `${f} fits ${max}`);
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(f), 'no lone surrogate');
    assert.ok(f.endsWith('…'));
  }
  const parsed = ng.parseBoard({ ok: true, entries: [row(1, 10, name24, 1), row(2, 9, 'Ёжик', 2)] });
  const lb = ng.toLeaderboardEntries(parsed);
  assert.deepEqual(Object.keys(lb[0]).sort(), ['badges', 'best_score', 'first_name', 'skin', 'telegram_id', 'username']);
  assert.equal(lb[0].first_name.length <= 18, true);
  assert.equal(lb[1].first_name, 'Ёжик');
  // prize row 14 units, other rows 18; the caller's own row 2 less for the renderer's '▶ ' prefix
  const t = ng.toTournamentEntries(parsed, [100]);
  assert.deepEqual(t.map(e => e.first_name.length), [14, 4]);
  assert.equal(ng.toTournamentEntries(parsed, [100], 1)[0].first_name.length, 12);
  assert.ok(ng.toTournamentEntries(parsed, [], 1)[0].first_name.length <= 16);
  assert.ok(ng.toTournamentEntries(parsed, [], null)[0].first_name.length <= 18);
});

test('featured: fields validated; prize-free tournament → prizes [] and no sponsor; null passes through', () => {
  const ww = ng.parseFeatured({ ok: true, tournament: WW });
  assert.deepEqual(ww, { id: WW.id, name: 'Winter Wonderland', sponsor: 'Radmoors Socks', prizes: [100, 60, 40, 30, 20], startMs: Date.parse(WW.startTime), endMs: Date.parse(WW.endTime), status: 'active' });
  const tr = ng.parseFeatured({ ok: true, tournament: TESTER });
  assert.deepEqual([tr.sponsor, tr.prizes], ['', []]);
  assert.equal(ng.parseFeatured({ ok: true, tournament: null }), null);
  assert.deepEqual(ng.parseFeatured({ ok: true, tournament: { ...WW, prizes: [100, 'x'] } }).prizes, [], 'one bad prize → no ladder');
  assert.equal(ng.parseFeatured({ ok: true, tournament: { ...WW, status: 'weird' } }).status, 'unknown');
});

test('player: unknown id → player null; banned flag; boards validated', () => {
  assert.deepEqual(ng.parsePlayer({ ok: true, telegramId: 5, ban: null, player: null, boards: [] }), { telegramId: 5, banned: false, player: null, boards: [] });
  const p = ng.parsePlayer({ ok: true, telegramId: 5, ban: { reason: 'x', bannedAt: 1 }, player: { name: 'Ann', rawFirstName: '<b>Ann</b>' }, boards: [{ board: 'global', best: 12, verifiedBest: 10 }, { board: '../x', best: 1 }] });
  assert.equal(p.banned, true);
  assert.deepEqual(p.player, { name: 'Ann' });
  assert.deepEqual(p.boards, [{ board: 'global', best: 12, verifiedBest: 10 }]);
});

// ── texts ────────────────────────────────────────────────────────────
test('texts: Winter Wonderland → sponsor + $ ladder; a prize-free tournament (Tester Round) → no "$", no sponsor line', () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  const ww = ng.parseFeatured({ ok: true, tournament: WW });
  const tr = ng.parseFeatured({ ok: true, tournament: TESTER });
  const wwCap = ng.tournamentCaption(ww, { nowMs: now, rank: 3 });
  assert.match(wwCap, /^🏟 Winter Wonderland\nSponsored by Radmoors Socks\n/);
  assert.match(wwCap, /Prizes: 1st \$100 · 2nd \$60 · 3rd \$40 · 4th \$30 · 5th \$20/);
  assert.match(wwCap, /🔴 LIVE — Ends in 81d 0h/);
  assert.match(wwCap, /Your rank: #3/);
  for (const text of [ng.tournamentCaption(tr, { nowMs: now }), ng.welcomeText('Ann', tr), ng.welcomeTournamentLine(tr)]) {
    assert.doesNotMatch(text, /\$/);
    assert.doesNotMatch(text, /Sponsored/);
  }
  assert.match(ng.tournamentCaption(tr, { nowMs: now }), /No prizes · practice board/);
  const welcome = ng.welcomeText('Ann', ww);
  assert.match(welcome, /Season 6/);
  assert.match(welcome, /Winter Wonderland is live — Sponsored by Radmoors Socks — Prizes: 1st \$100/);
  assert.doesNotMatch(welcome, /\/classic/, 'F6c: /classic mentioned only when configured');
  assert.match(ng.welcomeText('Ann', ww, { classic: true }), /\/classic/);
  assert.match(ng.welcomeText('Ann', null), /Tournaments: see \/tournament/, 'server down: welcome still works');
  assert.doesNotMatch(ng.helpText(), /\/classic/);
  assert.match(ng.helpText({ classic: true }), /\/classic/);
  assert.equal(ng.tournamentStatusText({ ...ww, status: 'upcoming' }, Date.parse('2026-12-06T22:30:00Z')), '⏳ Starts in 1h 30m');
});

test('texts come from the server data: a renamed tournament/sponsor shows the new names', () => {
  const t = ng.parseFeatured({ ok: true, tournament: { ...WW, name: 'Spring Session', sponsor: 'Acme Kites' } });
  const cap = ng.tournamentCaption(t, { nowMs: Date.parse('2026-12-10T00:00:00Z') });
  assert.match(cap, /Spring Session\nSponsored by Acme Kites/);
  assert.doesNotMatch(cap, /Winter|Radmoors/);
});

// ── bot flows ────────────────────────────────────────────────────────
const fakeBot = () => {
  const sent = [];
  return {
    sent,
    sendMessage: (chatId, text, opts) => { sent.push({ m: 'sendMessage', chatId, text, opts }); return Promise.resolve({}); },
    sendPhoto: (chatId, png, opts, fileOpts) => { sent.push({ m: 'sendPhoto', chatId, png, opts, fileOpts }); return Promise.resolve({}); },
  };
};
const render = (calls) => ({
  renderLeaderboardCard: (e, o) => { calls.push(['lb', e, o]); return Buffer.from('png'); },
  renderTournamentCard: (e, o) => { calls.push(['t', e, o]); return Buffer.from('png'); },
  renderPlayerCard: (p, s, r, o) => { calls.push(['p', p, s, r, o]); return Buffer.from('png'); },
});

test('flows: server down → the short unavailable text, never an old board, never a rejection', async () => {
  const dead = await fakeServer();
  const origin = dead.origin;
  await dead.close();
  const client = ng.createNewGameClient(env(origin), { timeoutMs: 1000 });
  const calls = [];
  for (const flow of [
    (b) => ngBot.sendLeaderboard(b, 1, { client, render: render(calls), highlightId: 1, weekLabel: 'w', resetIn: 'r' }),
    (b) => ngBot.sendTournament(b, 1, { client, render: render(calls), highlightId: 1, nowMs: Date.now() }),
    (b) => ngBot.sendMyStats(b, 1, { client, render: render(calls), userId: 1 }),
  ]) {
    const b = fakeBot();
    await assert.doesNotReject(flow(b));
    assert.deepEqual(b.sent.map(s => [s.m, s.text]), [['sendMessage', ng.UNAVAILABLE_TEXT]]);
  }
  assert.equal(calls.length, 0, 'nothing rendered');
  // /start still welcomes (no tournament line), with the plain Play button.
  const b = fakeBot();
  await ngBot.sendWelcome(b, 1, { client, firstName: 'Ann', webappUrl: 'https://play.test/' });
  assert.match(b.sent[0].text, /Welcome to Flappy Bert — Season 6/);
  assert.deepEqual(b.sent[0].opts.reply_markup.inline_keyboard, [[{ text: '🎮 Play Flappy Bert', web_app: { url: 'https://play.test/' } }]]);
});

test('flows: a rejected Telegram send is logged and swallowed (no unhandled rejection)', async () => {
  const s = await fakeServer({ '/api/admin/board': () => ({ status: 200, json: { ok: true, entries: BOARD } }) });
  try {
    const client = ng.createNewGameClient(env(s.origin));
    const bot = { sendPhoto: () => Promise.reject(new Error('403 bot blocked')), sendMessage: () => Promise.reject(new Error('403')) };
    await assert.doesNotReject(ngBot.sendLeaderboard(bot, 1, { client, render: render([]), highlightId: 1, weekLabel: 'w', resetIn: 'r' }));
  } finally { await s.close(); }
});

test('flows: no reply is ever sent with parse_mode (names are plain text)', async () => {
  const hostile = [row(1, 50, '*bold* _x_ [l](http://e)`', 1), row(2, 40, '<b>hi</b>', 2)];
  const s = await fakeServer({
    '/api/admin/board': () => ({ status: 200, json: { ok: true, entries: hostile } }),
    '/api/tournaments/featured': () => ({ status: 200, json: { ok: true, tournament: { ...WW, name: '*Cup* _x_' } } }),
    '/api/admin/player': () => ({ status: 200, json: { ok: true, telegramId: 1, ban: null, player: { name: '*bold* _x_', rawFirstName: 'raw' }, boards: [] } }),
  });
  try {
    const client = ng.createNewGameClient(env(s.origin));
    const b = fakeBot();
    await ngBot.sendLeaderboard(b, 1, { client, render: render([]), highlightId: 1, weekLabel: 'w', resetIn: 'r' });
    await ngBot.sendTournament(b, 1, { client, render: render([]), highlightId: 1, nowMs: Date.now() });
    await ngBot.sendMyStats(b, 1, { client, render: render([]), userId: 1 });
    await ngBot.sendWelcome(b, 1, { client, firstName: '*x*', webappUrl: 'https://p.test' });
    assert.equal(b.sent.length, 4);
    for (const m of b.sent) assert.ok(!m.opts || !('parse_mode' in m.opts), JSON.stringify(m.opts));
    assert.match(b.sent[2].opts.caption, /Stats for \*bold\* _x_/);
  } finally { await s.close(); }
});

test('mystats: known id → bests and ranks from the boards; unknown id → "no scores yet"; banned → cannot rank', async () => {
  const players = {
    7003: { ok: true, telegramId: 7003, ban: null, player: { name: 'Carl', rawFirstName: 'RAW' }, boards: [{ board: 'global', best: 80, verifiedBest: 80 }, { board: WW.id, best: 75, verifiedBest: 75 }] },
    9999: { ok: true, telegramId: 9999, ban: null, player: null, boards: [] },
    6666: { ok: true, telegramId: 6666, ban: { reason: 'x', bannedAt: 1 }, player: { name: 'Bad' }, boards: [] },
  };
  const s = await fakeServer({
    '/api/admin/player': (req, url) => ({ status: 200, json: players[url.searchParams.get('telegramId')] }),
    '/api/admin/board': (req, url) => ({ status: 200, json: { ok: true, entries: url.searchParams.get('board') === 'global' ? BOARD : [row(1, 75, 'Carl', 7003)] } }),
    '/api/tournaments/featured': () => ({ status: 200, json: { ok: true, tournament: WW } }),
  });
  try {
    const client = ng.createNewGameClient(env(s.origin));
    const calls = [];
    const r = await ngBot.mystatsReply({ client, render: render(calls), userId: 7003 });
    assert.equal(r.kind, 'photo');
    assert.deepEqual(r.stats.cells.map(c => [c.label, c.value]), [
      ['WEEKLY BEST', 80], ['WEEKLY RANK', '#2'], ['ALL-TIME BEST', 80], ['ALL-TIME RANK', '#2'], ['TOURNAMENT BEST', 75], ['TOURNAMENT RANK', '#1'],
    ]);
    assert.equal(calls[0][1].first_name, 'Carl');
    assert.match(r.caption, /Weekly Rank: #2/);
    assert.equal((await ngBot.mystatsReply({ client, render: render([]), userId: 9999 })).text, ng.MYSTATS_NONE_TEXT);
    assert.equal((await ngBot.mystatsReply({ client, render: render([]), userId: 6666 })).text, ng.MYSTATS_BANNED_TEXT);
    const q = s.seen.filter(x => x.path === '/api/admin/board').map(x => `${x.query.board}/${x.query.scope}/${x.query.limit}`);
    assert.deepEqual(q.sort(), ['global/alltime/500', 'global/weekly/500', `${WW.id}/alltime/500`].sort());
  } finally { await s.close(); }
});

test('tournament flow: prize-free tournament → card without prizes or sponsor; prize tournament → ladder on the card', async () => {
  let current = TESTER;
  const s = await fakeServer({
    '/api/tournaments/featured': () => ({ status: 200, json: { ok: true, tournament: current } }),
    '/api/admin/board': () => ({ status: 200, json: { ok: true, entries: BOARD } }),
  });
  try {
    const client = ng.createNewGameClient(env(s.origin));
    const calls = [];
    const r1 = await ngBot.tournamentReply({ client, render: render(calls), highlightId: 7003, nowMs: Date.parse('2026-12-03T00:00:00Z') });
    assert.equal(calls[0][2].prizes, null);
    assert.equal(calls[0][2].sponsor, null);
    assert.equal(calls[0][2].scoreOnly, true, 'no LEVEL/GAMES columns (the new game has neither)');
    assert.doesNotMatch(r1.caption, /\$|Sponsored/);
    assert.match(r1.caption, /Your rank: #2/);
    current = WW;
    client.clearCache(); // the featured read is cached for 30 s
    const r2 = await ngBot.tournamentReply({ client, render: render(calls), highlightId: 1, nowMs: Date.parse('2026-12-10T00:00:00Z') });
    assert.deepEqual(calls[1][2].prizes, [100, 60, 40, 30, 20]);
    assert.equal(calls[1][2].sponsor, 'Radmoors Socks');
    assert.match(calls[1][2].status, /LIVE/);
    assert.doesNotMatch(r2.caption, /Your rank/);
    current = null;
    client.clearCache();
    assert.equal((await ngBot.tournamentReply({ client, render: render(calls), highlightId: 1, nowMs: Date.now() })).text, ng.NO_TOURNAMENT_TEXT);
  } finally { await s.close(); }
});

test('admin reports: both outcomes stated; a failure names its code, never the token', () => {
  const t = ngBot.banReportText({ action: 'ban', targetId: 5, name: 'Bob', classic: { ok: true }, newGame: { ok: false, error: 'timeout' } });
  assert.equal(t, '🚫 /ban 5 (Bob)\nbanned in classic: yes (all classic scores removed, future submissions blocked)\nbanned in new game: FAILED (timeout)');
  assert.match(ngBot.banReportText({ action: 'unban', targetId: 5, name: null, classic: { ok: false, error: 'error' }, newGame: { ok: true, changed: false } }), /unbanned in classic: FAILED \(error\)\nunbanned in new game: yes \(was not banned\)/);
  assert.match(ngBot.removeReportText(5, { ok: true, scores: 3, bests: 1 }), /this week AND all-time \(3 score row\(s\), 1 all-time best row\(s\)\)/);
  assert.match(ngBot.removeReportText(5, { ok: false, error: 'player_not_found' }), /no player with that Telegram id/);
  assert.match(ngBot.removeReportText(5, { ok: false, error: 'http_404' }), /FAILED \(http_404\)/);
});

test('admin flows: ban/unban/remove go to the new server with the right bodies; classic failure does not stop the new call', async () => {
  const s = await fakeServer({
    '/api/admin/ban': (req, url, body) => ({ status: 200, json: { ok: true, telegramId: body.telegramId, banned: true, already: false } }),
    '/api/admin/unban': (req, url, body) => ({ status: 200, json: { ok: true, telegramId: body.telegramId, banned: false, wasBanned: true } }),
    '/api/admin/remove-scores': (req, url, body) => (body.telegramId === 404 ? { status: 404, json: { ok: false, error: 'player_not_found' } } : { status: 200, json: { ok: true, telegramId: body.telegramId, board: body.board, removed: { scores: 2, bests: 1, attestations: 0 } } }),
  });
  try {
    const client = ng.createNewGameClient(env(s.origin));
    const b = fakeBot();
    await ngBot.adminBan(b, 1, { action: 'ban', targetId: 77, client, classicOp: () => { throw new Error('db locked'); } });
    await ngBot.adminBan(b, 1, { action: 'unban', targetId: 77, client, classicOp: () => 'Bob' });
    await ngBot.adminRemoveScores(b, 1, { targetId: 77, client });
    await ngBot.adminRemoveScores(b, 1, { targetId: 404, client });
    assert.deepEqual(s.seen.map(x => [x.path, JSON.parse(x.body)]), [
      ['/api/admin/ban', { telegramId: 77, reason: 'banned by admin (bot)' }],
      ['/api/admin/unban', { telegramId: 77 }],
      ['/api/admin/remove-scores', { telegramId: 77, board: 'global' }],
      ['/api/admin/remove-scores', { telegramId: 404, board: 'global' }],
    ]);
    assert.match(b.sent[0].text, /banned in classic: FAILED \(error\)\nbanned in new game: yes$/);
    assert.match(b.sent[1].text, /^✅ \/unban 77 \(Bob\)\nunbanned in classic: yes\nunbanned in new game: yes$/);
    assert.match(b.sent[2].text, /2 score row/);
    assert.match(b.sent[3].text, /no player with that Telegram id/);
    for (const m of b.sent) assert.ok(!m.text.includes(TOKEN));
  } finally { await s.close(); }
});

test('/classic: URL rules and the prize-code line', () => {
  assert.equal(ngBot.classicWebappUrl({}, false, 'https://old/game'), 'https://old/game', 'mode off: today\'s WEBAPP_URL');
  assert.equal(ngBot.classicWebappUrl({}, true, 'https://new/telegram.html'), null, 'mode on without CLASSIC_WEBAPP_URL: not configured');
  assert.equal(ngBot.classicWebappUrl({ CLASSIC_WEBAPP_URL: 'https://bot/game' }, true, 'x'), 'https://bot/game');
  assert.equal(ngBot.classicReply(null, ['The Autumn Arc']).text, ng.CLASSIC_NOT_CONFIGURED_TEXT);
  const r = ngBot.classicReply('https://bot/game', ['The Autumn Arc']);
  assert.match(r.text, /The Autumn Arc winners: your prize claim code is in the classic game's menu .* or send \/claim/);
  assert.deepEqual(r.keyboard, [[{ text: '🕹 Open Flappy Bert Classic', web_app: { url: 'https://bot/game' } }]]);
});

// ══ Fix round after the independent review (2026-12-02) ═════════════

const fakeClock = (start = Date.parse('2026-12-03T00:00:00Z')) => { let t = start; const f = () => t; f.advance = (ms) => { t += ms; }; return f; };
const countPaths = (seen) => seen.reduce((m, x) => { const k = x.path === '/api/admin/board' ? `board:${x.query.board}:${x.query.scope}` : x.path; m[k] = (m[k] || 0) + 1; return m; }, {});

/** A stand-in with distinct boards (weekly ≠ all-time ≠ cup), a featured cup and any player; `state.fail` → 500s. */
async function richServer() {
  const state = { fail: false };
  const boards = {
    'global:weekly': [row(1, 120, 'Weekly One', 7001), row(2, 80, 'Carl', 7003)],
    'global:alltime': [row(1, 300, 'Old Timer', 7009), row(2, 120, 'Weekly One', 7001), row(3, 80, 'Carl', 7003)],
    [`${WW.id}:alltime`]: [row(1, 90, 'Cup Only', 7010), row(2, 80, 'Carl', 7003)],
  };
  const s = await fakeServer({
    '/api/admin/board': (req, url) => (state.fail ? { status: 500, json: { ok: false } } : { status: 200, json: { ok: true, entries: boards[`${url.searchParams.get('board')}:${url.searchParams.get('scope')}`] || [] } }),
    '/api/tournaments/featured': () => (state.fail ? { status: 500, json: {} } : { status: 200, json: { ok: true, tournament: WW } }),
    '/api/admin/player': (req, url) => ({ status: 200, json: { ok: true, telegramId: Number(url.searchParams.get('telegramId')), ban: null, player: { name: 'P' + url.searchParams.get('telegramId') }, boards: [] } }),
    '/api/admin/ban': (req, url, body) => ({ status: 200, json: { ok: true, telegramId: body.telegramId, banned: true, already: false } }),
  });
  return { ...s, state, boards };
}

test('F1: 30 × /mystats from ONE user → 1 card + 1 "one moment", 5 upstream requests (player, 3 boards, featured)', async () => {
  const s = await richServer();
  try {
    const client = ng.createNewGameClient(env(s.origin));
    const gate = ngBot.createMyStatsGate();
    const b = fakeBot();
    await Promise.all(Array.from({ length: 30 }, () => ngBot.sendMyStats(b, 1, { client, render: render([]), userId: 7003, gate })));
    assert.equal(b.sent.length, 2);
    assert.equal(b.sent.filter(x => x.m === 'sendPhoto').length, 1);
    assert.deepEqual(b.sent.filter(x => x.m === 'sendMessage').map(x => x.text), [ngBot.MYSTATS_WAIT_TEXT]);
    assert.deepEqual(countPaths(s.seen), { '/api/admin/player': 1, 'board:global:weekly': 1, 'board:global:alltime': 1, [`board:${WW.id}:alltime`]: 1, '/api/tournaments/featured': 1 });
  } finally { await s.close(); }
});

test('F1: 30 × /mystats from 30 users → 30 cards; boards and featured fetched once, the player API once per user', async () => {
  const s = await richServer();
  try {
    const client = ng.createNewGameClient(env(s.origin));
    const gate = ngBot.createMyStatsGate();
    const b = fakeBot();
    await Promise.all(Array.from({ length: 30 }, (_, i) => ngBot.sendMyStats(b, 1, { client, render: render([]), userId: 8000 + i, gate })));
    assert.equal(b.sent.filter(x => x.m === 'sendPhoto').length, 30);
    assert.deepEqual(countPaths(s.seen), { '/api/admin/player': 30, 'board:global:weekly': 1, 'board:global:alltime': 1, [`board:${WW.id}:alltime`]: 1, '/api/tournaments/featured': 1 });
  } finally { await s.close(); }
});

test('F1: single-flight — 50 concurrent /leaderboard → ONE upstream board fetch (limit 500), 50 cards of 50 rows max', async () => {
  const many = Array.from({ length: 120 }, (_, i) => row(i + 1, 500 - i, 'P' + i, 9000 + i));
  const s = await fakeServer({ '/api/admin/board': () => ({ status: 200, json: { ok: true, entries: many } }) });
  try {
    const client = ng.createNewGameClient(env(s.origin));
    const calls = [];
    const b = fakeBot();
    await Promise.all(Array.from({ length: 50 }, () => ngBot.sendLeaderboard(b, 1, { client, render: render(calls), highlightId: 1, weekLabel: 'w', resetIn: 'r' })));
    assert.equal(s.seen.length, 1);
    assert.equal(s.seen[0].query.limit, '500');
    assert.equal(b.sent.length, 50);
    assert.ok(calls.every(c => c[1].length === 50), 'each card shows 50 rows (sliced from the cached 120)');
  } finally { await s.close(); }
});

test('F1: TTL 30 s (fake clock): reused inside, refetched after; the default TTLs are 30 s and 3 s', async () => {
  const s = await richServer();
  try {
    const clock = fakeClock();
    const client = ng.createNewGameClient(env(s.origin), { now: clock });
    await client.weeklyBoard();
    clock.advance(29_000);
    await client.weeklyBoard();
    assert.equal(s.seen.length, 1);
    clock.advance(1_001);
    await client.weeklyBoard();
    assert.equal(s.seen.length, 2);
    // defaults (no options): a second read straight away is served from the cache
    const c2 = ng.createNewGameClient(env(s.origin));
    await c2.weeklyBoard(); await c2.weeklyBoard();
    assert.equal(s.seen.length, 3);
  } finally { await s.close(); }
});

test('F1: an admin write clears the cache, so the next read sees the effect at once', async () => {
  const s = await richServer();
  try {
    const client = ng.createNewGameClient(env(s.origin));
    await client.weeklyBoard(); await client.featured(); await client.player(7003);
    await client.ban(7003);
    await client.weeklyBoard(); await client.featured(); await client.player(7003);
    assert.deepEqual(countPaths(s.seen), { 'board:global:weekly': 2, '/api/tournaments/featured': 2, '/api/admin/player': 2, '/api/admin/ban': 1 });
  } finally { await s.close(); }
});

test('F1: a failure is remembered only ~3 s (an outage is not hammered; recovery is quick)', async () => {
  const s = await richServer();
  try {
    const clock = fakeClock();
    const client = ng.createNewGameClient(env(s.origin), { now: clock });
    s.state.fail = true;
    await assert.rejects(client.weeklyBoard(), (e) => e.code === 'http_500');
    await assert.rejects(client.weeklyBoard(), (e) => e.code === 'http_500');
    assert.equal(s.seen.length, 1, 'the failure is reused, not refetched');
    s.state.fail = false;
    clock.advance(2_900);
    await assert.rejects(client.weeklyBoard());
    clock.advance(200);
    assert.equal((await client.weeklyBoard()).length, 2, 'after 3 s: refetched and fine');
    assert.equal(s.seen.length, 2);
  } finally { await s.close(); }
});

test('F1: at most 8 upstream requests at once; 32 wait; beyond that → "busy" (the unavailable reply)', { timeout: 15000 }, async () => {
  let inflight = 0;
  let maxInflight = 0;
  const s = await fakeServer({ '/api/admin/player': () => { inflight++; maxInflight = Math.max(maxInflight, inflight); return 'hang'; } });
  try {
    const client = ng.createNewGameClient(env(s.origin), { timeoutMs: 400 });
    const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => client.player(9100 + i)));
    const codes = results.map(r => r.reason && r.reason.code);
    assert.equal(maxInflight, 8, 'never more than 8 at the server');
    assert.equal(codes.filter(c => c === 'busy').length >= 10, true, `busy: ${codes.filter(c => c === 'busy').length}`);
    assert.ok(codes.every(c => c === 'busy' || c === 'timeout'), codes.join(','));
    const b = fakeBot();
    await ngBot.sendLeaderboard(b, 1, { client: ng.createNewGameClient(env(s.origin), { timeoutMs: 300, maxConcurrent: 0, maxQueue: 0 }), render: render([]), highlightId: 1, weekLabel: 'w', resetIn: 'r' });
    assert.deepEqual(b.sent.map(x => x.text), [ng.UNAVAILABLE_TEXT]);
  } finally { await s.close(); }
});

test('F1: /mystats gate — go, one notice, then silent drops for 5 s; bounded', () => {
  const clock = fakeClock();
  const g = ngBot.createMyStatsGate({ now: clock, maxUsers: 3 });
  assert.deepEqual([g.check(1), g.check(1), g.check(1), g.check(2)], ['go', 'notice', 'drop', 'go']);
  clock.advance(5000);
  assert.equal(g.check(1), 'go');
  for (let i = 10; i < 20; i++) g.check(i);
  assert.ok(g.size() <= 3);
});

test('F4/M9: a body over 1 MiB is refused — by Content-Length before reading, and by counting a chunked stream', async () => {
  const big = Buffer.alloc(2 * 1024 * 1024, 0x20);
  const server = http.createServer((req, res) => {
    // Declared too big, then only a few bytes and silence: only the Content-Length check refuses this
    // at once (counting the stream would wait for bytes that never come, then time out).
    if (req.url.includes('board=declared')) { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(big.length) }); return res.write('{"ok":true'); }
    res.writeHead(200, { 'Content-Type': 'application/json' }); // chunked, no length
    res.write('{"ok":true,"entries":[');
    res.end(big);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const client = ng.createNewGameClient(env(`http://127.0.0.1:${server.address().port}`), { timeoutMs: 1500 });
    await assert.rejects(client.tournamentBoard('declared'), (e) => e.code === 'too_large');
    await assert.rejects(client.tournamentBoard('chunked'), (e) => e.code === 'too_large');
  } finally { server.closeAllConnections(); server.close(); }
});

test('M8: the timeout covers the body read (a slow-drip body → "timeout")', { timeout: 15000 }, async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"ok":true,"entries":[');
    const iv = setInterval(() => res.write(' '), 100);
    res.on('close', () => clearInterval(iv));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const client = ng.createNewGameClient(env(`http://127.0.0.1:${server.address().port}`), { timeoutMs: 500 });
    const t0 = Date.now();
    await assert.rejects(client.weeklyBoard(), (e) => e.code === 'timeout');
    assert.ok(Date.now() - t0 < 3000);
  } finally { server.closeAllConnections(); server.close(); }
});

test('M6: a ban answer must say banned:true (an unban answer banned:false), else malformed', () => {
  assert.throws(() => ng.parseBanAnswer({ ok: true, telegramId: 5, banned: false, already: false }, true), (e) => e.code === 'malformed');
  assert.throws(() => ng.parseBanAnswer({ ok: true, telegramId: 5, banned: true }, false), (e) => e.code === 'malformed');
  assert.throws(() => ng.parseBanAnswer({ ok: true, telegramId: 5 }, true), (e) => e.code === 'malformed');
  assert.deepEqual(ng.parseBanAnswer({ ok: true, telegramId: 5, banned: true, already: false }, true), { banned: true, changed: true });
});

test('M14: "already banned" reaches the admin\'s report', async () => {
  const s = await fakeServer({ '/api/admin/ban': (req, url, body) => ({ status: 200, json: { ok: true, telegramId: body.telegramId, banned: true, already: true } }) });
  try {
    const client = ng.createNewGameClient(env(s.origin));
    const b = fakeBot();
    await ngBot.adminBan(b, 1, { action: 'ban', targetId: 5, client, classicOp: () => 'Bob' });
    assert.match(b.sent[0].text, /banned in new game: yes \(was already banned\)$/);
  } finally { await s.close(); }
});

test('F2: admin commands act only on exactly "/cmd[@ThisBot] <id>"', () => {
  const p = (t, name = 'ban') => ngBot.parseAdminCommand(t, name, 'FlappyBot');
  assert.deepEqual(p('/ban 7003'), { kind: 'ok', id: 7003 });
  assert.deepEqual(p('/ban@FlappyBot 7003  '), { kind: 'ok', id: 7003 });
  assert.deepEqual(p('/ban 0007003'), { kind: 'ok', id: 7003 });
  assert.deepEqual(p('/removescores 7003', 'removescores'), { kind: 'ok', id: 7003 });
  assert.deepEqual(p('/ban@OtherBot 7003'), { kind: 'other_bot' });
  assert.deepEqual(p('/removescores@OtherBot 7003', 'removescores'), { kind: 'other_bot' });
  for (const bad of ['/ban', '/ban ', '/ban 12abc', '/ban 7003 now', 'please /ban 4444 now', '/ban 99999999999999999999', '/ban 0', '/ban -5', '/banana 5', '/ban\n5', '/ban 5\nx']) {
    assert.deepEqual(p(bad), { kind: 'usage' }, bad);
  }
  assert.deepEqual(p('/removescores 12abc', 'removescores'), { kind: 'usage' });
  assert.deepEqual(p('please /ban@OtherBot 5'), { kind: 'usage' }, 'the command must open the message');
});

test('F6: the ban report carries the classic prize-claim warning (from data) only when the classic ban succeeded', () => {
  const w = ng.classicClaimWarning(['The Autumn Arc']);
  assert.equal(w, '⚠️ This also removed their classic scores, incl. The Autumn Arc, which has open prize claims: check /prizecodes.');
  assert.equal(ng.classicClaimWarning([]), null);
  const ok = ngBot.banReportText({ action: 'ban', targetId: 5, name: 'Bob', classic: { ok: true }, newGame: { ok: true, changed: true }, claimWarning: w });
  assert.ok(ok.endsWith(w));
  const failed = ngBot.banReportText({ action: 'ban', targetId: 5, name: null, classic: { ok: false, error: 'error' }, newGame: { ok: true, changed: true }, claimWarning: w });
  assert.ok(!failed.includes('prize claims'));
});

test('F6: CLASSIC_WEBAPP_URL — https, or http on 127.0.0.1; anything else refused with a reason', () => {
  assert.deepEqual(ng.classicUrlConfig({}), { url: null, problem: null });
  assert.equal(ng.classicUrlConfig({ CLASSIC_WEBAPP_URL: 'https://bot.example/game' }).url, 'https://bot.example/game');
  assert.equal(ng.classicUrlConfig({ CLASSIC_WEBAPP_URL: 'http://127.0.0.1:3000/game' }).url, 'http://127.0.0.1:3000/game');
  for (const bad of ['http://bot.example/game', 'javascript:alert(1)', 'nope', 'https://u:p@bot.example/game']) {
    const c = ng.classicUrlConfig({ CLASSIC_WEBAPP_URL: bad });
    assert.equal(c.url, null, bad);
    assert.ok(c.problem, bad);
  }
  assert.equal(ngBot.classicWebappUrl({ CLASSIC_WEBAPP_URL: 'http://evil.example' }, true, 'https://new'), null, 'mode on: invalid = not configured');
  assert.equal(ngBot.classicWebappUrl({ CLASSIC_WEBAPP_URL: 'http://evil.example' }, false, 'https://old/game'), 'https://old/game', 'mode off: invalid = unset → WEBAPP_URL');
});

test('F6: the past-tournament tail (sent with Markdown by the old handler) holds no Markdown specials and no "coming soon"', () => {
  assert.doesNotMatch(ng.PAST_TOURNAMENT_TAIL, /[_*`[]/);
  assert.doesNotMatch(ng.PAST_TOURNAMENT_TAIL, /coming soon/i);
  assert.match(ng.PAST_TOURNAMENT_TAIL, /\/tournament/);
});

test('M26: the welcome uses the cleaned first name (control and bidi characters gone), plain text', () => {
  const t = ng.welcomeText('Ev‮il\u0000 *Bold*​', null);
  assert.match(t, /^🐕 Welcome to Flappy Bert — Season 6!\n\nHey Evil \*Bold\*! Ready to flap\?/);
  assert.doesNotMatch(t, /[‮\u0000​]/);
});

test('F5: /classic outside a private chat → text only, no web_app button', () => {
  const r = ngBot.classicReply('https://bot/game', ['The Autumn Arc'], 'supergroup');
  assert.deepEqual(r, { kind: 'text', text: ng.CLASSIC_GROUP_TEXT });
  assert.ok(ngBot.classicReply('https://bot/game', [], 'private').keyboard);
});
