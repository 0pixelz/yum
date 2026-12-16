// Online match test: two browsers play a full game against the local Firebase
// emulators (real database rules + the real rollDice / submitScore functions).
//
// Run it with:  bash tests/run-online.sh
// (starts the emulators and a local web server, then runs this file).
// Needs Java for the emulators, so it is not part of the default smoke run.
const { chromium } = require('playwright');

async function open(browser, base, name) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 760 } });
  const p = await ctx.newPage();
  p.__errs = [];
  p.on('pageerror', e => p.__errs.push(name + ': ' + String(e).slice(0, 200) + ' @ ' + String((e && e.stack) || '').split('\n').slice(1, 3).join(' | ').slice(0, 300)));
  p.__warn = [];
  p.on('console', m => { if (m.type() === 'warning' && !/ERR_FAILED/.test(m.text())) p.__warn.push(m.text().slice(0, 200)); });
  await p.route(u => !/^(localhost|127\.0\.0\.1)$/.test(u.hostname), r => r.abort());
  await p.addInitScript(() => {
    localStorage.setItem('yamio_daily_nudge_date', new Date().toISOString().slice(0, 10));
    localStorage.setItem('yamio_coach_done', '1');
  });
  await p.goto(base + '/index.html?emu=1');
  await p.waitForFunction(() => window.__yumEmu && !!window.db, null, { timeout: 20000 });
  await p.getByText('Maybe later').click({ timeout: 1500 }).catch(() => {});
  await p.locator('#playerName').fill(name);
  return p;
}

const myTurn = p => p.evaluate(() => mpMode && currentTurnId === playerId &&
  document.getElementById('firstRollOverlay').style.display !== 'flex');
const filled = p => p.evaluate(() => categories.filter(c => scores[c.id] !== undefined && scores[c.id] !== null).length);

async function playTurn(p) {
  const step = async (what, fn) => { try { return await fn(); } catch (e) {
    const st = await p.evaluate(() => JSON.stringify({ rollsLeft, dice, modal: document.getElementById('modalBackdrop').className, toast: (document.querySelector('.toast.show,#toast') || {}).innerText })).catch(() => '');
    throw new Error(what + ' ' + st + ' ' + p.__warn.slice(-3).join(' / ') + ' ' + String(e).slice(0, 80)); } };
  await step('fresh turn', () => p.waitForFunction(() => rollsLeft === 3, null, { timeout: 15000 }));
  // The button must be enabled and not covered (splash, popups).
  await step('roll button ready', () => p.waitForFunction(() => { const b = document.querySelector('.btn-roll'); if (!b || b.hasAttribute('disabled')) return false; const r = b.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!(e && e.closest('.btn-roll')); }, null, { timeout: 10000 }));
  // Tap ROLL; if nothing lands within 3s tap again (as a person would).
  let taps = 0;
  await step('server roll', async () => {
    for (;;) {
      taps++;
      await p.locator('.btn-roll').click({ force: true });
      const ok = await p.waitForFunction(() => rollsLeft < 3 && dice.every(d => d >= 1 && d <= 6), null, { timeout: 3000 }).then(() => true, () => false);
      if (ok) return;
      if (taps >= 5) throw new Error('5 taps, no roll');
    }
  });
  p.__taps = Math.max(p.__taps || 0, taps);
  const before = await filled(p);
  const cat = await p.evaluate(() => categories.find(c => scores[c.id] === undefined || scores[c.id] === null).id);
  await p.evaluate(id => openModal(id), cat);
  await step('confirm ' + cat, async () => { await p.waitForSelector('#modalBackdrop.open .btn-confirm', { timeout: 8000 }); await p.evaluate(() => document.querySelector('#modalBackdrop .btn-confirm').click()); });
  await step('server score ' + cat, () => p.waitForFunction(n => categories.filter(c => scores[c.id] !== undefined && scores[c.id] !== null).length > n, before, { timeout: 15000 }));
}

// Two players in a started match, past the roll-off. `label` prefixes the
// check names; `gameMode` is normal | powerup | megayam.
async function startMatch(browser, base, check, label, gameMode) {
  const A = await open(browser, base, 'Alice');
  const B = await open(browser, base, 'Bobby');

  await A.evaluate(() => { createGame(); });
  await A.waitForFunction(() => typeof roomRef !== 'undefined' && roomRef && Object.keys(allPlayers || {}).length === 1, null, { timeout: 20000 });
  const code = await A.evaluate(() => roomCode);
  check(label + ': host creates a room', /^[A-Z0-9]{4,6}$/.test(code || ''), code);
  if (gameMode && gameMode !== 'normal') { await A.evaluate(m => setMpGameMode(m), gameMode); await A.waitForTimeout(500); }

  await B.locator('#joinCode').fill(code);
  await B.evaluate(() => { joinGame(); });
  const two = p => p.waitForFunction(() => Object.keys(allPlayers || {}).length === 2, null, { timeout: 20000 }).then(() => true, () => false);
  check(label + ': second player joins, both see 2 players', (await two(A)) && (await two(B)));

  await A.evaluate(() => { startGame(); });
  const fr = p => p.waitForFunction(() => document.getElementById('firstRollOverlay').style.display !== 'none' && typeof frPlayerRoll === 'function', null, { timeout: 15000 });
  await fr(A); await fr(B);
  // The 3D throw animation needs a GPU; headless runs use the plain roll.
  for (const p of [A, B]) await p.evaluate(() => { window.throw3DDie = null; });
  // Roll-off: both tap their die; on a tie the dice reset and we tap again.
  let started = false;
  for (let i = 0; i < 8 && !started; i++) {
    for (const p of [A, B]) await p.evaluate(() => { try { if (!frMyRolled) frPlayerRoll(); } catch (e) {} });
    started = await A.waitForFunction(() => !!firstRollWinnerId, null, { timeout: 6000 }).then(() => true, () => false);
  }
  for (const p of [A, B]) await p.evaluate(() => { try { closeFirstRoll(); } catch (e) {} });
  const gone = p => p.waitForFunction(() => document.getElementById('firstRollOverlay').style.display === 'none', null, { timeout: 15000 }).then(() => true, () => false);
  check(label + ': roll-off picks who starts on both screens', started && (await gone(A)) && (await gone(B)));
  return [A, B];
}

// Whoever has the turn, or null after ~15s.
async function whoseTurn(A, B) {
  for (let w = 0; w < 60; w++) {
    if (await myTurn(A)) return A;
    if (await myTurn(B)) return B;
    await A.waitForTimeout(250);
  }
  return null;
}

async function run(browser, base, check) {
  const [A, B] = await startMatch(browser, base, check, 'online', 'normal');

  // Full game: 13 turns each, every roll and score goes through the server.
  let turns = 0, stuck = '';
  const total = await A.evaluate(() => categories.length);
  for (; turns < total * 2; turns++) {
    let who = null;
    for (let w = 0; w < 60 && !who; w++) {
      if (await myTurn(A)) who = A; else if (await myTurn(B)) who = B; else await A.waitForTimeout(250);
    }
    if (!who) { stuck = 'nobody has the turn after turn ' + turns; break; }
    try { await playTurn(who); } catch (e) { stuck = 'turn ' + turns + ': ' + String(e).slice(0, 400); break; }
    if (turns === 4) {
      // Mid-game: the player who is waiting reloads the page and must land
      // back in the same match with their scores.
      const other = who === A ? B : A;
      const had = await filled(other);
      await other.reload();
      const offered = await other.waitForFunction(() => { const o = document.getElementById('rejoinOverlay'); return o && o.style.display === 'flex'; }, null, { timeout: 25000 }).then(() => true, () => false);
      check('online: after a reload the game offers to rejoin', offered);
      if (offered) await other.evaluate(() => document.getElementById('rejoinYes').click());
      const back = await other.waitForFunction(n => typeof mpMode !== 'undefined' && mpMode && typeof categories !== 'undefined' &&
        categories.filter(c => scores[c.id] !== undefined && scores[c.id] !== null).length === n, had, { timeout: 25000 }).then(() => true, () => false);
      check('online: rejoin returns to the same match with scores kept', back, 'rows kept: ' + had);
    }
  }
  check('online: full game played turn by turn (' + turns + '/' + (total * 2) + ')', turns === total * 2, stuck);

  const over = p => p.waitForFunction(() => document.getElementById('gameOverlay').classList.contains('open'), null, { timeout: 20000 }).then(() => true, () => false);
  check('online: game over shows for both players', (await over(A)) && (await over(B)));
  const tot = p => p.evaluate(() => JSON.stringify(Object.keys(allPlayers).sort().map(id => Object.values(allPlayers[id].scores || {}).reduce((a, v) => a + (Number(v) || 0), 0))));
  const ta = await tot(A), tb = await tot(B);
  check('online: both screens agree on the final scores', ta === tb && /^\[\d+,\d+\]$/.test(ta), ta + ' vs ' + tb);
  check('online: every roll lands on the first tap', (A.__taps || 0) <= 1 && (B.__taps || 0) <= 1, 'most taps needed: ' + Math.max(A.__taps || 0, B.__taps || 0));
  const errs = A.__errs.concat(B.__errs);
  check('online: no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  await A.context().close(); await B.context().close();
}

module.exports = { run, open, startMatch, playTurn, whoseTurn, myTurn, filled };

if (require.main === module) {
  (async () => {
    const base = process.argv[2] || 'http://localhost:8765';
    const browser = await chromium.launch();
    let fail = 0;
    const check = (name, ok, extra) => { if (!ok) fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : '')); };
    try { await run(browser, base, check); } catch (e) { fail++; console.log('FAIL online: ' + String(e).slice(0, 300)); }
    await browser.close();
    process.exit(fail ? 1 : 0);
  })();
}
