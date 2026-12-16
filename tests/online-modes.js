// Online Power-Up and Mega Yam matches (local Firebase emulators, see
// tests/run-online.sh). Two browsers play each mode to the end.
const { chromium } = require('playwright');
const { startMatch, playTurn, whoseTurn } = require('./online.js');

// Power-Up: take Extra Roll whenever the picker is open on either screen.
async function clearPickers(pages) {
  for (const p of pages) {
    await p.evaluate(() => {
      const m = document.getElementById('powerupPickerModal');
      if (m && m.classList.contains('open')) {
        const ctx = (typeof powerupPickerContext !== 'undefined' && powerupPickerContext) || 'start';
        try { selectPowerup('extraRoll', ctx); } catch (e) {}
      }
    }).catch(() => {});
  }
}

async function playMode(browser, base, check, mode) {
  const label = 'online ' + mode;
  const [A, B] = await startMatch(browser, base, check, label, mode);
  const modeOk = p => p.evaluate(m => (m === 'powerup') === !!powerupMode && (m === 'megayam') === !!window.megaYamMode, mode);
  check(label + ': both screens are in the right mode', (await modeOk(A)) && (await modeOk(B)));
  const total = await A.evaluate(() => categories.length);
  let turns = 0, stuck = '';
  for (; turns < total * 2; turns++) {
    await A.waitForTimeout(300);
    await clearPickers([A, B]);
    const who = await whoseTurn(A, B);
    if (!who) { stuck = 'nobody has the turn after turn ' + turns; break; }
    await clearPickers([A, B]);
    try { await playTurn(who); } catch (e) { stuck = 'turn ' + turns + ': ' + String(e).slice(0, 400); break; }
  }
  check(label + ': full game played turn by turn (' + turns + '/' + (total * 2) + ')', turns === total * 2, stuck);
  await clearPickers([A, B]);
  const over = async p => { for (let i = 0; i < 40; i++) { if (await p.evaluate(() => document.getElementById('gameOverlay').classList.contains('open'))) return true; await clearPickers([A, B]); await p.waitForTimeout(500); } return false; };
  check(label + ': game over shows for both players', (await over(A)) && (await over(B)));
  const tot = p => p.evaluate(() => JSON.stringify(Object.keys(allPlayers).sort().map(id => Object.values(allPlayers[id].scores || {}).reduce((a, v) => a + (Number(v) || 0), 0))));
  const ta = await tot(A), tb = await tot(B);
  check(label + ': both screens agree on the final scores', ta === tb && /^\[\d+,\d+\]$/.test(ta), ta + ' vs ' + tb);
  const errs = A.__errs.concat(B.__errs);
  check(label + ': no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  await A.context().close(); await B.context().close();
}

async function run(browser, base, check) {
  await playMode(browser, base, check, 'megayam');
  await playMode(browser, base, check, 'powerup');
}

module.exports = { run };

if (require.main === module) {
  (async () => {
    const base = process.argv[2] || 'http://localhost:8765';
    const browser = await chromium.launch();
    let fail = 0;
    const check = (name, ok, extra) => { if (!ok) fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : '')); };
    try { await run(browser, base, check); } catch (e) { fail++; console.log('FAIL modes: ' + String(e).slice(0, 300)); }
    await browser.close();
    process.exit(fail ? 1 : 0);
  })();
}
