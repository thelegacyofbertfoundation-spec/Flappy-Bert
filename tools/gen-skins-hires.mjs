#!/usr/bin/env node
// Rebuild Season 5 premium outfits from the canonical 256x256 Bert authority.
// Runs one PixelLab request at a time; raw generations stay in dated evidence
// until lock-skin-flight-identity.mjs accepts them into assets/pixellab/skins.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import * as PL from '/opt/bert-mmo/scripts/lib/pixellab.mjs';

const KEY = (process.env.PIXELLAB_API_KEY
  || readFileSync('/opt/bert-mmo/scripts/.pixellab.key', 'utf8')).trim();
const H = { Authorization: `Bearer ${KEY}` };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIDENCE = resolve('docs/verification/pixellab-flappy/bert-skins-hires-2026-09-04');
const SEED = resolve('assets/pixellab/bert-flap/seed-right.png');
const CHROMA_KEY = '/root/.codex/skills/.system/imagegen/scripts/remove_chroma_key.py';
const PALETTE_PASS = resolve('tools/style-skin-base.mjs');

const SKINS = [
  { id: 'pumpkin', seed: 911, strength: 125, outfit: 'an orange pumpkin costume: a rounded ribbed orange pumpkin body suit, green leaf collar, and a small green stem cap; Bert\'s dog face, paws, and long furry tail stay visible' },
  { id: 'knight', seed: 919, strength: 90, outfit: 'polished silver knight chest plate and armored sleeves with a red-plumed silver helmet; replace the original blue hoodie and orange bucket hat completely; keep both paws articulated and the long furry tail uncovered' },
  { id: 'wizard', seed: 929, strength: 125, outfit: 'a deep-purple wizard robe and tall pointed purple wizard hat with small yellow stars; keep both paws and the long furry tail visible' },
  { id: 'ninja', seed: 937, strength: 80, outfit: 'a fitted charcoal-black ninja gi with layered body armor, black eye mask showing Bert\'s eyes and muzzle, red waist sash, and short red scarf; replace the original blue hoodie and orange bucket hat completely; keep both paws articulated and the long furry tail visible' },
  { id: 'dragon', seed: 941, strength: 85, outfit: 'a vivid green dragon-costume onesie with a horned green dragon hood, green scaled torso, and tiny folded red costume wings; replace the original blue hoodie and orange bucket hat completely; keep Bert\'s dog face, both paws, and long furry tail visible; the wings stay folded and do not provide lift' },
  { id: 'king', seed: 947, strength: 95, outfit: 'a gold royal crown, royal-blue tunic with gold trim and buttons, and short red velvet cape with gold edging; replace the original orange bucket hat completely; keep Bert\'s dog face, both paws, and long furry tail visible' },
];

async function post(path, body) {
  const r = await fetch(PL.BASE + path, {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`POST ${path} -> ${r.status}: ${(await r.text()).slice(0, 400)}`);
  return r.json();
}

async function get(path, tries = 5) {
  let last;
  for (let i = 0; i < tries; i++) {
    const r = await fetch(PL.BASE + path, { headers: H });
    if (r.ok) return r.json();
    last = `${r.status}: ${(await r.text()).slice(0, 160)}`;
    if (r.status < 500) break;
    await sleep(1500 * (i + 1));
  }
  throw new Error(`GET ${path} -> ${last}`);
}

async function waitJob(id, label, maxMs = 360000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await sleep(3000);
    const st = await get(PL.ENDPOINTS.job(id));
    if (st.status !== 'processing' && st.status !== 'pending') {
      console.log(`  ${label}: ${st.status} (${Math.round((Date.now() - t0) / 1000)}s)`);
      if (st.status !== 'completed') throw new Error(`${label}: ${st.status}`);
      return st;
    }
  }
  throw new Error(`${label}: timed out`);
}

function pickedSkins() {
  const only = process.argv.slice(3);
  const picked = SKINS.filter((skin) => only.length === 0 || only.includes(skin.id));
  if (!picked.length) throw new Error(`unknown skin(s): ${only.join(', ')}`);
  return picked;
}

async function theme(skin) {
  const dir = join(EVIDENCE, skin.id);
  mkdirSync(dir, { recursive: true });
  const source = readFileSync(SEED);
  const description = [
    'Use case: identity-preserve.',
    'Asset type: transparent high-resolution game character sprite.',
    `Primary request: edit the input canonical Bert sprite so he wears ${skin.outfit}.`,
    'Input image: edit target and absolute authority for Bert identity, pose, proportions, line quality, palette treatment, framing, and right-facing angle.',
    'Style/medium: preserve the input clean polished digital illustration exactly; no pixel-art downgrade.',
    'Composition: full body and complete tail visible, same 256x256 placement and scale as input.',
    'Constraints: change only the outfit; keep face, fur markings, floppy ears, muzzle, body proportions, standing pose, arms, feet, tail, outline, lighting, and transparent background unchanged.',
    'Avoid: wings except the specified folded dragon-costume decoration, props, extra limbs, text, scenery, shadows, camera changes, cropping, blur, and opaque background.',
  ].join(' ');
  const request = {
    endpoint: '/create-image-pixflux',
    description,
    image_size: { width: 256, height: 256 },
    no_background: true,
    init_image_source: SEED,
    init_image_strength: skin.strength,
    text_guidance_scale: 8,
  };
  writeFileSync(join(dir, 'theme-request.json'), `${JSON.stringify(request, null, 2)}\n`);
  console.log(`theme ${skin.id} ...`);
  const response = await post('/create-image-pixflux', {
    description,
    image_size: request.image_size,
    no_background: true,
    init_image: { base64: source.toString('base64') },
    init_image_strength: request.init_image_strength,
    text_guidance_scale: request.text_guidance_scale,
  });
  let payload = response;
  if (!response.image && !response.images) {
    const jobId = response.background_job_id || response.id;
    if (!jobId) throw new Error(`${skin.id}: theme returned no image or job id`);
    writeFileSync(join(dir, 'theme-job.json'), `${JSON.stringify({ background_job_id: jobId }, null, 2)}\n`);
    payload = (await waitJob(jobId, `${skin.id} theme`)).last_response;
  }
  const image = payload.image || payload.images?.[0];
  if (!image?.base64) throw new Error(`${skin.id}: theme returned no image`);
  const png = Buffer.from(image.base64, 'base64');
  const decoded = PL.decodePng(png);
  if (decoded.width !== 256 || decoded.height !== 256) {
    throw new Error(`${skin.id}: themed base is ${decoded.width}x${decoded.height}, expected 256x256`);
  }
  const rawPath = join(dir, 'base-raw.png');
  const basePath = join(dir, 'base.png');
  writeFileSync(rawPath, png);
  const transparentPixels = Array.from(decoded.rgba)
    .filter((_, i) => i % 4 === 3 && decoded.rgba[i] < 16).length;
  if (transparentPixels < 256) {
    // Pixflux sometimes returns a neutral-gray matte despite no_background.
    // Use the imagegen skill's deterministic helper to restore hard alpha.
    execFileSync('python3', [
      CHROMA_KEY,
      '--input', rawPath,
      '--out', basePath,
      '--auto-key', 'border',
      '--tolerance', '32',
      '--force',
    ], { stdio: 'inherit' });
  } else {
    writeFileSync(basePath, png);
  }
  const clean = PL.decodePng(readFileSync(basePath));
  const cleanTransparent = Array.from(clean.rgba)
    .filter((_, i) => i % 4 === 3 && clean.rgba[i] < 16).length;
  if (cleanTransparent < 20000) {
    throw new Error(`${skin.id}: themed base lacks a transparent background (${cleanTransparent}px)`);
  }
  execFileSync(process.execPath, [PALETTE_PASS, '--capture', skin.id], { stdio: 'inherit' });
  console.log(`  -> ${skin.id}/base.png 256x256 transparent=${cleanTransparent}px`);
}

async function animate(skin) {
  const dir = join(EVIDENCE, skin.id);
  const rawDir = join(dir, 'raw');
  mkdirSync(rawDir, { recursive: true });
  const basePath = join(dir, 'base.png');
  const firstPng = readFileSync(basePath);
  const action = [
    'Create a seamless eight-phase right-facing side-view flying loop.',
    'Bert stays airborne by flapping his long tail in a clear up/down power stroke as the sole source of lift.',
    'His arms actively counterbalance: the near paw reaches a little forward while the far paw moves slightly behind, then both reverse with the tail stroke.',
    'Use a restrained elbow bend and tiny torso lean; keep the action readable at small game scale.',
    'Keep the outfit design, face, headwear, fur, proportions, feet, outline, palette, right-facing angle, framing, and transparent background unchanged.',
    skin.id === 'dragon' ? 'The tiny costume wings remain folded and static.' : '',
    skin.id === 'ninja' ? 'The short scarf may trail subtly but never hides the tail.' : '',
    skin.id === 'king' ? 'The short cape may trail subtly but never hides the tail.' : '',
    'No camera movement, rotation, squash, blur, cropping, props, extra limbs, or background.',
  ].filter(Boolean).join(' ');
  const request = {
    endpoint: PL.ENDPOINTS.animate,
    action,
    first_frame_source: basePath,
    last_frame_source: basePath,
    frame_count: 8,
    seed: skin.seed,
    drift_threshold: 0,
    enhance_prompt: false,
  };
  writeFileSync(join(dir, 'animate-request.json'), `${JSON.stringify(request, null, 2)}\n`);
  const body = PL.bodyForAnimate({
    firstFrameB64: firstPng.toString('base64'),
    action,
    frames: 8,
    enhance: false,
  });
  body.last_frame = { base64: firstPng.toString('base64') };
  body.seed = skin.seed;
  body.drift_threshold = 0;
  console.log(`animate ${skin.id} ...`);
  const response = await post(PL.ENDPOINTS.animate, body);
  writeFileSync(join(dir, 'animate-job.json'), `${JSON.stringify({
    background_job_id: response.background_job_id,
    usage: response.usage || null,
  }, null, 2)}\n`);
  const job = await waitJob(response.background_job_id, `${skin.id} animate`);
  const imgs = (job.last_response?.images || []).map((im) => Buffer.from(im.base64, 'base64'));
  if (imgs.length < 8) throw new Error(`${skin.id}: returned ${imgs.length} frames, expected at least 8`);
  imgs.forEach((png, i) => writeFileSync(join(rawDir, `frame_${i}.png`), png));
  const decoded = imgs.map((png) => PL.decodePng(png));
  writeFileSync(join(dir, 'raw-sheet.png'), PL.contactSheet(decoded, { cols: decoded.length }));
  console.log(`  -> ${imgs.length} raw frames 256x256`);
}

const phase = process.argv[2];
if (!['theme', 'animate'].includes(phase)) {
  console.error('usage: gen-skins-hires.mjs theme|animate [skinId ...]');
  process.exit(1);
}

for (const skin of pickedSkins()) {
  if (phase === 'theme') await theme(skin);
  else await animate(skin);
}
