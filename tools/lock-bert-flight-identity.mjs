#!/usr/bin/env node
// Keep PixelLab's authored tail and counterbalancing-arm motion while restoring
// the canonical seed everywhere else. This prevents the animation model from
// changing Bert's face, hat, feet, or proportions during the flap.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as PL from '/opt/bert-mmo/scripts/lib/pixellab.mjs';

const seedPath = resolve(process.argv[2] || 'assets/pixellab/bert-flap/seed-right.png');
const rawDir = resolve(process.argv[3] || 'docs/verification/pixellab-flappy/bert-flight-balance-2026-09-04');
const outDir = resolve(process.argv[4] || 'assets/pixellab/bert-flap');
const evidenceDir = resolve(process.argv[5] || rawDir);
const FRAME_COUNT = 8; // PixelLab returned frame_0..8; omit duplicate loop-closing frame_8.
const SIZE = 256;

function pixelsFor(path) {
  const decoded = PL.decodePng(readFileSync(path));
  return { data: decoded.rgba, width: decoded.width, height: decoded.height };
}

function isFur(r, g, b, a) {
  return a > 24 && r > 72 && r > g * 1.22 && g > b * 1.22;
}

function isHoodie(r, g, b, a) {
  return a > 24 && b > r * 1.18 && b > g * 1.04;
}

function dilateWithinAlpha(mask, rgba, rounds) {
  let current = mask;
  for (let round = 0; round < rounds; round++) {
    const next = current.slice();
    for (let y = 1; y < SIZE - 1; y++) {
      for (let x = 1; x < SIZE - 1; x++) {
        const p = y * SIZE + x;
        if (current[p] || rgba[p * 4 + 3] < 16) continue;
        if (current[p - 1] || current[p + 1] || current[p - SIZE] || current[p + SIZE]) next[p] = 1;
      }
    }
    current = next;
  }
  return current;
}

function tailMask(imageData) {
  const { data } = imageData;
  let mask = new Uint8Array(SIZE * SIZE);
  for (let y = 70; y < 232; y++) {
    for (let x = 18; x < 136; x++) {
      const p = y * SIZE + x;
      const i = p * 4;
      if (isFur(data[i], data[i + 1], data[i + 2], data[i + 3])) mask[p] = 1;
    }
  }
  // Pull in the dark antialiased outline around the brown tail fill.
  mask = dilateWithinAlpha(mask, data, 3);
  return mask;
}

function hoodieKeepMask(seed) {
  const { data } = seed;
  let mask = new Uint8Array(SIZE * SIZE);
  for (let p = 0; p < mask.length; p++) {
    const i = p * 4;
    if (isHoodie(data[i], data[i + 1], data[i + 2], data[i + 3])) mask[p] = 1;
  }
  // Preserve the hoodie's own dark outline inside the tail/body overlap.
  return dilateWithinAlpha(mask, data, 3);
}

function inBalanceEnvelope(x, y) {
  // This contains both PixelLab-authored paws and the hoodie area required to
  // connect them without cut seams. Head and lower-body locks below win over it.
  return x >= 82 && x <= 218 && y >= 112 && y <= 205;
}

function canonicalIdentityLock(x, y) {
  // Preserve the complete upper head/hat plus the muzzle in front of the moving
  // paw. Preserve the feet/leg base so only the requested arms and torso lean move.
  const headAndHat = y < 121 || (x >= 149 && y < 144);
  const feetAndLegBase = y >= 205;
  return headAndHat || feetAndLegBase;
}

function compose(seed, generated, index) {
  if (index === 0) return seed;
  const out = new Uint8ClampedArray(SIZE * SIZE * 4);
  const movingTail = tailMask(generated);
  const keepHoodie = hoodieKeepMask(seed);

  // PixelLab-authored motion layer: only the isolated tail and its outline.
  for (let p = 0; p < movingTail.length; p++) {
    if (!movingTail[p]) continue;
    const i = p * 4;
    out[i] = generated.data[i];
    out[i + 1] = generated.data[i + 1];
    out[i + 2] = generated.data[i + 2];
    out[i + 3] = generated.data[i + 3];
  }


  // PixelLab-authored balance layer. Keeping the contiguous hoodie region with
  // both paws avoids seams while still confining model variation below the head
  // and above the leg base.
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (!inBalanceEnvelope(x, y) || canonicalIdentityLock(x, y)) continue;
      const i = (y * SIZE + x) * 4;
      if (generated.data[i + 3] < 1) continue;
      out[i] = generated.data[i];
      out[i + 1] = generated.data[i + 1];
      out[i + 2] = generated.data[i + 2];
      out[i + 3] = generated.data[i + 3];
    }
  }

  // Canonical identity layer. Omit the seed's resting tail and balance-motion
  // envelopes while retaining the locked head/hat/muzzle and leg base.
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const p = y * SIZE + x;
      const i = p * 4;
      const restingTailEnvelope = x < 121 && y >= 122;
      const balanceMotion = inBalanceEnvelope(x, y) && !canonicalIdentityLock(x, y);
      if (balanceMotion) continue;
      if (restingTailEnvelope && !keepHoodie[p]) continue;
      if (seed.data[i + 3] < 1) continue;
      out[i] = seed.data[i];
      out[i + 1] = seed.data[i + 1];
      out[i + 2] = seed.data[i + 2];
      out[i + 3] = seed.data[i + 3];
    }
  }
  return { data: out, width: SIZE, height: SIZE };
}

function pngFor(imageData) {
  return PL.encodePng(SIZE, SIZE, Buffer.from(imageData.data));
}

const seed = pixelsFor(seedPath);
if (seed.width !== SIZE || seed.height !== SIZE) {
  throw new Error(`seed must be ${SIZE}x${SIZE}, got ${seed.width}x${seed.height}`);
}
mkdirSync(outDir, { recursive: true });
mkdirSync(evidenceDir, { recursive: true });

const finalBuffers = [];
for (let i = 0; i < FRAME_COUNT; i++) {
  const rawPath = join(rawDir, `frame_${i}.png`);
  const raw = pixelsFor(rawPath);
  if (raw.width !== SIZE || raw.height !== SIZE) {
    throw new Error(`${rawPath} must be ${SIZE}x${SIZE}, got ${raw.width}x${raw.height}`);
  }
  const final = compose(seed, raw, i);
  const png = pngFor(final);
  writeFileSync(join(outDir, `frame_${i}.png`), png);
  finalBuffers.push(png);
}

const decoded = finalBuffers.map((png) => PL.decodePng(png));
writeFileSync(join(evidenceDir, 'locked-sheet.png'), PL.contactSheet(decoded, { cols: FRAME_COUNT }));
writeFileSync(join(outDir, 'provenance.json'), `${JSON.stringify({
  generator: 'PixelLab animate-with-text-v3',
  raw_request: 'docs/verification/pixellab-flappy/bert-flight-balance-2026-09-04/request.json',
  raw_job: 'docs/verification/pixellab-flappy/bert-flight-balance-2026-09-04/job.json',
  canonical_reference: 'assets/reference/bert-8angle-2026-07-07.jpg',
  seed: 'assets/pixellab/bert-flap/seed-right.png',
  endpoint_size: [SIZE, SIZE],
  integrated_frames: FRAME_COUNT,
  omitted_loop_closer: 'raw frame_8 duplicates the canonical first/last reference',
  identity_lock: 'canonical head, hat, muzzle, and leg base over PixelLab-authored tail and counterbalancing-arm motion',
}, null, 2)}\n`);
console.log(`locked ${FRAME_COUNT} PixelLab tail-and-balance frames at ${SIZE}x${SIZE} -> ${outDir}`);
