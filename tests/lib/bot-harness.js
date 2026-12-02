// bot-harness.js — Starts the real bot.js in a child process (tests/lib/bot-child.js) with a
// recording Telegram stub, an isolated temp data dir, a FAKE bot token and a chosen environment.
// No Telegram traffic, no polling, never the live ./flappy_bert.db.
//
//   const bot = await startBot({ NEW_GAME_API_URL, NEW_GAME_ADMIN_TOKEN, ... });
//   const r = await bot.send('/leaderboard', { from: { id: 900, first_name: 'Admin' } });
//   r.sent    → what the bot sent (sendMessage / sendPhoto records)
//   r.renders → the arguments each card renderer got
//   bot.output() → everything the child printed (stdout + stderr)
//   await bot.close();

const { fork } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHILD = path.join(__dirname, 'bot-child.js');
const FAKE_BOT_TOKEN = '000000000:FAKE-harness-token-not-real';

// Env vars the parent may have that must never reach the bot under test.
const SCRUB = ['BOT_TOKEN', 'WEBAPP_URL', 'API_SECRET', 'ADMIN_IDS', 'PORT', 'FLAPPY_DATA_DIR', 'FLAPPY_TOURNAMENTS_FILE',
  'NEW_GAME_API_URL', 'NEW_GAME_ADMIN_TOKEN', 'CLASSIC_WEBAPP_URL', 'HARNESS_PNG_DIR'];

async function startBot(extraEnv = {}, { pngDir = null, dataDir = null } = {}) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'flappy-botharness-'));
  const env = { ...process.env };
  for (const k of SCRUB) delete env[k];
  Object.assign(env, {
    BOT_TOKEN: FAKE_BOT_TOKEN,
    FLAPPY_DATA_DIR: dir,
    PORT: '0',
    WEBAPP_URL: 'https://play.example.test/game',
    ADMIN_IDS: '900',
    NODE_ENV: 'test',
  }, pngDir ? { HARNESS_PNG_DIR: pngDir } : {}, extraEnv);
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];

  const child = fork(CHILD, [], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let output = '';
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });
  const waiters = new Map();
  let seq = 0;
  let exited = null;
  child.on('message', (m) => {
    if (m && m.type === 'result' && waiters.has(m.id)) { waiters.get(m.id).resolve(m); waiters.delete(m.id); }
    if (m && m.type === 'ready' && waiters.has('ready')) { waiters.get('ready').resolve(m); waiters.delete('ready'); }
  });
  child.on('exit', (code) => {
    exited = code;
    for (const w of waiters.values()) w.reject(new Error(`bot child exited (${code}): ${output.slice(-500)}`));
    waiters.clear();
  });
  await new Promise((resolve, reject) => waiters.set('ready', { resolve, reject }));

  return {
    dataDir: dir,
    output: () => output,
    exited: () => exited,
    send(text, { from = { id: 4242, first_name: 'Tester' }, chat = null } = {}) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        waiters.set(id, { resolve, reject });
        child.send({ type: 'text', id, text, from, chat: chat || { id: from.id, type: 'private' } });
      });
    },
    close() {
      return new Promise((resolve) => {
        if (exited !== null) return resolve();
        child.once('exit', () => resolve());
        child.kill('SIGTERM');
      });
    },
  };
}

module.exports = { startBot, FAKE_BOT_TOKEN };
