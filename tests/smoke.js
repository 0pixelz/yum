// Smoke test: plays a bot game in a headless browser and fails on any page
// error. Run with `node tests/smoke.js` (needs the `playwright` package).
// Runs on every pull request (.github/workflows/smoke-test.yml).
//
// Everything outside localhost is blocked, so the result does not depend on
// Firebase, fonts or CDNs being reachable.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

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

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail ? '  — ' + detail : ''));
}

async function until(page, fn, timeout) {
  const end = Date.now() + (timeout || 15000);
  while (Date.now() < end) {
    if (await page.evaluate(fn).catch(() => false)) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

(async () => {
  const server = await serve();
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
  // Offline apart from this server; the 3D engine is held back so the game
  // takes its plain 2D path (the engine files are checked separately below).
  await page.route(url => !url.href.startsWith(base) || url.pathname.startsWith('/vendor/'), r => r.abort());

  // The once-a-day lobby popup would sit on top of the menu
  await page.addInitScript(() => { try { localStorage.setItem('yamio_daily_nudge_date', new Date().toISOString().slice(0, 10)); } catch (e) {} });
  await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
  await until(page, () => !document.getElementById('yamPreload') || !document.getElementById('yamPreload').offsetParent, 60000);
  await page.waitForTimeout(1500);
  await page.getByText('Maybe later').click({ timeout: 2000 }).catch(() => {});
  await page.evaluate(() => { const b = document.getElementById('installBanner'); if (b) b.style.display = 'none'; });

  // ── Menu → bot game ──
  await page.locator('#playerName').fill('Tester');
  await page.locator('.mn-mode-bot').click();
  await page.waitForTimeout(600);
  await page.getByText('Normal Game').first().click();
  const frOpen = () => document.getElementById('firstRollOverlay').classList.contains('open');
  check('who-goes-first opens', await until(page, frOpen));

  // Tap the die until the roll-off is decided (ties ask for another tap)
  async function rollOff() {
    for (let i = 0; i < 40; i++) {
      if (!(await page.evaluate(frOpen))) return true;
      await page.locator('.fro-die.tap-me').click({ force: true, timeout: 500 }).catch(() => {});
      await page.waitForTimeout(700);
    }
    return false;
  }
  check('who-goes-first finishes', await rollOff());

  // ── One real turn: roll, then score Chance ──
  // (when the bot wins the roll-off it plays its whole turn first)
  const myTurn = () => { try { return playerTurn === true && !document.querySelector('.btn-roll').disabled; } catch (e) { return false; } };
  await page.waitForTimeout(3000);
  check('my turn arrives', await until(page, myTurn, 90000));
  await page.waitForTimeout(800);
  // The "your turn" banner can cover the button for a moment, so keep tapping
  for (let i = 0; i < 12; i++) {
    if (await page.evaluate(() => rolled).catch(() => false)) break;
    await page.locator('.btn-roll').click({ force: true, timeout: 1000 }).catch(() => {});
    await page.waitForTimeout(800);
  }
  check('dice rolled', await until(page, () => { try { return rolled && rollsLeft < 3 && dice.every(d => d >= 1 && d <= 6); } catch (e) { return false; } }, 15000));
  await page.waitForTimeout(600);
  await page.locator('.score-row[data-cat="chance"]').click();
  await page.locator('#modalBackdrop .btn-confirm').click({ timeout: 5000 }).catch(() => {});
  check('score saved', await until(page, () => { try { return scores.chance != null; } catch (e) { return false; } }, 8000));
  check('upper bonus has one value', await page.evaluate(() => typeof upperBonusPoints === 'function' && upperBonusPoints() === 25));

  // ── End screen and rematch, three times in a row ──
  const endGame = () => page.evaluate(() => {
    const A = [3, 6, 9, 12, 15, 24, 22, 0, 25, 30, 0, 50, 21], B = [2, 4, 9, 8, 20, 18, 17, 24, 0, 30, 40, 0, 19];
    categories.forEach((c, i) => { scores[c.id] = A[i]; botScores[c.id] = B[i]; });
    renderScores(); showBotGameOver();
  });
  for (let g = 1; g <= 3; g++) {
    await endGame();
    const shown = await until(page, () => {
      const o = document.getElementById('gameOverlay'), b = document.querySelector('.gameover-btn-rematch');
      return o.classList.contains('open') && getComputedStyle(o).display !== 'none' && b && b.offsetParent;
    }, 10000);
    check('game ' + g + ': end screen with Rematch button', shown);
    if (g === 1) {
      const fits = await page.evaluate(() => [...document.querySelectorAll('#gameOverlay button')].filter(b => b.offsetParent).every(b => b.getBoundingClientRect().bottom <= innerHeight + 1));
      check('end screen buttons fit the screen', fits);
      await page.evaluate(() => openSession());
      await page.waitForTimeout(600);
      check('scoresheets open', await page.evaluate(() => /SCORESHEETS/i.test(document.body.innerText)));
      await page.evaluate(() => closeSession());
      await page.waitForTimeout(400);
    }
    await page.locator('.gameover-btn-rematch').click();
    check('game ' + g + ': rematch starts a new game', await until(page, frOpen, 10000));
    await rollOff();
    await page.waitForTimeout(3000);
    await until(page, myTurn, 90000);
  }

  // ── Whole games, start to end screen, in every mode (tests/full-game.js) ──
  await require('./full-game').run(browser, base, check);

  // ── The 3D dice engine ships with the game ──
  await page.unrouteAll().catch(() => {});
  // (a fresh URL: the browser remembers the blocked attempts made during the game)
  const libs = await page.evaluate(async () => {
    try {
      const t = await import('/vendor/three/three.module.min.js?check');
      const c = await import('/vendor/cannon-es/cannon-es.js?check');
      return !!(t.WebGLRenderer && c.World);
    } catch (e) { return String(e); }
  });
  check('3D dice engine loads from the game itself', libs === true, libs === true ? '' : String(libs));

  check('no page errors', errors.length === 0, errors.join(' | '));

  await browser.close();
  server.close();
  const failed = results.filter(r => !r.ok);
  console.log(failed.length ? '\n' + failed.length + ' check(s) failed' : '\nAll ' + results.length + ' checks passed');
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
