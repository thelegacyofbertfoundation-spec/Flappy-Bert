// verify-celestial-cycle.cjs — prove the authored dusk world does not render
// alongside the legacy fixed-position procedural sun. The fallback is rendered
// as a positive control so a broken/empty pixel detector cannot pass the gate.
const { chromium } = require('/opt/facelift/node_modules/playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const outputDir = path.join(__dirname, '..', 'docs', 'verification', 'celestial-cycle-2026-09-04');
const outputPath = path.join(outputDir, 'dusk-no-duplicate-sun.png');
fs.mkdirSync(outputDir, { recursive: true });

(async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.end(fs.readFileSync(path.join(__dirname, '..', 'flappy_bert.html')));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist',
      '--enable-unsafe-swiftshader', '--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 420, height: 740 } });
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));

  try {
    const port = server.address().port;
    await page.goto(`http://127.0.0.1:${port}/game`, { waitUntil: 'load' });
    await page.waitForFunction(() => typeof s5WorldReady === 'function' && s5WorldReady());

    const metrics = await page.evaluate(() => {
      hideAllOverlays();
      G.state = 'paused';
      G.pipes = [];
      G.enemies = [];
      G.particles = [];
      G.scrollDistance = 0;
      G.frameCount = 0;
      G.readyBobFrame = 0;
      G.bert.x = 110;
      G.bert.y = 200;
      G.bert.vy = 0;
      G.timeOfDay = 0.5;

      const countLegacySunPixels = () => {
        const ctx = G.ctx;
        const cx = G.width * 0.22;
        const cy = G.height * 0.14;
        const radius = Math.min(58, G.width * 0.14);
        const left = Math.max(0, Math.floor(cx - radius));
        const top = Math.max(0, Math.floor(cy - radius));
        const size = Math.ceil(radius * 2);
        const pixels = ctx.getImageData(left, top, size, size).data;
        let golden = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          const r = pixels[i];
          const g = pixels[i + 1];
          const b = pixels[i + 2];
          if (r >= 150 && g >= 125 && b <= 130 && r >= b * 1.25) golden++;
        }
        return golden;
      };

      render();
      const authoredWorldPixels = countLegacySunPixels();

      const ready = s5WorldReady;
      s5WorldReady = () => false;
      render();
      const fallbackPixels = countLegacySunPixels();
      s5WorldReady = ready;
      render();

      return {
        worldReady: s5WorldReady(),
        authoredWorldPixels,
        fallbackPixels,
        canvas: [G.width, G.height],
      };
    });

    // Export the canvas itself rather than a composited element screenshot;
    // page-level UI transitions and GPU capture timing must not make the
    // committed evidence nondeterministic.
    const captureDataUrl = await page.evaluate(() => {
      G.frameCount = 0;
      G.readyBobFrame = 0;
      render();
      return G.canvas.toDataURL('image/png');
    });
    fs.writeFileSync(outputPath, Buffer.from(captureDataUrl.split(',')[1], 'base64'));

    const ratio = metrics.fallbackPixels
      ? metrics.authoredWorldPixels / metrics.fallbackPixels
      : Infinity;
    const failures = [];
    if (!metrics.worldReady) failures.push('Season 5 world art did not decode');
    if (metrics.fallbackPixels < 500) failures.push('positive-control sun detector found fewer than 500 pixels');
    if (metrics.authoredWorldPixels > 100) failures.push('legacy sun remains visible over authored dusk world');
    if (ratio > 0.15) failures.push('authored/fallback sun-pixel ratio exceeds 0.15');
    if (errors.length) failures.push(...errors);

    console.log('CELESTIAL METRICS:', JSON.stringify({ ...metrics, ratio: Number(ratio.toFixed(4)) }));
    console.log('CAPTURE:', outputPath);
    console.log('RESULT:', failures.length ? `FAIL ${JSON.stringify(failures)}` : 'PASS');
    process.exitCode = failures.length ? 2 : 0;
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error('FATAL:', error.stack || error.message);
  process.exit(1);
});
