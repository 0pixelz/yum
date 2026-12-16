// Online disconnect test (local Firebase emulators, see tests/run-online.sh).
// One player loses their connection mid-match and comes back; later they
// leave for good and the other player must not be left in a dead game.
const { chromium } = require('playwright');
const { startMatch, playTurn, whoseTurn } = require('./online.js');

const banner = (p, on, ms) => p.waitForFunction(want => {
  const b = document.getElementById('reconnectBanner');
  const shown = !!b && getComputedStyle(b).display !== 'none' && b.offsetHeight > 0;
  return shown === want;
}, on, { timeout: ms }).then(() => true, () => false);

async function run(browser, base, check) {
  const [A, B] = await startMatch(browser, base, check, 'disconnect', 'normal');
  for (let i = 0; i < 2; i++) { const who = await whoseTurn(A, B); if (!who) break; await playTurn(who); }

  // 1. Short drop: B goes offline for a few seconds, then returns.
  await B.context().setOffline(true);
  check('disconnect: the other player sees a reconnecting notice', await banner(A, true, 30000));
  const stillIn = await A.evaluate(() => mpMode && Object.keys(allPlayers || {}).length === 2);
  check('disconnect: the match is kept during the grace window', stillIn);
  await B.context().setOffline(false);
  check('disconnect: the notice clears once they are back', await banner(A, false, 40000));
  let played = 0, err = '';
  for (let i = 0; i < 2; i++) {
    const who = await whoseTurn(A, B);
    if (!who) { err = 'nobody has the turn'; break; }
    try { await playTurn(who); played++; } catch (e) { err = String(e).slice(0, 200); break; }
  }
  check('disconnect: both keep playing after the reconnect', played === 2, err);

  // 2. Gone for good: B closes the app. A must be told and released.
  await B.context().close();
  const left = await A.waitForFunction(() => {
    const o = document.getElementById('playerLeftOverlay');
    return !!o && getComputedStyle(o).display !== 'none' && o.offsetHeight > 0;
  }, null, { timeout: 75000 }).then(() => true, () => false);
  check('disconnect: when a player never returns, the other is told they left', left);
  const errs = A.__errs;
  check('disconnect: no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  await A.context().close();
}

module.exports = { run };

if (require.main === module) {
  (async () => {
    const base = process.argv[2] || 'http://localhost:8765';
    const browser = await chromium.launch();
    let fail = 0;
    const check = (name, ok, extra) => { if (!ok) fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : '')); };
    try { await run(browser, base, check); } catch (e) { fail++; console.log('FAIL disconnect: ' + String(e).slice(0, 300)); }
    await browser.close();
    process.exit(fail ? 1 : 0);
  })();
}
