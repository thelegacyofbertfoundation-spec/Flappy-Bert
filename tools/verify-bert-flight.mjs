#!/usr/bin/env node
// Executable visual-asset gate for the canonical high-resolution Bert cycle.

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as PL from '/opt/bert-mmo/scripts/lib/pixellab.mjs';

const DIR = 'assets/pixellab/bert-flap';
const EXPECTED_FRAMES = 8;
const EXPECTED_SIZE = 256;
const seed = PL.decodePng(readFileSync(`${DIR}/seed-right.png`));
const frames = Array.from({ length: EXPECTED_FRAMES }, (_, i) =>
  PL.decodePng(readFileSync(`${DIR}/frame_${i}.png`)));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function alphaStats(image) {
  let opaque = 0;
  let x0 = image.width;
  let y0 = image.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const a = image.rgba[(y * image.width + x) * 4 + 3];
      if (a < 16) continue;
      opaque++;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return { opaque, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

function stableBodyMismatch(frame) {
  let compared = 0;
  let mismatched = 0;
  for (let y = 0; y < EXPECTED_SIZE; y++) {
    for (let x = 0; x < EXPECTED_SIZE; x++) {
      // The measured identity region excludes only the authored moving-tail zone.
      if (x < 121 && y >= 122) continue;
      const i = (y * EXPECTED_SIZE + x) * 4;
      // New tail positions legitimately enter otherwise transparent pixels; the
      // identity invariant is that every canonical body pixel stays unchanged.
      if (seed.rgba[i + 3] < 16) continue;
      for (let c = 0; c < 4; c++) {
        compared++;
        if (frame.rgba[i + c] !== seed.rgba[i + c]) mismatched++;
      }
    }
  }
  return mismatched / compared;
}

function tailDifference(frame) {
  let different = 0;
  let compared = 0;
  for (let y = 122; y < EXPECTED_SIZE; y++) {
    for (let x = 0; x < 121; x++) {
      const i = (y * EXPECTED_SIZE + x) * 4;
      compared++;
      if (frame.rgba[i] !== seed.rgba[i]
          || frame.rgba[i + 1] !== seed.rgba[i + 1]
          || frame.rgba[i + 2] !== seed.rgba[i + 2]
          || frame.rgba[i + 3] !== seed.rgba[i + 3]) different++;
    }
  }
  return different / compared;
}

assert(seed.width === EXPECTED_SIZE && seed.height === EXPECTED_SIZE, 'seed is not 256x256');
for (const [i, frame] of frames.entries()) {
  assert(frame.width === EXPECTED_SIZE && frame.height === EXPECTED_SIZE, `frame_${i} is not 256x256`);
  const alpha = alphaStats(frame);
  assert(alpha.height >= 220, `frame_${i} subject height ${alpha.height}px is below 220px`);
  assert(alpha.opaque < EXPECTED_SIZE * EXPECTED_SIZE * 0.55, `frame_${i} lacks enough transparent background`);
}

assert(Buffer.compare(frames[0].rgba, seed.rgba) === 0, 'frame_0 is not the canonical seed');
const bodyMismatch = frames.map(stableBodyMismatch);
assert(Math.max(...bodyMismatch) === 0, `stable body drifted (${Math.max(...bodyMismatch)})`);
const tailMotion = frames.slice(1).map(tailDifference);
assert(Math.max(...tailMotion) >= 0.12, `tail motion too small (${Math.max(...tailMotion)})`);

const html = readFileSync('flappy_bert.html', 'utf8');
const embedded = (html.match(/const BERT_FLAP_B64 = \[([\s\S]*?)\n\];/)?.[1].match(/data:image\/png;base64/g) || []).length;
assert(embedded === EXPECTED_FRAMES, `HTML embeds ${embedded} Bert frames, expected ${EXPECTED_FRAMES}`);

const sha = createHash('sha256').update(frames[0].rgba).digest('hex').slice(0, 16);
console.log(`PASS bert-flight frames=${EXPECTED_FRAMES} size=${EXPECTED_SIZE}x${EXPECTED_SIZE} subjectHeight>=220 bodyMismatch=0 tailMotionMax=${Math.max(...tailMotion).toFixed(3)} frame0=${sha}`);
