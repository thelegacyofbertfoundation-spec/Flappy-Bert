#!/usr/bin/env node
// new-game-e2e.cjs — End to end: the REAL new game server (/opt/flappy-bert-mobile, read-only, imported
// as ESM) on a temp data dir in AUTH_MODE=telegram + REPLAY_VERIFY_MODE=enforce with a FAKE bot token and
// an admin token; players signed in with fake-signed initData; real runs flown by the mobile repo's
// autopilot and verified by the server's replay check; then the REAL bot.js (tests/lib/bot-harness.js:
// recording Telegram stub, fake token, no polling, temp DB) is driven with commands and what it sends
// and renders is checked against the server's own public boards.
//
//   node tools/new-game-e2e.cjs [--mobile=/opt/flappy-bert-mobile] [--png-dir=DIR]
//
// Exit 0 = every check passed. Never touches ./flappy_bert.db, never talks to Telegram.

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { startBot } = require('../tests/lib/bot-harness');
const ng = require('../lib/new-game');

const arg = (name, dflt) => {
  const a = process.argv.find(x => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : dflt;
};
const MOBILE = arg('mobile', '/opt/flappy-bert-mobile');
const PNG_DIR = arg('png-dir', null);

const FAKE_BOT_TOKEN = '123456789:FAKE-e2e-bot-token-not-real_000000';
const ADMIN_TOKEN = 'e2e-admin-token-0123456789abcdef-0123456789';
const ADMIN = { id: 900, first_name: 'Admin' };

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${String(err && err.message).split('\n').join('\n       ')}`);
  }
}

function initData({ id, firstName, username = null, authDateS }) {
  const user = JSON.stringify({ id, first_name: firstName, ...(username ? { username } : {}), language_code: 'en' });
  const pairs = [['query_id', 'AAH' + id], ['user', user], ['auth_date', String(authDateS)]];
  const dcs = pairs.slice().sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(FAKE_BOT_TOKEN).digest();
  const hash = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
  return [...pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`), `hash=${hash}`].join('&');
}

function tournamentsJson(clockMs, which) {
  const iso = (ms) => new Date(ms).toISOString();
  const ww = {
    id: 'winter-wonderland-2026', name: 'Winter Wonderland', sponsor: 'Radmoors Socks',
    description: 'Season 6 tournament — Sponsored by Radmoors Socks.', enabled: true, prizePool: '$250 Prize Pool',
    prizes: [100, 60, 40, 30, 20], minRulesVersion: 5, startTime: iso(clockMs - 3600_000), endTime: iso(clockMs + 90 * 86400_000),
  };
  const tester = {
    id: 'tester-round-2026-12', name: 'Tester Round', description: 'practice board, no prizes', enabled: true, minRulesVersion: 5,
    startTime: iso(clockMs - 3600_000), endTime: iso(clockMs + 5 * 86400_000),
  };
  return { testingMode: false, tournaments: which === 'tester' ? [tester] : [ww] };
}

async function main() {
  const imp = (rel) => import(pathToFileURL(path.join(MOBILE, rel)).href);
  const { createAppServer, NO_RATE_LIMITS } = await imp('server/index.mjs');
  const { flyHonestRun } = await imp('tests/autopilot.mjs');
  const { encodeInputs } = await imp('src/shared/sim/input-codec.mjs');
  const { SIM_VERSION } = await imp('src/shared/sim/index.mjs');
  const { ticksToMs } = await imp('server/verify-run.mjs');
  const { SCORE_LIMITS } = await imp('src/shared/score-validation.mjs');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flappy-newgame-e2e-'));
  let t = Date.now();
  const clock = () => t;
  const tournamentsPath = path.join(dataDir, 'tournaments.json');
  fs.writeFileSync(tournamentsPath, JSON.stringify(tournamentsJson(t, 'ww')));
  const app = createAppServer({
    dataDir, tournamentsPath, verifyMode: 'enforce', authMode: 'telegram', telegramBotToken: FAKE_BOT_TOKEN,
    adminToken: ADMIN_TOKEN, now: clock, retention: null, log: () => {}, rateLimits: NO_RATE_LIMITS,
  });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  console.log(`new server: ${base} (telegram + ${app.mode}), data ${dataDir}`);

  const request = async (p, { method = 'POST', token = null, body, headers = {} } = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text };
  };
  const signIn = async (user) => {
    const r = await request('/api/auth/telegram', { body: { initData: initData({ ...user, authDateS: Math.floor(t / 1000) - 30 }) } });
    assert.equal(r.status, 200, r.text);
    return r.json.deviceToken;
  };
  /** A real honest run: session from the server, flown by the autopilot, time passes, submitted, verified. */
  const play = async (token, board, targetScore) => {
    const ses = await request('/api/session', { token, body: { board, upgrades: [], playfieldH: 660, simVersion: SIM_VERSION } });
    assert.equal(ses.status, 200, ses.text);
    const run = flyHonestRun({ seed: ses.json.seed, upgrades: [], playfieldH: 660, readyBob: 0, targetScore });
    t += Math.ceil((run.ticks * 1000) / 60) + 3000;
    const path_ = board === 'global' ? '/api/score' : `/api/tournament/${board}/score`;
    const res = await request(path_, {
      token,
      headers: { 'X-Session-Id': ses.json.sessionId },
      body: {
        sessionId: ses.json.sessionId, score: run.score, level: run.level,
        durationMs: Math.max(SCORE_LIMITS.MIN_RUN_DURATION_MS, ticksToMs(run.ticks)),
        inputs: encodeInputs(run.inputs), ticks: run.ticks, readyBob: run.readyBob,
      },
    });
    assert.equal(res.status, 200, res.text);
    return run.score;
  };
  const publicBoard = async (p) => (await request(p, { method: 'GET' })).json.entries.map(e => [e.callsign, e.score]);

  // ── players: a non-ASCII name, a 24-code-point name (with an emoji), a plain one, a Markdown-hostile one
  const NAME24 = 'Wolfgang 🐕 Amadeus Bertr';
  assert.equal(Array.from(NAME24).length, 24);
  const P = {
    yo: { id: 7001, firstName: 'Ёжик Бертович' },
    long: { id: 7002, firstName: NAME24 },
    carl: { id: 7003, firstName: 'Carl' },
    md: { id: 7004, firstName: '*Bold* _x_ [y](z)' },
  };
  const targets = { yo: 34, long: 24, carl: 16, md: 8 };
  const scores = {};
  // So that a command reading the WRONG board is caught, the three boards differ: "Old Timer" plays a
  // global run, then the clock moves 8 days (a later ISO week): he is on the all-time board (and on the
  // tournament, which was active) but not on this week's; "Cup Only" plays only the tournament.
  const OLD = { id: 7009, firstName: 'Old Timer' };
  const CUP = { id: 7010, firstName: 'Cup Only' };
  const oldScore = await play(await signIn(OLD), 'global', 40);
  t += 8 * 86400_000;
  for (const [k, u] of Object.entries(P)) {
    const token = await signIn(u);
    scores[k] = { global: await play(token, 'global', targets[k]), ww: await play(token, 'winter-wonderland-2026', targets[k] - 2) };
  }
  const cupScore = await play(await signIn(CUP), 'winter-wonderland-2026', 18);
  console.log('verified runs:', JSON.stringify({ ...scores, oldTimer: oldScore, cupOnly: cupScore }));
  const byScore = (a, b) => b[1] - a[1];
  const expectedGlobal = Object.entries(P).map(([k, u]) => [u.firstName, scores[k].global]).sort(byScore);
  const expectedAllTime = [[OLD.firstName, oldScore], ...expectedGlobal].sort(byScore);
  // A global run during an active tournament also counts on that tournament (server/index.mjs, /api/score
  // passes the active tournament's window), so a player's tournament best is the better of both runs.
  const wwBest = (k) => Math.max(scores[k].global, scores[k].ww);
  const expectedWW = [...Object.entries(P).map(([k, u]) => [u.firstName, wwBest(k)]), [OLD.firstName, oldScore], [CUP.firstName, cupScore]].sort(byScore);

  // ── the bot, in new-game mode, pointed at this server
  const pngDir = PNG_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'flappy-newgame-png-'));
  fs.mkdirSync(pngDir, { recursive: true });
  // The bot caches reads for 30 s; phases that change the server under it start a fresh bot.
  const botEnv = { NEW_GAME_API_URL: base, NEW_GAME_ADMIN_TOKEN: ADMIN_TOKEN, CLASSIC_WEBAPP_URL: 'https://bot.example.test/game' };
  let botNo = 0;
  const allBots = [];
  const freshBot = async () => {
    const dir = path.join(pngDir, `bot${++botNo}`);
    fs.mkdirSync(dir, { recursive: true });
    const b = await startBot(botEnv, { pngDir: dir });
    allBots.push(b);
    return b;
  };
  let bot = await freshBot();
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const as = (u) => ({ from: { id: u.id, first_name: u.firstName } });
  const cardNames = (entries) => entries.map(e => [e.first_name, e.best_score]);
  const fit = (rows, max) => rows.map(([n, s]) => [ng.fitName(n, max), s]);
  const saved = [];

  try {
    await check('public boards = the verified runs, best first; weekly, all-time and tournament all differ', async () => {
      assert.deepEqual(await publicBoard('/api/leaderboard?scope=weekly'), expectedGlobal);
      assert.deepEqual(await publicBoard('/api/leaderboard?scope=alltime'), expectedAllTime);
      assert.deepEqual(await publicBoard('/api/tournament/winter-wonderland-2026'), expectedWW);
      const k = (rows) => JSON.stringify(rows);
      assert.ok(k(expectedGlobal) !== k(expectedAllTime) && k(expectedGlobal) !== k(expectedWW) && k(expectedAllTime) !== k(expectedWW));
    });

    await check('/leaderboard: card rows = the server\'s weekly board (names, scores, order), caller highlighted, plain caption', async () => {
      const r = await bot.send('/leaderboard', as(P.carl));
      assert.equal(r.sent.length, 1);
      const [entries, opts] = r.renders[0].args;
      assert.deepEqual(cardNames(entries), fit(await publicBoard('/api/leaderboard?scope=weekly'), 18));
      assert.deepEqual(cardNames(entries), fit(expectedGlobal, 18));
      assert.equal(opts.highlightId, P.carl.id);
      assert.equal(entries.find(e => e.telegram_id === P.carl.id).first_name, 'Carl');
      assert.equal(r.sent[0].parse_mode, null);
      assert.ok(r.sent[0].png);
      saved.push(['leaderboard (Carl highlighted)', r.sent[0].file]);
    });

    await check('/tournament: Winter Wonderland from the featured endpoint, prizes + sponsor, rows = the tournament board', async () => {
      const featured = (await request('/api/tournaments/featured', { method: 'GET' })).json.tournament;
      const r = await bot.send('/tournament', as(P.long));
      const [entries, opts] = r.renders[0].args;
      assert.equal(opts.name, featured.name);
      assert.equal(opts.sponsor, featured.sponsor);
      assert.deepEqual(opts.prizes, featured.prizes);
      assert.match(opts.status, /LIVE — Ends in 89d/); // the bot's own (real) clock; the server's fake clock moved 8 days
      assert.deepEqual(entries.map(e => e.best_score), expectedWW.map(x => x[1]));
      assert.deepEqual(cardNames(entries), expectedWW.map(([n, s], i) => [ng.fitName(n, (i < 5 ? 14 : 18) - (n === NAME24 ? 2 : 0)), s]));
      assert.equal(opts.scoreOnly, true);
      const rank = expectedWW.findIndex(x => x[0] === NAME24) + 1;
      assert.match(r.sent[0].caption, new RegExp(`^🏟 Winter Wonderland\\nSponsored by Radmoors Socks\\n\\n🔴 LIVE[^\\n]*\\n🏅 Your rank: #${rank}\\n\\nPrizes: 1st \\$100 · 2nd \\$60 · 3rd \\$40 · 4th \\$30 · 5th \\$20`));
      saved.push(['tournament Winter Wonderland (24-cp name highlighted)', r.sent[0].file]);
    });

    await check('/mystats: a known player gets their bests and ranks; an unknown id gets "no scores yet"', async () => {
      const r = await bot.send('/mystats', as(P.yo));
      const [player, , , opts] = r.renders[0].args;
      assert.equal(player.first_name, 'Ёжик Бертович');
      const cells = Object.fromEntries(opts.cells.map(c => [c.label, c.value]));
      const wr = expectedGlobal.findIndex(x => x[0] === P.yo.firstName) + 1;
      const ar = expectedAllTime.findIndex(x => x[0] === P.yo.firstName) + 1;
      const tr = expectedWW.findIndex(x => x[0] === P.yo.firstName) + 1;
      assert.notEqual(wr, ar, 'weekly and all-time ranks differ (Old Timer)');
      assert.deepEqual(cells, {
        'WEEKLY BEST': scores.yo.global, 'WEEKLY RANK': `#${wr}`, 'ALL-TIME BEST': scores.yo.global, 'ALL-TIME RANK': `#${ar}`,
        'TOURNAMENT BEST': wwBest('yo'), 'TOURNAMENT RANK': `#${tr}`,
      });
      assert.match(r.sent[0].caption, new RegExp(`^📊 Stats for Ёжик Бертович\\n🏅 Weekly Rank: #${wr}`));
      saved.push(['mystats Ёжик', r.sent[0].file]);
      const u = await bot.send('/mystats', { from: { id: 999999, first_name: 'Nobody' } });
      assert.deepEqual(u.sent.map(s => s.text), [ng.MYSTATS_NONE_TEXT]);
      assert.deepEqual(u.renders, []);
    });

    await check('/mystats: a 24-code-point name (with an emoji) reaches the player card whole', async () => {
      const r = await bot.send('/mystats', as(P.long));
      assert.equal(r.renders[0].args[0].first_name, NAME24);
      assert.match(r.sent[0].caption, new RegExp(`^📊 Stats for ${NAME24}\n`));
      saved.push(['mystats 24-code-point name', r.sent[0].file]);
    });

    await check('/mystats: Markdown characters in a name are sent as plain text (no parse_mode)', async () => {
      const r = await bot.send('/mystats', as(P.md));
      assert.equal(r.sent[0].parse_mode, null);
      assert.match(r.sent[0].caption, /^📊 Stats for \*Bold\* _x_ \[y\]\(z\)\n/);
    });

    await check('/ban: banned on the new server too; the player disappears from what the bot shows; /unban brings them back', async () => {
      const ban = await bot.send(`/ban ${P.long.id}`, { from: ADMIN });
      assert.match(ban.sent[0].text, /\nbanned in classic: yes .*\nbanned in new game: yes\n⚠️ This also removed their classic scores, incl\. The Autumn Arc/);
      const player = await request(`/api/admin/player?telegramId=${P.long.id}`, { method: 'GET', token: ADMIN_TOKEN });
      assert.ok(player.json.ban, 'server has the ban');
      const lb = await bot.send('/leaderboard', as(P.carl));
      assert.ok(!lb.renders[0].args[0].some(e => e.telegram_id === P.long.id), 'gone from /leaderboard');
      assert.equal(lb.renders[0].args[0].length, 3);
      const tn = await bot.send('/tournament', as(P.carl));
      assert.ok(!tn.renders[0].args[0].some(e => e.telegram_id === P.long.id), 'gone from /tournament');
      await sleep(5100); // the per-user /mystats cooldown since the 24-code-point check
      const ms = await bot.send('/mystats', as(P.long));
      assert.deepEqual(ms.sent.map(s => s.text), [ng.MYSTATS_BANNED_TEXT]);
      const unban = await bot.send(`/unban ${P.long.id}`, { from: ADMIN });
      assert.match(unban.sent[0].text, /\nunbanned in classic: yes\nunbanned in new game: yes$/);
      const lb2 = await bot.send('/leaderboard', as(P.carl));
      assert.deepEqual(cardNames(lb2.renders[0].args[0]), fit(expectedGlobal, 18), 'back, same place');
    });

    await check('/removescores: removes only that player from the global board (weekly + all-time); others and the tournament untouched', async () => {
      const before = await publicBoard(`/api/tournament/winter-wonderland-2026`);
      const r = await bot.send(`/removescores ${P.carl.id}`, { from: ADMIN });
      assert.match(r.sent[0].text, /^🗑 \/removescores 7003\nnew game: removed from the global board, this week AND all-time \(1 score row\(s\), 1 all-time best row\(s\)\)/);
      const lb = await bot.send('/leaderboard', as(P.yo));
      assert.deepEqual(cardNames(lb.renders[0].args[0]), fit(expectedGlobal.filter(x => x[0] !== 'Carl'), 18));
      assert.deepEqual(await publicBoard('/api/leaderboard?scope=alltime'), expectedAllTime.filter(x => x[0] !== 'Carl'), 'gone from all-time too, others unchanged');
      assert.deepEqual(await publicBoard(`/api/tournament/winter-wonderland-2026`), before, 'tournament board untouched');
      const missing = await bot.send('/removescores 31337', { from: ADMIN });
      assert.match(missing.sent[0].text, /no player with that Telegram id/);
    });

    await check('/start: Season 6 welcome with the live tournament from the server, plain Play button (also for a challenge link)', async () => {
      const r = await bot.send('/start g_7001_30', as(P.yo));
      assert.equal(r.sent.length, 1);
      assert.match(r.sent[0].text, /^🐕 Welcome to Flappy Bert — Season 6!\n\nHey Ёжик Бертович!/);
      assert.match(r.sent[0].text, /🏟 Winter Wonderland is live — Sponsored by Radmoors Socks — Prizes: 1st \$100/);
      assert.equal(r.sent[0].reply_markup.inline_keyboard[0][0].text, '🎮 Play Flappy Bert');
    });

    await check('a prize-free featured tournament (Tester Round): no "$", no sponsor on card or caption or welcome', async () => {
      fs.writeFileSync(tournamentsPath, JSON.stringify(tournamentsJson(t, 'tester')));
      await bot.close();
      bot = await freshBot(); // the old bot would serve the cached featured tournament for up to 30 s
      const tok = await signIn(P.yo);
      await play(tok, 'tester-round-2026-12', 10);
      const r = await bot.send('/tournament', as(P.yo));
      const opts = r.renders[0].args[1];
      assert.equal(opts.name, 'Tester Round');
      assert.equal(opts.prizes, null);
      assert.equal(opts.sponsor, null);
      assert.doesNotMatch(r.sent[0].caption, /\$|Sponsored/);
      assert.match(r.sent[0].caption, /No prizes · practice board/);
      const st = await bot.send('/start', as(P.yo));
      assert.doesNotMatch(st.sent[0].text, /\$|Sponsored/);
      saved.push(['tournament Tester Round (prize-free)', r.sent[0].file]);
    });

    await check('the admin token never appears in anything the bot printed or sent', async () => {
      for (const b of allBots) assert.ok(!b.output().includes(ADMIN_TOKEN));
    });

    await check('new server stopped: /leaderboard, /tournament, /mystats → the short unavailable reply, nothing rendered, bot alive', async () => {
      await app.shutdown({ graceMs: 100 });
      app.server.closeAllConnections?.();
      await bot.close();
      bot = await freshBot(); // nothing cached: every read must go upstream and fail
      for (const cmd of ['/leaderboard', '/tournament', '/mystats']) {
        const r = await bot.send(cmd, as(P.yo));
        assert.deepEqual(r.sent.map(s => s.text), [ng.UNAVAILABLE_TEXT], cmd);
        assert.deepEqual(r.renders, [], cmd);
      }
      const ban = await bot.send(`/ban ${P.md.id}`, { from: ADMIN });
      assert.match(ban.sent[0].text, /banned in new game: FAILED \(unreachable\)\n⚠️/);
      assert.equal(bot.exited(), null);
    });
  } finally {
    await bot.close();
    try { await app.shutdown({ graceMs: 100 }); } catch {}
  }

  console.log('\nrendered cards:');
  for (const [label, file] of saved) console.log(`  ${label}: ${file}`);
  console.log(`\nNew-game e2e: ${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((err) => { console.error('e2e crashed:', err && err.stack ? err.stack : err); process.exit(1); });
