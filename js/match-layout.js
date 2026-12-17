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

  // Top bar: a long mode label ("YAM WORLD · GALAXY 3") must not run under the
  // 3D-roll switch. First the switch shrinks to "3D", then the label is cut.
  var fitKey = '';
  function fitBar() {
    var header = document.querySelector('body > header');
    var badge = byId('gameModeBadge'), slot = header && header.querySelector('.ml-3d-slot');
    if (!header || !badge || !slot || badge.style.display === 'none') return;
    var key = badge.textContent + '|' + window.innerWidth + '|' + slot.textContent;
    if (key === fitKey) return;
    fitKey = key;
    header.classList.remove('ml-bar-tight');
    badge.style.maxWidth = ''; badge.classList.remove('ml-cut');
    var gap = 6;
    if (badge.getBoundingClientRect().right + gap <= slot.getBoundingClientRect().left) return;
    header.classList.add('ml-bar-tight');
    var b = badge.getBoundingClientRect(), room = slot.getBoundingClientRect().left - gap - b.left;
    if (b.width > room && room > 40) { badge.style.maxWidth = Math.floor(room / 0.85) + 'px'; badge.classList.add('ml-cut'); }
  }

  function state() {
    var s = { opp: false, rolls: null, oppName: '' };
    try { s.rolls = rollsLeft; } catch (e) {}
    try { if (botMode && !playerTurn) { s.opp = true; s.oppName = (window.__yumQuickMatch && botName) ? botName : 'Bot'; } } catch (e) {}
    try {
      if (mpMode && currentTurnId && currentTurnId !== playerId) {
        s.opp = true;
        var row = document.querySelector('#lbRows .lb-row.lb-turn .lb-name');
        // Plain text only: the chip name also holds the rank badge, the
        // skin tag and the tap hint, which must not leak into the sentence.
        var nm = '';
        if (row) for (var n = row.firstChild; n; n = n.nextSibling) if (n.nodeType === 3) nm += n.textContent;
        s.oppName = nm.trim() || 'Opponent';
      }
    } catch (e) {}
    return s;
  }

  function rowValue(row) {
    var v = row.querySelector('.score-value');
    var n = v ? parseInt(v.textContent, 10) : NaN;
    return isNaN(n) ? 0 : n;
  }

  function markRows() {
    var sec = byId('scoreSection');
    if (!sec) return;
    // Each bonus row becomes the foot of its own card (upper, then lower).
    var cards = sec.querySelectorAll(':scope > .score-card');
    var loose = sec.querySelectorAll(':scope > .bonus-row');
    for (var i = 0; i < loose.length && i < cards.length; i++) cards[i].appendChild(loose[i]);
    var feet = sec.querySelectorAll('.score-card > .bonus-row');
    document.body.classList.toggle('ml-pup', feet.length > 1);
    // The lower bonus (Power-Up) gets a short line that fits half a card.
    if (feet.length > 1) {
      var sub = feet[1].querySelector('.bonus-sub');
      if (sub && !sub.hasAttribute('data-ml-short')) {
        var rows = cards[1].querySelectorAll('.score-row:not([data-cat="yum"])');
        var done = cards[1].querySelectorAll('.score-row.filled:not([data-cat="yum"])').length;
        var check = sub.querySelector('.icn-check');
        sub.setAttribute('data-ml-short', '1');
        sub.innerHTML = done + '/' + rows.length + ' filled (not Yam) → +1 <i class="icn icn-bolt"></i>' +
          (check ? ' <i class="icn icn-check icn-green"></i>' : '');
      }
    }
    // Section subtotals next to the section titles.
    cards.forEach(function (card) {
      var title = card.querySelector('.section-title');
      if (!title) return;
      var sum = 0, any = false;
      card.querySelectorAll('.score-row.filled').forEach(function (r) { any = true; sum += rowValue(r); });
      if (any) title.setAttribute('data-ml-sub', sum); else title.removeAttribute('data-ml-sub');
    });
    var best = null, bestVal = 0;
    sec.querySelectorAll('.score-row').forEach(function (row) {
      row.classList.remove('ml-pos', 'ml-zero', 'ml-best');
      var val = row.querySelector('.score-value');
      if (val) val.removeAttribute('data-ml-s');
      if (row.classList.contains('filled') || !row.classList.contains('suggested')) return;
      var span = row.querySelector('.score-value span');
      var v = span ? parseInt(span.textContent, 10) : NaN;
      if (isNaN(v)) return;
      val.setAttribute('data-ml-s', v);
      row.classList.add(v > 0 ? 'ml-pos' : 'ml-zero');
      if (v > bestVal) { bestVal = v; best = row; }
    });
    if (best) best.classList.add('ml-best');
    pickFx(sec);
  }

  // A row that has just been scored gets a light sweep and a score pop.
  // Rows are rebuilt on every render, so the running animation is resumed
  // from where it was instead of restarting.
  var PICK_MS = 950, seenFilled = null, picked = null;
  function pickFx(sec) {
    var now = Date.now(), filled = {}, count = 0, fresh = [];
    sec.querySelectorAll('.score-row.filled[data-cat]').forEach(function (r) {
      var c = r.getAttribute('data-cat');
      filled[c] = 1; count++;
      if (seenFilled && !seenFilled[c]) fresh.push(c);
    });
    // Exactly one new row and none lost: a score was taken (not a new game
    // or a switch to another player's sheet).
    if (seenFilled && fresh.length === 1 && count === Object.keys(seenFilled).length + 1) {
      picked = { cat: fresh[0], at: now };
    }
    seenFilled = filled;
    if (!picked) return;
    var age = now - picked.at;
    if (age >= PICK_MS) { picked = null; return; }
    var row = sec.querySelector('.score-row.filled[data-cat="' + picked.cat + '"]');
    if (row && !row.classList.contains('ml-picked')) {
      row.style.setProperty('--ml-pick-at', (-age) + 'ms');
      row.classList.add('ml-picked');
    }
  }

  // "2/13" under each player chip doubles as a thin progress bar.
  function chipProgress() {
    var rows = byId('lbRows');
    var has = false;
    if (rows) rows.querySelectorAll('.lb-filled').forEach(function (el) {
      has = true;
      var m = /(\d+)\s*\/\s*(\d+)/.exec(el.textContent);
      var pct = m && +m[2] ? Math.round(+m[1] / +m[2] * 100) + '%' : '0%';
      if (el.style.getPropertyValue('--ml-prog') !== pct) el.style.setProperty('--ml-prog', pct);
    });
    document.body.classList.toggle('ml-has-lb', has && rows.offsetParent !== null);
  }

  var lastHint = '';
  function sync() {
    var lobby = byId('lobbyOverlay');
    var on = !!lobby && getComputedStyle(lobby).display === 'none' && !!ensureTray();
    document.body.classList.toggle('ml-on', on);
    if (!on) { document.body.classList.remove('ml-opp-turn'); return; }
    dock3d();
    chipProgress();
    var s = state();
    document.body.classList.toggle('ml-opp-turn', s.opp);
    var left, right = '';
    if (s.opp) {
      left = '<b>' + esc(s.oppName) + '</b> is playing…';
    } else if (s.rolls === 3) {
      left = 'Your turn. Roll the dice';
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
      // Skins write their own glyphs ("\u2744" + digit, circled digits, plain digits).
      var t = el.textContent, v = t.length === 1 ? GLYPHS.indexOf(t) + 1 : 0;
      if (!v && t) {
        var last = t.charAt(t.length - 1);
        if (last >= '1' && last <= '6') v = +last;
        else { var c = '\u2460\u2461\u2462\u2463\u2464\u2465'.indexOf(last); if (c >= 0) v = c + 1; }
      }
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
    // The player chips are rebuilt on every roll and hold, which reset the
    // progress bar under each name to 0% until the next timer tick: a flicker.
    // Fill it in as soon as they are rebuilt, before the screen is drawn.
    var lb = byId('lbRows');
    if (lb && window.MutationObserver) {
      new MutationObserver(function () { try { chipProgress(); } catch (e) {} }).observe(lb, { childList: true });
    }
    sync();
    setInterval(function () { sync(); try { fitBar(); } catch (e) {} }, 300);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
