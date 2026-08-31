#!/usr/bin/env node
// pl-fetch.mjs — poll PixelLab background jobs (by id) and save their PNGs.
// Usage: node tools/pl-fetch.mjs <manifest.json> <outDir>
// Manifest: [{ "id": "...", "name": "night-mountains" }, ...]
// Writes <outDir>/<name>.png per completed job + prints a status table.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as PL from '/opt/bert-mmo/scripts/lib/pixellab.mjs';

const KEY = (process.env.PIXELLAB_API_KEY
  || readFileSync('/opt/bert-mmo/scripts/.pixellab.key', 'utf8')).trim();
const H = { Authorization: `Bearer ${KEY}` };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const [manifestPath, outDirArg] = process.argv.slice(2);
if (!manifestPath || !outDirArg) {
  console.error('usage: pl-fetch.mjs <manifest.json> <outDir>');
  process.exit(1);
}
const manifest = JSON.parse(readFileSync(resolve(manifestPath), 'utf8'));
const outDir = resolve(outDirArg);
mkdirSync(outDir, { recursive: true });

async function getJob(id, tries = 5) {
  let last;
  for (let i = 0; i < tries; i++) {
    const r = await fetch(`${PL.BASE}/background-jobs/${id}`, { headers: H });
    if (r.ok) return r.json();
    last = `${r.status}`;
    if (r.status < 500) break;
    await sleep(1500 * (i + 1));
  }
  throw new Error(`job ${id} -> ${last}`);
}

const pending = new Map(manifest.map((m) => [m.id, m.name]));
const t0 = Date.now();
let failed = 0;
while (pending.size && Date.now() - t0 < 600000) {
  for (const [id, name] of [...pending]) {
    const st = await getJob(id);
    if (st.status === 'completed') {
      // Result shapes vary by tool; the pixflux job payload is at
      // last_response.image.base64 (verified live 2026-08-31).
      const lr = st.last_response || st.result || {};
      const imgs = lr.images || (lr.image ? [lr.image] : []);
      const b64 = imgs[0]?.base64 || lr.base64;
      if (!b64) { console.log(`${name}: completed but NO IMAGE (keys: ${Object.keys(st.result || {})})`); failed++; }
      else {
        writeFileSync(join(outDir, `${name}.png`), Buffer.from(b64, 'base64'));
        console.log(`${name}: saved`);
      }
      pending.delete(id);
    } else if (st.status === 'failed' || st.status === 'error') {
      console.log(`${name}: FAILED ${JSON.stringify(st).slice(0, 200)}`);
      failed++;
      pending.delete(id);
    }
  }
  if (pending.size) await sleep(5000);
}
for (const [, name] of pending) { console.log(`${name}: TIMEOUT still processing`); failed++; }
console.log(`done: ${manifest.length - failed}/${manifest.length} saved -> ${outDir}`);
process.exit(failed ? 1 : 0);
