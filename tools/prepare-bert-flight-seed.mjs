#!/usr/bin/env node
// Extract the canonical right-facing Bert pose from the eight-angle turnaround.
// The source is a JPEG on white, so background removal is edge-connected: white
// details enclosed by Bert's outline (eyes/muzzle highlights) remain opaque.

import { createCanvas, loadImage } from 'canvas';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const SOURCE = resolve(process.argv[2] || 'assets/reference/bert-8angle-2026-07-07.jpg');
const OUTPUT = resolve(process.argv[3] || 'assets/pixellab/bert-flap/seed-right.png');
const SIZE = 256;

// Top-row third pose: Bert's authoritative right-facing profile. These bounds
// deliberately exclude the adjacent rear-three-quarter and front poses.
const CROP = Object.freeze({ x: 620, y: 22, width: 300, height: 342 });

function isPaper(r, g, b) {
  const hi = Math.max(r, g, b);
  const lo = Math.min(r, g, b);
  return lo >= 214 && hi - lo <= 22;
}

function removeEdgePaper(imageData) {
  const { data, width, height } = imageData;
  const seen = new Uint8Array(width * height);
  const queue = new Uint32Array(width * height);
  let head = 0;
  let tail = 0;

  const enqueue = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const p = y * width + x;
    if (seen[p]) return;
    const i = p * 4;
    if (!isPaper(data[i], data[i + 1], data[i + 2])) return;
    seen[p] = 1;
    queue[tail++] = p;
  };

  for (let x = 0; x < width; x++) {
    enqueue(x, 0);
    enqueue(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    enqueue(0, y);
    enqueue(width - 1, y);
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % width;
    const y = Math.floor(p / width);
    enqueue(x - 1, y);
    enqueue(x + 1, y);
    enqueue(x, y - 1);
    enqueue(x, y + 1);
  }

  for (let p = 0; p < seen.length; p++) {
    if (seen[p]) data[p * 4 + 3] = 0;
  }
  return imageData;
}

function alphaBounds(imageData) {
  const { data, width, height } = imageData;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  let opaque = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 16) continue;
      opaque++;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  if (x1 < x0 || y1 < y0) throw new Error('No opaque Bert pixels found in the canonical crop');
  return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1, opaque };
}

const source = await loadImage(SOURCE);
if (source.width !== 1280 || source.height !== 720) {
  throw new Error(`Expected canonical sheet 1280x720, got ${source.width}x${source.height}`);
}

const cropCanvas = createCanvas(CROP.width, CROP.height);
const cropCtx = cropCanvas.getContext('2d');
cropCtx.drawImage(source, CROP.x, CROP.y, CROP.width, CROP.height, 0, 0, CROP.width, CROP.height);
const keyed = removeEdgePaper(cropCtx.getImageData(0, 0, CROP.width, CROP.height));
cropCtx.putImageData(keyed, 0, 0);
const bounds = alphaBounds(keyed);

const maxW = 232;
const maxH = 232;
const scale = Math.min(maxW / bounds.width, maxH / bounds.height);
const drawW = Math.max(1, Math.round(bounds.width * scale));
const drawH = Math.max(1, Math.round(bounds.height * scale));
const drawX = Math.round((SIZE - drawW) / 2);
const drawY = SIZE - 10 - drawH;

const output = createCanvas(SIZE, SIZE);
const ctx = output.getContext('2d');
ctx.clearRect(0, 0, SIZE, SIZE);
ctx.imageSmoothingEnabled = true;
ctx.imageSmoothingQuality = 'high';
ctx.drawImage(
  cropCanvas,
  bounds.x, bounds.y, bounds.width, bounds.height,
  drawX, drawY, drawW, drawH,
);

mkdirSync(dirname(OUTPUT), { recursive: true });
writeFileSync(OUTPUT, output.toBuffer('image/png'));
console.log(JSON.stringify({
  source: SOURCE,
  output: OUTPUT,
  crop: CROP,
  sourceBounds: bounds,
  outputPlacement: { x: drawX, y: drawY, width: drawW, height: drawH },
}, null, 2));
