// Full-game test: plays complete bot games, start to end screen, in every mode.
// Run with `node tests/full-game.js` (also run by tests/smoke.js).
//
// What it protects: every player gets all of their turns. A game where the bot
// goes first used to end the moment the bot filled its last row, taking the
// player's final turn away. Each game here must end with BOTH scorecards full.
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon' };

function serve() {
  const server = http.createServer((req, res) => {
    let rel = decodeURIComponent(req.url.split('?')[0]);
    if (rel === '/') rel = '/index.html';
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// Plays one whole game. Returns { ok, detail }.
async function playGame(browser, base, mode, first) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
  await page.route(url => !url.href.startsWith(base) || url.pathname.startsWith('/vendor/'), r => r.abort());
  await page.addInitScript(() => {
    try {
      localStorage.setItem('yamio_daily_nudge_date', new Date().toISOString().slice(0, 10));
      localStorage.setItem('yamio_bot_fast', '1');       // keep the run short
      localStorage.setItem('yamio_coach_done', '1');     // no first-game tips
    } catch (e) {}
  });
  const state = () => page.evaluate(() => {
    const open = id => { const n = document.getElementById(id); return !!(n && n.classList.contains('open')); };
    return { mine: Object.keys(scores).length, bot: Object.keys(botScores).length, total: categories.length,
      myTurn: playerTurn === true, rolls: rollsLeft, over: open('gameOverlay'), picker: open('powerupPickerModal'),
      modal: open('modalBackdrop'), rollOff: open('firstRollOverlay') };
  });
  let detail = '';
  try {
    await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => { const p = document.getElementById('yamPreload'); return !p || !p.offsetParent; }, null, { timeout: 60000 });
    await page.waitForTimeout(1500);
    await page.getByText('Maybe later').click({ timeout: 1500 }).catch(() => {});
    await page.locator('#playerName').fill('Tester').catch(() => {});
    await page.evaluate(m => chooseBotMode(m), mode);
    await page.waitForTimeout(1200);
    // Decide the roll-off ourselves so both orders are covered.
    await page.evaluate(who => {
      const p = firstRollPlayers.find(x => who === 'player' ? x.isMe : !x.isMe);
      firstRollWinnerId = p.id; closeFirstRoll();
    }, first);

    const deadline = Date.now() + 150000;
    let lastKey = '', lastChange = Date.now();
    while (Date.now() < deadline) {
      const s = await state();
      const key = JSON.stringify(s);
      if (key !== lastKey) { lastKey = key; lastChange = Date.now(); }
      if (Date.now() - lastChange > 30000) { detail = 'stuck: ' + key; break; }
      if (s.over) {
        detail = (s.mine === s.total && s.bot === s.total) ? '' : 'ended early: player ' + s.mine + '/' + s.total + ', bot ' + s.bot + '/' + s.total;
        break;
      }
      if (s.picker) {   // starter or earned power-up: take the first one offered
        await page.evaluate(() => { const b = document.querySelector('#powerupPickerGrid .pup-pick-btn:not([disabled])'); if (b) b.onclick ? b.onclick() : b.click(); });
        await page.waitForTimeout(700);
        continue;
      }
      if (s.modal) { await page.locator('#modalBackdrop .btn-confirm').click({ force: true, timeout: 2000 }).catch(() => {}); await page.waitForTimeout(500); continue; }
      if (s.myTurn && s.mine < s.total && !s.rollOff) {
        if (s.rolls >= 3) { await page.locator('.btn-roll').click({ force: true, timeout: 1500 }).catch(() => {}); await page.waitForTimeout(900); continue; }
        // rolled: score the first open row
        await page.evaluate(() => { const c = categories.find(x => scores[x.id] === undefined); if (c && dice.every(d => d > 0)) openModal(c.id); });
        await page.waitForTimeout(400);
        continue;
      }
      await page.waitForTimeout(400);
    }
    if (!detail && Date.now() >= deadline) detail = 'timed out: ' + lastKey;
  } catch (e) { detail = 'crashed: ' + String(e).slice(0, 200); }
  if (!detail && errors.length) detail = 'page errors: ' + errors.join(' | ');
  await ctx.close();
  return { ok: !detail, detail };
}

const GAMES = [
  ['normal', 'bot'], ['normal', 'player'],
  ['powerup', 'bot'], ['megayam', 'bot']
];

// Runs every game side by side. `check(name, ok, detail)` records a result.
async function run(browser, base, check) {
  const out = await Promise.all(GAMES.map(g => playGame(browser, base, g[0], g[1])));
  GAMES.forEach((g, i) => check('full ' + g[0] + ' game, ' + g[1] + ' goes first: both scorecards full at the end', out[i].ok, out[i].detail));
}

module.exports = { run };

if (require.main === module) {
  (async () => {
    const { chromium } = require('playwright');
    const server = await serve();
    const browser = await chromium.launch();
    let failed = 0;
    await run(browser, 'http://127.0.0.1:' + server.address().port, (name, ok, detail) => {
      if (!ok) failed++;
      console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail ? '  — ' + detail : ''));
    });
    await browser.close(); server.close();
    console.log(failed ? '\n' + failed + ' game(s) failed' : '\nAll ' + GAMES.length + ' full games passed');
    process.exit(failed ? 1 : 0);
  })().catch(e => { console.error(e); process.exit(1); });
}
