// The REAL bot.js, loaded in a child process with a recording Telegram stub (tests/lib/bot-harness.js:
// fake bot token, no polling, no Telegram traffic, isolated temp data dir — never ./flappy_bert.db).
// Mode off (NEW_GAME_* unset): every command takes the old path and the new server is never called.
// Mode on: the new-game commands use the new server; past tournaments, /claim stay on the old DB.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const Database = require('better-sqlite3');

const { startBot } = require('./lib/bot-harness');
const ng = require('../lib/new-game');

const TOKEN = 'wiring-admin-token-0123456789abcdef-QWERTY';
const ADMIN = { id: 900, first_name: 'Admin' };
const PLAYER = { id: 7003, first_name: 'Carl' };
const WW = { id: 'winter-wonderland-2026', name: 'Winter Wonderland', sponsor: 'Radmoors Socks', prizes: [100, 60, 40, 30, 20], startTime: '2026-12-01T00:00:00Z', endTime: '2027-03-01T00:00:00Z', status: 'active' };
const BOARD = [
  { rank: 1, score: 120, name: 'Ёжик', telegramId: 7001, rawFirstName: 'RAW1' },
  { rank: 2, score: 80, name: 'Carl', telegramId: 7003, rawFirstName: 'RAW2' },
];

async function newServer() {
  const seen = [];
  let down = false;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      seen.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization || null, body: body ? JSON.parse(body) : null });
      if (down) { res.writeHead(503); return res.end('{}'); }
      const send = (status, json) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
      if (url.pathname.startsWith('/api/admin/') && req.headers.authorization !== 'Bearer ' + TOKEN) return send(404, { ok: false, error: 'not_found' });
      switch (url.pathname) {
        case '/api/admin/board': return send(200, { ok: true, entries: BOARD });
        case '/api/tournaments/featured': return send(200, { ok: true, tournament: WW, entries: [] });
        case '/api/admin/player': return send(200, { ok: true, telegramId: Number(url.searchParams.get('telegramId')), ban: null, player: { name: 'Carl', rawFirstName: 'RAW2' }, boards: [] });
        case '/api/admin/ban': return send(200, { ok: true, telegramId: JSON.parse(body).telegramId, banned: true, already: false });
        case '/api/admin/unban': return send(200, { ok: true, telegramId: JSON.parse(body).telegramId, banned: false, wasBanned: true });
        case '/api/admin/remove-scores': return send(200, { ok: true, telegramId: JSON.parse(body).telegramId, board: JSON.parse(body).board, removed: { scores: 1, bests: 1, attestations: 0 } });
        default: return send(404, { ok: false, error: 'not_found' });
      }
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return {
    origin: `http://127.0.0.1:${server.address().port}`, seen,
    setDown: (v) => { down = v; },
    close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }),
  };
}

test('mode OFF (NEW_GAME_* unset, or only one set): every command takes the old path; the new server gets nothing', async () => {
  const s = await newServer();
  try {
  for (const extra of [{}, { NEW_GAME_API_URL: undefined, NEW_GAME_ADMIN_TOKEN: TOKEN }, { NEW_GAME_API_URL: s.origin }]) {
    const bot = await startBot(extra);
    try {
      const lb = await bot.send('/leaderboard', { from: PLAYER });
      assert.equal(lb.sent[0].method, 'sendPhoto');
      assert.equal(lb.sent[0].parse_mode, 'Markdown');
      assert.match(lb.sent[0].caption, /^🏆 \*Weekly Leaderboard\*/);
      assert.equal(lb.renders[0].fn, 'renderLeaderboardCard');
      assert.equal('scoreOnly' in lb.renders[0].args[1], false, 'old call: no new option');

      const tn = await bot.send('/tournament', { from: PLAYER });
      assert.equal(tn.renders[0].fn, 'renderTournamentCard');
      assert.equal(tn.renders[0].args[1].name, 'The Autumn Arc', 'old DB tournament');
      assert.equal(tn.sent[0].parse_mode, 'Markdown');

      const ms = await bot.send('/mystats', { from: PLAYER });
      assert.equal(ms.renders[0].fn, 'renderPlayerCard');
      assert.equal(ms.renders[0].args.length, 3, 'old call: (player, stats, rank)');
      assert.match(ms.sent[0].caption, /^📊 \*Stats for Carl\*/);

      const help = await bot.send('/help', { from: PLAYER });
      assert.match(help.sent[0].text, /^🐕 \*Flappy Bert Commands\*/);
      assert.doesNotMatch(help.sent[0].text, /classic/);

      const st = await bot.send('/start', { from: PLAYER });
      assert.match(st.sent[0].text, /^🐕 \*Welcome to Flappy Bert!\*/);
      const ghost = await bot.send('/start g_7001_55', { from: PLAYER });
      assert.equal(ghost.sent[0].reply_markup.inline_keyboard[0][0].text, '▶ Beat it!');

      const ban = await bot.send('/ban 555', { from: ADMIN });
      assert.equal(ban.sent[0].text, '🚫 Permanently banned *Unknown* (555)\n\nAll scores removed. Future submissions blocked.');
      const unban = await bot.send('/unban 555', { from: ADMIN });
      assert.equal(unban.sent[0].text, '✅ Unbanned *Unknown* (555)');
      assert.deepEqual((await bot.send('/removescores 555', { from: ADMIN })).sent, [], 'no handler before: still silent');

      const classic = await bot.send('/classic', { from: PLAYER });
      assert.equal(classic.sent[0].reply_markup.inline_keyboard[0][0].web_app.url, 'https://play.example.test/game', 'mode off: WEBAPP_URL');
      assert.equal(classic.sent[0].parse_mode, null);
    } finally { await bot.close(); }
  }
  assert.equal(s.seen.length, 0, 'mode off never calls the new server');
  } finally { await s.close(); }
});

test('mode ON: /leaderboard, /tournament, /mystats, /start, /help from the new server; plain text; token never printed', async () => {
  const s = await newServer();
  const bot = await startBot({ NEW_GAME_API_URL: s.origin, NEW_GAME_ADMIN_TOKEN: TOKEN, CLASSIC_WEBAPP_URL: 'https://bot.example.test/game' });
  try {
    const lb = await bot.send('/leaderboard', { from: PLAYER });
    assert.equal(lb.sent.length, 1);
    assert.equal(lb.sent[0].method, 'sendPhoto');
    assert.equal(lb.sent[0].parse_mode, null);
    assert.ok(lb.sent[0].png);
    const [entries, opts] = lb.renders[0].args;
    assert.deepEqual(entries.map(e => [e.first_name, e.best_score, e.telegram_id]), [['Ёжик', 120, 7001], ['Carl', 80, 7003]]);
    assert.equal(opts.scoreOnly, true);
    assert.equal(opts.highlightId, 7003);

    const tn = await bot.send('/tournament', { from: PLAYER });
    assert.equal(tn.renders[0].args[1].name, 'Winter Wonderland');
    assert.deepEqual(tn.renders[0].args[1].prizes, [100, 60, 40, 30, 20]);
    assert.match(tn.sent[0].caption, /^🏟 Winter Wonderland\nSponsored by Radmoors Socks/);
    assert.match(tn.sent[0].caption, /Your rank: #2/);
    assert.equal(tn.sent[0].parse_mode, null);

    const old = await bot.send('/tournament autumn', { from: PLAYER });
    assert.equal(old.renders[0].args[1].name, 'The Autumn Arc', '/tournament <old id> stays on the old DB');
    assert.equal(old.sent[0].parse_mode, 'Markdown');

    const ms = await bot.send('/mystats', { from: PLAYER });
    assert.equal(ms.renders[0].fn, 'renderPlayerCard');
    assert.equal(ms.renders[0].args[0].first_name, 'Carl');
    assert.equal(ms.sent[0].parse_mode, null);

    const st = await bot.send('/start', { from: PLAYER });
    assert.match(st.sent[0].text, /Season 6/);
    assert.match(st.sent[0].text, /Winter Wonderland is live — Sponsored by Radmoors Socks — Prizes: 1st \$100/);
    assert.equal(st.sent[0].parse_mode, null);
    const ghost = await bot.send('/start g_7001_55', { from: PLAYER });
    assert.equal(ghost.sent.length, 1);
    assert.deepEqual(ghost.sent[0].reply_markup.inline_keyboard, [[{ text: '🎮 Play Flappy Bert', web_app: { url: 'https://play.example.test/game' } }]], 'challenge link → plain Play');

    const help = await bot.send('/help', { from: PLAYER });
    assert.match(help.sent[0].text, /\/classic/);
    assert.equal(help.sent[0].parse_mode, null);

    const classic = await bot.send('/classic', { from: PLAYER });
    assert.equal(classic.sent[0].reply_markup.inline_keyboard[0][0].web_app.url, 'https://bot.example.test/game');
    assert.match(classic.sent[0].text, /The Autumn Arc winners/);

    const claim = await bot.send('/claim', { from: PLAYER });
    assert.match(claim.sent[0].text, /prize/i, '/claim answers from the old DB as before');

    for (const r of s.seen) {
      if (r.path.startsWith('/api/admin/')) assert.equal(r.auth, 'Bearer ' + TOKEN);
      else assert.equal(r.auth, null);
    }
    assert.ok(!bot.output().includes(TOKEN), 'the admin token is never printed');
    assert.match(bot.output(), /New-game mode ON/);
  } finally { await bot.close(); await s.close(); }
});

test('mode ON: /ban and /unban update the old DB AND the new server; /removescores hits the new global board; non-admins get nothing', async () => {
  const s = await newServer();
  const bot = await startBot({ NEW_GAME_API_URL: s.origin, NEW_GAME_ADMIN_TOKEN: TOKEN });
  try {
    await bot.send('/start', { from: { id: 4321, first_name: 'Cheater' } }); // makes a classic player row
    assert.deepEqual((await bot.send('/ban 4321', { from: PLAYER })).sent, [], 'non-admin: silent');
    const ban = await bot.send('/ban 4321', { from: ADMIN });
    assert.equal(ban.sent[0].text, '🚫 /ban 4321 (Cheater)\nbanned in classic: yes (all classic scores removed, future submissions blocked)\nbanned in new game: yes');
    assert.equal(ban.sent[0].parse_mode, null);
    const dbFile = path.join(bot.dataDir, 'flappy_bert.db');
    const ro = new Database(dbFile, { readonly: true, fileMustExist: true });
    assert.ok(ro.prepare('SELECT 1 FROM banned_players WHERE telegram_id = ?').get(4321), 'classic DB ban written');
    ro.close();
    const unban = await bot.send('/unban 4321', { from: ADMIN });
    assert.equal(unban.sent[0].text, '✅ /unban 4321 (Cheater)\nunbanned in classic: yes\nunbanned in new game: yes');
    const ro2 = new Database(dbFile, { readonly: true, fileMustExist: true });
    assert.equal(ro2.prepare('SELECT 1 FROM banned_players WHERE telegram_id = ?').get(4321), undefined, 'classic DB ban removed');
    ro2.close();
    const rm = await bot.send('/removescores 4321', { from: ADMIN });
    assert.match(rm.sent[0].text, /^🗑 \/removescores 4321\nnew game: removed from the global board, this week AND all-time/);
    assert.deepEqual(s.seen.map(r => [r.path, r.body]), [
      ['/api/tournaments/featured', null],
      ['/api/admin/ban', { telegramId: 4321, reason: 'banned by admin (bot)' }],
      ['/api/admin/unban', { telegramId: 4321 }],
      ['/api/admin/remove-scores', { telegramId: 4321, board: 'global' }],
    ]);
    s.setDown(true);
    const ban2 = await bot.send('/ban 4321', { from: ADMIN });
    assert.match(ban2.sent[0].text, /banned in classic: yes .*\nbanned in new game: FAILED \(http_503\)$/);
  } finally { await bot.close(); await s.close(); }
});

test('mode ON, new server down: short unavailable reply, no old board rendered, the bot stays up', async () => {
  const s = await newServer();
  const bot = await startBot({ NEW_GAME_API_URL: s.origin, NEW_GAME_ADMIN_TOKEN: TOKEN });
  try {
    s.setDown(true);
    for (const cmd of ['/leaderboard', '/tournament', '/mystats']) {
      const r = await bot.send(cmd, { from: PLAYER });
      assert.deepEqual(r.sent.map(x => [x.method, x.text]), [['sendMessage', ng.UNAVAILABLE_TEXT]], cmd);
      assert.deepEqual(r.renders, [], cmd + ': nothing rendered (no fallback to the old boards)');
      assert.deepEqual(r.rejected, []);
    }
    await s.close();
    s.closed = true;
    const r = await bot.send('/leaderboard', { from: PLAYER });
    assert.equal(r.sent[0].text, ng.UNAVAILABLE_TEXT, 'connection refused → same reply');
    const st = await bot.send('/start', { from: PLAYER });
    assert.match(st.sent[0].text, /Welcome to Flappy Bert — Season 6/, '/start still welcomes');
    assert.equal(bot.exited(), null, 'still running');
    assert.ok(!bot.output().includes(TOKEN));
  } finally { await bot.close(); if (!s.closed) await s.close(); }
});

test('mode ON without CLASSIC_WEBAPP_URL: /classic says it is not configured', async () => {
  const bot = await startBot({ NEW_GAME_API_URL: 'http://127.0.0.1:9', NEW_GAME_ADMIN_TOKEN: TOKEN });
  try {
    const r = await bot.send('/classic', { from: PLAYER });
    assert.equal(r.sent[0].text, ng.CLASSIC_NOT_CONFIGURED_TEXT);
    assert.equal(r.sent[0].reply_markup, null);
  } finally { await bot.close(); }
});
