// Prize claim codes — lib/prize-claim.js driven against the REAL db.js queries
// on an ISOLATED temp DB (FLAPPY_DATA_DIR). Must never touch ./flappy_bert.db.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'flappy-prizeclaim-'));
process.env.FLAPPY_DATA_DIR = TMP;

const db = require('../db');
const dbh = db.init();
assert.ok(fs.existsSync(path.join(TMP, 'flappy_bert.db')), 'temp DB created in isolated dir');

const pc = require('../lib/prize-claim');
const { validateTournament, loadTournamentsFromFile } = require('../tournaments-config');

const ROOT = path.join(__dirname, '..');
const ms = (iso) => Date.parse(iso);
const END = '2026-12-01T00:00:00Z';
const AFTER = ms(END) + 1;

const CFG = {
  id: 'cup', name: 'The Test Cup', sponsor: 'S',
  startTime: '2026-09-01T00:00:00Z', endTime: END,
  prizes: [100, 60, 40, 30, 20],
  prizeClaim: { xHandle: '@bertcoincto', payoutNote: 'Prizes are paid out within the first few weeks of December.' },
};
const NO_CLAIM = { id: 'plain', name: 'Plain', sponsor: 'S', startTime: '2026-06-01T00:00:00Z', endTime: '2026-09-01T00:00:00Z', prizes: [100, 60] };
const CONFIGS = [NO_CLAIM, CFG];
const deps = { db };

function seedTournament(id) {
  db.createTournament(id, id, 'S', '2026-09-01T00:00:00Z', END);
}
function addPlayer(id, name, username) { db.upsertPlayer(id, name, username || null); }
function addScore(tid, id, score, playedAt) {
  dbh.prepare('INSERT INTO tournament_scores (tournament_id, telegram_id, score, level, played_at) VALUES (?, ?, ?, 1, ?)')
    .run(tid, id, score, playedAt || '2026-10-01 12:00:00');
}
const codeRows = () => dbh.prepare('SELECT COUNT(*) AS n FROM prize_claim_codes').get().n;

seedTournament('cup');
seedTournament('plain');
// Seven players; 104 and 105 tie on score — 105 got there FIRST so ranks above 104.
[[101, 'Ann', 'ann_x'], [102, 'Bo'], [103, 'Cy'], [104, 'Di'], [105, 'Ed'], [106, 'Flo'], [107, 'Gus']]
  .forEach(([id, n, u]) => addPlayer(id, n, u));
addScore('cup', 101, 480);
addScore('cup', 102, 400);
addScore('cup', 103, 350);
addScore('cup', 104, 300, '2026-10-05 12:00:00');
addScore('cup', 105, 300, '2026-10-02 12:00:00');
addScore('cup', 106, 250);
addScore('cup', 107, 100);
addScore('plain', 101, 480);

// ── code format ─────────────────────────────────────────────────────
test('generateClaimCode: BERT-XXXX-XXXX from the unambiguous alphabet', () => {
  for (let i = 0; i < 500; i++) assert.match(pc.generateClaimCode(), pc.CODE_RE);
  assert.doesNotMatch(pc.generateClaimCode(), /[ILOU]/, 'no look-alike letters after the prefix');
});

test('generateClaimCode: uses the supplied random bytes (deterministic under injection)', () => {
  assert.equal(pc.generateClaimCode(() => Buffer.from([0, 1, 2, 3, 28, 29, 30, 31])), 'BERT-0123-WXYZ');
  assert.equal(pc.generateClaimCode(() => Buffer.from([32, 33, 255, 64, 0, 0, 0, 0])), 'BERT-01Z0-0000');
});

test('generateClaimCode: 5000 codes do not collide', () => {
  const seen = new Set();
  for (let i = 0; i < 5000; i++) seen.add(pc.generateClaimCode());
  assert.equal(seen.size, 5000);
});

// ── config ──────────────────────────────────────────────────────────
test('validatePrizeClaim accepts a well-formed entry and rejects malformed ones', () => {
  assert.equal(pc.validatePrizeClaim(CFG.prizeClaim), true);
  assert.equal(pc.validatePrizeClaim({ xHandle: 'bertcoincto', payoutNote: 'x' }), false, 'handle needs @');
  assert.equal(pc.validatePrizeClaim({ xHandle: '@has space', payoutNote: 'x' }), false);
  assert.equal(pc.validatePrizeClaim({ xHandle: '@waytoolonghandle1', payoutNote: 'x' }), false);
  assert.equal(pc.validatePrizeClaim({ xHandle: '@ok', payoutNote: '' }), false);
  assert.equal(pc.validatePrizeClaim({ xHandle: '@ok' }), false);
  assert.equal(pc.validatePrizeClaim(null), false);
  assert.equal(pc.validatePrizeClaim([]), false);
});

test('tournament config: prizeClaim is optional, must be valid, and needs a prize ladder', () => {
  assert.equal(validateTournament(CFG), true);
  assert.equal(validateTournament({ ...CFG, prizeClaim: { xHandle: 'nope', payoutNote: 'x' } }), false);
  const { prizes, ...noPrizes } = CFG;
  assert.equal(validateTournament(noPrizes), false, 'claim codes without prizes make no sense');
  assert.equal(validateTournament(NO_CLAIM), true);
});

test('real tournaments.json: the Autumn Arc claim goes to @bertcoincto with the December payout note', () => {
  const all = loadTournamentsFromFile(path.join(ROOT, 'tournaments.json'));
  const autumn = all.find((t) => t.id === 'autumn-arc-2026');
  assert.ok(autumn, 'autumn-arc-2026 still loads (a bad prizeClaim would drop the whole entry)');
  assert.equal(autumn.prizeClaim.xHandle, '@bertcoincto');
  assert.match(autumn.prizeClaim.payoutNote, /paid out within the first few weeks of December/);
  assert.deepEqual(pc.claimableTournaments(all, ms(autumn.endTime)).map((t) => t.id), [], 'not at the end instant (submits still accepted)');
  assert.deepEqual(pc.claimableTournaments(all, ms(autumn.endTime) + 1).map((t) => t.id), ['autumn-arc-2026']);
  assert.deepEqual(pc.claimableTournaments(all, ms('2027-06-01T00:00:00Z')).map((t) => t.id), ['autumn-arc-2026'], 'only the Autumn Arc — older prize tournaments carry no claim');
});

// ── who can claim, and when ─────────────────────────────────────────
test('nothing is claimable — and no code is stored — while the tournament is still running', () => {
  const before = codeRows();
  assert.deepEqual(pc.claimsForPlayer(CONFIGS, ms(END) - 1, 101, deps), []);
  assert.deepEqual(pc.claimsForPlayer(CONFIGS, ms(END), 101, deps), [], 'end instant is still live');
  assert.deepEqual(pc.adminClaimList(CONFIGS, ms(END), deps), []);
  assert.equal(codeRows(), before);
});

test('each of the five prize places gets its own code, rank and prize; tie broken by who got there first', () => {
  const expected = [[101, 1, 100], [102, 2, 60], [103, 3, 40], [105, 4, 30], [104, 5, 20]];
  const codes = new Set();
  for (const [id, rank, prize] of expected) {
    const claims = pc.claimsForPlayer(CONFIGS, AFTER, id, deps);
    assert.equal(claims.length, 1, `player ${id} has exactly one claim`);
    const c = claims[0];
    assert.equal(c.tournament_id, 'cup');
    assert.equal(c.tournament_name, 'The Test Cup');
    assert.equal(c.rank, rank);
    assert.equal(c.prize, prize);
    assert.equal(c.xHandle, '@bertcoincto');
    assert.match(c.payoutNote, /first few weeks of December/);
    assert.match(c.code, pc.CODE_RE);
    codes.add(c.code);
  }
  assert.equal(codes.size, 5, 'five distinct codes');
});

test('a player outside the prize places gets nothing, and no code is stored for them', () => {
  const before = codeRows();
  assert.deepEqual(pc.claimsForPlayer(CONFIGS, AFTER, 106, deps), []);
  assert.deepEqual(pc.claimsForPlayer(CONFIGS, AFTER, 107, deps), []);
  assert.deepEqual(pc.claimsForPlayer(CONFIGS, AFTER, 999999, deps), [], 'unknown player');
  assert.deepEqual(pc.claimsForPlayer(CONFIGS, AFTER, null, deps), []);
  assert.deepEqual(pc.claimsForPlayer(CONFIGS, AFTER, undefined, deps), []);
  assert.equal(codeRows(), before);
  assert.equal(db.getPrizeClaimCode('cup', 106), null);
});

test('a tournament without a prizeClaim entry never issues codes, even to its winner', () => {
  assert.deepEqual(pc.claimsForPlayer([NO_CLAIM], AFTER, 101, deps), []);
  assert.equal(db.getPrizeClaimCode('plain', 101), null);
});

test('the code is stable: asking again (string or number id) returns the same code', () => {
  const a = pc.claimsForPlayer(CONFIGS, AFTER, 101, deps)[0].code;
  const b = pc.claimsForPlayer(CONFIGS, AFTER + 86400000, 101, deps)[0].code;
  const c = pc.claimsForPlayer(CONFIGS, AFTER, '101', deps)[0].code;
  assert.equal(a, b);
  assert.equal(a, c);
  assert.equal(db.getPrizeClaimCode('cup', 101), a);
});

test('admin list shows all five places with the SAME codes the players see', () => {
  const lists = pc.adminClaimList(CONFIGS, AFTER, deps);
  assert.equal(lists.length, 1);
  assert.equal(lists[0].tournament_id, 'cup');
  assert.deepEqual(lists[0].places.map((p) => [p.telegram_id, p.rank, p.prize]), [[101, 1, 100], [102, 2, 60], [103, 3, 40], [105, 4, 30], [104, 5, 20]]);
  for (const p of lists[0].places) {
    assert.equal(p.code, pc.claimsForPlayer(CONFIGS, AFTER, p.telegram_id, deps)[0].code);
  }
  const text = pc.adminListText(lists);
  assert.match(text, /The Test Cup \(cup\) — claim via @bertcoincto/);
  assert.match(text, /#1 {2}\$100 {2}BERT-\S+ {2}Ann @ann_x {2}id 101 {2}score 480/);
  assert.equal((text.match(/BERT-/g) || []).length, 5);
});

test('admin list issues codes for winners who have not opened the game yet', () => {
  seedTournament('fresh');
  addScore('fresh', 107, 50);
  const cfg = { ...CFG, id: 'fresh', name: 'Fresh', prizes: [10] };
  assert.equal(db.getPrizeClaimCode('fresh', 107), null);
  const lists = pc.adminClaimList([cfg], AFTER, deps);
  assert.match(lists[0].places[0].code, pc.CODE_RE);
  assert.equal(pc.claimsForPlayer([cfg], AFTER, 107, deps)[0].code, lists[0].places[0].code);
});

// ── code lookup (the check the owner runs when a code arrives on X) ──
test('admin lookup: a valid code names the player and place; case-insensitive; unknown codes are refused', () => {
  const lists = pc.adminClaimList(CONFIGS, AFTER, deps);
  const code = db.getPrizeClaimCode('cup', 102);
  const ok = pc.adminLookupText(code, lists, db);
  assert.match(ok, /^✅ /);
  assert.match(ok, /The Test Cup: #2, \$60, score 400/);
  assert.match(ok, /Player: Bo \(id 102\)/);
  assert.match(pc.adminLookupText(code.toLowerCase(), lists, db), /^✅ /);
  assert.match(pc.adminLookupText('  ' + code + ' ', lists, db), /^✅ /);
  assert.match(pc.adminLookupText('BERT-0000-0000', lists, db), /^❌ .*not a code this bot issued/);
  assert.match(pc.adminLookupText('', lists, db), /^❌ /);
});

// ── disqualification: the board is re-read every time ───────────────
test('removing a winner\'s scores drops their claim and moves the next player up', () => {
  const cyCode = db.getPrizeClaimCode('cup', 103);
  assert.ok(cyCode);
  db.removeTournamentScores(103, 'cup');
  assert.deepEqual(pc.claimsForPlayer(CONFIGS, AFTER, 103, deps), [], 'removed player sees no code');
  const flo = pc.claimsForPlayer(CONFIGS, AFTER, 106, deps);
  assert.equal(flo.length, 1, 'sixth place moves into the prizes');
  assert.equal(flo[0].rank, 5);
  assert.equal(flo[0].prize, 20);
  const ed = pc.claimsForPlayer(CONFIGS, AFTER, 105, deps)[0];
  assert.equal(ed.rank, 3);
  assert.equal(ed.prize, 40);
  assert.equal(ed.code, db.getPrizeClaimCode('cup', 105), 'a player who moves up keeps their code');
  const lists = pc.adminClaimList(CONFIGS, AFTER, deps);
  assert.match(pc.adminLookupText(cyCode, lists, db), /^⚠️ .*NOT currently in a prize place.*Do not pay/);
});

test('a banned player holds no prize place and gets no code, even with scores on the board', () => {
  db.banPlayer(101, 'cheating');
  assert.deepEqual(pc.claimsForPlayer(CONFIGS, AFTER, 101, deps), []);
  const bo = pc.claimsForPlayer(CONFIGS, AFTER, 102, deps)[0];
  assert.equal(bo.rank, 1);
  assert.equal(bo.prize, 100);
  assert.deepEqual(pc.adminClaimList(CONFIGS, AFTER, deps)[0].places.map((p) => p.telegram_id), [102, 105, 104, 106, 107]);
  db.unbanPlayer(101);
  assert.equal(pc.claimsForPlayer(CONFIGS, AFTER, 101, deps)[0].rank, 1);
});

test('the score-reset boundary is honoured (pre-reset scores cannot win)', () => {
  seedTournament('reset');
  addScore('reset', 106, 500, '2026-09-05 00:00:00'); // before the reset
  addScore('reset', 107, 90, '2026-09-20 00:00:00');
  const cfg = { ...CFG, id: 'reset', name: 'Reset', prizes: [50] };
  const since = () => '2026-09-10 00:00:00';
  assert.deepEqual(pc.claimsForPlayer([cfg], AFTER, 106, { db, since }), []);
  assert.equal(pc.claimsForPlayer([cfg], AFTER, 107, { db, since })[0].rank, 1);
});

// ── storage ─────────────────────────────────────────────────────────
test('db: one code per (tournament, player); a second write keeps the first; a clash with another pair is refused', () => {
  seedTournament('store');
  assert.equal(db.createPrizeClaimCode('store', 1, 'BERT-AAAA-AAAA'), 'BERT-AAAA-AAAA');
  assert.equal(db.createPrizeClaimCode('store', 1, 'BERT-BBBB-BBBB'), 'BERT-AAAA-AAAA', 'first code wins');
  assert.equal(db.createPrizeClaimCode('store', 2, 'BERT-AAAA-AAAA'), null, 'code already belongs to another player');
  assert.equal(db.getPrizeClaimCode('store', 2), null);
  assert.equal(db.findPrizeClaimByCode('bert-aaaa-aaaa').telegram_id, 1);
});

test('a random collision is retried with a fresh code', () => {
  seedTournament('retry');
  addScore('retry', 106, 10);
  addScore('retry', 107, 9);
  const cfg = { ...CFG, id: 'retry', name: 'Retry', prizes: [5, 5] };
  const same = Buffer.alloc(8, 7);
  const first = pc.claimsForPlayer([cfg], AFTER, 106, { db, randomBytes: () => same })[0].code;
  let calls = 0;
  const second = pc.claimsForPlayer([cfg], AFTER, 107, { db, randomBytes: () => (++calls <= 2 ? same : Buffer.alloc(8, 9)) })[0].code;
  assert.equal(calls, 3, 'two clashes, then a fresh code');
  assert.notEqual(second, first);
  assert.throws(() => {
    seedTournament('retry2');
    addScore('retry2', 105, 10);
    pc.claimsForPlayer([{ ...cfg, id: 'retry2', prizes: [5] }], AFTER, 105, { db, randomBytes: () => same });
  }, /could not allocate/);
});

// ── player-facing text ──────────────────────────────────────────────
test('/claim reply: code, X account, payout timing', () => {
  const claims = pc.claimsForPlayer(CONFIGS, AFTER, 102, deps);
  const text = pc.claimReplyText(claims);
  assert.match(text, /You finished #2 in The Test Cup — \$60 prize!/);
  assert.ok(text.includes('Your prize claim code: ' + claims[0].code));
  assert.match(text, /To claim, send this code in a DM \(direct message\) to @bertcoincto on X\./);
  assert.match(text, /Prizes are paid out within the first few weeks of December\./);
  assert.match(text, /Do not post it publicly/);
});

test('/claim reply for a non-winner carries no code', () => {
  for (const empty of [[], null, undefined]) {
    const text = pc.claimReplyText(empty);
    assert.match(text, /No prize to claim/);
    assert.doesNotMatch(text, /BERT-/);
  }
});

test('/tournament caption line: only after the end, and never a code or the handle', () => {
  assert.equal(pc.winnersCaptionLine(CFG, ms(END)), '');
  assert.equal(pc.winnersCaptionLine(NO_CLAIM, AFTER), '');
  const line = pc.winnersCaptionLine(CFG, AFTER);
  assert.match(line, /Winners: open the game, or send me \/claim in a private chat/);
  assert.match(line, /paid out within the first few weeks of December/);
  assert.doesNotMatch(line, /BERT-|@/);
});

// ── wiring (source checks on the shipping files) ────────────────────
test('bot.js: the HTTP route verifies Telegram identity before any code lookup', () => {
  const bot = fs.readFileSync(path.join(ROOT, 'bot.js'), 'utf8');
  const m = bot.match(/app\.post\('\/api\/prize-claims'[\s\S]*?\n\}\);/);
  assert.ok(m, 'route present');
  const route = m[0];
  const iVerify = route.indexOf('requireVerifiedUser(req, res)');
  const iReturn = route.indexOf('if (!verified) return;');
  const iClaims = route.indexOf('claimsForPlayer(');
  assert.ok(iVerify > 0 && iReturn > iVerify && iClaims > iReturn, 'verify → bail → lookup, in that order');
  assert.match(route, /claimsForPlayer\(seededTournaments, Date\.now\(\), verified\.id, claimDeps\)/, 'identity from the verified payload only');
  assert.doesNotMatch(route, /req\.body\.telegram_id|req\.query/, 'no caller-supplied identity');
  assert.match(route, /rateLimit\(/);
  assert.match(route, /db\.isBanned\(verified\.id\)/);
});

// ── bot commands (behaviour, through the same functions bot.js sends from) ──
const priv = (id) => ({ from: { id }, chat: { id, type: 'private' } });
const group = (id, type = 'supergroup') => ({ from: { id }, chat: { id: -100123, type } });

test('/claim: a winner gets their code in a private chat', () => {
  const text = pc.claimCommandReply(priv(102), CONFIGS, AFTER, deps);
  assert.ok(text.includes('Your prize claim code: ' + db.getPrizeClaimCode('cup', 102)));
  assert.match(text, /@bertcoincto on X/);
});

test('/claim: NEVER a code in a group, supergroup or channel — even for a winner', () => {
  for (const type of ['group', 'supergroup', 'channel']) {
    const text = pc.claimCommandReply(group(102, type), CONFIGS, AFTER, deps);
    assert.match(text, /private/);
    assert.doesNotMatch(text, /BERT-[0-9A-Z]{4}-/);
  }
});

test('/claim: non-winner, banned winner, still-running tournament → no code; no sender → silence', () => {
  assert.match(pc.claimCommandReply(priv(107), CONFIGS, AFTER, deps), /No prize to claim/);
  assert.match(pc.claimCommandReply(priv(102), CONFIGS, ms(END), deps), /No prize to claim/);
  db.banPlayer(102, 'cheating');
  const banned = pc.claimCommandReply(priv(102), CONFIGS, AFTER, deps);
  db.unbanPlayer(102);
  assert.match(banned, /No prize to claim/);
  assert.doesNotMatch(banned, /BERT-/);
  assert.equal(pc.claimCommandReply({ chat: { id: 1, type: 'private' } }, CONFIGS, AFTER, deps), null);
  assert.equal(pc.claimCommandReply(null, CONFIGS, AFTER, deps), null);
});

test('/prizecodes: silent for non-admins (even winners), refused in groups, list + lookup for an admin in private', () => {
  const ADMINS = [900];
  assert.equal(pc.adminCommandReply(priv(102), undefined, ADMINS, CONFIGS, AFTER, deps), null);
  assert.equal(pc.adminCommandReply(priv(102), 'BERT-0000-0000', ADMINS, CONFIGS, AFTER, deps), null);
  assert.equal(pc.adminCommandReply(priv(900), undefined, [], CONFIGS, AFTER, deps), null, 'no admins configured → nobody');
  assert.equal(pc.adminCommandReply(priv(900), undefined, undefined, CONFIGS, AFTER, deps), null);
  const inGroup = pc.adminCommandReply(group(900), undefined, ADMINS, CONFIGS, AFTER, deps);
  assert.match(inGroup, /private chat/);
  assert.doesNotMatch(inGroup, /BERT-[0-9A-Z]{4}-/);
  const list = pc.adminCommandReply(priv(900), undefined, ADMINS, CONFIGS, AFTER, deps);
  assert.equal((list.match(/BERT-/g) || []).length, 5);
  const code = db.getPrizeClaimCode('cup', 105);
  assert.match(pc.adminCommandReply(priv(900), code, ADMINS, CONFIGS, AFTER, deps), /^✅ .*\n.*\nPlayer: Ed \(id 105\)/);
  assert.match(pc.adminCommandReply(priv(900), 'nope', ADMINS, CONFIGS, AFTER, deps), /^❌ /);
  assert.match(pc.adminCommandReply(priv(900), undefined, ADMINS, CONFIGS, ms(END), deps), /No prize claims open/);
});

test('bot.js: both commands send exactly what the lib decides (no gating re-implemented in the handler)', () => {
  const bot = fs.readFileSync(path.join(ROOT, 'bot.js'), 'utf8');
  const claim = bot.match(/bot\.onText\(prizeClaim\.CLAIM_CMD_RE,[\s\S]*?\n\}\);/)[0];
  assert.match(claim, /if \(prizeClaim\.isForOtherBot\(match && match\[1\], botUsername\)\) return;/);
  assert.match(claim, /const text = prizeClaim\.claimCommandReply\(msg, seededTournaments, Date\.now\(\), claimDeps\);\s+if \(text\) safeSend\(bot\.sendMessage\(msg\.chat\.id, text\)/);
  assert.doesNotMatch(claim, /claimsForPlayer|claimReplyText|parse_mode/);
  const admin = bot.match(/bot\.onText\(prizeClaim\.PRIZECODES_CMD_RE,[\s\S]*?\n\}\);/)[0];
  assert.match(admin, /if \(prizeClaim\.isForOtherBot\(match && match\[1\], botUsername\)\) return;/);
  assert.match(admin, /const text = prizeClaim\.adminCommandReply\(msg, match && match\[2\], ADMIN_IDS, seededTournaments, Date\.now\(\), claimDeps\);\s+if \(text\) safeSend\(bot\.sendMessage\(msg\.chat\.id, text\)/);
  assert.doesNotMatch(admin, /adminClaimList|adminListText|adminLookupText|parse_mode/);
  assert.equal((bot.match(/prizeClaim\.claimsForPlayer\(/g) || []).length, 1, 'only the verified HTTP route calls claimsForPlayer directly');
});

test('command patterns: what triggers, what is captured', () => {
  const c = (s) => pc.CLAIM_CMD_RE.exec(s);
  assert.ok(c('/claim'));
  assert.ok(c('/claim  '));
  assert.equal(c('/claim@FlappyBertBot')[1], 'FlappyBertBot');
  assert.equal(c('/claim')[1], undefined);
  for (const no of ['/claims', '/claim now', ' /claim', 'please /claim', '/claimprize', '/CLAIM x']) assert.equal(c(no), null, no);
  const p = (s) => pc.PRIZECODES_CMD_RE.exec(s);
  assert.equal(p('/prizecodes')[2], undefined);
  assert.equal(p('/prizecodes BERT-0123-WXYZ')[2], 'BERT-0123-WXYZ');
  assert.deepEqual(p('/prizecodes@FlappyBertBot  bert-0123-wxyz ').slice(1, 3), ['FlappyBertBot', 'bert-0123-wxyz']);
  for (const no of ['/prizecodes a b', '/prizecodesx', 'x /prizecodes']) assert.equal(p(no), null, no);
});

test('a command addressed to another bot in a shared group is ignored', () => {
  assert.equal(pc.isForOtherBot('SomeOtherBot', 'FlappyBertBot'), true);
  assert.equal(pc.isForOtherBot('flappybertbot', 'FlappyBertBot'), false, 'usernames are case-insensitive');
  assert.equal(pc.isForOtherBot(undefined, 'FlappyBertBot'), false, 'plain /claim');
  assert.equal(pc.isForOtherBot('SomeOtherBot', null), false, 'own username unknown → answer rather than drop');
});

test('large Telegram ids (above 32 bits) round-trip through the code table and the winner match', () => {
  const BIG = 7812345678;
  seedTournament('big');
  addPlayer(BIG, 'Big');
  addScore('big', BIG, 77);
  const cfg = { ...CFG, id: 'big', name: 'Big', prizes: [10] };
  const claim = pc.claimsForPlayer([cfg], AFTER, BIG, deps)[0];
  assert.equal(claim.rank, 1);
  assert.equal(db.getPrizeClaimCode('big', BIG), claim.code);
  assert.equal(db.findPrizeClaimByCode(claim.code).telegram_id, BIG);
  assert.equal(pc.claimsForPlayer([cfg], AFTER, String(BIG), deps)[0].code, claim.code);
  assert.deepEqual(pc.claimsForPlayer([cfg], AFTER, BIG + 1, deps), []);
});

test('admin lookup of a code whose owner was BANNED after it was issued says do not pay', () => {
  const code = db.getPrizeClaimCode('cup', 104);
  assert.ok(code);
  db.banPlayer(104, 'cheating');
  const text = pc.adminLookupText(code, pc.adminClaimList(CONFIGS, AFTER, deps), db);
  db.unbanPlayer(104);
  assert.match(text, /^⚠️ .*Do not pay/);
});

test('game HTML: winner button + code card, fetched with signed init_data, rendered without innerHTML', () => {
  const html = fs.readFileSync(path.join(ROOT, 'flappy_bert.html'), 'utf8');
  assert.match(html, /id="prizeClaimBtn"[^>]*display:none/);
  assert.match(html, /id="prizeClaimSection"[^>]*display:none/);
  const start = html.indexOf('// ========== PRIZE CLAIM CODES ==========');
  const end = html.indexOf('function updateTournamentUI()');
  assert.ok(start > 0 && end > start);
  const block = html.slice(start, end);
  assert.match(block, /\/api\/prize-claims/);
  assert.match(block, /init_data: initData/);
  assert.match(block, /if \(!initData\) return;/);
  assert.doesNotMatch(block, /innerHTML|insertAdjacentHTML|document\.write/);
  assert.match(block, /'TO CLAIM, SEND THIS CODE IN A DM TO ' \+ c\.xHandle \+ ' ON X\.'/);
  assert.match(block, /DO NOT POST IT PUBLICLY/);
  assert.match(block, /c\.payoutNote/);
});
