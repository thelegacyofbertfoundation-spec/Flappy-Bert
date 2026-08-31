#!/usr/bin/env node
// gen-skins.mjs — Season 5 premium sprite-skin pipeline.
//   phase 1 (theme):   node tools/gen-skins.mjs theme [skinId ...]
//   phase 2 (animate): node tools/gen-skins.mjs animate [skinId ...]
// theme: img2img re-themes assets/base-bert.png per skin (1 gen each) into
//   docs/verification/season5/art/skins/<id>/base.png (+2x preview).
// animate: runs the SAME flow the 2026-06-19 bert-flap pass used
//   (animate-with-text-v3, 4 frames) from each accepted base ->
//   assets/pixellab/skins/<id>/frame_0..4.png.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as PL from '/opt/bert-mmo/scripts/lib/pixellab.mjs';

const KEY = (process.env.PIXELLAB_API_KEY
  || readFileSync('/opt/bert-mmo/scripts/.pixellab.key', 'utf8')).trim();
const H = { Authorization: `Bearer ${KEY}` };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const SKINS5 = [
  { id: 'knight', name: 'KNIGHT BERT', prompt: 'same small flying pom dog character, now wearing shining silver knight plate armor with a red plume on his helmet, keep the exact pose, tail and proportions, 16-bit pixel art, transparent background' },
  { id: 'wizard', name: 'WIZARD BERT', strength: 115, prompt: 'same small flying pom dog character dressed as a wizard: FULL deep-purple robe covering the body (no blue hoodie) and a tall pointed purple wizard hat with yellow stars, keep the exact pose, tail and proportions, 16-bit pixel art, transparent background' },
  { id: 'ninja', name: 'NINJA BERT', strength: 115, prompt: 'same small flying pom dog character dressed as a ninja: black gi covering the body, black hood-mask over the head showing only the eyes, long red scarf trailing behind, keep the exact pose, tail and proportions, 16-bit pixel art, transparent background' },
  { id: 'pumpkin', name: 'PUMPKIN BERT', strength: 120, prompt: 'same small flying pom dog character dressed in an orange pumpkin costume: round ribbed orange pumpkin body suit with a green leafy stem hat, the dog face clearly visible, keep the exact pose, tail and proportions, 16-bit pixel art, transparent background' },
  { id: 'dragon', name: 'DRAGON BERT', prompt: 'same small flying pom dog character, now wearing a green dragon costume onesie with tiny dragon wings and a horned hood, keep the exact pose, tail and proportions, 16-bit pixel art, transparent background' },
  { id: 'king', name: 'KING BERT', prompt: 'same small flying pom dog character, now wearing a golden royal crown and a flowing red velvet cape with gold trim, keep the exact pose, tail and proportions, 16-bit pixel art, transparent background' },
];

const OUT = 'docs/verification/season5/art/skins';
const ASSETS = 'assets/pixellab/skins';

async function post(path, body) {
  const r = await fetch(PL.BASE + path, {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`POST ${path} -> ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}
async function waitJob(id, label, maxMs = 360000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await sleep(4000);
    const r = await fetch(`${PL.BASE}/background-jobs/${id}`, { headers: H });
    if (!r.ok) { if (r.status >= 500) continue; throw new Error(`job ${id} -> ${r.status}`); }
    const st = await r.json();
    if (st.status === 'completed') return st.last_response;
    if (st.status !== 'processing' && st.status !== 'pending') {
      throw new Error(`${label}: ${st.status} ${JSON.stringify(st).slice(0, 200)}`);
    }
  }
  throw new Error(`${label}: timeout`);
}

const phase = process.argv[2];
const only = process.argv.slice(3);
const picked = SKINS5.filter((s) => only.length === 0 || only.includes(s.id));

if (phase === 'theme') {
  // PixelLab requires even canvas dimensions — pad the 123x50 base to 124x50
  // with a transparent right column.
  const bd = PL.decodePng(readFileSync('assets/base-bert.png'));
  const W = bd.width % 2 ? bd.width + 1 : bd.width;
  const HH = bd.height % 2 ? bd.height + 1 : bd.height;
  const padded = Buffer.alloc(W * HH * 4);
  for (let y = 0; y < bd.height; y++) {
    bd.rgba.copy(padded, y * W * 4, y * bd.width * 4, (y + 1) * bd.width * 4);
  }
  const baseB64 = PL.encodePng(W, HH, padded).toString('base64');
  for (const s of picked) {
    mkdirSync(join(OUT, s.id), { recursive: true });
    console.log(`theme ${s.id} ...`);
    const resp = await post('/create-image-pixflux', {
      description: s.prompt,
      image_size: { width: W, height: HH },
      no_background: true,
      init_image: { base64: baseB64 },
      init_image_strength: s.strength || 140,
      text_guidance_scale: 8,
    });
    const lr = resp.image ? resp : await waitJob(resp.id, s.id);
    const raw = Buffer.from((lr.image || lr.images[0]).base64, 'base64');
    writeFileSync(join(OUT, s.id, 'base.png'), raw);
    const d = PL.decodePng(raw);
    writeFileSync(join(OUT, s.id, 'base-3x.png'), PL.contactSheet([d], { cols: 1, scale: 3 }));
    console.log(`  -> ${s.id}/base.png ${d.width}x${d.height}`);
  }
} else if (phase === 'animate') {
  for (const s of picked) {
    mkdirSync(join(ASSETS, s.id), { recursive: true });
    let png = readFileSync(join(OUT, s.id, 'base.png'));
    let fi = PL.decodePng(png);
    if (fi.width < 64 || fi.height < 64) {
      const k = Math.ceil(64 / Math.min(fi.width, fi.height));
      fi = PL.scaleNearest(fi, k);
      png = PL.encodePng(fi.width, fi.height, fi.rgba);
    }
    console.log(`animate ${s.id} (${fi.width}x${fi.height}) ...`);
    const resp = await post(PL.ENDPOINTS.animate, PL.bodyForAnimate({
      firstFrameB64: png.toString('base64'),
      action: 'flapping and hovering in place, tail wagging',
      frames: 4,
    }));
    // Same contract as pl-gen.mjs: background_job_id, and last_response.images
    // is the COMPLETE frame set (input frame included).
    const job = await waitJob(resp.background_job_id, s.id);
    const imgs = (job.images || []).map((im) => Buffer.from(im.base64, 'base64'));
    if (imgs.length === 0) throw new Error(`${s.id}: no frames`);
    imgs.forEach((buf, i) => writeFileSync(join(ASSETS, s.id, `frame_${i}.png`), buf));
    const all = imgs.map((b) => PL.decodePng(b));
    writeFileSync(join(OUT, s.id, 'sheet.png'), PL.contactSheet(all, { cols: all.length, scale: 2 }));
    console.log(`  -> ${imgs.length} frames + sheet`);
  }
} else {
  console.error('usage: gen-skins.mjs theme|animate [skinId ...]');
  process.exit(1);
}
