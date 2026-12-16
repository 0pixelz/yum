// Guided first game.
// A brand new player (no games on record) gets a short hand-held first turn in
// their first game against the bot: roll, keep dice, roll again, pick a row,
// confirm. One small bubble at a time, tied to what is on screen. It never
// blocks the game and can be skipped. Shown once per device.
(function () {
  'use strict';
  var KEY = 'yamio_coach_done';

  function done() { try { return localStorage.getItem(KEY) === '1'; } catch (e) { return true; } }
  function isNewPlayer() {
    try { return Object.keys(JSON.parse(localStorage.getItem('yum_stats') || '{}')).length === 0; }
    catch (e) { return false; }
  }
  if (done() || !isNewPlayer()) return;

  var STEPS = {
    roll:    { text: 'Tap <b>ROLL</b> to throw the dice.', target: '.btn-roll', at: 'tray' },
    hold:    { text: 'Tap the dice you want to <b>keep</b>. Kept dice turn gold.', target: '#diceRow', at: 'tray' },
    reroll:  { text: 'Roll again. You get <b>3 rolls</b> per turn.', target: '.btn-roll', at: 'tray' },
    pick:    { text: 'Now <b>tap a row</b> to score your dice. Gold marks the best pick.', target: '#scoreSection', at: 'tray' },
    last:    { text: 'One roll left. Roll again, or <b>tap a row</b> to score.', target: '#scoreSection', at: 'tray', n: 4 },
    confirm: { text: 'Tap <b>CONFIRM</b> to lock it in.', target: '#modalBackdrop .btn-confirm', at: 'top' },
    end:     { text: 'That is a turn! Fill all <b>13 rows</b>. The highest total wins.', target: null, at: 'tray', button: 'GOT IT' }
  };

  var el = null, cur = '', timer = null, startFilled = -1, sawHold = false, finished = false;

  function build() {
    el = document.createElement('div');
    el.id = 'coachTip';
    el.setAttribute('role', 'status');
    el.innerHTML = '<span class="coach-n"></span><span class="coach-t"></span>' +
      '<button type="button" class="coach-ok"></button><button type="button" class="coach-skip">Skip tips</button>';
    document.body.appendChild(el);
    el.querySelector('.coach-skip').addEventListener('click', finish);
    el.querySelector('.coach-ok').addEventListener('click', finish);
  }

  function glow(sel) {
    document.querySelectorAll('.coach-glow').forEach(function (n) { n.classList.remove('coach-glow'); });
    var t = sel && document.querySelector(sel);
    if (t) t.classList.add('coach-glow');
  }

  function show(id) {
    if (id === cur) return;
    cur = id;
    if (!id) { if (el) el.classList.remove('show'); glow(null); return; }
    if (!el) build();
    var s = STEPS[id], order = ['roll', 'hold', 'reroll', 'pick', 'confirm', 'end'];
    el.querySelector('.coach-n').textContent = (s.n || order.indexOf(id) + 1) + '/' + order.length;
    el.querySelector('.coach-t').innerHTML = s.text;
    var ok = el.querySelector('.coach-ok');
    ok.textContent = s.button || '';
    ok.style.display = s.button ? '' : 'none';
    el.querySelector('.coach-skip').style.display = s.button ? 'none' : '';
    el.className = 'show coach-' + s.at;
    // restart the entrance animation
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
    glow(s.target);
  }

  function finish() {
    finished = true;
    try { localStorage.setItem(KEY, '1'); } catch (e) {}
    show('');
    if (timer) { clearInterval(timer); timer = null; }
    if (el) { el.remove(); el = null; }
  }

  function open(id) { var n = document.getElementById(id); return !!(n && n.classList.contains('open')); }

  function tick() {
    if (finished) return;
    var inGame = false;
    try { inGame = !!botMode && !window.yamWorldActive && document.body.classList.contains('ml-on'); } catch (e) {}
    if (!inGame) { show(''); return; }
    // Wait until the roll-off, the starter power-up pick and any sheet are gone.
    if (open('firstRollOverlay') || open('powerupPickerModal') || open('gameOverlay') || open('howToPlayOverlay')) { show(''); return; }
    var filled = 0, rolls = 3, mine = false, anyHeld = false;
    try { filled = Object.keys(scores).length; rolls = rollsLeft; mine = !!playerTurn; anyHeld = held.some(Boolean); } catch (e) {}
    if (startFilled < 0) startFilled = filled;
    if (filled > startFilled) { show('end'); return; }
    if (!mine) { show(''); return; }
    if (open('modalBackdrop')) { show('confirm'); return; }
    if (rolls >= 3) { sawHold = false; show('roll'); return; }
    if (rolls === 2 && !anyHeld && !sawHold) { show('hold'); return; }
    if (anyHeld) sawHold = true;
    show(rolls === 2 ? 'reroll' : rolls === 1 ? 'last' : 'pick');
  }

  function init() { timer = setInterval(tick, 350); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
