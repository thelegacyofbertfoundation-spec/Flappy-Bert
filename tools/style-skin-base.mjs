#!/usr/bin/env node
// Deterministic premium-outfit palette pass after PixelLab's identity-preserving
// theme edit. PixelLab supplies the costume geometry/details; this guarantees
// that the legacy outfit's defining colors survive on the canonical Bert base.

import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as PL from '/opt/bert-mmo/scripts/lib/pixellab.mjs';

const ROOT = resolve('docs/verification/pixellab-flappy/bert-skins-hires-2026-09-04');
const STYLES = {
  pumpkin: { hoodie: [205, 91, 28] },
  knight: { hoodie: [158, 170, 184] },
  wizard: { hoodie: [105, 48, 162], hat: [115, 48, 168] },
  ninja: { hoodie: [34, 38, 48], hat: [28, 30, 38] },
  dragon: { hoodie: [45, 135, 62], hat: [48, 145, 60] },
  king: {},
};

function isBlue(r, g, b, a) {
  return a > 24 && b > r * 1.18 && b > g * 1.04 && b > 48;
}

function isWarmHat(r, g, b, a, x, y) {
  // The orange-red cloth is much more red-dominant than Bert's caramel fur.
  return a > 24 && y < 122 && x > 70 && r > 120 && r > g * 1.9 && r > b * 1.35;
}

function mapShade(r, g, b, target) {
  const light = Math.max(r, g, b) / 255;
  const scale = 0.52 + light * 0.82;
  return target.map((channel) => Math.max(0, Math.min(255, Math.round(channel * scale))));
}

const args = process.argv.slice(2);
const captureCurrent = args[0] === '--capture';
const only = captureCurrent ? args.slice(1) : args;
const ids = only.length ? only : Object.keys(STYLES);
for (const id of ids) {
  const style = STYLES[id];
  if (!style) throw new Error(`unknown skin: ${id}`);
  const dir = join(ROOT, id);
  const basePath = join(dir, 'base.png');
  const prestylePath = join(dir, 'base-prestyle.png');
  if (captureCurrent || !existsSync(prestylePath)) copyFileSync(basePath, prestylePath);
  const source = PL.decodePng(readFileSync(prestylePath));
  const rgba = Buffer.from(source.rgba);
  let hoodiePixels = 0;
  let hatPixels = 0;
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      const i = (y * source.width + x) * 4;
      const [r, g, b, a] = rgba.slice(i, i + 4);
      let mapped;
      if (style.hoodie && isBlue(r, g, b, a)) {
        mapped = mapShade(r, g, b, style.hoodie);
        hoodiePixels++;
      } else if (style.hat && isWarmHat(r, g, b, a, x, y)) {
        mapped = mapShade(r, g, b, style.hat);
        hatPixels++;
      }
      if (mapped) {
        rgba[i] = mapped[0];
        rgba[i + 1] = mapped[1];
        rgba[i + 2] = mapped[2];
      }
    }
  }
  writeFileSync(basePath, PL.encodePng(source.width, source.height, rgba));
  writeFileSync(join(dir, 'palette-pass.json'), `${JSON.stringify({
    skin: id,
    source: 'base-prestyle.png',
    output: 'base.png',
    hoodie_target_rgb: style.hoodie || null,
    hat_target_rgb: style.hat || null,
    hoodie_pixels: hoodiePixels,
    hat_pixels: hatPixels,
  }, null, 2)}\n`);
  console.log(`${id}: hoodie=${hoodiePixels}px hat=${hatPixels}px`);
}
