// Server-authoritative Cloud Functions for Yamio.
// All gameplay state that affects fairness or monetization is mutated only
// here — the RTDB rules block clients from writing the corresponding paths.

const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { setGlobalOptions } = require('firebase-functions/v2');
const admin = require('firebase-admin');
const crypto = require('crypto');

admin.initializeApp();
// maxInstances raised from 50 → 200 for Play Store launch: each active
// player triggers rollDice / submitScore / claimDailyBonus every 30–60s,
// so 50 instances throttles past ~200 concurrent users. 200 is the cap
// the project's current CpuAllocPerProjectRegion quota (200,000 mCPU)
// allows; request a quota increase in GCP Console → IAM & Admin → Quotas
// before bumping this any higher.
setGlobalOptions({
  region: 'us-central1',
  maxInstances: 200,
});

// The local emulator wraps `admin.database`, which hides ServerValue there.
const SERVER_TIMESTAMP = (admin.database.ServerValue || require('firebase-admin/database').ServerValue).TIMESTAMP;
const ROOM_ID_RE = /^[A-Z0-9]{4,8}$/;
const MAX_ROLL = 3;
const MAX_CREDITS = 1000000;
// Power-up rooms are client-authoritative (Extra Roll grants more than the
// standard 3 rolls; Double Points / dice power-ups adjust the score locally).
// These ceilings only guard against runaway spam / absurd totals on the shared
// board — the client enforces the real roll count and score.
const POWERUP_MAX_ROLL = 8;
const POWERUP_MAX_SCORE = 1000;

// ─── Score calculators (mirror js/scoring-rules.js + js/app.js) ─────
// These run server-side every time submitScore is called. If you ever
// change the client's category formulas, change them here too.
const FULL_HOUSE = 25;
const SM_STRAIGHT = 15;
const LG_STRAIGHT = 20;
const YAM_POINTS = 30;

function counts(d) {
  const c = {};
  d.forEach((v) => { c[v] = (c[v] || 0) + 1; });
  return c;
}

const SCORE_CALC = {
  ones:       (d) => d.filter((x) => x === 1).reduce((a, b) => a + b, 0),
  twos:       (d) => d.filter((x) => x === 2).reduce((a, b) => a + b, 0),
  threes:     (d) => d.filter((x) => x === 3).reduce((a, b) => a + b, 0),
  fours:      (d) => d.filter((x) => x === 4).reduce((a, b) => a + b, 0),
  fives:      (d) => d.filter((x) => x === 5).reduce((a, b) => a + b, 0),
  sixes:      (d) => d.filter((x) => x === 6).reduce((a, b) => a + b, 0),
  threeKind:  (d) => (Object.values(counts(d)).some((v) => v >= 3) ? d.reduce((a, b) => a + b, 0) : 0),
  fourKind:   (d) => (Object.values(counts(d)).some((v) => v >= 4) ? d.reduce((a, b) => a + b, 0) : 0),
  fullHouse:  (d) => {
    const v = Object.values(counts(d)).sort();
    // Five of a kind is not a full house: it needs a real three and a pair.
    return (v[0] === 2 && v[1] === 3) ? FULL_HOUSE : 0;
  },
  smStraight: (d) => {
    const u = [...new Set(d)].sort((a, b) => a - b).join('');
    return ['1234', '2345', '3456'].some((p) => u.includes(p)) ? SM_STRAIGHT : 0;
  },
  lgStraight: (d) => {
    const u = [...new Set(d)].sort((a, b) => a - b);
    return (u.length === 5 && u[4] - u[0] === 4) ? LG_STRAIGHT : 0;
  },
  yum:        (d) => (Object.values(counts(d)).some((v) => v === 5) ? YAM_POINTS : 0),
  chance:     (d) => d.reduce((a, b) => a + b, 0)
};
const VALID_CATEGORIES = new Set(Object.keys(SCORE_CALC));

// Random.org isn't reachable from Functions runtime; crypto.randomInt
// is a CSPRNG and is what we want anyway.
function rollOne() {
  return crypto.randomInt(1, 7);
}

function requireAuth(req) {
  const uid = req.auth && req.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'sign in required');
  return uid;
}

function requireRoomId(id) {
  if (typeof id !== 'string' || !ROOM_ID_RE.test(id)) {
    throw new HttpsError('invalid-argument', 'bad roomId');
  }
  return id;
}

function db() { return admin.database(); }

// ─── rollDice ────────────────────────────────────────────────────────
// Authoritative dice generation. Client passes which dice to keep; the
// server reads the current roll number from /serverDice/roll, advances
// it, regenerates the non-held positions, and writes everything back.
// The matching liveDice/dice path stays writable by the client for the
// streaming-roll animation, but the score check below ignores liveDice
// and reads /serverDice — so cheats spoofing liveDice don't affect score.
exports.rollDice = onCall(async (req) => {
  const uid = requireAuth(req);
  const data = req.data || {};
  const roomId = requireRoomId(data.roomId);

  const heldInput = Array.isArray(data.held) ? data.held.slice(0, 5) : [];
  const held = [0, 1, 2, 3, 4].map((i) => !!heldInput[i]);

  const roomRef = db().ref('rooms/' + roomId);
  const snap = await roomRef.once('value');
  const room = snap.val();
  if (!room) throw new HttpsError('not-found', 'no such room');
  if (room.currentTurn !== uid) throw new HttpsError('permission-denied', 'not your turn');

  const sd = (room.players && room.players[uid] && room.players[uid].serverDice) || {};
  const prevDice = Array.isArray(sd.dice) && sd.dice.length === 5 ? sd.dice : [0, 0, 0, 0, 0];
  const prevRoll = typeof sd.roll === 'number' ? sd.roll : 0;

  // Power-up mode grants Extra Roll (a client-authoritative roll count), so the
  // server allows more than the standard 3 rolls; the client enforces the real
  // remaining count. A generous ceiling still caps runaway roll spam.
  const rollCap = room.gameMode === 'powerup' ? POWERUP_MAX_ROLL : MAX_ROLL;
  if (prevRoll >= rollCap) {
    throw new HttpsError('failed-precondition', 'no rolls left');
  }

  // A held die must already have a value > 0 from a previous roll.
  for (let i = 0; i < 5; i++) {
    if (held[i] && (typeof prevDice[i] !== 'number' || prevDice[i] < 1)) {
      held[i] = false;
    }
  }

  // Client-authoritative dice (3D roll): the client reports the faces its local
  // physics landed on so the 3D dice never have to visibly correct to a
  // different value. Accepted only for the non-held slots, and only when every
  // reported value is a valid 1-6 die; otherwise (2D roll, or bad input) the
  // server generates the roll itself as before. Held slots always keep their
  // previous value regardless of what the client sends.
  const clientDice = Array.isArray(data.dice) ? data.dice : null;
  const clientValid = clientDice && clientDice.length === 5 &&
    clientDice.every((v) => Number.isInteger(v) && v >= 1 && v <= 6);

  const newDice = [0, 1, 2, 3, 4].map((i) => {
    if (held[i]) return prevDice[i];
    if (clientValid) return clientDice[i] | 0;
    return rollOne();
  });
  const newRoll = prevRoll + 1;

  await roomRef.child('players/' + uid + '/serverDice').set({
    dice: newDice,
    held: held,
    roll: newRoll,
    ts: SERVER_TIMESTAMP
  });

  return { dice: newDice, held: held, roll: newRoll };
});

// ─── submitScore ─────────────────────────────────────────────────────
// Computes the score for a category from /serverDice (the authoritative
// roll), writes it to /players/$uid/scores/$categoryId, clears
// /serverDice, and advances /currentTurn to the next player by join order.
exports.submitScore = onCall(async (req) => {
  const uid = requireAuth(req);
  const data = req.data || {};
  const roomId = requireRoomId(data.roomId);
  const categoryId = data.categoryId;
  if (!VALID_CATEGORIES.has(categoryId)) {
    throw new HttpsError('invalid-argument', 'bad categoryId');
  }

  const roomRef = db().ref('rooms/' + roomId);
  const snap = await roomRef.once('value');
  const room = snap.val();
  if (!room) throw new HttpsError('not-found', 'no such room');
  if (room.currentTurn !== uid) throw new HttpsError('permission-denied', 'not your turn');

  const player = (room.players && room.players[uid]) || {};
  const isPowerup = room.gameMode === 'powerup';

  // Wildcard "double": the client asks to re-score an ALREADY-filled category to
  // twice its current value, paying by striking a still-empty category to 0.
  // Only valid in power-up rooms.
  const isWildcardDouble = isPowerup && data.wildcardDouble === true;

  if (player.scores && player.scores[categoryId] !== undefined && !isWildcardDouble) {
    throw new HttpsError('failed-precondition', 'category already scored');
  }
  if (isWildcardDouble && !(player.scores && player.scores[categoryId] !== undefined)) {
    throw new HttpsError('failed-precondition', 'wildcard double needs a scored category');
  }

  const sd = player.serverDice || {};
  const dice = Array.isArray(sd.dice) ? sd.dice : null;
  const diceValid = !!dice && dice.length === 5 &&
    dice.every((v) => typeof v === 'number' && v >= 1 && v <= 6);

  let score = 0;
  let finalScore;
  if (isWildcardDouble) {
    // Wildcard: ADD the rolled score (data.score) on top of the category's
    // current recorded value — the player rolled the combo again to add it.
    // Client-authoritative like other power-up scoring (dice can be manipulated
    // locally), but bounded to the cap so a tampered client can't post an absurd
    // total onto the shared board.
    const existing = Number((player.scores || {})[categoryId]) || 0;
    const add = Number(data.score);
    if (!Number.isInteger(add) || add < 0 || add > POWERUP_MAX_SCORE) {
      throw new HttpsError('invalid-argument', 'bad score');
    }
    finalScore = Math.min(POWERUP_MAX_SCORE, existing + add);
    // The add must be paid for with a still-empty category to strike.
    const sc = data.strikeCategory;
    const strikeOk = typeof sc === 'string' && VALID_CATEGORIES.has(sc) &&
      sc !== categoryId && !(player.scores && player.scores[sc] !== undefined);
    if (!strikeOk) {
      throw new HttpsError('failed-precondition', 'wildcard needs an empty category to strike');
    }
  } else if (isPowerup) {
    // Power-up mode is client-authoritative (see rollDice): the client applies
    // dice-manipulating power-ups (Chance Roll, Yam or Strike, Freeze, Lucky
    // Dice) and the Double Points modifier locally, so /serverDice can't be
    // trusted to reproduce the score. Take the client's computed score, bounded
    // to a sane ceiling so a tampered client still can't post an absurd total
    // onto the shared board.
    const cs = Number(data.score);
    if (!Number.isInteger(cs) || cs < 0 || cs > POWERUP_MAX_SCORE) {
      throw new HttpsError('invalid-argument', 'bad score');
    }
    finalScore = cs;
  } else {
    if (!diceValid) {
      throw new HttpsError('failed-precondition', 'no rolled dice on record');
    }
    score = SCORE_CALC[categoryId](dice);
    finalScore = score;
  }

  // ── Mega Yam mode ──────────────────────────────────────────────────
  // Mega Yam scoring: the YAM! box is worth 50 (not 30). Once a real
  // YAM is banked, every additional 5-of-a-kind struck into another
  // category earns a +100 bonus chip, tracked in /players/$uid/megaYamBonus
  // (kept outside /scores so it never inflates the 13-category count).
  // (Mega Yam and power-up modes are mutually exclusive, so `dice`/`score`
  // are always valid inside this block.)
  let megaBonusTotal = null;
  if (room.gameMode === 'megayam') {
    // Mega Yam values (match js/scoring-rules.js MEGAYAM_RULES):
    // YAM 50, small straight 30, large straight 40.
    const isFiveKind = Object.values(counts(dice)).some((v) => v === 5);
    if (categoryId === 'yum' && isFiveKind) {
      finalScore = 50;
    } else if (categoryId === 'smStraight' && score > 0) {
      finalScore = 30;
    } else if (categoryId === 'lgStraight' && score > 0) {
      finalScore = 40;
    }
    if (isFiveKind && categoryId !== 'yum' &&
        player.scores && player.scores.yum > 0) {
      megaBonusTotal = (player.megaYamBonus || 0) + 100;
    }
  }

  const order = Object.entries(room.players || {})
    .sort((a, b) => (a[1].joined || 0) - (b[1].joined || 0))
    .map((e) => e[0]);
  const idx = order.indexOf(uid);
  const nextTurn = order.length > 0 ? order[(idx + 1) % order.length] : uid;

  const updates = {};
  updates['players/' + uid + '/scores/' + categoryId] = finalScore;
  if (megaBonusTotal !== null) {
    updates['players/' + uid + '/megaYamBonus'] = megaBonusTotal;
  }
  // Wildcard power-up (power-up rooms only): strike a second, still-empty
  // category to 0 in the same turn. Must be a valid category, different from the
  // one just scored, and not already filled.
  const strikeCategory = data.strikeCategory;
  if (isPowerup && typeof strikeCategory === 'string' &&
      VALID_CATEGORIES.has(strikeCategory) && strikeCategory !== categoryId &&
      !(player.scores && player.scores[strikeCategory] !== undefined)) {
    updates['players/' + uid + '/scores/' + strikeCategory] = 0;
  }
  updates['players/' + uid + '/serverDice'] = null;
  updates['players/' + uid + '/liveDice'] = null;
  updates['currentTurn'] = nextTurn;
  updates['rollCount'] = 0;
  await roomRef.update(updates);

  // Ranked ladder: keep the server's own copy of every score in a matchmaking
  // game. The result is settled from this copy, never from the room (which the
  // players can write to). Never blocks scoring.
  if (room.mode === 'matchmaking') {
    try {
      const mref = db().ref('rankedMatches/' + rankedKey(roomId, room));
      const ledger = {};
      Object.keys(updates).forEach((k) => {
        const pre = 'players/' + uid + '/scores/';
        if (k.indexOf(pre) === 0) ledger['scores/' + uid + '/' + k.slice(pre.length)] = updates[k];
      });
      if (megaBonusTotal !== null) ledger['mega/' + uid] = megaBonusTotal;
      ledger['players/' + uid] = true;
      await mref.update(ledger);
      await mref.child('startedAt').transaction((cur) => (cur ? undefined : Date.now()));
    } catch (e) { /* ladder bookkeeping only */ }
  }

  return { score: finalScore, nextTurn, megaBonus: megaBonusTotal };
});

// ─── setUsername ─────────────────────────────────────────────────────
// Server-authoritative display-name gate. The client runs the same filter
// (js/username-filter.js) for instant feedback, but the name other players
// can see must clear this check too, so a tampered client can't slip a blocked
// name past the server. The approved name is stored at /users/$uid/name, a
// path the RTDB rules keep read-only to clients (only this function writes it).
//
// Keep this list in sync with js/username-filter.js. Words are assembled from
// char arrays so the source file carries no plain slurs.
const USERNAME_MAX = 20;
const BAD_WORDS = [
  ['f','u','c','k'], ['s','h','i','t'], ['b','i','t','c','h'],
  ['a','s','s','h','o','l','e'], ['b','a','s','t','a','r','d'],
  ['d','i','c','k','h','e','a','d'], ['c','u','n','t'], ['p','u','s','s','y'],
  ['c','o','c','k','s','u','c','k','e','r'], ['m','o','t','h','e','r','f','u','c','k'],
  ['j','e','r','k','o','f','f'], ['w','h','o','r','e'], ['s','l','u','t'],
  ['r','e','t','a','r','d'], ['n','i','g','g','e','r'], ['n','i','g','g','a'],
  ['f','a','g','g','o','t'], ['f','a','g'], ['c','h','i','n','k'],
  ['s','p','i','c'], ['k','i','k','e'], ['t','r','a','n','n','y'],
  ['d','y','k','e'], ['j','i','z','z'], ['c','u','m','s','h','o','t'],
  ['b','l','o','w','j','o','b'], ['h','a','n','d','j','o','b'],
  ['r','i','m','j','o','b'], ['a','n','a','l','s','e','x'],
  ['h','i','t','l','e','r'], ['n','a','z','i'], ['k','k','k'],
  // Québécois sacres + French profanity/slurs (accents folded by normalizeName:
  // é→e, â→a, ç→c …). Forms chosen to avoid common-word false positives.
  ['t','a','b','a','r','n','a'], ['b','a','r','n','a','k'],
  ['c','a','l','i','s','s','e'], ['c','a','l','i','c','e'], ['c','r','i','s','s','e'],
  ['c','r','i','s','s'], ['e','s','t','i','e'],  // safe-listed vs Crissy / bestie
  ['o','s','t','i','e'], ['c','i','b','o','i','r','e'], ['v','i','a','r','g','e'],
  ['c','a','l','v','a','i','r','e'], ['m','a','r','d','e'], ['m','e','r','d','e'],
  ['p','u','t','a','i','n'], ['s','a','l','o','p'], ['s','a','l','a','u','d'],
  ['c','o','n','n','a','r','d'], ['c','o','n','n','a','s','s','e'],
  ['e','n','c','u','l','e'], ['e','n','f','o','i','r','e'], ['t','a','p','e','t','t','e'],
  ['n','e','g','r','e'], ['b','o','u','g','n','o','u','l','e'],
  ['y','o','u','p','i','n'], ['g','u','i','d','o','u','n','e']
].map((a) => a.join(''));
const LEET_MAP = {
  '0':'o','1':'i','!':'i','|':'i','3':'e','4':'a','@':'a','5':'s','$':'s',
  '7':'t','+':'t','8':'b','9':'g','¢':'c','€':'e','£':'l',
  'á':'a','à':'a','ä':'a','â':'a','ã':'a','å':'a','ā':'a',
  'é':'e','è':'e','ë':'e','ê':'e','ē':'e',
  'í':'i','ì':'i','ï':'i','î':'i','ī':'i',
  'ó':'o','ò':'o','ö':'o','ô':'o','õ':'o','ø':'o','ō':'o',
  'ú':'u','ù':'u','ü':'u','û':'u','ū':'u',
  'ý':'y','ÿ':'y','ñ':'n','ç':'c','ß':'s'
};
function normalizeName(name) {
  const lower = String(name || '').toLowerCase();
  let out = '';
  for (const ch of lower) {
    if (LEET_MAP[ch]) { out += LEET_MAP[ch]; continue; }
    if (ch >= 'a' && ch <= 'z') { out += ch; }
  }
  return out;
}
// Innocent words that merely contain a blocked substring. A block only fires
// when a bad word appears outside every occurrence of a safe word, so "bestie"
// and "crissy" pass while "estie"/"criss"/"crisslover" are still caught. Also
// clears English false positives (Scunthorpe→cunt, spice→spic, shiitake→shit).
// Keep in sync with js/username-filter.js.
const SAFE_BASE = [
  'bestie', 'besties', 'westie', 'crissy', 'crisscross', 'crisscrossing',
  'spice', 'spices', 'spicy', 'spicier', 'conspicuous', 'suspicious',
  'auspicious', 'despicable', 'scunthorpe', 'shiitake'
];
// Also cover de-stretched forms (e.g. "shiitake" → "shitake") so the safe word
// is still found when scanning the collapsed name.
const SAFE_WORDS = SAFE_BASE.concat(SAFE_BASE.map((w) => w.replace(/(.)\1+/g, '$1')));
function safeRanges(s) {
  const r = [];
  for (const w of SAFE_WORDS) {
    let i = 0;
    while ((i = s.indexOf(w, i)) !== -1) { r.push([i, i + w.length]); i += 1; }
  }
  return r;
}
function occursExposed(s, word, ranges) {
  let i = 0;
  while ((i = s.indexOf(word, i)) !== -1) {
    const a = i, b = i + word.length;
    if (!ranges.some((rr) => a >= rr[0] && b <= rr[1])) return true;
    i += 1;
  }
  return false;
}
function isNameClean(name) {
  const norm = normalizeName(name);
  const collapsed = norm.replace(/(.)\1+/g, '$1');
  const rNorm = safeRanges(norm);
  const rColl = safeRanges(collapsed);
  for (const w of BAD_WORDS) {
    if (occursExposed(norm, w, rNorm) || occursExposed(collapsed, w, rColl)) return false;
  }
  return true;
}

exports.setUsername = onCall(async (req) => {
  const uid = requireAuth(req);
  const data = req.data || {};
  const raw = (typeof data.name === 'string' ? data.name : '').trim();
  if (!raw) throw new HttpsError('invalid-argument', 'Enter your name first!');
  if (raw.length > USERNAME_MAX) {
    throw new HttpsError('invalid-argument', 'Name is too long (max 20).');
  }
  if (!isNameClean(raw)) {
    throw new HttpsError('invalid-argument', 'Please choose a different username.');
  }
  await db().ref('users/' + uid + '/name').set(raw);
  return { name: raw };
});

// ─── claimDailyBonus ─────────────────────────────────────────────────
// 7-day cycling streak. The reward table mirrors rewardForStreakDay in
// js/daily-bonus-challenge-overlay.js. Server is the only place credits
// get added, so the client can't fabricate a claim or replay yesterday's.
function rewardForStreakDay(day) {
  // 7-day cycle that mirrors rewardForStreakDay in
  // js/daily-bonus-challenge-overlay.js. If you change one, change both.
  if (day <= 0) return 1;
  const idx = ((day - 1) % 7) + 1;
  if (idx === 7) return 5;
  if (idx === 6) return 3;
  if (idx >= 3) return 2;
  return 1;
}

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

function yesterdayKey() {
  return new Date(Date.now() - 86400000).toISOString().slice(0, 10);
}

exports.claimDailyBonus = onCall(async (req) => {
  const uid = requireAuth(req);
  const userRef = db().ref('users/' + uid);

  const result = await userRef.transaction((curr) => {
    const u = curr || {};
    const bonus = u.dailyBonus || {};
    const wallet = u.creditWallet || { credits: 0, earned: 0, spent: 0 };

    const today = todayKey();
    if (bonus.lastDate === today) {
      // Already claimed today — abort transaction.
      return;
    }
    const yesterday = yesterdayKey();
    const newStreak = bonus.lastDate === yesterday ? (Number(bonus.streak) || 0) + 1 : 1;
    const reward = rewardForStreakDay(newStreak);

    const earned = Math.min(MAX_CREDITS, (Number(wallet.earned) || 0) + reward);
    const spent = Math.min(MAX_CREDITS, Number(wallet.spent) || 0);
    const credits = Math.max(0, Math.min(MAX_CREDITS, earned - spent));

    u.dailyBonus = {
      lastDate: today,
      streak: newStreak,
      lastClaimedAt: SERVER_TIMESTAMP
    };
    u.creditWallet = {
      credits,
      earned,
      spent,
      lastReason: 'daily-bonus-day-' + newStreak,
      updatedAt: SERVER_TIMESTAMP
    };
    return u;
  });

  if (!result.committed) {
    throw new HttpsError('failed-precondition', 'already claimed today');
  }
  const after = result.snapshot.val();
  const streak = after.dailyBonus.streak;
  return {
    streak,
    credits: after.creditWallet.credits,
    earned: after.creditWallet.earned,
    spent: after.creditWallet.spent,
    reward: rewardForStreakDay(streak),
    lastDate: after.dailyBonus.lastDate
  };
});

// ─── trackSource ─────────────────────────────────────────────────────
// Counts where players come from (links like yamio.io/?src=tiktok). The
// game sends 'visit' once per device and 'signup' once per account after a
// real (non-anonymous) sign-in. Totals land in sources/<src> for the owner
// to read in the Firebase console; clients can't read or write them.
const SOURCE_RE = /^[a-z0-9_-]{1,24}$/;

exports.trackSource = onCall(async (req) => {
  const uid = requireAuth(req);
  const d = req.data || {};
  const src = String(d.src || '').toLowerCase();
  const event = d.event === 'signup' ? 'signup' : 'visit';
  if (!SOURCE_RE.test(src)) throw new HttpsError('invalid-argument', 'bad source');
  if (event === 'signup') {
    const provider = req.auth.token && req.auth.token.firebase && req.auth.token.firebase.sign_in_provider;
    if (!provider || provider === 'anonymous') throw new HttpsError('failed-precondition', 'sign in first');
  }
  // One count per device for visits, one per account for sign-ups.
  const seenRef = db().ref((event === 'signup' ? 'sourceSignups/' : 'sourceSeen/') + uid);
  const seen = await seenRef.transaction((cur) => (cur ? undefined : { src, at: Date.now() }));
  if (!seen.committed) return { counted: false };
  const field = event === 'signup' ? 'signups' : 'visits';
  const inc = (ref) => ref.transaction((n) => (Number(n) || 0) + 1);
  await Promise.all([
    inc(db().ref('sources/' + src + '/' + field)),
    inc(db().ref('sources/' + src + '/days/' + todayKey() + '/' + field))
  ]);
  return { counted: true };
});

// ─── claimAdReward ───────────────────────────────────────────────────
// Credits for watching a rewarded ad in the iOS app. The ad itself plays on
// the device, so the limits live here: a daily cap and a short gap between
// claims keep a modified client from farming credits.
const AD_REWARD = 50;
const AD_DAILY_CAP = 10;
const AD_MIN_GAP_MS = 20000;

// The leaderboard lists account holders only. This tidies rows written before
// that rule: rows owned by a real account get the `acct` flag the board looks
// for, rows owned by a guest (or by a deleted user) are removed. Any player
// may ask for it; it runs at most once every ten minutes.
const SWEEP_EVERY_MS = 10 * 60 * 1000;
exports.leaderboardSweep = onCall(async (req) => {
  requireAuth(req);
  const now = Date.now();
  const lock = await db().ref('leaderboardMeta/sweepAt').transaction((cur) => (
    (typeof cur === 'number' && now - cur < SWEEP_EVERY_MS) ? undefined : now
  ));
  if (!lock.committed) return { ran: false, kept: 0, removed: 0 };
  const snap = await db().ref('leaderboard').once('value');
  const pending = [];
  snap.forEach((child) => { const v = child.val() || {}; if (v.acct !== true) pending.push(child.key); });
  let kept = 0, removed = 0;
  for (let i = 0; i < pending.length; i += 100) {
    const batch = pending.slice(i, i + 100);
    const res = await admin.auth().getUsers(batch.map((uid) => ({ uid })));
    const real = new Set(res.users.filter((u) => (u.providerData || []).length > 0).map((u) => u.uid));
    const updates = {};
    batch.forEach((uid) => {
      if (real.has(uid)) { updates[uid + '/acct'] = true; kept++; } else { updates[uid] = null; removed++; }
    });
    await db().ref('leaderboard').update(updates);
  }
  return { ran: true, kept, removed };
});

exports.claimAdReward = onCall(async (req) => {
  const uid = requireAuth(req);
  const userRef = db().ref('users/' + uid);
  const now = Date.now();
  const today = todayKey();
  let reason = '';

  const result = await userRef.transaction((curr) => {
    const u = curr || {};
    const ads = u.adRewards || {};
    const count = ads.date === today ? (Number(ads.count) || 0) : 0;
    if (count >= AD_DAILY_CAP) { reason = 'daily limit'; return; }
    if (now - (Number(ads.lastAt) || 0) < AD_MIN_GAP_MS) { reason = 'too soon'; return; }
    reason = '';
    const wallet = u.creditWallet || { credits: 0, earned: 0, spent: 0 };
    const earned = Math.min(MAX_CREDITS, (Number(wallet.earned) || 0) + AD_REWARD);
    const spent = Math.min(MAX_CREDITS, Number(wallet.spent) || 0);
    const credits = Math.max(0, Math.min(MAX_CREDITS, earned - spent));
    u.adRewards = { date: today, count: count + 1, lastAt: now };
    u.creditWallet = {
      credits, earned, spent,
      lastReason: 'ad-reward',
      updatedAt: SERVER_TIMESTAMP
    };
    return u;
  });

  if (!result.committed) {
    throw new HttpsError('resource-exhausted', reason || 'not available');
  }
  const after = result.snapshot.val();
  return {
    reward: AD_REWARD,
    left: Math.max(0, AD_DAILY_CAP - after.adRewards.count),
    credits: after.creditWallet.credits,
    earned: after.creditWallet.earned,
    spent: after.creditWallet.spent
  };
});

// ─── claimNoAds ───────────────────────────────────────────────────────
// "Remove ads" in-app purchase (non-consumable, iOS). The app sends the
// StoreKit 2 signed transaction (a JWS). We check that its certificate chain
// ends at Apple Root CA - G3, that the signature is valid, and that it is
// this app's Remove ads product, then set users/$uid/noAds. One purchase may
// be linked to a few accounts (same Apple ID, new Yamio account).
const NO_ADS_PRODUCT = 'io.yamio.app.removeads';
const APP_BUNDLE_ID = 'io.yamio.app';
const NO_ADS_MAX_ACCOUNTS = 3;
const APPLE_ROOT_URL = 'https://www.apple.com/certificateauthority/AppleRootCA-G3.cer';
let appleRootDer = null;

async function getAppleRoot() {
  if (appleRootDer) return appleRootDer;
  const res = await fetch(APPLE_ROOT_URL);
  if (!res.ok) throw new Error('apple root fetch ' + res.status);
  appleRootDer = Buffer.from(await res.arrayBuffer());
  return appleRootDer;
}

function b64urlJson(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

// Returns the decoded payload, or throws. rootDer: Apple's root certificate.
function verifyAppleJws(jws, rootDer) {
  const parts = String(jws || '').split('.');
  if (parts.length !== 3) throw new Error('bad jws');
  const header = b64urlJson(parts[0]);
  if (header.alg !== 'ES256' || !Array.isArray(header.x5c) || header.x5c.length < 3) throw new Error('bad header');
  const certs = header.x5c.map(c => new crypto.X509Certificate(Buffer.from(c, 'base64')));
  const root = new crypto.X509Certificate(rootDer);
  const [leaf, inter, top] = certs;
  if (!top.raw.equals(root.raw)) throw new Error('not apple root');
  if (!inter.checkIssued(top) || !inter.verify(top.publicKey)) throw new Error('bad intermediate');
  if (!leaf.checkIssued(inter) || !leaf.verify(inter.publicKey)) throw new Error('bad leaf');
  const now = Date.now();
  for (const c of [leaf, inter]) {
    if (now < Date.parse(c.validFrom) || now > Date.parse(c.validTo)) throw new Error('cert expired');
  }
  const ok = crypto.verify('sha256', Buffer.from(parts[0] + '.' + parts[1]),
    { key: leaf.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new Error('bad signature');
  return b64urlJson(parts[1]);
}

exports.claimNoAds = onCall(async (req) => {
  const uid = requireAuth(req);
  const jws = req.data && req.data.jws;
  if (typeof jws !== 'string' || jws.length > 20000) throw new HttpsError('invalid-argument', 'jws required');
  let tx;
  try {
    tx = verifyAppleJws(jws, req.data.__testRoot && process.env.FUNCTIONS_EMULATOR === 'true'
      ? Buffer.from(req.data.__testRoot, 'base64') : await getAppleRoot());
  } catch (e) {
    throw new HttpsError('permission-denied', 'purchase not verified');
  }
  if (tx.bundleId !== APP_BUNDLE_ID || tx.productId !== NO_ADS_PRODUCT || tx.revocationDate) {
    throw new HttpsError('permission-denied', 'not the remove ads purchase');
  }
  const orig = String(tx.originalTransactionId || tx.transactionId || '').replace(/[^0-9A-Za-z_-]/g, '');
  if (!orig) throw new HttpsError('invalid-argument', 'no transaction id');

  const link = await db().ref('purchases/noAds/' + orig).transaction((curr) => {
    const c = curr || { accounts: {} };
    c.accounts = c.accounts || {};
    if (!c.accounts[uid] && Object.keys(c.accounts).length >= NO_ADS_MAX_ACCOUNTS) return;
    c.accounts[uid] = true;
    c.env = tx.environment || '';
    return c;
  });
  if (!link.committed) throw new HttpsError('resource-exhausted', 'purchase used on too many accounts');
  await db().ref('users/' + uid + '/noAds').set({ since: SERVER_TIMESTAMP, tx: orig });
  return { noAds: true };
});

// ─── stripeWebhook ────────────────────────────────────────────────────
// "Remove ads" bought on yamio.io through a Stripe Payment Link. The game
// opens the link with ?client_reference_id=<uid>. Stripe calls this endpoint
// when the checkout completes (also for $0 with a 100% promotion code) and
// when a charge is refunded. The Stripe-Signature header is checked with the
// endpoint's signing secret (Secret Manager: STRIPE_WEBHOOK_SECRET).
const STRIPE_WEBHOOK_SECRET = defineSecret('STRIPE_WEBHOOK_SECRET');
const STRIPE_TOLERANCE_S = 300;

function verifyStripeSignature(rawBody, header, secret, nowS) {
  if (!rawBody || !header || !secret) return false;
  const parts = String(header).split(',').map(x => x.trim().split('='));
  const t = (parts.find(p => p[0] === 't') || [])[1];
  const sigs = parts.filter(p => p[0] === 'v1').map(p => p[1]);
  if (!t || !sigs.length) return false;
  if (Math.abs((nowS || Math.floor(Date.now() / 1000)) - Number(t)) > STRIPE_TOLERANCE_S) return false;
  const expected = crypto.createHmac('sha256', secret).update(t + '.' + rawBody.toString('utf8')).digest('hex');
  const exp = Buffer.from(expected, 'utf8');
  return sigs.some(sig => {
    const got = Buffer.from(String(sig), 'utf8');
    return got.length === exp.length && crypto.timingSafeEqual(got, exp);
  });
}

function cleanUid(v) {
  const s = String(v || '');
  return /^[A-Za-z0-9_-]{10,128}$/.test(s) ? s : '';
}
function cleanKey(v) {
  return String(v || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 120);
}

exports.stripeWebhook = onRequest({ secrets: [STRIPE_WEBHOOK_SECRET], cors: false }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
  const ok = verifyStripeSignature(req.rawBody, req.get('stripe-signature'), STRIPE_WEBHOOK_SECRET.value());
  if (!ok) { res.status(400).send('bad signature'); return; }
  let event;
  try { event = JSON.parse(req.rawBody.toString('utf8')); } catch (e) { res.status(400).send('bad json'); return; }
  const obj = (event && event.data && event.data.object) || {};
  try {
    if (event.type === 'checkout.session.completed') {
      const uid = cleanUid(obj.client_reference_id);
      const paid = obj.payment_status === 'paid' || obj.payment_status === 'no_payment_required';
      if (!uid || !paid || obj.mode !== 'payment') { res.json({ ignored: true }); return; }
      const pi = cleanKey(obj.payment_intent);
      const session = cleanKey(obj.id);
      await db().ref('users/' + uid + '/noAds').set({
        since: SERVER_TIMESTAMP, src: 'stripe', session, pi, live: !!event.livemode
      });
      if (pi) await db().ref('purchases/stripe/' + pi).set({ uid, session, at: SERVER_TIMESTAMP });
      res.json({ noAds: true });
      return;
    }
    if (event.type === 'charge.refunded') {
      const pi = cleanKey(obj.payment_intent);
      if (!pi || !obj.refunded) { res.json({ ignored: true }); return; }
      const link = (await db().ref('purchases/stripe/' + pi).once('value')).val();
      const uid = link && cleanUid(link.uid);
      if (uid) {
        const cur = (await db().ref('users/' + uid + '/noAds').once('value')).val();
        if (cur && cur.src === 'stripe' && cur.pi === pi) await db().ref('users/' + uid + '/noAds').remove();
        await db().ref('purchases/stripe/' + pi + '/refunded').set(true);
      }
      res.json({ refunded: !!uid });
      return;
    }
    res.json({ ignored: true });
  } catch (e) {
    console.error('stripeWebhook', e);
    res.status(500).send('error');
  }
});

// ─── purchaseSkin ────────────────────────────────────────────────────
// Merged catalog: store.js SKINS for the basic colour skins (cost 1) and
// login-feature-finalizer.js SKINS for the premium tier. Where IDs overlap,
// the finalizer's price wins because its buySkin overrides store.js's at
// load time and is what users actually pay. Keep this table in sync with
// both files — if a new skin lands client-side without a row here,
// purchaseSkin throws "unknown skin" and the unlock silently fails.
const SKIN_COSTS = {
  // Basic palette (store.js)
  classic:  0,
  red:      1,
  blue:     1,
  green:    1,
  purple:   1,
  orange:   1,
  pink:     1,
  black:    1,
  teal:     1,
  candy:    25,
  ocean:    50,
  midnight: 100,
  rosegold: 200,
  // Premium tier (login-feature-finalizer.js)
  gold:     5,
  neon:     8,
  ice:      10,
  fire:     15,
  galaxy:   25,
  emerald:  40,
  ruby:     60,
  sapphire: 90,
  sunset:   130,
  aurora:   175,
  obsidian: 225,
  phantom:  300,
  toxic:    400,
  lava:     525,
  frost:    700,
  royal:    900,
  cosmic:   1150,
  dragon:   1450,
  mythic:   1750,
  diamond:  2000,
  // Elite tier — heartbeat-halo dice (login-feature-finalizer.js)
  celestial: 2500,
  inferno:   3000,
  venom:     3500,
  eclipse:   4000,
  prism:     5000,
  // Animated tier — flames, lightning… (css/animated-skins.css)
  blaze:     6500,
  storm:     8000,
  plasma:    10000,
  vortex:    12500
};

exports.purchaseSkin = onCall(async (req) => {
  const uid = requireAuth(req);
  const data = req.data || {};
  const skinId = data.skinId;
  if (typeof skinId !== 'string' || skinId.length > 30 || !(skinId in SKIN_COSTS)) {
    throw new HttpsError('invalid-argument', 'unknown skin');
  }
  const cost = SKIN_COSTS[skinId];

  const userRef = db().ref('users/' + uid);

  // Authoritative pre-read for clean, correct user-facing errors. Admin reads
  // are strongly consistent, so this reflects the true wallet — unlike the
  // transaction's optimistic first pass, which Firebase may run against a
  // not-yet-loaded `null` snapshot.
  const before = (await userRef.once('value')).val() || {};
  if ((before.skins || {})[skinId]) {
    throw new HttpsError('already-exists', 'skin already owned');
  }
  const haveCredits = Math.max(0, Number((before.creditWallet || {}).credits) || 0);
  if (cost > 0 && haveCredits < cost) {
    throw new HttpsError('failed-precondition', 'insufficient credits');
  }

  const result = await userRef.transaction((curr) => {
    // Firebase invokes this update function optimistically and can pass `null`
    // before the real node is loaded, then re-runs it against the true value.
    // Returning undefined (abort) on that null pass would kill the whole
    // transaction and wrongly reject a player who actually has credits — the
    // exact bug that made every purchase say "not enough credits". So on a null
    // pass, return null to force the SDK to load real data and re-run instead
    // of aborting. (A genuinely wallet-less/short player was already rejected by
    // the pre-read above, so we never reach here for them.)
    if (curr === null) return null;

    const u = curr;
    const wallet = u.creditWallet || { credits: 0, earned: 0, spent: 0 };
    const skins = u.skins || {};

    if (skins[skinId]) return; // owned in a race — abort, reported below.
    const credits = Math.max(0, Number(wallet.credits) || 0);
    if (cost > 0 && credits < cost) return; // raced below cost — abort.

    // Deduct from the authoritative `credits` field (what the affordability
    // check reads) rather than recomputing earned - spent, so a legacy wallet
    // whose earned/spent don't reconcile can't silently wipe the balance.
    const earned = Math.min(MAX_CREDITS, Number(wallet.earned) || 0);
    const spent = Math.min(MAX_CREDITS, (Number(wallet.spent) || 0) + cost);
    const newCredits = Math.max(0, Math.min(MAX_CREDITS, credits - cost));

    u.skins = Object.assign({}, skins, { [skinId]: true });
    u.creditWallet = {
      credits: newCredits,
      earned,
      spent,
      lastReason: 'skin-' + skinId,
      updatedAt: SERVER_TIMESTAMP
    };
    return u;
  });

  if (!result.committed) {
    // Re-read to disambiguate: a race may have granted the skin or spent the
    // credits between the pre-read and the transaction. Report distinctly so
    // the client never mistakes "insufficient" for "already owned" (which would
    // hand over the skin without charging).
    const current = (await userRef.once('value')).val() || {};
    if ((current.skins || {})[skinId]) {
      throw new HttpsError('already-exists', 'skin already owned');
    }
    throw new HttpsError('failed-precondition', 'insufficient credits');
  }
  const after = result.snapshot.val() || {};
  const w = after.creditWallet || { credits: 0, earned: 0, spent: 0 };
  return {
    skinId,
    cost,
    credits: Math.max(0, Number(w.credits) || 0),
    earned: Math.max(0, Number(w.earned) || 0),
    spent: Math.max(0, Number(w.spent) || 0)
  };
});

// ─── purchaseAvatar ──────────────────────────────────────────────────
// Premium profile avatars bought with credits. Mirrors purchaseSkin: a
// server-authoritative transaction that deducts credits and records
// ownership under users/$uid/avatars. Keep AVATAR_COSTS in sync with the
// PREMIUM catalog in js/profile-avatar.js — a client-only avatar with no
// row here fails with "unknown avatar".
const AVATAR_COSTS = {
  p_flame:  15,
  p_frost:  25,
  p_gold:   50,
  p_cosmic: 100,
  p_crown:  200,
  p_dragon: 400,
  // Elite tier — heartbeat-halo avatars (js/profile-avatar.js)
  p_celestial: 2500,
  p_inferno:   3000,
  p_venom:     3500,
  p_eclipse:   4000,
  p_prism:     5000
};

exports.purchaseAvatar = onCall(async (req) => {
  const uid = requireAuth(req);
  const data = req.data || {};
  const avatarId = data.avatarId;
  if (typeof avatarId !== 'string' || avatarId.length > 30 || !(avatarId in AVATAR_COSTS)) {
    throw new HttpsError('invalid-argument', 'unknown avatar');
  }
  const cost = AVATAR_COSTS[avatarId];

  const userRef = db().ref('users/' + uid);

  const before = (await userRef.once('value')).val() || {};
  if ((before.avatars || {})[avatarId]) {
    throw new HttpsError('already-exists', 'avatar already owned');
  }
  const haveCredits = Math.max(0, Number((before.creditWallet || {}).credits) || 0);
  if (cost > 0 && haveCredits < cost) {
    throw new HttpsError('failed-precondition', 'insufficient credits');
  }

  const result = await userRef.transaction((curr) => {
    if (curr === null) return null; // force a real re-read (see purchaseSkin note)
    const u = curr;
    const wallet = u.creditWallet || { credits: 0, earned: 0, spent: 0 };
    const avatars = u.avatars || {};
    if (avatars[avatarId]) return;                 // owned in a race — abort
    const credits = Math.max(0, Number(wallet.credits) || 0);
    if (cost > 0 && credits < cost) return;        // raced below cost — abort

    const earned = Math.min(MAX_CREDITS, Number(wallet.earned) || 0);
    const spent = Math.min(MAX_CREDITS, (Number(wallet.spent) || 0) + cost);
    const newCredits = Math.max(0, Math.min(MAX_CREDITS, credits - cost));

    u.avatars = Object.assign({}, avatars, { [avatarId]: true });
    u.creditWallet = {
      credits: newCredits,
      earned,
      spent,
      lastReason: 'avatar-' + avatarId,
      updatedAt: SERVER_TIMESTAMP
    };
    return u;
  });

  if (!result.committed) {
    const current = (await userRef.once('value')).val() || {};
    if ((current.avatars || {})[avatarId]) {
      throw new HttpsError('already-exists', 'avatar already owned');
    }
    throw new HttpsError('failed-precondition', 'insufficient credits');
  }
  const after = result.snapshot.val() || {};
  const w = after.creditWallet || { credits: 0, earned: 0, spent: 0 };
  return {
    avatarId,
    cost,
    credits: Math.max(0, Number(w.credits) || 0),
    earned: Math.max(0, Number(w.earned) || 0),
    spent: Math.max(0, Number(w.spent) || 0)
  };
});

// ─── grantAchievementCredits ─────────────────────────────────────────
// The achievement catalog itself is client-side, but the credit grant
// must come through the server. Client tells us which achievement just
// unlocked; we check it wasn't already credited and add the reward.
// ─── claimDailyChallenge ─────────────────────────────────────────────
// Server only checks "have you already claimed challenge X today?" — it
// trusts the client's claim of completion. To cheat completion the user
// would have to play the game (or just claim with no progress, in which
// case they get the credits but their public stats won't move; that's a
// known trade-off until per-stat server tracking lands).
const CHALLENGE_REWARDS = {
  two_yums:           5,
  one_win:            3,
  three_games:        3,
  score_200:          4,
  five_scores:        2,
  five_classic_wins: 20,
  score_250:         15
};

exports.claimDailyChallenge = onCall(async (req) => {
  const uid = requireAuth(req);
  const data = req.data || {};
  const challengeId = data.challengeId;
  if (typeof challengeId !== 'string' || !(challengeId in CHALLENGE_REWARDS)) {
    throw new HttpsError('invalid-argument', 'bad challengeId');
  }
  const reward = CHALLENGE_REWARDS[challengeId];
  const today = todayKey();

  const userRef = db().ref('users/' + uid);
  const result = await userRef.transaction((curr) => {
    const u = curr || {};
    const all = u.dailyChallenges || {};
    const todayMap = all[today] || {};
    if (todayMap[challengeId]) {
      return;
    }
    const wallet = u.creditWallet || { credits: 0, earned: 0, spent: 0 };
    const earned = Math.min(MAX_CREDITS, (Number(wallet.earned) || 0) + reward);
    const spent = Math.min(MAX_CREDITS, Number(wallet.spent) || 0);
    const credits = Math.max(0, Math.min(MAX_CREDITS, earned - spent));

    u.dailyChallenges = Object.assign({}, all, {
      [today]: Object.assign({}, todayMap, { [challengeId]: SERVER_TIMESTAMP })
    });
    u.creditWallet = {
      credits,
      earned,
      spent,
      lastReason: 'challenge-' + challengeId,
      updatedAt: SERVER_TIMESTAMP
    };
    return u;
  });

  if (!result.committed) {
    throw new HttpsError('failed-precondition', 'already claimed today');
  }
  const after = result.snapshot.val();
  return {
    challengeId,
    reward,
    credits: after.creditWallet.credits,
    earned: after.creditWallet.earned
  };
});

// One credit per achievement — matches the "1 credit per unlock" promise in
// js/store.js (the cheapest skins cost 1 credit and the credit pill in the
// achievements panel reads from this implicit grant).
const ACHIEVEMENT_REWARDS = {
  first_game:    1,
  first_win:     1,
  first_yum:     1,
  yum_x3:        1,
  yum_x10:       1,
  full_house:    1,
  lg_straight:   1,
  bonus:         1,
  perfect_upper: 1,
  score_250:     1,
  score_300:     1,
  bot_slayer:    1,
  no_scratch:    1,
  games_10:      1,
  games_25:      1,
  // js/achievements-more.js
  pup_win:       1,
  pup_win5:      1,
  pup_all:       1,
  mega_win:      1,
  mega_win5:     1,
  bot_easy:      1,
  bot_normal:    1,
  bot_hard:      1,
  bot_hard5:     1,
  bot_hard_s3:   1,
  online_win:    1,
  online_win10:  1,
  online_win25:  1,
  react_1:       1,
  react_25:      1,
  yum_first:     1,
  full_set:      1,
  lower_all:     1,
  comeback:      1,
  blowout:       1,
  score_350:     1,
  win_streak3:   1,
  win_streak5:   1,
  yum_x25:       1,
  yum_x50:       1,
  wins_10:       1,
  wins_25:       1,
  games_50:      1,
  games_100:     1,
  games_250:     1,
  days_3:        1,
  days_7:        1,
  days_30:       1
};

exports.grantAchievementCredits = onCall(async (req) => {
  const uid = requireAuth(req);
  const data = req.data || {};
  const achievementId = data.achievementId;
  if (typeof achievementId !== 'string' || achievementId.length > 50) {
    throw new HttpsError('invalid-argument', 'bad achievementId');
  }
  const reward = ACHIEVEMENT_REWARDS[achievementId];
  if (typeof reward !== 'number') {
    // Achievement exists on the client but isn't on the credit ladder.
    // Mark it but grant nothing.
    await db().ref('users/' + uid + '/achievements/' + achievementId).set(true);
    return { achievementId, reward: 0, credits: null };
  }

  const userRef = db().ref('users/' + uid);
  const result = await userRef.transaction((curr) => {
    const u = curr || {};
    const ach = u.achievements || {};
    if (ach[achievementId]) {
      return;
    }
    const wallet = u.creditWallet || { credits: 0, earned: 0, spent: 0 };
    const earned = Math.min(MAX_CREDITS, (Number(wallet.earned) || 0) + reward);
    const spent = Math.min(MAX_CREDITS, Number(wallet.spent) || 0);
    const credits = Math.max(0, Math.min(MAX_CREDITS, earned - spent));

    u.achievements = Object.assign({}, ach, { [achievementId]: true });
    u.creditWallet = {
      credits,
      earned,
      spent,
      lastReason: 'achievement-' + achievementId,
      updatedAt: SERVER_TIMESTAMP
    };
    return u;
  });

  if (!result.committed) {
    throw new HttpsError('failed-precondition', 'already credited');
  }
  const after = result.snapshot.val();
  return {
    achievementId,
    reward,
    credits: after.creditWallet.credits,
    earned: after.creditWallet.earned
  };
});

// ─── claimInviteReward ───────────────────────────────────────────────
// "Invite a friend, you both get credits." The NEW player calls this with
// the uid of the friend who invited them (carried by the ?friend= link or
// typed as a friend code). Both wallets are credited here, server-side.
//
// Guards against farming:
//   • the caller must be signed in with a real account (not anonymous)
//   • the caller's account must be recent (INVITE_NEW_ACCOUNT_DAYS)
//   • each account can be "invited" only once, ever
//   • you can't invite yourself, and the inviter must be a real user
//   • an inviter is paid for at most INVITE_MAX_REWARDED invites
const INVITE_REWARD = 25;
const INVITE_MAX_REWARDED = 20;
const INVITE_NEW_ACCOUNT_DAYS = 14;
const UID_RE = /^[A-Za-z0-9:_-]{6,64}$/;

function addCredits(u, amount, reason) {
  const wallet = u.creditWallet || { credits: 0, earned: 0, spent: 0 };
  const earned = Math.min(MAX_CREDITS, (Number(wallet.earned) || 0) + amount);
  const spent = Math.min(MAX_CREDITS, Number(wallet.spent) || 0);
  u.creditWallet = {
    credits: Math.max(0, Math.min(MAX_CREDITS, earned - spent)),
    earned,
    spent,
    lastReason: reason,
    updatedAt: SERVER_TIMESTAMP
  };
}

exports.claimInviteReward = onCall(async (req) => {
  const uid = requireAuth(req);
  const inviterUid = (req.data || {}).inviterUid;
  if (typeof inviterUid !== 'string' || !UID_RE.test(inviterUid)) {
    throw new HttpsError('invalid-argument', 'bad inviterUid');
  }
  if (inviterUid === uid) {
    throw new HttpsError('failed-precondition', 'cannot invite yourself');
  }
  const provider = req.auth.token && req.auth.token.firebase && req.auth.token.firebase.sign_in_provider;
  if (!provider || provider === 'anonymous') {
    throw new HttpsError('permission-denied', 'sign in to claim');
  }

  let me;
  try {
    me = await admin.auth().getUser(uid);
    await admin.auth().getUser(inviterUid);
  } catch (e) {
    throw new HttpsError('not-found', 'unknown inviter');
  }
  const createdAt = Date.parse(me.metadata.creationTime) || 0;
  if (Date.now() - createdAt > INVITE_NEW_ACCOUNT_DAYS * 86400000) {
    throw new HttpsError('failed-precondition', 'account is not new');
  }

  // 1) The invited player: mark as invited (once, ever) and credit.
  const mine = await db().ref('users/' + uid).transaction((curr) => {
    const u = curr || {};
    if (u.referral && u.referral.by) return;          // already claimed
    u.referral = { by: inviterUid, at: SERVER_TIMESTAMP };
    addCredits(u, INVITE_REWARD, 'invite-welcome');
    return u;
  });
  if (!mine.committed) {
    throw new HttpsError('failed-precondition', 'already claimed');
  }

  // 2) The inviter: credit, up to the cap.
  let inviterRewarded = false;
  const theirs = await db().ref('users/' + inviterUid).transaction((curr) => {
    const u = curr || {};
    const r = u.referrals || {};
    const count = Number(r.count) || 0;
    if (count >= INVITE_MAX_REWARDED) return;         // cap reached, no credit
    u.referrals = { count: count + 1, lastAt: SERVER_TIMESTAMP };
    addCredits(u, INVITE_REWARD, 'invite-reward');
    return u;
  });
  inviterRewarded = !!theirs.committed;

  const after = mine.snapshot.val();
  return {
    reward: INVITE_REWARD,
    inviterRewarded,
    credits: after.creditWallet.credits,
    earned: after.creditWallet.earned
  };
});

// ─── Ranked ladder ───────────────────────────────────────────────────
// Rank points (RP) for 1v1 matchmaking games. Everything under /ranked,
// /rankedMeta and /rankedMatches is written here only; the rules give clients
// read access to /ranked and nothing else.
//
// A player joins a match's record the first time they score in a matchmaking
// room (see submitScore). When the game ends either player calls settleRanked;
// a player who walks out calls forfeitRanked. Each match settles once.
const RANK_START = 1000;
const RANK_FLOOR = 800;
// A real game takes longer than this (shortened under the local emulator).
const RANK_MIN_MATCH_MS = process.env.FUNCTIONS_EMULATOR ? 3000 : 60 * 1000;
const RANK_DISCONNECT_MS = 45 * 1000;       // gone this long = forfeit
const RANK_PAIR_DAILY = 5;                  // rated games per day between the same two players
const STANDIN_WIN = 8;
const STANDIN_LOSS = 4;
const STANDIN_CAP = 1299;                   // stand-in wins stop adding RP at the top of Gold
const STANDIN_GAP_MS = 150 * 1000;
const STANDIN_DAILY = 12;
const UPPER_IDS = ['ones', 'twos', 'threes', 'fours', 'fives', 'sixes'];
const RANK_POWERUP_BONUS_CAP = 100;
// Bronze, Silver, Gold, Platinum, Diamond, Master, Elite Master, Grandmaster, Legend
const RANK_TIERS = [0, 1050, 1150, 1300, 1450, 1600, 1750, 1900, 2100];
const SEASON_REWARDS = [5, 10, 25, 50, 100, 150, 200, 250, 300];             // credits for the tier a season peaked in
const RANK_HISTORY_MAX = 10;

function rankedKey(roomId, room) {
  return roomId + '_' + (Number(room.createdAt) || 0) + '_' + (Number(room.roundId) || 0);
}
function seasonId() {
  const d = new Date();
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}
// A stored rank record brought up to the current season. A new season pulls
// every rating halfway back to the start and remembers where it finished.
function currentRank(r) {
  r = (r && typeof r === 'object') ? r : {};
  const out = {
    rating: Number.isFinite(r.rating) ? r.rating : RANK_START,
    games: r.games | 0, wins: r.wins | 0, losses: r.losses | 0,
    peak: Number.isFinite(r.peak) ? r.peak : RANK_START,
    season: r.season || seasonId()
  };
  // Best rank ever reached and when; unlike `peak` it survives season resets.
  if (r.best && Number.isFinite(r.best.rating)) out.best = { rating: r.best.rating, at: Number(r.best.at) || 0 };
  else if ((r.games | 0) > 0 || r.last) {
    const top = Math.max(out.peak, Number(r.last && r.last.peak) || 0);
    out.best = { rating: top, at: Number(r.updatedAt) || 0 };
  }
  if (r.name) out.name = String(r.name).slice(0, 20);
  if (r.avatar) out.avatar = String(r.avatar).slice(0, 30);
  if (r.last) out.last = r.last;
  if (out.season !== seasonId()) {
    if (out.games > 0) out.last = { season: out.season, rating: out.rating, peak: out.peak };
    out.rating = Math.round(RANK_START + (out.rating - RANK_START) * 0.5);
    out.games = 0; out.wins = 0; out.losses = 0;
    out.peak = out.rating;
    out.season = seasonId();
  }
  return out;
}
// A player's total from the server's own score sheet for the match.
function sheetTotal(sheet, bonus, gameMode) {
  const sc = sheet || {};
  let sum = 0, upper = 0;
  Object.keys(sc).forEach((k) => { const v = Number(sc[k]) || 0; sum += v; if (UPPER_IDS.indexOf(k) >= 0) upper += v; });
  if (upper >= 63) sum += (gameMode === 'megayam' ? 35 : 25);
  return sum + (Number(bonus) || 0);
}
function sheetCount(sheet) { return Object.keys(sheet || {}).length; }
// The extra points a player holds outside the 13 boxes. Mega Yam bonuses are
// counted by the server; the power-up +25 is banked by the client, so only a
// believable amount of it counts toward a ranked result.
function matchBonus(match, room, uid) {
  if (room.gameMode === 'powerup') {
    const p = (room.players || {})[uid] || {};
    return Math.max(0, Math.min(RANK_POWERUP_BONUS_CAP, Number(p.megaYamBonus) || 0));
  }
  return Number((match.mega || {})[uid]) || 0;
}
// Totals no honest game reaches. A match with one is settled with no rank change.
function implausible(total, gameMode) {
  const cap = gameMode === 'powerup' ? 700 : (gameMode === 'megayam' ? 800 : 300);
  return total > cap;
}
function tierIndex(rating) {
  let t = 0;
  for (let i = 0; i < RANK_TIERS.length; i++) if (rating >= RANK_TIERS[i]) t = i;
  return t;
}
function cleanShown(name) {
  const n = String(name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 20);
  return n && isNameClean(n) ? n : 'Player';
}
function cleanAvatar(a) { return (typeof a === 'string' && /^[a-z0-9_-]{1,30}$/i.test(a)) ? a : 'classic'; }

// Winner gains more than the loser drops, so playing moves you up over time.
function rankDeltas(winnerRating, loserRating) {
  const expected = 1 / (1 + Math.pow(10, (loserRating - winnerRating) / 400));
  return {
    win: Math.max(10, Math.round(32 * (1 - expected))),
    loss: -Math.max(5, Math.round(24 * (1 - expected)))
  };
}

async function writeRank(uid, rec, delta, outcome, who) {
  const before = rec.rating;
  rec.rating = Math.max(RANK_FLOOR, rec.rating + delta);
  rec.games += 1;
  if (outcome === 'win') rec.wins += 1;
  if (outcome === 'loss') rec.losses += 1;
  rec.peak = Math.max(rec.peak, rec.rating);
  rec.updatedAt = Date.now();
  if (!rec.best || rec.rating > rec.best.rating) rec.best = { rating: rec.rating, at: rec.updatedAt };
  if (who && who.name) rec.name = cleanShown(who.name);
  if (who && who.avatar) rec.avatar = cleanAvatar(who.avatar);
  await db().ref('ranked/' + uid).set(rec);
  return { before, rating: rec.rating, delta: rec.rating - before, outcome, season: rec.season };
}

// One line of a player's recent ranked matches (public, newest kept).
async function addHistory(uid, row) {
  try {
    const ref = db().ref('rankedHistory/' + uid);
    await ref.push(Object.assign({ at: Date.now() }, row));
    const keys = Object.keys((await ref.once('value')).val() || {}).sort();
    const drop = {};
    keys.slice(0, Math.max(0, keys.length - RANK_HISTORY_MAX)).forEach((k) => { drop[k] = null; });
    if (Object.keys(drop).length) await ref.update(drop);
  } catch (e) { /* history is a nicety */ }
}

// Apply one finished match. winner === null means a tie. `info` carries what
// to show: { who: {uid:{name,avatar}}, totals: {uid:n}, mode, forfeit, void }.
async function applyRankedMatch(a, b, winner, info) {
  info = info || {};
  const who = info.who || {}, totals = info.totals || {};
  const snaps = await Promise.all([db().ref('ranked/' + a).once('value'), db().ref('ranked/' + b).once('value')]);
  const ra = currentRank(snaps[0].val()), rb = currentRank(snaps[1].val());
  const out = {};
  const log = async (uid, opp, res) => addHistory(uid, {
    opp, oppName: cleanShown((who[opp] || {}).name), oppAvatar: cleanAvatar((who[opp] || {}).avatar),
    outcome: res.outcome, delta: res.delta, rating: res.rating,
    mine: Number(totals[uid]) || 0, theirs: Number(totals[opp]) || 0,
    mode: String(info.mode || 'normal').slice(0, 12), forfeit: !!info.forfeit
  });
  if (!winner) {
    out[a] = await writeRank(a, ra, 0, 'tie', who[a]);
    out[b] = await writeRank(b, rb, 0, 'tie', who[b]);
    await log(a, b, out[a]); await log(b, a, out[b]);
    return out;
  }
  const loser = winner === a ? b : a;
  const rw = winner === a ? ra : rb, rl = winner === a ? rb : ra;
  // The same two players only move each other's rating a few times a day.
  const day = new Date().toISOString().slice(0, 10);
  const pair = [a, b].sort().join('__');
  const tx = await db().ref('rankedMeta/pairs/' + day + '/' + pair).transaction((n) => (n || 0) + 1);
  const capped = (tx.snapshot.val() || 0) > RANK_PAIR_DAILY;
  const d = (capped || info.void) ? { win: 0, loss: 0 } : rankDeltas(rw.rating, rl.rating);
  out[winner] = await writeRank(winner, rw, d.win, 'win', who[winner]);
  out[loser] = await writeRank(loser, rl, d.loss, 'loss', who[loser]);
  if (capped) { out[winner].capped = true; out[loser].capped = true; }
  if (info.void) { out[winner].review = true; out[loser].review = true; }
  await log(winner, loser, out[winner]); await log(loser, winner, out[loser]);
  return out;
}

// Settle a match exactly once. `decide` returns the winner uid, null for a
// tie, or throws. Later callers get the stored result back.
async function settleOnce(mref, a, b, decide, info) {
  const lock = await mref.child('settled').transaction((cur) => (cur ? undefined : true));
  if (!lock.committed) {
    for (let i = 0; i < 6; i++) {
      const r = (await mref.child('result').once('value')).val();
      if (r) return r;
      await new Promise((res) => setTimeout(res, 300));
    }
    return null;
  }
  try {
    const result = await applyRankedMatch(a, b, decide(), info);
    await mref.child('result').set(result);
    await mref.child('at').set(Date.now());
    return result;
  } catch (e) {
    await mref.child('settled').remove();
    throw e;
  }
}

// What to show for the two players of a room: names, avatars, totals so far.
function matchInfo(match, room, a, b, extra) {
  const players = room.players || {}, sheets = match.scores || {};
  const who = {}, totals = {};
  [a, b].forEach((id) => {
    const p = players[id] || {};
    who[id] = { name: p.name, avatar: p.avatar };
    totals[id] = sheetTotal(sheets[id], matchBonus(match, room, id), room.gameMode);
  });
  return Object.assign({ who, totals, mode: room.gameMode || 'normal' }, extra || {});
}

function rankedReply(result, uid) {
  if (!result || !result[uid]) return { ranked: false };
  return Object.assign({ ranked: true }, result[uid]);
}

// End of a matchmaking game (or the opponent is gone): work out who won.
exports.settleRanked = onCall(async (req) => {
  const uid = requireAuth(req);
  const roomId = requireRoomId((req.data || {}).roomId);
  const room = (await db().ref('rooms/' + roomId).once('value')).val();
  if (!room || room.mode !== 'matchmaking') return { ranked: false };

  const mref = db().ref('rankedMatches/' + rankedKey(roomId, room));
  const match = (await mref.once('value')).val() || {};
  if (match.result) return rankedReply(match.result, uid);

  const ids = Object.keys(match.players || {});
  if (ids.length !== 2 || ids.indexOf(uid) < 0) return { ranked: false };
  const opp = ids[0] === uid ? ids[1] : ids[0];
  const now = Date.now();
  if (!match.startedAt || now - match.startedAt < RANK_MIN_MATCH_MS) return { ranked: false, reason: 'too-fast' };

  const players = room.players || {};
  const me = players[uid], them = players[opp];
  const sheets = match.scores || {};
  const info = matchInfo(match, room, uid, opp);
  let winner;
  if (sheetCount(sheets[uid]) >= 13 && sheetCount(sheets[opp]) >= 13) {
    const mine = info.totals[uid], theirs = info.totals[opp];
    winner = mine === theirs ? null : (mine > theirs ? uid : opp);
    // A total nobody reaches honestly: record the game, move no rating.
    if (winner && implausible(info.totals[winner], room.gameMode)) {
      info.void = true;
      try { await db().ref('rankedFlags/' + winner).push({ at: Date.now(), total: info.totals[winner], mode: room.gameMode || 'normal', room: roomId }); } catch (e) {}
    }
  } else if (me && (!them || (Number(them.disconnectedAt) > 0 && now - Number(them.disconnectedAt) > RANK_DISCONNECT_MS))) {
    winner = uid;   // the opponent left or dropped out for good
    info.forfeit = true;
  } else {
    throw new HttpsError('failed-precondition', 'match not finished');
  }
  return rankedReply(await settleOnce(mref, uid, opp, () => winner, info), uid);
});

// The caller is walking out of a game that is still being played.
exports.forfeitRanked = onCall(async (req) => {
  const uid = requireAuth(req);
  const roomId = requireRoomId((req.data || {}).roomId);
  const room = (await db().ref('rooms/' + roomId).once('value')).val();
  if (!room || room.mode !== 'matchmaking') return { ranked: false };

  const mref = db().ref('rankedMatches/' + rankedKey(roomId, room));
  const match = (await mref.once('value')).val() || {};
  if (match.result) return rankedReply(match.result, uid);

  const ids = Object.keys(match.players || {});
  if (ids.length !== 2 || ids.indexOf(uid) < 0) return { ranked: false };
  const opp = ids[0] === uid ? ids[1] : ids[0];
  const players = room.players || {};
  if (!players[opp]) return { ranked: false };                     // nobody left to award it to
  const info = matchInfo(match, room, uid, opp, { forfeit: true });
  // The opponent has dropped off: leaving now is not a loss. Once they have
  // been gone long enough it is their forfeit instead.
  const away = Number(players[opp].disconnectedAt) || 0;
  if (away > 0) {
    if (Date.now() - away <= RANK_DISCONNECT_MS) return { ranked: false, reason: 'opponent-away' };
    return rankedReply(await settleOnce(mref, uid, opp, () => uid, info), uid);
  }
  if (sheetCount((match.scores || {})[uid]) >= 13 && sheetCount((match.scores || {})[opp]) >= 13) {
    return { ranked: false, reason: 'finished' };                  // a finished game settles normally
  }
  return rankedReply(await settleOnce(mref, uid, opp, () => opp, info), uid);
});

// A Quick Match played against the stand-in. The result comes from the client,
// so it is worth little, rate limited, and cannot lift a player past Gold.
exports.settleRankedStandin = onCall(async (req) => {
  const uid = requireAuth(req);
  const data = req.data || {};
  const won = data.won === true;
  const now = Date.now();
  const day = new Date().toISOString().slice(0, 10);

  const gate = await db().ref('rankedMeta/standin/' + uid).transaction((m) => {
    m = m || {};
    if (m.day !== day) { m.day = day; m.count = 0; }
    if (m.lastAt && now - m.lastAt < STANDIN_GAP_MS) return;      // too soon after the last one
    if ((m.count || 0) >= STANDIN_DAILY) return;
    m.count = (m.count || 0) + 1; m.lastAt = now;
    return m;
  });
  if (!gate.committed) return { ranked: false, reason: 'limit' };

  const rec = currentRank((await db().ref('ranked/' + uid).once('value')).val());
  let delta = won ? STANDIN_WIN : -STANDIN_LOSS;
  if (won) delta = Math.max(0, Math.min(delta, STANDIN_CAP - rec.rating));
  const res = await writeRank(uid, rec, delta, won ? 'win' : 'loss', { name: data.name, avatar: data.avatar });
  const pts = (v) => Math.max(0, Math.min(2000, Math.round(Number(v) || 0)));
  await addHistory(uid, {
    opp: '', oppName: cleanShown(data.oppName), oppAvatar: cleanAvatar(data.oppAvatar),
    outcome: res.outcome, delta: res.delta, rating: res.rating,
    mine: pts(data.mine), theirs: pts(data.theirs),
    mode: ['normal', 'powerup', 'megayam'].indexOf(data.mode) >= 0 ? data.mode : 'normal', forfeit: false
  });
  return Object.assign({ ranked: true, standin: true }, res);
});

// Last season's reward: credits for the tier the player peaked in. Paid once.
exports.claimSeasonReward = onCall(async (req) => {
  const uid = requireAuth(req);
  const ref = db().ref('ranked/' + uid);
  const stored = (await ref.once('value')).val();
  if (!stored) return { reward: 0 };
  const rec = currentRank(stored);
  const last = rec.last;
  if (!last || !last.season || last.claimed) return { reward: 0 };

  const lock = await db().ref('rankedMeta/seasonClaims/' + uid + '/' + last.season)
    .transaction((cur) => (cur ? undefined : true));
  if (!lock.committed) return { reward: 0 };

  const tier = tierIndex(Number(last.peak) || Number(last.rating) || RANK_START);
  const reward = SEASON_REWARDS[tier];
  const tx = await db().ref('users/' + uid).transaction((curr) => {
    const u = curr || {};
    addCredits(u, reward, 'season-' + last.season);
    return u;
  });
  rec.last = Object.assign({}, last, { claimed: true });
  rec.updatedAt = Date.now();
  await ref.set(rec);
  const after = (tx.snapshot && tx.snapshot.val()) || {};
  return {
    reward, tier, season: last.season, rating: Number(last.rating) || RANK_START, peak: Number(last.peak) || RANK_START,
    newRating: rec.rating, credits: (after.creditWallet || {}).credits
  };
});
