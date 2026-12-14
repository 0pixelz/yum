// Match-screen layout (see css/match-layout.css).
// Presentation only: moves the dice roller, power-up bar and bot status bar
// into a tray pinned to the bottom of the screen, turns the scorecard into two
// columns and flags the scoring / best rows. No game logic is touched — every
// element keeps its id, classes and handlers, it just lives somewhere else.
(function () {
  if (window.__mlInit) return;
  window.__mlInit = true;

  var tray = null, hint = null;

  function byId(id) { return document.getElementById(id); }

  function ensureTray() {
    if (tray) return tray;
    var dice = document.querySelector('.dice-section');
    if (!dice) return null;
    tray = document.createElement('div');
    tray.id = 'mlTray';
    hint = document.createElement('div');
    hint.className = 'ml-hint';
    tray.appendChild(hint);
    document.body.appendChild(tray);
    var think = byId('botThinkBar');
    var pups = byId('powerupBar');
    if (think) tray.appendChild(think);
    if (pups) tray.appendChild(pups);
    tray.appendChild(dice);
    if (window.ResizeObserver) {
      new ResizeObserver(function () {
        document.body.style.setProperty('--ml-tray-h', tray.offsetHeight + 'px');
      }).observe(tray);
    }
    return tray;
  }

  // The 3D-roll switch is injected into the dice card by its own script; give
  // it a small home in the top bar instead.
  function dock3d() {
    var wrap = document.querySelector('.d3d-inline-wrap');
    var header = document.querySelector('body > header');
    if (!wrap || !header) return;
    var slot = header.querySelector('.ml-3d-slot');
    if (!slot) {
      slot = document.createElement('div');
      slot.className = 'ml-3d-slot';
      header.appendChild(slot);
    }
    if (wrap.parentNode !== slot) slot.appendChild(wrap);
  }

  function state() {
    var s = { opp: false, rolls: null, oppName: '' };
    try { s.rolls = rollsLeft; } catch (e) {}
    try { if (botMode && !playerTurn) { s.opp = true; s.oppName = 'Bot'; } } catch (e) {}
    try {
      if (mpMode && currentTurnId && currentTurnId !== playerId) {
        s.opp = true;
        var row = document.querySelector('#lbRows .lb-row.lb-turn .lb-name');
        s.oppName = row ? row.textContent.trim() : 'Opponent';
      }
    } catch (e) {}
    return s;
  }

  function markRows() {
    var sec = byId('scoreSection');
    if (!sec) return;
    var best = null, bestVal = 0;
    sec.querySelectorAll('.score-row').forEach(function (row) {
      row.classList.remove('ml-pos', 'ml-zero', 'ml-best');
      if (row.classList.contains('filled') || !row.classList.contains('suggested')) return;
      var span = row.querySelector('.score-value span');
      var v = span ? parseInt(span.textContent, 10) : NaN;
      if (isNaN(v)) return;
      row.classList.add(v > 0 ? 'ml-pos' : 'ml-zero');
      if (v > bestVal) { bestVal = v; best = row; }
    });
    if (best) best.classList.add('ml-best');
  }

  var lastHint = '';
  function sync() {
    var lobby = byId('lobbyOverlay');
    var on = !!lobby && getComputedStyle(lobby).display === 'none' && !!ensureTray();
    document.body.classList.toggle('ml-on', on);
    if (!on) { document.body.classList.remove('ml-opp-turn'); return; }
    dock3d();
    var s = state();
    document.body.classList.toggle('ml-opp-turn', s.opp);
    var left, right = '';
    if (s.opp) {
      left = '<b>' + esc(s.oppName) + '</b> is playing…';
    } else if (s.rolls === 3) {
      left = 'Your turn — roll the dice';
    } else if (s.rolls === 0) {
      left = 'Pick a category to score';
    } else {
      left = 'Tap dice to hold · tap a row to score';
    }
    if (!s.opp && typeof s.rolls === 'number') {
      right = '<b>' + s.rolls + '</b> roll' + (s.rolls === 1 ? '' : 's') + ' left';
    }
    var h = '<span>' + left + '</span><span>' + right + '</span>';
    if (h !== lastHint) { hint.innerHTML = h; lastHint = h; }
    // The bot's own status bar already says who is playing.
    var think = byId('botThinkBar');
    var thinking = !!think && think.style.display !== 'none' && think.style.display !== '';
    hint.style.display = thinking ? 'none' : '';
  }

  function esc(t) {
    return String(t).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // Ivory dice: mirror each die's glyph into data-ml-v so CSS can draw the face.
  var GLYPHS = '\u2680\u2681\u2682\u2683\u2684\u2685';
  function tagDice() {
    var row = byId('diceRow');
    if (!row) return;
    row.querySelectorAll('.die[data-i]').forEach(function (el) {
      var t = el.textContent, v = t.length === 1 ? GLYPHS.indexOf(t) + 1 : 0;
      if (v > 0) { if (el.getAttribute('data-ml-v') !== String(v)) el.setAttribute('data-ml-v', v); }
      else if (el.hasAttribute('data-ml-v')) el.removeAttribute('data-ml-v');
    });
  }

  function init() {
    var row = byId('diceRow');
    if (row && window.MutationObserver) {
      new MutationObserver(tagDice).observe(row, { childList: true, characterData: true, subtree: true });
    }
    tagDice();
    var sec = byId('scoreSection');
    if (sec && window.MutationObserver) {
      new MutationObserver(markRows).observe(sec, { childList: true });
    }
    markRows();
    sync();
    setInterval(sync, 300);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
