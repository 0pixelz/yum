// How to Play: animated demo clips.
// Presentation layer over the existing overlay. Each clip is a small looping
// scene built from HTML and CSS (no video files), stepped by one timer that
// only runs while the overlay is open.
(function () {
  'use strict';

  function byId(id) { return document.getElementById(id); }
  // Same look as the dice on the table: white with dark pips.
  var PIPS = { 1: [[50, 50]], 2: [[28, 28], [72, 72]], 3: [[28, 28], [50, 50], [72, 72]], 4: [[28, 28], [72, 28], [28, 72], [72, 72]],
    5: [[28, 28], [72, 28], [50, 50], [28, 72], [72, 72]], 6: [[28, 24], [72, 24], [28, 50], [72, 50], [28, 76], [72, 76]] };
  function die(v) {
    var dots = (PIPS[v] || []).map(function (p) { return '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="9.5"/>'; }).join('');
    return '<svg class="hc-svg" viewBox="0 0 100 100" aria-hidden="true">' + dots + '</svg>';
  }
  function diceHtml() {
    var h = '';
    for (var i = 0; i < 5; i++) h += '<span class="hc-die" data-i="' + i + '"><span class="hc-face"></span><em>HELD</em></span>';
    return '<div class="hc-dice">' + h + '</div>';
  }
  function setDice(stage, vals, held, rolling) {
    stage.querySelectorAll('.hc-die').forEach(function (d, i) {
      var isRoll = rolling && rolling.indexOf(i) >= 0;
      d.classList.toggle('hc-held', !!held && held.indexOf(i) >= 0);
      d.classList.toggle('hc-roll', isRoll);
      d.querySelector('.hc-face').innerHTML = die(isRoll ? 1 + Math.floor(Math.random() * 6) : vals[i]);
    });
  }
  function clip(id, label, inner) {
    var el = document.createElement('div');
    el.className = 'hc'; el.dataset.clip = id;
    el.innerHTML = '<div class="hc-top"><span class="hc-live"><i></i>' + label + '</span><span class="hc-dots"></span></div>' +
      '<div class="hc-stage">' + inner + '</div><div class="hc-cap"></div>';
    return el;
  }

  // Each scene: frames of { cap, ms, run(stage) }.
  var SCENES = {
    roll: {
      html: diceHtml() + '<div class="hc-roll-row"><span class="hc-btn">ROLL</span><span class="hc-pips"><i></i><i></i><i></i></span></div><div class="hc-burst">YAM!</div>',
      frames: [
        { cap: 'Tap <b>ROLL</b> to throw all five dice', ms: 1100, run: function (s) { s.className = 'hc-stage hc-press hc-p3'; setDice(s, [], [], [0, 1, 2, 3, 4]); } },
        { cap: 'See what you got', ms: 1200, run: function (s) { s.className = 'hc-stage hc-p2'; setDice(s, [5, 2, 5, 6, 1], [], []); } },
        { cap: 'Tap the dice you want to <b>hold</b>', ms: 1500, run: function (s) { setDice(s, [5, 2, 5, 6, 1], [0, 2], []); } },
        { cap: 'Roll again. Held dice stay put', ms: 1100, run: function (s) { s.className = 'hc-stage hc-press hc-p2'; setDice(s, [5, 2, 5, 6, 1], [0, 2], [1, 3, 4]); } },
        { cap: 'Hold more and use your last roll', ms: 1500, run: function (s) { s.className = 'hc-stage hc-p1'; setDice(s, [5, 5, 5, 3, 5], [0, 1, 2, 4], []); } },
        { cap: 'Up to <b>3 rolls</b> per turn', ms: 1100, run: function (s) { s.className = 'hc-stage hc-press hc-p1'; setDice(s, [5, 5, 5, 3, 5], [0, 1, 2, 4], [3]); } },
        { cap: 'Five of a kind is a <b>YAM!</b>', ms: 2200, run: function (s) { s.className = 'hc-stage hc-p0 hc-win'; setDice(s, [5, 5, 5, 5, 5], [], []); } }
      ]
    },
    score: {
      html: diceHtml() +
        '<div class="hc-rows">' +
        '<div class="hc-row" data-r="0"><span>Threes</span><b>+9</b></div>' +
        '<div class="hc-row" data-r="1"><span>3 of a Kind</span><b>+19</b></div>' +
        '<div class="hc-row" data-r="2"><span>Chance</span><b>+19</b></div>' +
        '</div><div class="hc-total">TOTAL <b>0</b></div>',
      frames: [
        { cap: 'Done rolling? Your scorecard shows what each row is worth', ms: 1900, run: function (s) { s.className = 'hc-stage'; setDice(s, [3, 3, 3, 4, 6], [], []); s.querySelector('.hc-total b').textContent = '0'; s.querySelector('[data-r="1"] b').textContent = '+19'; } },
        { cap: 'Tap a row to choose it', ms: 1400, run: function (s) { s.className = 'hc-stage hc-pick'; } },
        { cap: 'Confirm to bank the points', ms: 1900, run: function (s) { s.className = 'hc-stage hc-pick hc-banked'; s.querySelector('.hc-total b').textContent = '19'; s.querySelector('[data-r="1"] b').textContent = '19'; } },
        { cap: 'Each row can be used only <b>once</b>', ms: 1700, run: function () {} }
      ]
    },
    bonus: {
      html: '<div class="hc-ups">' + [1, 2, 3, 4, 5, 6].map(function (v) { return '<span class="hc-up" data-u="' + v + '"><span>' + die(v) + '</span><b>' + (v * 3) + '</b></span>'; }).join('') + '</div>' +
        '<div class="hc-meter"><i></i></div><div class="hc-meter-lbl"><b>0</b> / 63</div><div class="hc-burst">BONUS!</div>',
      frames: [0, 1, 2, 3, 4, 5, 6].map(function (n) {
        return {
          cap: n < 6 ? 'Fill Ones to Sixes. Three of each gets you there' : 'Reach <b>63</b> in the upper section for the <b>bonus</b>',
          ms: n < 6 ? 650 : 2400,
          run: function (s) {
            var sum = 0;
            s.querySelectorAll('.hc-up').forEach(function (u, i) { var onn = i <= n && n < 7; u.classList.toggle('hc-on', onn); if (onn) sum += (i + 1) * 3; });
            s.className = 'hc-stage' + (n === 6 ? ' hc-win' : '');
            s.querySelector('.hc-meter i').style.width = Math.min(100, Math.round(sum / 63 * 100)) + '%';
            s.querySelector('.hc-meter-lbl b').textContent = sum;
          }
        };
      })
    },
    pup: {
      html: '<div class="hc-pup-row"><span class="hc-chip"><span class="hc-x2">×2</span> Double Points<em></em></span></div>' +
        '<div class="hc-rows"><div class="hc-row hc-row-big"><span>Full House</span><b>+25</b></div></div>',
      frames: [
        { cap: 'Power-Up mode: you start with one power-up', ms: 1700, run: function (s) { s.className = 'hc-stage'; s.querySelector('.hc-row b').textContent = '+25'; } },
        { cap: 'Tap it to switch it on', ms: 1500, run: function (s) { s.className = 'hc-stage hc-armed'; } },
        { cap: 'Your next score is <b>doubled</b>', ms: 2000, run: function (s) { s.className = 'hc-stage hc-armed hc-dbl'; s.querySelector('.hc-row b').textContent = '+50'; } },
        { cap: 'Each power-up works once. Earn more with a YAM or a bonus', ms: 2200, run: function (s) { s.className = 'hc-stage hc-dbl hc-used'; } }
      ]
    }
  };

  var clips = [], timer = null;

  var LABELS = { roll: 'ROLL AND HOLD', score: 'PICK A SCORE', bonus: 'UPPER BONUS', pup: 'POWER-UPS' };
  var TABS = ['play', 'score', 'pups', 'mega', 'tips'];
  var tab = 'play';

  function build() {
    var sheet = document.querySelector('#howToPlayOverlay .howto-sheet');
    if (!sheet || sheet.dataset.hc) return;
    sheet.dataset.hc = '1';
    sheet.querySelectorAll('[data-hc]').forEach(function (ph) {
      var id = ph.dataset.hc;
      if (!SCENES[id]) return;
      var el = clip(id, LABELS[id], SCENES[id].html);
      ph.parentNode.replaceChild(el, ph);
      var dots = el.querySelector('.hc-dots');
      SCENES[id].frames.forEach(function () { dots.appendChild(document.createElement('i')); });
      clips.push({ id: id, el: el, stage: el.querySelector('.hc-stage'), cap: el.querySelector('.hc-cap'), dots: dots.children, i: -1, at: 0 });
    });
    sheet.querySelectorAll('.ht-dice').forEach(function (d) {
      d.innerHTML = (d.dataset.dice || '').split(',').map(function (v) { return '<i>' + die(+v) + '</i>'; }).join('');
    });
    var tabs = byId('htTabs');
    if (tabs) tabs.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.ht-tab') : null;
      if (b) show(b.dataset.tab);
    });
    var next = byId('htNext');
    if (next) {
      next.removeAttribute('onclick');
      next.addEventListener('click', function () {
        var i = TABS.indexOf(tab);
        if (i < TABS.length - 1) show(TABS[i + 1]); else if (window.closeHowToPlay) window.closeHowToPlay();
      });
    }
  }

  function show(name) {
    if (TABS.indexOf(name) < 0) name = 'play';
    tab = name;
    var sheet = document.querySelector('#howToPlayOverlay .howto-sheet');
    if (!sheet) return;
    sheet.querySelectorAll('.ht-tab').forEach(function (b) {
      var onn = b.dataset.tab === name;
      b.classList.toggle('on', onn);
      if (onn && b.scrollIntoView) try { b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' }); } catch (e) {}
    });
    sheet.querySelectorAll('.ht-page').forEach(function (p) { p.classList.toggle('on', p.dataset.page === name); });
    var body = sheet.querySelector('.howto-body');
    if (body) body.scrollTop = 0;
    var next = byId('htNext'), i = TABS.indexOf(name);
    if (next) {
      var nb = i < TABS.length - 1 ? sheet.querySelector('.ht-tab[data-tab="' + TABS[i + 1] + '"] span') : null;
      next.textContent = nb ? 'NEXT: ' + nb.textContent.toUpperCase() : 'GOT IT';
      next.classList.toggle('ht-last', !nb);
    }
    clips.forEach(function (c) { c.i = -1; c.at = 0; });
  }

  function step(c, now) {
    var frames = SCENES[c.id].frames;
    c.i = (c.i + 1) % frames.length;
    var f = frames[c.i];
    try { f.run(c.stage); } catch (e) {}
    c.cap.innerHTML = f.cap;
    for (var k = 0; k < c.dots.length; k++) c.dots[k].className = k === c.i ? 'on' : '';
    c.at = now + f.ms;
  }

  // Only clips on screen advance, so a hidden one starts from its first frame.
  function visible(c) {
    var r = c.el.getBoundingClientRect();
    return r.width > 0 && r.bottom > 60 && r.top < window.innerHeight - 40;
  }

  function tick() {
    var ov = byId('howToPlayOverlay');
    if (!ov || !ov.classList.contains('open')) { stop(); return; }
    var now = Date.now();
    clips.forEach(function (c) {
      if (!visible(c)) { c.i = -1; c.at = 0; return; }
      if (now >= c.at) step(c, now);
    });
  }
  function start() {
    build();
    // In a Power-Up or Mega Yam game, open on that mode's page.
    var pu = byId('howtoPowerupSection'), my = byId('howtoMegaYamSection');
    show(pu && pu.classList.contains('howto-section-active') ? 'pups' : my && my.classList.contains('howto-section-active') ? 'mega' : 'play');
    if (!timer) timer = setInterval(tick, 120);
    setTimeout(tick, 60);
  }
  function stop() { if (timer) { clearInterval(timer); timer = null; } }

  function wrap() {
    var cur = window.openHowToPlay;
    if (typeof cur !== 'function' || cur.__hcWrapped) return;
    var w = function () { var r = cur.apply(this, arguments); start(); return r; };
    w.__hcWrapped = true; w.__gmWrapped = cur.__gmWrapped;
    window.openHowToPlay = w;
  }
  function init() { wrap(); setInterval(wrap, 1500); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
