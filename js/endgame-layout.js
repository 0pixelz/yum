// End-game screen ("dice-tray face-off").
// Presentation layer over the existing #gameOverlay: showGameOver and its many
// wrappers keep filling the original title / score list / buttons; this script
// reads what they rendered and draws #egView above the buttons. No game logic.
(function () {
  'use strict';

  function byId(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Achievements unlocked around game over are listed on the screen itself.
  var recentAch = [];
  function hookAchievements() {
    var orig = window.showAchievementNotif;
    if (typeof orig !== 'function' || orig.__egHooked) return;
    var wrapped = function (ach) {
      try { recentAch.push({ ach: ach, t: Date.now() }); } catch (e) {}
      var r = orig.apply(this, arguments);
      if (document.body.classList.contains('eg-open')) setTimeout(build, 0);
      return r;
    };
    wrapped.__egHooked = true;
    window.showAchievementNotif = wrapped;
  }

  // Players as the original score list shows them (final totals, winner first).
  function readPlayers() {
    var out = [];
    document.querySelectorAll('#goScores .gameover-player-block').forEach(function (b) {
      var nameEl = b.querySelector('.gameover-score-name');
      var valEl = b.querySelector('.gameover-score-val');
      if (!nameEl || !valEl) return;
      var raw = nameEl.textContent.trim();
      var isMe = /\(you\)\s*$/.test(raw);
      var pups = b.querySelector('.go-pup-used');
      out.push({
        name: raw.replace(/\s*\(you\)\s*$/, ''),
        score: parseInt(valEl.textContent, 10) || 0,
        isMe: isMe,
        pups: pups ? pups.innerHTML : ''
      });
    });
    return out;
  }

  function sheetFor(p) {
    try {
      if (p.isMe) return scores;
      if (typeof botMode !== 'undefined' && botMode) return botScores;
      if (typeof allPlayers !== 'undefined' && allPlayers) {
        var hit = Object.keys(allPlayers).map(function (k) { return allPlayers[k]; })
          .filter(function (pl) { return pl && pl.name === p.name; })[0];
        if (hit) return hit.scores || {};
      }
    } catch (e) {}
    return null;
  }

  // Upper / lower sums from the sheet; whatever else is in the total is bonus.
  function breakdown(p) {
    var sheet = sheetFor(p);
    if (!sheet || typeof categories === 'undefined') return null;
    var up = 0, low = 0;
    categories.forEach(function (c) {
      var v = +sheet[c.id] || 0;
      if (c.section === 'lower') low += v; else up += v;
    });
    var bonus = p.score - up - low;
    if (bonus < 0) return null;
    return { upper: up, bonus: bonus, lower: low };
  }

  function avatarFor(p) {
    var html = '';
    try {
      document.querySelectorAll('#lbRows .lb-row').forEach(function (row) {
        if (html) return;
        var av = row.querySelector('.lb-avatar');
        var nm = row.querySelector('.lb-name');
        if (!av || !nm) return;
        var mine = row.classList.contains('me');
        if (p.isMe ? mine : (!mine && nm.textContent.trim().indexOf(p.name) === 0)) html = av.innerHTML;
      });
    } catch (e) {}
    return html || esc((p.name || '?').charAt(0).toUpperCase());
  }

  function barRow(label, a, b) {
    var max = Math.max(a, b, 1);
    return '<div class="eg-brow"><span>' + a + '</span>' +
      '<div class="eg-bar eg-l"><i style="width:' + Math.round(a / max * 100) + '%"></i></div>' +
      '<span class="eg-lbl">' + label + '</span>' +
      '<div class="eg-bar"><i style="width:' + Math.round(b / max * 100) + '%"></i></div>' +
      '<span>' + b + '</span></div>';
  }

  // The overlay's class is observed, so only touch it when it really changes.
  function setOn(overlay, on) {
    if (overlay.classList.contains('eg-on') !== on) overlay.classList.toggle('eg-on', on);
  }

  var lastSig = '';
  function build() {
    var overlay = byId('gameOverlay');
    var box = overlay && overlay.querySelector('.gameover-box');
    if (!box) return;
    var players = readPlayers();
    if (!players.length) { setOn(overlay, false); return; }

    var titleEl = byId('goTitle');
    var title = titleEl ? titleEl.textContent.trim() : 'GAME OVER';
    var top = players[0];
    var tied = players.length > 1 && players[0].score === players[1].score;
    var me = players.filter(function (p) { return p.isMe; })[0];
    var iWon = !tied && !!me && me === top;

    var sub;
    if (players.length < 2) sub = 'Final score';
    else if (tied) sub = 'Dead even';
    else {
      var gap = me && !iWon ? top.score - me.score : top.score - players[1].score;
      sub = 'By ' + gap + ' point' + (gap === 1 ? '' : 's');
    }

    // Me on the left in a two-player game; otherwise the ranking order.
    var order = players.slice();
    if (order.length === 2 && order[1].isMe) order.reverse();

    var now = Date.now();
    recentAch = recentAch.filter(function (r) { return now - r.t < 15000; });

    var sig = JSON.stringify([title, players, recentAch.map(function (r) { return r.ach && r.ach.id; })]);
    if (sig === lastSig && byId('egView')) { setOn(overlay, true); return; }
    lastSig = sig;

    var h = '<div class="eg-tray"><div class="eg-felt"><div class="eg-title">' + esc(title) +
      '</div><div class="eg-sub">' + esc(sub) + '</div></div></div>';

    h += '<div class="eg-duel' + (order.length > 2 ? ' eg-many' : '') + '">';
    order.forEach(function (p, i) {
      if (i > 0) h += '<div class="eg-vs">VS</div>';
      var win = !tied && p === top && players.length > 1;
      h += '<div class="eg-side' + (p.isMe ? ' eg-me' : '') + (win ? ' eg-win' : '') + '">' +
        '<div class="eg-crown">' + (win ? '<i class="icn icn-trophy"></i>' : '') + '</div>' +
        '<div class="eg-av">' + avatarFor(p) + '</div>' +
        '<div class="eg-score">' + p.score + '</div>' +
        '<div class="eg-name">' + esc(p.name) + (p.isMe ? ' (you)' : '') + '</div></div>';
    });
    h += '</div>';

    if (order.length === 2) {
      var a = breakdown(order[0]), b = breakdown(order[1]);
      if (a && b) {
        h += '<div class="eg-card">' + barRow('UPPER', a.upper, b.upper) +
          (a.bonus || b.bonus ? barRow('BONUS', a.bonus, b.bonus) : '') +
          barRow('LOWER', a.lower, b.lower) + '</div>';
      }
    }

    var pups = order.filter(function (p) { return p.pups; });
    if (pups.length) {
      h += '<div class="eg-pups">' + pups.map(function (p) {
        return '<div class="go-pup-used">' + p.pups.replace(/Power-ups used/i, esc(p.name) + ' used') + '</div>';
      }).join('') + '</div>';
    }

    // One strip, however many unlocked, so the buttons stay on screen.
    if (recentAch.length === 1) {
      var one = recentAch[0].ach || {};
      h += '<div class="eg-ach"><i class="icn ' + esc(one.icon || 'icn-trophy') + '"></i><div>Achievement unlocked · ' +
        esc(one.name || '') + '<small>' + esc(one.desc || '') + '</small></div></div>';
    } else if (recentAch.length > 1) {
      h += '<div class="eg-ach"><i class="icn icn-trophy"></i><div>' + recentAch.length + ' achievements unlocked<small>' +
        esc(recentAch.map(function (r) { return (r.ach || {}).name || ''; }).join(' · ')) + '</small></div></div>';
    }

    var view = byId('egView');
    if (!view) {
      view = document.createElement('div');
      view.id = 'egView';
      box.insertBefore(view, box.firstChild);
    }
    view.className = iWon ? 'eg-win' : (tied || !me ? 'eg-tie' : 'eg-lose');
    view.innerHTML = h;
    setOn(overlay, true);
  }

  function sync() {
    var overlay = byId('gameOverlay');
    var open = !!overlay && overlay.classList.contains('open');
    document.body.classList.toggle('eg-open', open);
    if (open) build(); else lastSig = '';
  }

  function init() {
    var overlay = byId('gameOverlay');
    if (!overlay) return;
    hookAchievements();
    new MutationObserver(sync).observe(overlay, { attributes: true, attributeFilter: ['class'] });
    var list = byId('goScores');
    if (list) new MutationObserver(function () { setTimeout(sync, 0); }).observe(list, { childList: true });
    var title = byId('goTitle');
    if (title) new MutationObserver(function () { setTimeout(sync, 0); }).observe(title, { childList: true, characterData: true, subtree: true });
    sync();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
