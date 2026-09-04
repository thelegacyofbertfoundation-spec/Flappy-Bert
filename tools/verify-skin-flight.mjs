#!/usr/bin/env node
// Executable visual-asset and integration gate for the six premium Bert skins.

import { readFileSync } from 'node:fs';
import * as PL from '/opt/bert-mmo/scripts/lib/pixellab.mjs';

const IDS = ['pumpkin', 'knight', 'wizard', 'ninja', 'dragon', 'king'];
const FRAME_COUNT = 8;
const SIZE = 256;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function decode(path) {
  const image = PL.decodePng(readFileSync(path));
  assert(image.width === SIZE && image.height === SIZE,
    `${path} must be ${SIZE}x${SIZE}, got ${image.width}x${image.height}`);
  return image;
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

function pixelChanged(a, b, index) {
  return a[index] !== b[index]
    || a[index + 1] !== b[index + 1]
    || a[index + 2] !== b[index + 2]
    || a[index + 3] !== b[index + 3];
}

function regionStats(frame, base, x0, x1, y0, y1) {
  let changed = 0;
  let gainedAlpha = 0;
  let compared = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * SIZE + x) * 4;
      compared++;
      if (pixelChanged(frame.rgba, base.rgba, i)) changed++;
      if (base.rgba[i + 3] < 16 && frame.rgba[i + 3] >= 16) gainedAlpha++;
    }
  }
  return { changed, gainedAlpha, ratio: changed / compared };
}

function subjectStats(image) {
  let opaque = 0;
  let y0 = SIZE;
  let y1 = -1;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const a = image.rgba[(y * SIZE + x) * 4 + 3];
      if (a < 16) continue;
      opaque++;
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  return { opaque, height: y1 - y0 + 1 };
}

function stableMismatch(frame, base) {
  let mismatched = 0;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const motion = (tailEnvelope(x, y) || balanceEnvelope(x, y))
        && !canonicalIdentityLock(x, y);
      if (motion) continue;
      const i = (y * SIZE + x) * 4;
      // Transparent PNG pixels may retain irrelevant matte RGB. Identity is
      // defined on the visible accepted sprite, not hidden zero-alpha color.
      // New tail/arm silhouettes may legitimately occupy formerly transparent
      // pixels. The invariant is that every visible accepted identity pixel is
      // retained exactly outside the authored moving regions.
      if (base.rgba[i + 3] < 16) continue;
      if (pixelChanged(frame.rgba, base.rgba, i)) mismatched++;
    }
  }
  return mismatched;
}

const reports = [];
for (const id of IDS) {
  const dir = `assets/pixellab/skins/${id}`;
  const evidenceBase = decode(`docs/verification/pixellab-flappy/bert-skins-hires-2026-09-04/${id}/base.png`);
  const frames = Array.from({ length: FRAME_COUNT }, (_, i) => decode(`${dir}/frame_${i}.png`));
  assert(Buffer.compare(frames[0].rgba, evidenceBase.rgba) === 0,
    `${id} frame_0 does not equal its accepted themed base`);

  for (const [i, frame] of frames.entries()) {
    const subject = subjectStats(frame);
    assert(subject.height >= 210, `${id} frame_${i} subject height is only ${subject.height}px`);
    assert(subject.opaque < SIZE * SIZE * 0.58, `${id} frame_${i} lacks transparent breathing room`);
  }

  const mismatchMax = Math.max(...frames.map((frame) => stableMismatch(frame, frames[0])));
  assert(mismatchMax === 0, `${id} stable identity drifted by ${mismatchMax}px`);

  const tail = frames.slice(1).map((frame) => regionStats(frame, frames[0], 0, 149, 70, 245));
  const balance = frames.slice(1).map((frame) => regionStats(frame, frames[0], 78, 235, 112, 205));
  const front = frames.slice(1).map((frame) => regionStats(frame, frames[0], 165, 235, 134, 196));
  const tailMax = Math.max(...tail.map((s) => s.ratio));
  const balanceMax = Math.max(...balance.map((s) => s.ratio));
  const frontReach = Math.max(...front.map((s) => s.gainedAlpha));
  const uniqueFrames = new Set(frames.map((frame) => Buffer.from(frame.rgba).toString('base64'))).size;

  assert(uniqueFrames === FRAME_COUNT, `${id} has only ${uniqueFrames} unique frames`);
  assert(tailMax >= 0.18, `${id} tail motion too small (${tailMax.toFixed(3)})`);
  assert(balanceMax >= 0.25, `${id} balance motion too small (${balanceMax.toFixed(3)})`);
  assert(frontReach >= 400, `${id} forward balance reach too small (${frontReach}px)`);
  reports.push(`${id}:${tailMax.toFixed(3)}/${balanceMax.toFixed(3)}/${frontReach}px`);
}

const html = readFileSync('flappy_bert.html', 'utf8');
for (const id of IDS) {
  const body = html.match(new RegExp(`\\b${id}: \\[([\\s\\S]*?)\\n    \\]`))?.[1] || '';
  const embedded = (body.match(/data:image\/png;base64/g) || []).length;
  assert(embedded === FRAME_COUNT, `HTML embeds ${embedded} ${id} frames, expected ${FRAME_COUNT}`);
}
assert(/const premiumDraw = Math\.round\(size \* 1\.35\)/.test(html),
  'premium runtime does not use the high-resolution square draw path');

console.log(`PASS skin-flight skins=${IDS.length} frames=${FRAME_COUNT}/skin size=${SIZE}x${SIZE} identityMismatch=0 motion(tail/balance/front)=${reports.join(',')}`);
