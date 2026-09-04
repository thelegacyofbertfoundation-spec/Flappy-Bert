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

function inBalanceEnvelope(x, y) {
  return x >= 82 && x <= 218 && y >= 112 && y <= 205;
}

function canonicalIdentityLock(x, y) {
  return y < 121 || (x >= 149 && y < 144) || y >= 205;
}

function stableBodyMismatch(frame) {
  let compared = 0;
  let mismatched = 0;
  for (let y = 0; y < EXPECTED_SIZE; y++) {
    for (let x = 0; x < EXPECTED_SIZE; x++) {
      // Exclude only the two explicitly authored motion zones. The face, hat,
      // muzzle, and leg base remain inside the exact canonical comparison.
      if (x < 121 && y >= 122) continue;
      if (inBalanceEnvelope(x, y) && !canonicalIdentityLock(x, y)) continue;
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

function balanceDifference(frame) {
  let different = 0;
  let compared = 0;
  for (let y = 121; y <= 204; y++) {
    for (let x = 82; x <= 218; x++) {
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

function gainedAlpha(frame, x0, x1, y0, y1) {
  let gained = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * EXPECTED_SIZE + x) * 4;
      if (seed.rgba[i + 3] < 16 && frame.rgba[i + 3] >= 16) gained++;
    }
  }
  return gained;
}

function bluePixels(frame, x0, x1, y0, y1) {
  let blue = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * EXPECTED_SIZE + x) * 4;
      const [r, g, b, a] = frame.rgba.slice(i, i + 4);
      if (a > 24 && b > r * 1.18 && b > g * 1.04) blue++;
    }
  }
  return blue;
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
const balanceMotion = frames.slice(1).map(balanceDifference);
assert(Math.max(...balanceMotion) >= 0.45, `arm/torso balance motion too small (${Math.max(...balanceMotion)})`);
const frontArmReach = frames.slice(1).map((frame) => gainedAlpha(frame, 180, 218, 121, 190));
assert(Math.max(...frontArmReach) >= 250, `front arm reach too small (${Math.max(...frontArmReach)}px)`);
const seedRearBlue = bluePixels(seed, 82, 120, 122, 200);
const rearBlueGain = frames.slice(1).map((frame) => bluePixels(frame, 82, 120, 122, 200) - seedRearBlue);
assert(Math.max(...rearBlueGain) >= 350, `rear counterbalance too small (${Math.max(...rearBlueGain)} blue px)`);

const html = readFileSync('flappy_bert.html', 'utf8');
const embedded = (html.match(/const BERT_FLAP_B64 = \[([\s\S]*?)\n\];/)?.[1].match(/data:image\/png;base64/g) || []).length;
assert(embedded === EXPECTED_FRAMES, `HTML embeds ${embedded} Bert frames, expected ${EXPECTED_FRAMES}`);

const sha = createHash('sha256').update(frames[0].rgba).digest('hex').slice(0, 16);
console.log(`PASS bert-flight frames=${EXPECTED_FRAMES} size=${EXPECTED_SIZE}x${EXPECTED_SIZE} subjectHeight>=220 identityMismatch=0 tailMotionMax=${Math.max(...tailMotion).toFixed(3)} balanceMotionMax=${Math.max(...balanceMotion).toFixed(3)} frontReach=${Math.max(...frontArmReach)}px rearBlueGain=${Math.max(...rearBlueGain)}px frame0=${sha}`);
