// ─── OPPONENT CARD ───────────────────────────────────────────────────
// A button next to "Return to lobby" flips the scorecard over to show the
// opponent's card (bot or online player). The opponent's card stays live
// while it is shown: every score they fill appears on it. When my turn
// starts the card flips back to mine on its own.
//
// How: renderScores() draws from the global `scores`. While the opponent's
// card is shown, the wrapper below swaps in their scores (and blank dice,
// so no "?" suggestions appear) for the draw, then puts mine back and
// redraws everything outside the card that renderScores also touched.

(function () {
  'use strict';

  var viewing = false;     // showing the opponent's card
  var oppId = null;        // 'bot' or the online player's id
  var lastSig = '';        // opponent's scores, to redraw when they change
  var wasMyTurn = null;
  var flipping = false;
  var btn = null, tag = null;
  var lastChange = 0;      // when the opponent's card last changed
  var backAt = 0;          // when to flip back to my card

  function inMatch() {
    try {
      if (!document.body.classList.contains('ml-on')) return false;
      if (typeof botMode !== 'undefined' && botMode) return true;
      if (typeof mpMode !== 'undefined' && mpMode && typeof allPlayers !== 'undefined' &&
          allPlayers && Object.keys(allPlayers).length > 1) return true;
    } catch (_) {}
    return false;
  }

  function isMyTurn() {
    try {
      if (typeof mpMode !== 'undefined' && mpMode) return currentTurnId === playerId;
      if (typeof botMode !== 'undefined' && botMode) return !!playerTurn;
    } catch (_) {}
    return true;
  }

  // Which opponent to show: the bot, or online the player whose turn it is
  // (else the one shown before, else the first other player).
  function pickOpp() {
    try {
      if (typeof mpMode !== 'undefined' && mpMode) {
        var ids = Object.keys(allPlayers || {}).filter(function (id) { return id !== playerId; });
        if (!ids.length) return null;
        if (ids.indexOf(currentTurnId) >= 0) return currentTurnId;
        if (ids.indexOf(oppId) >= 0) return oppId;
        return ids[0];
      }
      if (typeof botMode !== 'undefined' && botMode) return 'bot';
    } catch (_) {}
    return null;
  }

  function oppScores() {
    try {
      if (oppId === 'bot') return (typeof botScores !== 'undefined' && botScores) || {};
      var p = allPlayers && allPlayers[oppId];
      return (p && p.scores) || {};
    } catch (_) { return {}; }
  }

  function oppName() {
    try {
      if (oppId === 'bot') return (typeof botName === 'string' && botName) ? botName : 'Bot';
      var p = allPlayers && allPlayers[oppId];
      return (p && p.name) || 'Opponent';
    } catch (_) { return 'Opponent'; }
  }

  function totalOf(s) {
    try { return calcTotal(s); } catch (_) {
      return Object.keys(s).reduce(function (a, k) { return a + (Number(s[k]) || 0); }, 0);
    }
  }

  // Draw my totals and the bot leaderboard again from my own scores.
  function redrawMine() {
    try {
      var up = UPPER_IDS.reduce(function (a, id) { return a + (scores[id] || 0); }, 0);
      updateTotals(up, up >= BONUS_TARGET);
    } catch (_) {}
    try { if (typeof botMode !== 'undefined' && botMode) renderBotLeaderboard(); } catch (_) {}
  }

  function wrap() {
    if (typeof window.renderScores !== 'function' || window.renderScores.__oppCard) return;
    var orig = window.renderScores;
    var patched = function () {
      if (!viewing) return orig.apply(this, arguments);
      var mine = scores, myDice = dice;
      var s = oppScores();
      window.__ocViewScores = s;
      var out;
      try {
        scores = s;
        dice = [0, 0, 0, 0, 0];
        out = orig.apply(this, arguments);
      } finally {
        scores = mine;
        dice = myDice;
      }
      redrawMine();
      paintTag();
      return out;
    };
    Object.keys(orig).forEach(function (k) { if (k.indexOf('__') === 0 && !(k in patched)) patched[k] = orig[k]; });
    patched.__oppCard = true;
    window.renderScores = patched;
  }

  function paintTag() {
    if (!tag) return;
    if (!viewing) { tag.style.display = 'none'; return; }
    tag.style.display = '';
    tag.querySelector('.oc-tag-name').textContent = oppName() + "'s card";
    tag.querySelector('.oc-tag-pts').textContent = totalOf(oppScores()) + ' pts';
  }

  function paintBtn() {
    if (!btn) return;
    btn.classList.toggle('oc-on', viewing);
    btn.querySelector('.oc-btn-txt').textContent = viewing ? 'MY CARD' : 'OPPONENT';
    btn.setAttribute('aria-pressed', viewing ? 'true' : 'false');
  }

  function rerender() {
    try { if (typeof renderScores === 'function') renderScores(); } catch (_) {}
  }

  // Half turn out, swap what the card shows, half turn back in.
  function flipTo(show) {
    if (show === viewing || flipping) return;
    var sec = document.getElementById('scoreSection');
    var swap = function () {
      viewing = show;
      if (!show) window.__ocViewScores = null;
      if (show) { oppId = pickOpp(); lastSig = oppId + '|' + JSON.stringify(oppScores()); }
      document.body.classList.toggle('oc-opp', show);
      paintBtn();
      rerender();
      paintTag();
    };
    if (!sec || matchMedia('(prefers-reduced-motion: reduce)').matches) { swap(); return; }
    flipping = true;
    sec.classList.remove('oc-flip-in');
    sec.classList.add('oc-flip-out');
    setTimeout(function () {
      swap();
      sec.classList.remove('oc-flip-out');
      sec.classList.add('oc-flip-in');
      setTimeout(function () { sec.classList.remove('oc-flip-in'); flipping = false; }, 230);
    }, 200);
  }

  function build() {
    var link = document.getElementById('newGameBtn');
    if (!link || !link.parentNode) return;
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'oppCardBtn';
      btn.className = 'oc-btn';
      btn.innerHTML = '<i class="icn icn-eye"></i><span class="oc-btn-txt">OPPONENT</span>';
      btn.addEventListener('click', function () { backAt = 0; flipTo(!viewing); });  // a tap wins over the automatic flip back
    }
    // Before "Return to lobby": the History pill keeps itself right after it.
    if (btn.nextElementSibling !== link) link.insertAdjacentElement('beforebegin', btn);
    link.parentNode.classList.add('ml-links');
    if (!tag) {
      tag = document.createElement('div');
      tag.id = 'oppCardTag';
      tag.className = 'oc-tag';
      tag.style.display = 'none';
      tag.innerHTML = '<i class="icn icn-eye"></i><span class="oc-tag-name"></span><span class="oc-tag-pts"></span>';
    }
    var sec = document.getElementById('scoreSection');
    if (sec && tag.nextElementSibling !== sec) sec.parentNode.insertBefore(tag, sec);
  }

  function tick() {
    wrap();
    var on = inMatch();
    if (on) build();
    if (btn) btn.style.display = on ? '' : 'none';
    if (!on) {
      backAt = 0;
      if (viewing) { viewing = false; window.__ocViewScores = null; document.body.classList.remove('oc-opp'); paintBtn(); paintTag(); rerender(); }
      wasMyTurn = null;
      return;
    }
    var mine = isMyTurn();
    var now = Date.now();
    if (viewing && !flipping) {
      // Online the opponent's score and my turn arrive together, so keep the
      // opponent being watched, the one who just played, until we flip back.
      var who = (mine && oppId) ? oppId : pickOpp();
      var sig = who + '|' + JSON.stringify(oppScores());
      if (who !== oppId) { oppId = who; }
      if (sig !== lastSig) { lastSig = sig; lastChange = now; rerender(); }
    }
    // My turn just started: back to my own card, after a short look at the
    // score they just put down if it only landed now.
    if (mine && wasMyTurn === false && viewing) backAt = now + (now - lastChange < 400 ? 1600 : 0);
    if (!mine) backAt = 0;
    if (backAt && now >= backAt && mine && viewing) { backAt = 0; flipTo(false); }
    wasMyTurn = mine;
  }

  function init() { tick(); setInterval(tick, 300); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
