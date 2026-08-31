#!/usr/bin/env node
// inject-season5-art.mjs — embed the Season 5 world-art strips + new sprites
// into flappy_bert.html as base64. RE-INJECTABLE: an existing Season 5 block
// is replaced in place, so iterate on assets and re-run freely.
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';

const b64 = (f) => 'data:image/png;base64,' + readFileSync(f).toString('base64');
const HTML = 'flappy_bert.html';
const START = '// ===== Season 5 art pass';
const END = '// ===== end Season 5 art pass =====';

const bands = ['day', 'dusk', 'night'];
const layers = ['mountains', 'skyline', 'rooftops', 'ground'];
const worldEntries = [];
for (const band of bands) {
  for (const layer of layers) {
    worldEntries.push(`    ${band}_${layer}: '${b64(`assets/pixellab/world/${band}-${layer}.png`)}'`);
  }
}

// Premium sprite skins (optional — embedded only for skin dirs that exist).
const skinDirs = existsSync('assets/pixellab/skins')
  ? readdirSync('assets/pixellab/skins', { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  : [];
const skinEntries = skinDirs.map((id) => {
  const frames = readdirSync(`assets/pixellab/skins/${id}`)
    .filter((f) => /^frame_\d+\.png$/.test(f))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
    .map((f) => `'${b64(`assets/pixellab/skins/${id}/${f}`)}'`);
  return `    ${id}: [\n      ${frames.join(',\n      ')}\n    ]`;
});

const block = `${START} (2026-08-31) — world strips (3 day-cycle bands) + laser/slow-mo/pipe-cap sprites + premium skin frames; every draw sits behind its procedural fallback =====
const S5_ART = {};
{
  const _d = {
${worldEntries.join(',\n')},
    pipe_cap: '${b64('assets/pixellab/pipe-cap.png')}'
  };
  for (const k in _d) { const im = new Image(); im.src = _d[k]; S5_ART[k] = im; }
}
function s5Ready(k) { const im = S5_ART[k]; return !!(im && im.complete && im.naturalWidth > 0); }
function s5BandReady(band) { return s5Ready(band + '_mountains') && s5Ready(band + '_skyline') && s5Ready(band + '_rooftops'); }
function s5WorldReady() { return s5BandReady('day') && s5BandReady('dusk') && s5BandReady('night'); }
// New enemy/powerup sprites ride the existing PL_SPR/plReady machinery.
{
  const _s = {
    laser: '${b64('assets/pixellab/laser.png')}',
    slowmo: '${b64('assets/pixellab/slowmo.png')}'
  };
  for (const k in _s) { const im = new Image(); im.src = _s[k]; PL_SPR[k] = im; }
}
// Season 5 premium skins: per-skin animated frame sets. skinFramesReady(id)
// gates the sprite-skin draw path (tint fallback otherwise).
const SKIN_FRAMES = {};
{
  const _sk = {
${skinEntries.join(',\n')}
  };
  for (const id in _sk) {
    SKIN_FRAMES[id] = _sk[id].map((s) => { const im = new Image(); im.src = s; return im; });
  }
}
function skinFramesReady(id) {
  const fr = SKIN_FRAMES[id];
  if (!fr || !fr.length) return false;
  for (const im of fr) if (!(im.complete && im.naturalWidth > 0)) return false;
  return true;
}
${END}`;

let html = readFileSync(HTML, 'utf8');
const si = html.indexOf(START);
if (si >= 0) {
  const ei = html.indexOf(END);
  if (ei < 0) throw new Error('start marker without end marker');
  html = html.slice(0, si) + block + html.slice(ei + END.length);
  console.log('replaced existing Season 5 art block');
} else {
  const anchor = '// ===== end PixelLab aesthetic pass =====';
  if (!html.includes(anchor)) throw new Error('anchor not found: ' + anchor);
  html = html.replace(anchor, anchor + '\n' + block);
  console.log('injected Season 5 art block');
}
writeFileSync(HTML, html);
console.log('embedded:', worldEntries.length, 'world strips + pipe cap + laser + slowmo');
