// browser-smoke.cjs — boot the real game in headless chromium (SwiftShader, no GPU),
// capture runtime errors (the new draw code runs every frame, so a bug floods console),
// verify sprites loaded, and screenshot a live gameplay state.
const { chromium } = require('/opt/facelift/node_modules/playwright');
const fs = require('fs');
const path = require('path');

const outputDir = process.env.FLAPPY_SMOKE_DIR || 'docs/verification/pixellab-flappy';
fs.mkdirSync(outputDir, { recursive: true });
const smokeSkin = process.env.FLAPPY_SMOKE_SKIN || '';
const shotSuffix = smokeSkin ? `-${smokeSkin}` : '';
const viewportMatch = /^(\d+)x(\d+)$/.exec(process.env.FLAPPY_SMOKE_VIEWPORT || '420x740');
if (!viewportMatch) throw new Error('FLAPPY_SMOKE_VIEWPORT must look like 1280x800');
const viewport = { width: Number(viewportMatch[1]), height: Number(viewportMatch[2]) };

(async () => {
  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist',
      '--enable-unsafe-swiftshader', '--no-sandbox'],
  });
  const page = await browser.newPage({ viewport });
  const errors = [];
  const expectedWarnings = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const message = 'console.error: ' + m.text();
    // The smoke opens a local file with no application server. API fetches are
    // expected to fail there; graphics/decode/runtime errors are still fatal.
    if (message.includes('Fetch API cannot load file:///api/')) expectedWarnings.push(message);
    else errors.push(message);
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  await page.goto('file:///opt/Flappy-Bert/flappy_bert.html', { waitUntil: 'load' });
  if (smokeSkin) {
    await page.evaluate((id) => {
      const skin = SKINS.find((entry) => entry.id === id && entry.sprite);
      if (!skin) throw new Error(`unknown premium smoke skin: ${id}`);
      G.equippedSkin = id;
    }, smokeSkin);
  }
  await page.waitForTimeout(2500);

  const state = await page.evaluate(() => {
    const r = {};
    try { r.flapReady = (typeof bertFlapReady === 'function') ? bertFlapReady() : 'no-fn'; } catch (e) { r.flapErr = e.message; }
    try {
      r.flapFrames = Array.isArray(bertFlapFrames) ? bertFlapFrames.length : 'no-array';
      r.flapDimensions = Array.isArray(bertFlapFrames)
        ? bertFlapFrames.map((im) => [im.naturalWidth, im.naturalHeight])
        : 'no-array';
    } catch (e) { r.flapDimensionsErr = e.message; }
    try { r.sprites = Object.fromEntries(Object.keys(PL_SPR).map((k) => [k, plReady(k)])); } catch (e) { r.sprErr = e.message; }
    try {
      r.equippedSkin = G.equippedSkin;
      r.skinFrames = Object.fromEntries(Object.entries(SKIN_FRAMES).map(([id, frames]) => [id, {
        ready: skinFramesReady(id),
        count: frames.length,
        dimensions: frames.map((im) => [im.naturalWidth, im.naturalHeight]),
      }]));
    } catch (e) { r.skinFramesErr = e.message; }
    try { r.gState = (typeof G !== 'undefined') ? G.state : 'no-G'; } catch (e) { r.gErr = e.message; }
    try { r.landscapeWarningDisplay = getComputedStyle(document.getElementById('landscapeWarning')).display; } catch (e) { r.warningErr = e.message; }
    try {
      const nav = performance.getEntriesByType('navigation')[0];
      r.domCompleteMs = nav ? Math.round(nav.domComplete) : null;
    } catch (e) { r.navErr = e.message; }
    return r;
  });
  if (state.landscapeWarningDisplay !== 'none') {
    errors.push(`rotate wall unexpectedly visible at ${viewport.width}x${viewport.height}`);
  }
  await page.screenshot({ path: path.join(outputDir, `browser-menu${shotSuffix}.png`) });

  // Force a gameplay frame with enemies + tokens, let the draw loop run, screenshot.
  let playShot = false;
  try {
    await page.evaluate(() => {
      if (typeof startGame === 'function') startGame();
      if (typeof G !== 'undefined') {
        G.state = 'playing';
        if (Array.isArray(G.enemies)) {
          G.enemies.push({ type: 'bat', homing: false, x: 300, y: 230, vx: -1, baseY: 230, age: 0, size: 28, scale: 2, amplitude: 10, freq: 0.04, freq2: 0.01, amp2: 10, vyDrift: 0, nextDirChange: 100 });
          G.enemies.push({ type: 'hunter', homing: true, x: 360, y: 300, vx: -1, baseY: 300, age: 0, size: 14, scale: 1, amplitude: 6, freq: 0.05, freq2: 0.01, amp2: 0, vyDrift: 0, nextDirChange: 100 });
        }
      }
    });
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(outputDir, `browser-play${shotSuffix}.png`) });
    playShot = true;
  } catch (e) { errors.push('play-setup: ' + e.message); }

  console.log('STATE:', JSON.stringify(state));
  console.log('EXPECTED FILE-API WARNINGS:', expectedWarnings.length);
  console.log('RUNTIME ERRORS:', errors.length ? JSON.stringify(errors, null, 1) : 'NONE');
  console.log('playShot:', playShot);
  await browser.close();
  process.exit(errors.length ? 2 : 0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
