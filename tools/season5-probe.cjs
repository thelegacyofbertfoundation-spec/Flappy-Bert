// season5-probe.cjs — force the Season 5 dynamics (LASER JEET charge + fire,
// SLOW-MO active, slow-mo token) into a live game frame and prove the render
// loop survives them (a draw exception kills the rAF loop and floods console).
// Also verifies the slow-mo time scale actually dilates world frames.
const { chromium } = require('/opt/facelift/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist',
      '--enable-unsafe-swiftshader', '--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 420, height: 740 } });
  const errors = [];
  const KNOWN_NOISE = /Fetch API cannot load file:/; // no API server under file://
  page.on('console', (m) => {
    if (m.type() === 'error' && !KNOWN_NOISE.test(m.text())) errors.push('console.error: ' + m.text());
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  await page.goto('file:///opt/Flappy-Bert/flappy_bert.html', { waitUntil: 'load' });
  await page.waitForTimeout(1500);

  // Start a run, inject a CHARGING laser at Bert's row + a slow-mo token pipe.
  await page.evaluate(() => {
    startGame();
    G.state = 'playing';
    // Keep Bert alive for the whole probe: pin him mid-air, out of harm's way
    // (gravity/collisions run, but the pin rewrites y before they can kill him).
    window._probePin = setInterval(() => {
      if (G.state === 'playing') {
        G.bert.y = 150; G.bert.vy = 0;
        // Drop any pipe about to intersect the pinned Bert (x ≈ 105) — except
        // a pipe the probe parked on purpose (slow-mo token carrier).
        G.pipes = G.pipes.filter((p) => p._probeKeep || p.x > 220 || p.x + G.pipeWidth < 40);
      }
    }, 30);
    G.enemies.push({
      type: 'laser', homing: false, phase: 'charge', phaseAge: 0,
      x: 360, y: 300, baseY: 300, vx: -0.5, age: 0, size: 16, scale: 1.5,
      amplitude: 0, freq: 0, freq2: 0, amp2: 0, vyDrift: 0,
    });
    if (G.pipes.length === 0) addPipe();
    const p = G.pipes[G.pipes.length - 1];
    p.hasSlowmo = true; p.slowmoCollected = false;
  });
  await page.waitForTimeout(600); // mid-charge: warning line rendering
  await page.screenshot({ path: 'docs/verification/season5/laser-charge.png' });

  // Force the fire phase and screenshot the beam.
  await page.evaluate(() => {
    const l = G.enemies.find((e) => e.type === 'laser');
    if (l) { l.phase = 'fire'; l.phaseAge = 5; l.x = 360; }
    // (Bert is pinned at y=150 — outside the y=300 beam row.)
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: 'docs/verification/season5/laser-fire.png' });

  // Trigger slow-mo through the REAL pickup wiring (move the token onto the
  // pinned Bert so the collection distance check fires), then measure
  // world-frame dilation over 1s of wall time.
  const dilation = await page.evaluate(async () => {
    const p = G.pipes.find((q) => q.hasSlowmo && !q.slowmoCollected) || G.pipes[0];
    p.hasSlowmo = true; p.slowmoCollected = false; p._probeKeep = true;
    p.moving = false; p.moveSpeed = 0;
    // Park the pipe so its WALLS clear the pinned Bert but its token doesn't:
    // gap centered on Bert's y (he's inside the gap, not the wall).
    p.x = G.bert.x - G.pipeWidth / 2;           // token center x = bert.x
    p.gapY = G.bert.y - p.moveOffset - p.gapH / 2; // token center y = bert.y
    await new Promise((r) => setTimeout(r, 200)); // let update() collect it
    const collected = p.slowmoCollected === true;
    const f0 = G.frameCount;
    await new Promise((r) => setTimeout(r, 1000));
    return { collected, frames: G.frameCount - f0, active: G.powerups.slowmo.active };
  });
  await page.screenshot({ path: 'docs/verification/season5/slowmo-active.png' });

  const state = await page.evaluate(() => ({
    gState: G.state,
    laser: (G.enemies.find((e) => e.type === 'laser') || {}).phase || 'gone',
    slowmoPill: document.getElementById('slowmoPill').style.display,
  }));

  console.log('STATE:', JSON.stringify(state));
  console.log('DILATION:', JSON.stringify(dilation),
    '(expect ~36 world frames per wall second at 0.6x, 60 at 1x)');
  console.log('RUNTIME ERRORS:', errors.length ? JSON.stringify(errors, null, 1) : 'NONE');
  const dilationOk = dilation.frames >= 28 && dilation.frames <= 46;
  console.log('dilationOk:', dilationOk);
  await browser.close();
  process.exit(errors.length || !dilationOk ? 2 : 0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
