// Achievements screen ("badge wall").
// Presentation layer: achievements.js renders the cards and score-labels.js
// adds each card's progress; this script reads those, adds the hero and the
// detail panel, and lets a tap on a badge show its details. No unlock logic.
(function () {
  'use strict';

  function byId(id) { return document.getElementById(id); }
  function text(el) { return el ? (el.textContent || '').trim() : ''; }
  function set(el, v) { if (el && el.textContent !== v) el.textContent = v; }

  var selected = -1;   // index of the badge shown in the detail panel
  var shown = -1;      // badge the detail panel last animated for
  var ringAt = 0, ringKey = '', ringRaf = 0;

  // The hero ring counts up from zero each time the screen opens.
  function ringTo(n, total) {
    var key = n + '/' + total;
    if (key === ringKey) return;
    ringKey = key;
    var ring = byId('alRing'), count = byId('alCount');
    if (!ring || !count) return;
    var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!ringAt) ringAt = Date.now() + 250;
    cancelAnimationFrame(ringRaf);
    (function frame() {
      var t = still ? 1 : Math.max(0, Math.min(1, (Date.now() - ringAt) / 900));
      var e = 1 - Math.pow(1 - t, 3);
      set(count, String(Math.round(n * e)));
      ring.style.setProperty('--al-p', String(Math.round(n / total * 100 * e)));
      if (t < 1) ringRaf = requestAnimationFrame(frame);
      else ring.classList.add('al-ring-done');
    })();
  }

  function build(ov) {
    var sheet = ov.querySelector('.ach-sheet'), head = ov.querySelector('.ach-header');
    if (!sheet || !head || byId('alHero')) return;
    var title = ov.querySelector('.ach-header-title');
    if (title) title.textContent = 'ACHIEVEMENTS';

    var hero = document.createElement('div');
    hero.id = 'alHero'; hero.className = 'al-tray';
    hero.innerHTML =
      '<div class="al-felt">' +
        '<div class="al-ring" id="alRing"><b id="alCount">0</b><span id="alOf">OF 0</span></div>' +
        '<div class="al-htext"><div class="al-ht" id="alTitle"></div><div class="al-hs" id="alSub"></div>' +
          '<button type="button" class="al-pill" id="alStore"><i class="icn icn-palette"></i> Dice Skin Store ›</button></div>' +
      '</div>';
    head.insertAdjacentElement('afterend', hero);
    byId('alStore').addEventListener('click', function () {
      var b = byId('openSkinStoreBtn');
      if (b) b.click(); else if (typeof window.openSkinStore === 'function') window.openSkinStore();
    });

    var det = document.createElement('div');
    det.id = 'alDetail'; det.className = 'al-detail';
    det.innerHTML =
      '<div class="al-dicon" id="alDIcon"></div>' +
      '<div class="al-dtext"><div class="al-dname" id="alDName"></div><div class="al-ddesc" id="alDDesc"></div>' +
        '<div class="al-dbar"><i id="alDFill"></i></div></div>' +
      '<div class="al-dval" id="alDVal"></div>';
    sheet.appendChild(det);

    byId('achGrid').addEventListener('click', function (ev) {
      var card = ev.target.closest && ev.target.closest('.ach-card');
      if (!card) return;
      selected = Array.prototype.indexOf.call(card.parentNode.children, card);
      sync();
    });
    ov.classList.add('al-on');
  }

  function pctOf(card) {
    if (card.classList.contains('unlocked')) return 100;
    var fill = card.querySelector('.ach-mini-fill');
    var w = fill ? parseFloat(fill.style.width) : 0;
    return isFinite(w) ? Math.max(0, Math.min(100, w)) : 0;
  }

  function showDetail(card) {
    var det = byId('alDetail');
    if (!det || !card) return;
    var done = card.classList.contains('unlocked');
    var icon = card.querySelector('.ach-icon');
    var iconHtml = icon ? icon.innerHTML : '';
    if (byId('alDIcon').innerHTML !== iconHtml) byId('alDIcon').innerHTML = iconHtml;
    set(byId('alDName'), text(card.querySelector('.ach-name')));
    var desc = text(card.querySelector('.ach-desc'));
    var date = text(card.querySelector('.ach-date'));
    set(byId('alDDesc'), done && date ? desc + ' · unlocked ' + date : desc);
    var m = /(\d+)\s*\/\s*(\d+)/.exec(text(card.querySelector('.ach-mini-label')));
    var val = byId('alDVal');
    var html = done ? '✓' : (m ? Math.min(+m[1], +m[2]) + '<small>/' + m[2] + '</small>' : '');
    if (val.innerHTML !== html) val.innerHTML = html;
    byId('alDFill').style.width = pctOf(card) + '%';
    det.classList.toggle('al-done', done);
  }

  function sync() {
    var ov = byId('achOverlay');
    if (!ov || !ov.classList.contains('open')) { selected = -1; shown = -1; ringAt = 0; ringKey = ''; return; }
    build(ov);
    var grid = byId('achGrid');
    if (!grid || !byId('alHero')) return;
    var cards = grid.querySelectorAll('.ach-card');
    if (!cards.length) return;

    var unlocked = 0, best = -1, bestPct = -1;
    cards.forEach(function (card, i) {
      var p = pctOf(card), done = card.classList.contains('unlocked');
      if (done) unlocked++;
      else if (p > bestPct) { bestPct = p; best = i; }
      var v = String(Math.round(p));
      if (card.style.getPropertyValue('--al-p') !== v) card.style.setProperty('--al-p', v);
    });
    // Start on the achievement you are closest to
    if (selected < 0 || selected >= cards.length) selected = best >= 0 ? best : 0;
    cards.forEach(function (card, i) {
      if (card.classList.contains('al-sel') !== (i === selected)) card.classList.toggle('al-sel', i === selected);
    });
    showDetail(cards[selected]);
    // Replay the detail panel's pop whenever another badge is chosen.
    if (shown !== selected) {
      var det = byId('alDetail');
      if (det && shown >= 0) { det.classList.remove('al-pop'); void det.offsetWidth; det.classList.add('al-pop'); }
      shown = selected;
    }

    var total = cards.length, left = total - unlocked;
    set(byId('alOf'), 'OF ' + total);
    ringTo(unlocked, total);
    set(byId('alTitle'), unlocked + ' unlocked');
    var cm = /(\d+)\s*credit/.exec(text(byId('openSkinStoreBtn')));
    set(byId('alSub'), (left ? left + ' to go' : 'All done!') + (cm ? ' · ' + cm[1] + ' store credit' + (cm[1] === '1' ? '' : 's') : ''));
  }
  function safeSync() { try { sync(); } catch (e) {} }

  function init() {
    var ov = byId('achOverlay');
    if (!ov) return;
    new MutationObserver(safeSync).observe(ov, { attributes: true, attributeFilter: ['class'] });
    var grid = byId('achGrid');
    // Cards are re-rendered on open; their progress bars are added right after
    if (grid) new MutationObserver(safeSync).observe(grid, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
    safeSync();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
