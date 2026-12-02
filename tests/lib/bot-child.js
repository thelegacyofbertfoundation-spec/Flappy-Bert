// bot-child.js — Runs the REAL bot.js inside a child process with node-telegram-bot-api replaced by
// a recording stub, so tests can send command texts and see exactly what the bot would send.
// Started by tests/lib/bot-harness.js via fork(); never run directly against production:
//   - refuses to start unless FLAPPY_DATA_DIR is set and is not the repo root (the live DB sits there)
//     and BOT_TOKEN contains "FAKE";
//   - the stub never touches the network (no polling, no Telegram API at all).
// Messages from the parent: { type:'text', id, text, from, chat } → { type:'result', id, sent, renders }.

const Module = require('module');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const dataDir = process.env.FLAPPY_DATA_DIR;
// Symlinks resolved before comparing: a link to the repo root must be refused too.
if (!require('./data-dir-guard').isSafeDataDir(dataDir, ROOT)) {
  console.error('bot-child: FLAPPY_DATA_DIR must be an existing temp dir (never the repo root)');
  process.exit(2);
}
if (!/FAKE/.test(process.env.BOT_TOKEN || '')) {
  console.error('bot-child: BOT_TOKEN must be an obviously fake token (contain FAKE)');
  process.exit(2);
}

const pngDir = process.env.HARNESS_PNG_DIR || null;
let sent = [];
let renders = [];
let pngSeq = 0;
const handlers = []; // { regexp, callback }

class FakeTelegramBot {
  constructor(token, options) {
    this.token = token;
    this.options = options || {};
    this.events = {};
  }
  onText(regexp, callback) { handlers.push({ regexp, callback }); }
  on(event, cb) { (this.events[event] = this.events[event] || []).push(cb); }
  getMe() { return Promise.resolve({ username: 'FlappyHarnessBot' }); }
  _record(entry) { sent.push(entry); return Promise.resolve({ message_id: sent.length }); }
  sendMessage(chatId, text, opts = {}) {
    return this._record({ method: 'sendMessage', chatId, text, parse_mode: opts.parse_mode || null, reply_markup: opts.reply_markup || null });
  }
  sendPhoto(chatId, photo, opts = {}, fileOpts = {}) {
    const buf = Buffer.isBuffer(photo) ? photo : Buffer.from(String(photo));
    let file = null;
    if (pngDir) {
      file = path.join(pngDir, `${String(++pngSeq).padStart(3, '0')}-${fileOpts.filename || 'photo.png'}`);
      fs.writeFileSync(file, buf);
    }
    return this._record({
      method: 'sendPhoto', chatId, caption: opts.caption || null, parse_mode: opts.parse_mode || null,
      bytes: buf.length, png: buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a', sha: crypto.createHash('sha256').update(buf).digest('hex'), file,
    });
  }
  sendDocument(chatId, doc, opts = {}, fileOpts = {}) {
    return this._record({ method: 'sendDocument', chatId, filename: fileOpts.filename || null });
  }
  answerCallbackQuery() { return Promise.resolve(true); }
}

// Record what reaches the card renderers (the real renderers still draw the PNG).
const CARD_PATH = path.join(ROOT, 'leaderboard-card.js');
const realCards = require(CARD_PATH);
const recordingCards = {};
for (const fn of Object.keys(realCards)) {
  recordingCards[fn] = (...args) => {
    renders.push({ fn, args: JSON.parse(JSON.stringify(args)) });
    return realCards[fn](...args);
  };
}

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'node-telegram-bot-api') return FakeTelegramBot;
  if (request === 'dotenv') return { config: () => ({}) }; // never read a .env in tests
  try {
    if (Module._resolveFilename(request, parent, isMain) === CARD_PATH) return recordingCards;
  } catch { /* fall through */ }
  return origLoad.apply(this, arguments);
};

require(path.join(ROOT, 'bot.js'));

async function deliver(msg) {
  sent = [];
  renders = [];
  const pending = [];
  for (const reg of handlers) {
    const result = reg.regexp.exec(msg.text);
    if (!result) continue;
    reg.regexp.lastIndex = 0;
    try {
      const r = reg.callback(msg, result);
      if (r && typeof r.then === 'function') pending.push(r);
    } catch (err) {
      pending.push(Promise.reject(err));
    }
  }
  const settled = await Promise.allSettled(pending);
  // Fire-and-forget sends: wait until nothing new is sent for 60 ms.
  let n = -1;
  while (n !== sent.length) { n = sent.length; await new Promise(r => setTimeout(r, 60)); }
  return { sent, renders, rejected: settled.filter(s => s.status === 'rejected').map(s => String(s.reason && s.reason.message)) };
}

process.on('message', async (m) => {
  if (!m || m.type !== 'text') return;
  const msg = { message_id: 1, date: Math.floor(Date.now() / 1000), text: m.text, from: m.from, chat: m.chat };
  const out = await deliver(msg);
  process.send({ type: 'result', id: m.id, ...out });
});
process.on('disconnect', () => process.exit(0));
setTimeout(() => process.send({ type: 'ready' }), 50);
