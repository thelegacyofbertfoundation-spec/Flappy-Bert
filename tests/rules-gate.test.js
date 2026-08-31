const test = require('node:test');
const assert = require('node:assert/strict');
const { rulesVerdict, CLIENT_RULES_VERSION } = require('../lib/rules-gate');

test('tournaments without minRulesVersion accept everything (backward compatible)', () => {
  assert.equal(rulesVerdict(undefined, undefined).ok, true);
  assert.equal(rulesVerdict(undefined, 1).ok, true);
  assert.equal(rulesVerdict(null, 'garbage').ok, true);
});

test('a gated tournament rejects missing/old/garbage client rules versions', () => {
  for (const bad of [undefined, null, 4, 0, -1, 'abc', 4.5, NaN]) {
    const v = rulesVerdict(5, bad);
    assert.equal(v.ok, false, `expected reject for ${bad}`);
    assert.equal(v.reason, 'client_rules_outdated');
  }
});

test('a gated tournament accepts current and future client rules versions', () => {
  assert.equal(rulesVerdict(5, 5).ok, true);
  assert.equal(rulesVerdict(5, 6).ok, true);
});

test('the shared client constant satisfies the Season 5 gate', () => {
  assert.equal(rulesVerdict(5, CLIENT_RULES_VERSION).ok, true);
});

// --- Source-sync: the shipped client must declare + send the same version.
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'flappy_bert.html'), 'utf8');

test('flappy_bert.html declares RULES_VERSION matching the lib and sends it on tournament submits', () => {
  const m = html.match(/const RULES_VERSION = (\d+);/);
  assert.ok(m, 'RULES_VERSION literal missing');
  assert.equal(Number(m[1]), CLIENT_RULES_VERSION, 'client/lib rules version drift');
  assert.ok(html.includes('rules_version: RULES_VERSION'), 'tournament submit must send rules_version');
});

test('tournaments.json gates the Autumn Arc at rules version 5', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tournaments.json'), 'utf8'));
  const autumn = cfg.find((t) => t.id === 'autumn-arc-2026');
  assert.equal(autumn.minRulesVersion, 5);
});
