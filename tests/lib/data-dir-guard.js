// data-dir-guard.js — Is `dataDir` safe for a bot under test? It must exist and must NOT resolve
// (symlinks, `..`, trailing slashes included) to `root`, the repo root where the live
// ./flappy_bert.db sits. Used by tests/lib/bot-child.js before it loads bot.js.
const fs = require('fs');

function isSafeDataDir(dataDir, root) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
  if (!dataDir || !fs.existsSync(dataDir)) return false;
  const d = real(dataDir);
  return d !== null && d !== real(root);
}

module.exports = { isSafeDataDir };
