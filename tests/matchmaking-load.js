// Matchmaking load test: many browsers press Find Match at the same moment on
// the local Firebase emulators and must all end up paired, two per room.
//   node tests/matchmaking-load.js [base] [players] [mode-mix: same|mixed] [stagger-ms]
// Start the emulators + a web server first (see tests/run-online.sh).
const { chromium } = require('playwright');

async function open(browser, base, name) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 640 } });
  const p = await ctx.newPage();
  p.__name = name; p.__errs = [];
  p.__log = [];
  p.on('console', m => { const t = m.text(); if (/matchmaking|permission|PERMISSION|canceled/i.test(t)) p.__log.push(t.slice(0, 140)); });
  p.on('pageerror', e => p.__errs.push(name + ': ' + String(e).slice(0, 160)));
  await p.route(u => !/^(localhost|127\.0\.0\.1)$/.test(u.hostname), r => r.abort());
  await p.route(/\.(png|jpg|jpeg|webp|mp3|ogg|woff2?)(\?|$)/, r => r.abort());
  // Keep each simulated player light: no animations, no 3D engine, no canvas
  // work. Matchmaking itself is untouched.
  await p.route(/(dice-3d|three|cannon|confetti)[^/]*\.js(\?|$)/, r => r.abort());
  await p.addInitScript(() => {
    const st = document.createElement('style');
    st.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;backdrop-filter:none!important;filter:none!important;box-shadow:none!important}';
    document.addEventListener('DOMContentLoaded', () => document.head.appendChild(st));
    localStorage.setItem('yamio_daily_nudge_date', new Date().toISOString().slice(0, 10));
    localStorage.setItem('yamio_coach_done', '1');
  });
  await p.goto(base + '/index.html?emu=1');
  await p.waitForFunction(() => window.__yumEmu && !!window.db && typeof window.findMatch === 'function', null, { timeout: 60000 });
  await p.evaluate(n => { document.getElementById('playerName').value = n; }, name);
  return p;
}

async function run(browser, base, check, opts) {
  const N = opts.players, label = 'load ' + N + ' ' + opts.mix + (opts.stagger ? ' staggered' : ' at once');
  const modes = i => opts.mix === 'mixed' ? ['normal', 'normal', 'powerup', 'megayam'][i % 4] : 'normal';
  const pages = [];
  for (let i = 0; i < N; i += 4) pages.push(...await Promise.all([0, 1, 2, 3].filter(k => i + k < N).map(k => open(browser, base, 'P' + String(i + k).padStart(2, '0')))));

  const t0 = Date.now();
  const inRoom = {};
  const res = await Promise.all(pages.map(async (p, i) => {
    // Each player arrives, searches and accepts on their own schedule.
    if (opts.stagger) await p.waitForTimeout(Math.floor(Math.random() * opts.stagger));
    p.__mode = modes(i); p.__t = Date.now();
    await p.evaluate(m => { window.findMatch(m); }, p.__mode);
    const ready = await p.waitForFunction(() => getComputedStyle(document.getElementById('mmReadyOverlay')).display !== 'none', null, { timeout: 30000, polling: 200 }).then(() => true, () => false);
    const tReady = Date.now() - p.__t;
    if (!ready) return { name: p.__name, mode: p.__mode, ready: false, log: p.__log, dbg: await p.evaluate(() => [getComputedStyle(document.getElementById('mmSearchOverlay')).display, (document.getElementById('lobbyErr') || {}).innerText].join('|')) };
    const opp = await p.evaluate(() => (document.getElementById('mmReadyOppName') || {}).innerText);
    await p.waitForTimeout(300 + Math.floor(Math.random() * 900));
    await p.evaluate(() => { window.mmAcceptMatch(); });
    const inGame = await p.waitForFunction(() => typeof mpMode !== 'undefined' && mpMode && !window.__yumQuickMatch && Object.keys(allPlayers || {}).length === 2 &&
      getComputedStyle(document.getElementById('mmReadyOverlay')).display === 'none', null, { timeout: 25000, polling: 200 }).then(() => true, () => false);
    const info = await p.evaluate(() => ({ dbg: [document.getElementById('mmReadySub').innerText, getComputedStyle(document.getElementById('mmReadyOverlay')).display, getComputedStyle(document.getElementById('mmSearchOverlay')).display, getComputedStyle(document.getElementById('lobbyOverlay')).display, (document.getElementById('lobbyErr') || {}).innerText, typeof mpMode !== 'undefined' && mpMode].join('|'), room: roomCode, me: playerId, ids: Object.keys(allPlayers || {}).sort(), qm: !!window.__yumQuickMatch, mode: (typeof powerupMode !== 'undefined' && powerupMode) ? 'powerup' : (window.megaYamMode ? 'megayam' : 'normal') }));
    // Free the CPU as soon as a pair is confirmed in its game, so finished
    // matches don't slow down the players still searching.
    if (inGame && info.room) {
      const other = inRoom[info.room];
      const stop = q => { q.__done = true; q.context().close().catch(() => {}); };
      if (other) { stop(other); stop(p); }
      else { inRoom[info.room] = p; setTimeout(() => { if (!p.__done) stop(p); }, 12000); }
    }
    return Object.assign({ opp, log: p.__log, name: p.__name, mode: p.__mode, ready: true, tReady, inGame, tGame: Date.now() - p.__t }, info);
  }));

  if (process.env.MM_DEBUG) res.forEach(r => console.log(JSON.stringify(r)));
  const perMode = {}; res.forEach(r => { perMode[r.mode] = (perMode[r.mode] || 0) + 1; });
  const expected = Object.values(perMode).reduce((a, n) => a + n - (n % 2), 0);
  const ok = res.filter(r => r.ready && r.inGame);
  const rooms = {}; ok.forEach(r => { (rooms[r.room] = rooms[r.room] || []).push(r); });
  const badRooms = Object.entries(rooms).filter(([, a]) => a.length !== 2 || a[0].mode !== a[1].mode || a[0].ids.join() !== a[1].ids.join() || a[0].me === a[1].me || a[0].mode !== a[0].mode);
  const wrongMode = ok.filter(r => r.mode !== r.mode || (rooms[r.room] || []).some(o => o.mode !== r.mode));
  const times = ok.map(r => r.tReady).sort((a, b) => a - b);
  const pct = q => times.length ? times[Math.min(times.length - 1, Math.floor(times.length * q))] : 0;
  check(label + ': everyone who can be paired gets into a game', ok.length === expected, ok.length + '/' + expected + ' in a game, not paired: ' + res.filter(r => !(r.ready && r.inGame)).map(r => r.name + '(' + r.mode + (r.ready ? ',ready but no game' : '') + ')').join(' '));
  check(label + ': every room has exactly two different players of the same mode', badRooms.length === 0 && wrongMode.length === 0, Object.keys(rooms).length + ' rooms' + (badRooms.length ? ', bad: ' + badRooms.map(b => b[0]).join(' ') : ''));
  check(label + ': time to find an opponent', pct(0.5) < 15000, 'median ' + (pct(0.5) / 1000).toFixed(1) + 's, slowest ' + ((times[times.length - 1] || 0) / 1000).toFixed(1) + 's');
  const errs = [].concat(...pages.map(p => p.__errs)).filter(e => !/Target closed|has been closed/.test(e));
  check(label + ': no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  await Promise.all(pages.map(p => p.context().close().catch(() => {})));
  return Date.now() - t0;
}

module.exports = { run };

if (require.main === module) {
  (async () => {
    const base = process.argv[2] || 'http://localhost:8765';
    const opts = { players: +(process.argv[3] || 16), mix: process.argv[4] || 'same', stagger: +(process.argv[5] || 0) };
    const browser = await chromium.launch();
    let fail = 0;
    const check = (name, ok, extra) => { if (!ok) fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : '')); };
    try { await run(browser, base, check, opts); } catch (e) { fail++; console.log('FAIL load: ' + String(e).slice(0, 300)); }
    await browser.close();
    process.exit(fail ? 1 : 0);
  })();
}
