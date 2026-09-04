#!/usr/bin/env node
// Confine premium-skin animation changes to the tail and arm/torso motion
// envelopes. The accepted themed base remains exact everywhere else.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as PL from '/opt/bert-mmo/scripts/lib/pixellab.mjs';

const skin = process.argv[2];
if (!skin) throw new Error('usage: lock-skin-flight-identity.mjs <skin-id>');
const evidenceDir = resolve(`docs/verification/pixellab-flappy/bert-skins-hires-2026-09-04/${skin}`);
const rawDir = join(evidenceDir, 'raw');
const basePath = join(evidenceDir, 'base.png');
const outDir = resolve(`assets/pixellab/skins/${skin}`);
const SIZE = 256;
const FRAME_COUNT = 8;

function pixelsFor(path) {
  const decoded = PL.decodePng(readFileSync(path));
  if (decoded.width !== SIZE || decoded.height !== SIZE) {
    throw new Error(`${path} must be ${SIZE}x${SIZE}, got ${decoded.width}x${decoded.height}`);
  }
  return { data: decoded.rgba, width: SIZE, height: SIZE };
}

function tailEnvelope(x, y) {
  return x < 150 && y >= 70 && y <= 245;
}

function balanceEnvelope(x, y) {
  return x >= 78 && x <= 235 && y >= 112 && y <= 205;
}

function canonicalIdentityLock(x, y) {
  const headAndHeadwear = y < 121 || (x >= 149 && y < 134);
  const feetAndLegBase = y >= 205 && x >= 100;
  return headAndHeadwear || feetAndLegBase;
}

function compose(base, generated, index) {
  if (index === 0) return base;
  const out = new Uint8ClampedArray(SIZE * SIZE * 4);

  // Copy generated motion first. The canonical layer below restores the
  // accepted themed head/headwear and leg base wherever those overlap.
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const tailMotion = tailEnvelope(x, y);
      const balanceMotion = balanceEnvelope(x, y) && !canonicalIdentityLock(x, y);
      if (!tailMotion && !balanceMotion) continue;
      const i = (y * SIZE + x) * 4;
      if (generated.data[i + 3] < 1) continue;
      out[i] = generated.data[i];
      out[i + 1] = generated.data[i + 1];
      out[i + 2] = generated.data[i + 2];
      out[i + 3] = generated.data[i + 3];
    }
  }

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = (y * SIZE + x) * 4;
      const motion = tailEnvelope(x, y) || balanceEnvelope(x, y);
      if (motion && !canonicalIdentityLock(x, y)) continue;
      if (base.data[i + 3] < 1) continue;
      out[i] = base.data[i];
      out[i + 1] = base.data[i + 1];
      out[i + 2] = base.data[i + 2];
      out[i + 3] = base.data[i + 3];
    }
  }
  return { data: out, width: SIZE, height: SIZE };
}

mkdirSync(outDir, { recursive: true });
const base = pixelsFor(basePath);
const locked = [];
for (let i = 0; i < FRAME_COUNT; i++) {
  const frame = compose(base, pixelsFor(join(rawDir, `frame_${i}.png`)), i);
  const png = PL.encodePng(SIZE, SIZE, Buffer.from(frame.data));
  writeFileSync(join(outDir, `frame_${i}.png`), png);
  locked.push(PL.decodePng(png));
}
writeFileSync(join(evidenceDir, 'locked-sheet.png'), PL.contactSheet(locked, { cols: FRAME_COUNT }));
writeFileSync(join(outDir, 'provenance.json'), `${JSON.stringify({
  generator: 'PixelLab create-image-pixflux + animate-with-text-v3',
  themed_base: `docs/verification/pixellab-flappy/bert-skins-hires-2026-09-04/${skin}/base.png`,
  theme_request: `docs/verification/pixellab-flappy/bert-skins-hires-2026-09-04/${skin}/theme-request.json`,
  animate_request: `docs/verification/pixellab-flappy/bert-skins-hires-2026-09-04/${skin}/animate-request.json`,
  animate_job: `docs/verification/pixellab-flappy/bert-skins-hires-2026-09-04/${skin}/animate-job.json`,
  canonical_reference: 'assets/reference/bert-8angle-2026-07-07.jpg',
  canonical_seed: 'assets/pixellab/bert-flap/seed-right.png',
  endpoint_size: [SIZE, SIZE],
  integrated_frames: FRAME_COUNT,
  identity_lock: 'accepted themed base outside PixelLab-authored tail and counterbalancing-arm motion envelopes',
}, null, 2)}\n`);
console.log(`locked ${skin}: ${FRAME_COUNT} frames at ${SIZE}x${SIZE}`);
