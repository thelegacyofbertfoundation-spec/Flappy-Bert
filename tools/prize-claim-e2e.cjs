// End-to-end check of prize claim codes against the REAL bot.js server (fake
// bot token, temp DB, temp tournaments file) and the REAL game HTML in Chromium.
// Covers what the unit tests cannot: the HTTP route's 403s for unsigned /
// forged / tampered / stale identity, body-identity being ignored, the claim
// route's own rate-limit budget, no code in any public endpoint, and the
// winner / non-winner / outside-Telegram screens (incl. a 360x640 phone and
// the copy button). Never touches ./flappy_bert.db or the network beyond
// localhost. Needs Playwright from /opt/facelift (same as browser-smoke.cjs).
// usage: node tools/prize-claim-e2e.cjs [screenshotDir]   (exit 0 = all pass)
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('/opt/facelift/node_modules/playwright');

const REPO = '/opt/Flappy-Bert';
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'flappy-claim-shots-'));
fs.mkdirSync(OUT, { recursive: true });
const PORT = 4998;
const BASE = 'http://127.0.0.1:' + PORT;
const TOKEN = '123456:FAKE-local-e2e-token';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'flappy-claim-e2e-'));

// Real config, with every date shifted so the Autumn Arc has ALREADY ended.
const cfg = JSON.parse(fs.readFileSync(path.join(REPO, 'tournaments.json'), 'utf8'));
const autumn = cfg.find(t => t.id === 'autumn-arc-2026');
autumn.startTime = '2026-08-01T00:00:00Z';
autumn.endTime = '2026-11-01T00:00:00Z';
const cfgFile = path.join(TMP, 'tournaments.json');
fs.writeFileSync(cfgFile, JSON.stringify(cfg));

// Seed the temp DB through the real db.js.
process.env.FLAPPY_DATA_DIR = TMP;
const db = require(path.join(REPO, 'db.js'));
const dbh = db.init();
for (const t of cfg) db.createTournament(t.id, t.name, t.sponsor, t.startTime, t.endTime);
const PLAYERS = [[7001, 'Kai', 500], [7002, 'Mina', 412], [7003, 'Otto', 388], [7004, 'Rue', 301], [7005, 'Sol', 240], [7006, 'Tam', 199], [7007, 'Uma', 120]];
for (const [id, name, score] of PLAYERS) {
  db.upsertPlayer(id, name, null);
  dbh.prepare("INSERT INTO tournament_scores (tournament_id, telegram_id, score, level, played_at) VALUES ('autumn-arc-2026', ?, ?, 5, '2026-10-10 10:00:00')").run(id, score);
}
dbh.close();

function initData(user, token = TOKEN, ageS = 10) {
  const p = new URLSearchParams();
  p.set('auth_date', String(Math.floor(Date.now() / 1000) - ageS));
  p.set('query_id', 'AAE2e');
  p.set('user', JSON.stringify(user));
  const dcs = [...p.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  p.set('hash', crypto.createHmac('sha256', secret).update(dcs).digest('hex'));
  return p.toString();
}
const post = async (body) => {
  const r = await fetch(BASE + '/api/prize-claims', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};

const results = [];
let failed = 0;
function check(name, ok, detail) {
  if (!ok) failed++;
  results.push({ check: name, ok: !!ok, detail });
}

(async () => {
  const srv = spawn('node', ['bot.js'], { cwd: REPO, env: { ...process.env, FLAPPY_DATA_DIR: TMP, FLAPPY_TOURNAMENTS_FILE: cfgFile, BOT_TOKEN: TOKEN, PORT: String(PORT), WEBAPP_URL: BASE + '/game', ADMIN_IDS: '' } });
  let log = '';
  srv.stdout.on('data', d => { log += d; });
  srv.stderr.on('data', d => { log += d; });
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/api/tournaments')).ok) break; } catch (e) {} await new Promise(r => setTimeout(r, 250)); }

    // ── HTTP ──
    const kai = await post({ init_data: initData({ id: 7001, first_name: 'Kai' }) });
    check('winner #1 gets one claim', kai.status === 200 && kai.json.claims.length === 1, kai.json);
    const c1 = kai.json.claims[0] || {};
    check('claim fields', c1.rank === 1 && c1.prize === 100 && c1.xHandle === '@bertcoincto' && /^BERT-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(c1.code) && /first few weeks of December/.test(c1.payoutNote) && c1.tournament_name === 'The Autumn Arc', c1);
    const kai2 = await post({ init_data: initData({ id: 7001, first_name: 'Kai' }) });
    check('same code on a second request', kai2.json.claims[0].code === c1.code);
    const codes = new Set([c1.code]);
    for (const [id, name, , ] of PLAYERS.slice(1, 5)) {
      const r = await post({ init_data: initData({ id, first_name: name }) });
      codes.add(r.json.claims[0] && r.json.claims[0].code);
    }
    check('five winners, five different codes', codes.size === 5 && !codes.has(undefined), [...codes]);
    const tam = await post({ init_data: initData({ id: 7006, first_name: 'Tam' }) });
    check('6th place gets no claim', tam.status === 200 && tam.json.claims.length === 0, tam.json);
    const spoof = await post({ init_data: initData({ id: 7006, first_name: 'Tam' }), telegram_id: 7001, user: { id: 7001 } });
    check('body-supplied identity is ignored', spoof.status === 200 && spoof.json.claims.length === 0, spoof.json);
    const none = await post({});
    check('no init_data → 403, no claims', none.status === 403 && !(none.json && none.json.claims), none);
    const forged = await post({ init_data: initData({ id: 7001, first_name: 'Kai' }, '999:WRONG-token') });
    check('initData signed with another token → 403', forged.status === 403, forged);
    const tampered = await post({ init_data: initData({ id: 7002, first_name: 'Mina' }).replace('7002', '7001') });
    check('tampered user id → 403', tampered.status === 403, tampered);
    const stale = await post({ init_data: initData({ id: 7001, first_name: 'Kai' }, TOKEN, 25 * 3600) });
    check('initData older than 24h → 403', stale.status === 403, stale);
    const pub =await (await fetch(BASE + '/api/tournament/autumn-arc-2026')).text();
    const pubAll = pub + await (await fetch(BASE + '/api/tournaments')).text() + await (await fetch(BASE + '/api/tournaments/featured')).text() + await (await fetch(BASE + '/api/leaderboard')).text();
    check('no public endpoint leaks a code', ![...codes].some(c => pubAll.includes(c)) && !/BERT-[0-9A-Z]{4}-/.test(pubAll));

    // ── Browser: the real game, with Telegram stubbed per player ──
    const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--no-sandbox'] });
    async function play(label, user, viewport) {
      const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      const idata = user ? initData(user) : '';
      await page.route(/telegram\.org/, r => r.fulfill({ status: 200, contentType: 'application/javascript', body: user
        ? `window.Telegram={WebApp:new Proxy({initData:${JSON.stringify(idata)},initDataUnsafe:{user:${JSON.stringify(user)}}},{get:(t,k)=>k in t?t[k]:(()=>{})})};`
        : '' }));
      await page.goto(BASE + '/game', { waitUntil: 'load' });
      await page.waitForTimeout(2500);
      await page.evaluate(() => { document.querySelectorAll('button').forEach(b => { if (/CLAIM$/.test(b.textContent.trim()) && b.offsetParent) b.click(); }); });
      await page.waitForTimeout(1200);
      const menu = await page.evaluate(() => {
        const vis = (id) => { const e = document.getElementById(id); return !!e && getComputedStyle(e).display !== 'none'; };
        const m = document.getElementById('menuOverlay');
        const kids = [...m.querySelectorAll('button, #appSoonNote')].filter(e => e.offsetParent).map(e => e.getBoundingClientRect());
        return { claimBtn: vis('prizeClaimBtn'), note: vis('appSoonNote'),
          top: Math.round(Math.min(...kids.map(r => r.top))), bottom: Math.round(Math.max(...kids.map(r => r.bottom))), vh: innerHeight,
          overflowX: document.documentElement.scrollWidth > innerWidth };
      });
      await page.screenshot({ path: `${OUT}/claim-${label}-menu.png` });
      let ov = null;
      // The button pulses (CSS scale), which Playwright's click treats as "not stable" — dispatch a real DOM click instead.
      if (menu.claimBtn) await page.evaluate(() => document.getElementById('prizeClaimBtn').click()); else await page.evaluate(() => showTournament());
      await page.waitForTimeout(700);
      ov = await page.evaluate(() => {
        const s = document.getElementById('prizeClaimSection');
        const vis = getComputedStyle(s).display !== 'none';
        const code = s.querySelector('.prize-claim-code');
        const sr = s.getBoundingClientRect();
        const inside = [...s.querySelectorAll('*')].every(e => { const r = e.getBoundingClientRect(); return r.left >= sr.left - 1 && r.right <= sr.right + 1; });
        const panel = s.closest('.shop-panel').getBoundingClientRect();
        return { vis, text: s.innerText.replace(/\s+/g, ' ').trim(), code: code ? code.textContent : null, inside,
          codeOverflow: code ? code.scrollWidth > code.clientWidth : null, panelBottom: Math.round(panel.bottom), vh: innerHeight,
          paused: getComputedStyle(document.getElementById('tournamentSectionPaused')).display !== 'none',
          pastCount: document.getElementById('tournamentPastBody').children.length };
      });
      await page.screenshot({ path: `${OUT}/claim-${label}-overlay.png` });
      let copied = null;
      if (ov.vis) {
        await page.click('#prizeClaimSection button');
        await page.waitForTimeout(300);
        copied = { btn: await page.textContent('#prizeClaimSection button'), clip: await page.evaluate(() => navigator.clipboard.readText().catch(e => 'ERR ' + e.message)) };
      }
      await ctx.close();
      return { menu, ov, copied, errors };
    }
    const w = await play('winner2', { id: 7002, first_name: 'Mina' }, { width: 390, height: 844 });
    check('winner sees the CLAIM YOUR PRIZE button on the menu', w.menu.claimBtn && w.menu.note && !w.menu.overflowX && w.errors.length === 0, w.menu);
    check('winner overlay shows their own code + instructions', w.ov.vis && codes.has(w.ov.code) && /YOU FINISHED #2 — \$60 PRIZE!/.test(w.ov.text) && /SEND THIS CODE IN A DM TO @bertcoincto ON X\./.test(w.ov.text) && /PAID OUT WITHIN THE FIRST FEW WEEKS OF DECEMBER/.test(w.ov.text) && w.ov.inside && !w.ov.codeOverflow && w.ov.paused && w.ov.pastCount === 5, w.ov);
    check('COPY CODE puts the code on the clipboard', w.copied && w.copied.clip === w.ov.code && /COPIED/.test(w.copied.btn), w.copied);
    const small = await play('winner5-small', { id: 7005, first_name: 'Sol' }, { width: 360, height: 640 });
    check('small phone (360x640): button on screen, card fits, code not clipped', small.menu.claimBtn && small.menu.top >= 0 && small.menu.bottom <= small.menu.vh && small.ov.vis && small.ov.inside && !small.ov.codeOverflow && /#5 — \$20/.test(small.ov.text) && small.errors.length === 0, { menu: small.menu, ov: small.ov, errors: small.errors });
    const l = await play('nonwinner', { id: 7006, first_name: 'Tam' }, { width: 390, height: 844 });
    check('non-winner: no button, no code card, notice + past boards still there', !l.menu.claimBtn && l.menu.note && !l.ov.vis && l.ov.code === null && l.ov.paused && l.ov.pastCount === 5 && l.errors.length === 0, { menu: l.menu, ov: l.ov, errors: l.errors });
    const anon = await play('no-telegram', null, { width: 390, height: 844 });
    check('opened outside Telegram: no button, no code, no errors', !anon.menu.claimBtn && !anon.ov.vis && anon.errors.length === 0, { menu: anon.menu, errors: anon.errors });
    await browser.close();

    // ── Rate limiting (last: it deliberately exhausts the claim budget) ──
    // The claim lookup has its OWN per-IP budget; a burst of them must not eat
    // the shared counter that session/score submits are limited by (10/min).
    const burst = [];
    for (let i = 0; i < 25; i++) burst.push((await post({ init_data: initData({ id: 7006, first_name: 'Tam' }) })).status);
    check('claim route is rate-limited (25 in a row → 200s then 429s)', burst[0] === 200 && burst[24] === 429 && burst.filter(s => s === 200).length <= 20, burst.join(','));
    const unsignedWhileLimited = await post({});
    check('limited before any identity work (unsigned → 429, not 403)', unsignedWhileLimited.status === 429, unsignedWhileLimited.status);
    const sess = await fetch(BASE + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ init_data: initData({ id: 7006, first_name: 'Tam' }) }) });
    check('an exhausted claim budget does NOT block starting a game', sess.status === 200, sess.status);
    check('server logged no errors', !/error/i.test(log.replace(/polling[^\n]*/gi, '')), log.split('\n').filter(l => /error/i.test(l) && !/polling/i.test(l)).slice(0, 5));
  } finally {
    srv.kill();
  }
  for (const r of results) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.check + (r.ok ? '' : '  ' + JSON.stringify(r.detail)));
  console.log(`checks: ${results.length}, failed: ${failed}`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('E2E CRASH', e); process.exit(2); });
