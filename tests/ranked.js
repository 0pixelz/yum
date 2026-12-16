// Ranked ladder test: two browsers are paired by matchmaking, play a full
// game and both get rank points from the server; then a second match where
// one player walks out (a forfeit), and the Quick Match stand-in rule.
// Runs against the local Firebase emulators:  bash tests/run-online.sh
const { chromium } = require('playwright');
const O = require('./online.js');

const DB = 'http://127.0.0.1:9000';
async function ranked() {
  const r = await fetch(DB + '/ranked.json?ns=demo-yamio', { headers: { Authorization: 'Bearer owner' } });
  return (await r.json()) || {};
}
const uidOf = p => p.evaluate(() => firebase.auth().currentUser && firebase.auth().currentUser.uid);

// Both players press Find Match, accept, and get past the roll-off.
async function pair(A, B) {
  for (const p of [A, B]) await p.evaluate(() => { findMatch('normal'); });
  const ready = p => p.waitForFunction(() => getComputedStyle(document.getElementById('mmReadyOverlay')).display !== 'none', null, { timeout: 30000 }).then(() => true, () => false);
  if (!(await ready(A)) || !(await ready(B))) return false;
  for (const p of [A, B]) await p.evaluate(() => { mmAcceptMatch(); });
  const inGame = p => p.waitForFunction(() => mpMode && Object.keys(allPlayers || {}).length === 2 &&
    document.getElementById('firstRollOverlay').style.display !== 'none' && typeof frPlayerRoll === 'function', null, { timeout: 30000 }).then(() => true, () => false);
  if (!(await inGame(A)) || !(await inGame(B))) return false;
  for (const p of [A, B]) await p.evaluate(() => { window.throw3DDie = null; });
  let started = false;
  for (let i = 0; i < 8 && !started; i++) {
    for (const p of [A, B]) await p.evaluate(() => { try { if (!frMyRolled) frPlayerRoll(); } catch (e) {} });
    started = await A.waitForFunction(() => !!firstRollWinnerId, null, { timeout: 6000 }).then(() => true, () => false);
  }
  for (const p of [A, B]) await p.evaluate(() => { try { closeFirstRoll(); } catch (e) {} });
  const gone = p => p.waitForFunction(() => document.getElementById('firstRollOverlay').style.display === 'none', null, { timeout: 15000 }).then(() => true, () => false);
  return started && (await gone(A)) && (await gone(B));
}

async function run(browser, base, check) {
  const A = await O.open(browser, base, 'Alice');
  const B = await O.open(browser, base, 'Bobby');

  const chip = await A.waitForFunction(() => { const c = document.querySelectorAll('.rk-find'); return c.length === 1 && c[0].getBoundingClientRect().width > 0; }, null, { timeout: 10000 }).then(() => true, () => false);
  check('ranked: the Find Match button shows the rank', chip);

  check('ranked: matchmaking pairs the two players', await pair(A, B));
  const ua = await uidOf(A), ub = await uidOf(B);

  // Full game, every roll and score through the server.
  const total = await A.evaluate(() => categories.length);
  let turns = 0, stuck = '';
  for (; turns < total * 2; turns++) {
    const who = await O.whoseTurn(A, B);
    if (!who) { stuck = 'nobody has the turn after turn ' + turns; break; }
    try { await O.playTurn(who); } catch (e) { stuck = 'turn ' + turns + ': ' + String(e).slice(0, 300); break; }
    if (turns === 3) {
      const badges = await A.waitForFunction(() => document.querySelectorAll('#lbRows .lb-row .rk-badge').length === 2, null, { timeout: 8000 }).then(() => true, () => false);
      check('ranked: both player chips show a rank badge', badges);
    }
  }
  check('ranked: full matchmaking game played (' + turns + '/' + (total * 2) + ')', turns === total * 2, stuck);

  const panel = p => p.waitForFunction(() => !!document.querySelector('#gameOverlay.open #rkResult .rk-res-delta'), null, { timeout: 25000 }).then(() => true, () => false);
  check('ranked: both players see the rank result on game over', (await panel(A)) && (await panel(B)));
  const scoreOf = p => p.evaluate(() => calcTotal(scores));
  const sa = await scoreOf(A), sb = await scoreOf(B);
  let r = await ranked();
  const ra = (r[ua] || {}).rating, rb = (r[ub] || {}).rating;
  const want = sa === sb ? [1000, 1000] : (sa > sb ? [1016, 988] : [988, 1016]);
  check('ranked: winner gains 16 RP, loser drops 12', ra === want[0] && rb === want[1], 'scores ' + sa + ' v ' + sb + ', RP ' + ra + ' / ' + rb);
  const shown = p => p.evaluate(() => document.querySelector('#rkResult .rk-res-delta').textContent.trim());
  const da = await shown(A), db = await shown(B);
  check('ranked: the panel shows the same change the server made', parseInt(da, 10) === ra - 1000 && parseInt(db, 10) === rb - 1000, da + ' / ' + db);

  // Asking again must not move the rating a second time.
  await A.evaluate(() => YumCloud.settleRanked({ roomId: roomCode }).catch(() => null));
  r = await ranked();
  check('ranked: a match settles only once', (r[ua] || {}).rating === ra && (r[ub] || {}).rating === rb);

  // Second match: one turn each, then Alice walks out.
  for (const p of [A, B]) await p.evaluate(() => { quitGame(); });
  await A.waitForTimeout(2500);
  check('ranked: the same two players can be paired again', await pair(A, B));
  for (let i = 0; i < 2; i++) { const who = await O.whoseTurn(A, B); if (who) await O.playTurn(who); }
  await A.waitForTimeout(3500);
  await A.evaluate(() => { leaveGame(); });
  const moved = await (async () => {
    for (let i = 0; i < 40; i++) {
      r = await ranked();
      if ((r[ua] || {}).rating !== ra && (r[ub] || {}).rating !== rb) return true;
      await A.waitForTimeout(400);
    }
    return false;
  })();
  check('ranked: walking out is a loss for the leaver and a win for the other', moved && r[ua].rating < ra && r[ub].rating > rb,
    'RP ' + ra + '>' + (r[ua] || {}).rating + ' / ' + rb + '>' + (r[ub] || {}).rating);

  // Quick Match stand-in: small gain, then the rate limit.
  await B.evaluate(() => { try { leaveGame(); } catch (e) {} });
  const before = (await ranked())[ua].rating;
  const s1 = await A.evaluate(() => YumCloud.settleRankedStandin({ won: true }));
  const s2 = await A.evaluate(() => YumCloud.settleRankedStandin({ won: true }));
  const after = (await ranked())[ua].rating;
  check('ranked: a stand-in win is worth 8 RP and cannot be repeated at once', s1 && s1.ranked && s1.delta === 8 && s2 && !s2.ranked && after === before + 8,
    JSON.stringify(s1) + ' ' + JSON.stringify(s2));

  // Clients cannot write their own rank.
  const denied = await A.evaluate(uid => window.db.ref('ranked/' + uid + '/rating').set(9999).then(() => false, () => true), ua);
  check('ranked: a player cannot write their own rank points', denied);

  const errs = A.__errs.concat(B.__errs);
  check('ranked: no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  await A.context().close(); await B.context().close();
}

module.exports = { run };

if (require.main === module) {
  (async () => {
    const base = process.argv[2] || 'http://localhost:8765';
    const browser = await chromium.launch();
    let fail = 0;
    const check = (name, ok, extra) => { if (!ok) fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : '')); };
    try { await run(browser, base, check); } catch (e) { fail++; console.log('FAIL ranked: ' + String(e).slice(0, 300)); }
    await browser.close();
    process.exit(fail ? 1 : 0);
  })();
}
