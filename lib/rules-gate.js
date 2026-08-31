// Season ruleset gate — shared by bot.js and the tests (single source).
//
// Why: the Season 5 boundary changed COMPETITIVE rules client-side (shop
// multipliers no longer multiply score). /game is served no-store, but a
// mini-app session already open across the boundary keeps the OLD client and
// would submit shop-multiplied scores to the new pure-skill prize board. A
// tournament config entry may carry an optional `minRulesVersion`; submits
// whose body `rules_version` is missing or older are rejected — the player
// just reopens the mini-app (fresh client) and is back in. Tournaments
// without the field accept everything (backward compatible).
const CLIENT_RULES_VERSION = 5; // keep in sync with RULES_VERSION in flappy_bert.html

function rulesVerdict(minRulesVersion, bodyRulesVersion) {
  if (minRulesVersion === undefined || minRulesVersion === null) return { ok: true };
  const v = Number(bodyRulesVersion);
  if (!Number.isInteger(v) || v < minRulesVersion) {
    return { ok: false, reason: 'client_rules_outdated' };
  }
  return { ok: true };
}

module.exports = { rulesVerdict, CLIENT_RULES_VERSION };
