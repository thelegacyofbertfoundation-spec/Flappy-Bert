// season5-art-shots.cjs — capture live gameplay at each day-cycle band (and a
// crossfade point) for the art-judging loop. Overrides computeTimeOfDay (a
// mutable function binding) to park the cycle; everything else is the real
// render path.
const { chromium } = require('/opt/facelift/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist',
      '--enable-unsafe-swiftshader', '--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 420, height: 740 } });
  const errors = [];
  const KNOWN_NOISE = /Fetch API cannot load file:/;
  page.on('console', (m) => {
    if (m.type() === 'error' && !KNOWN_NOISE.test(m.text())) errors.push('console.error: ' + m.text());
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  // Serve over real HTTP (Codex round 2026-08-31: a file:// load neither
  // exercises HTTP delivery of the enlarged payload nor can it fail the way
  // the deployed /game does).
  const http = require('http');
  const fs = require('fs');
  const server = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.end(fs.readFileSync('/opt/Flappy-Bert/flappy_bert.html'));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  await page.goto(`http://127.0.0.1:${port}/game`, { waitUntil: 'load' });
  await page.waitForTimeout(1800);

  const artState = await page.evaluate(() => ({
    world: s5WorldReady(),
    grounds: s5Ready('night_ground') && s5Ready('dusk_ground') && s5Ready('day_ground'),
    cap: s5Ready('pipe_cap'),
    laser: plReady('laser'), slowmo: plReady('slowmo'),
  }));

  await page.evaluate(() => {
    startGame();
    G.state = 'playing';
    hideAllOverlays();
    window._probePin = setInterval(() => {
      if (G.state === 'playing') { G.bert.y = 200; G.bert.vy = 0; G.pipes.forEach(p => { if (p.x < 220 && p.x + G.pipeWidth > 40) p.gapY = 140; }); }
    }, 30);
  });
  await page.waitForTimeout(1200); // let pipes scroll in

  for (const [name, t] of [['night', 0], ['dusk', 0.5], ['day', 1], ['crossfade', 0.5 - 0.15]]) {
    await page.evaluate((tv) => { computeTimeOfDay = () => tv; }, t);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `docs/verification/season5/art/ingame-${name}.png` });
  }

  console.log('ART STATE:', JSON.stringify(artState));
  console.log('RUNTIME ERRORS:', errors.length ? JSON.stringify(errors, null, 1) : 'NONE');
  await browser.close();
  server.close();
  // EVERY readiness key must hold — a missing ground/cap/laser/slowmo asset
  // is a failure, not a footnote (Codex round 2026-08-31).
  const allReady = Object.values(artState).every(Boolean);
  if (!allReady) console.log('READINESS FAILURE:', JSON.stringify(artState));
  process.exit(errors.length || !allReady ? 2 : 0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
