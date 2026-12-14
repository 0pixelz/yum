// Scoresheets screen ("head-to-head bars").
// Replaces the two content renderers of the session overlay — the game sheet
// and the summary — with new markup built from the same sessionGames data.
// Tabs, open/close and the data itself stay in app.js. If anything here
// throws, the original renderer runs instead.
(function () {
  'use strict';

  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var UPPER = ['ones', 'twos', 'threes', 'fours', 'fives', 'sixes'];

  function avatar(p) {
    var html = '';
    try {
      document.querySelectorAll('#lbRows .lb-row').forEach(function (row) {
        if (html) return;
        var av = row.querySelector('.lb-avatar'), nm = row.querySelector('.lb-name');
        if (!av || !nm) return;
        var mine = row.classList.contains('me');
        if (p.isMe ? mine : (!mine && nm.textContent.trim().indexOf(p.name) === 0)) html = av.innerHTML;
      });
      if (!html && typeof frAvatarMarkup === 'function') html = frAvatarMarkup(p);
    } catch (e) {}
    return '<div class="sl-av">' + (html || esc((p.name || '?').charAt(0).toUpperCase())) + '</div>';
  }

  function label(p) { return esc(p.name) + (p.isMe ? ' (you)' : ''); }

  // Rows of one game: every category, the upper bonus, and anything else in a
  // player's total (power-up or Mega Yam points) as "Extras".
  function rowsOf(game) {
    var lower = categories.filter(function (c) { return c.section === 'lower'; }).map(function (c) { return c.id; });
    var bonusPts = window.megaYamMode ? 35 : 25;
    var rows = [], sums = game.players.map(function () { return 0; });
    function cat(id) {
      var c = categories.find(function (x) { return x.id === id; });
      var vals = game.players.map(function (p) { return (p.scores || {})[id]; });
      vals.forEach(function (v, i) { sums[i] += v || 0; });
      rows.push({ name: c ? c.name : id, vals: vals, max: (c && c.max) || 50 });
    }
    rows.push({ sec: 'UPPER' });
    UPPER.forEach(cat);
    var bonus = game.players.map(function (p) {
      var ut = UPPER.reduce(function (s, id) { return s + ((p.scores || {})[id] || 0); }, 0);
      return ut >= BONUS_TARGET ? bonusPts : 0;
    });
    bonus.forEach(function (v, i) { sums[i] += v; });
    rows.push({ name: 'Bonus', vals: bonus, max: bonusPts, bonus: true });
    rows.push({ sec: 'LOWER' });
    lower.forEach(cat);
    var extra = game.players.map(function (p, i) { return (p.score || 0) - sums[i]; });
    if (extra.some(function (v) { return v > 0; })) {
      rows.push({ name: 'Extras', vals: extra, max: Math.max.apply(null, extra.concat(25)), bonus: true });
    }
    return rows;
  }

  function cell(v, best, opp, isBonus) {
    if (v === undefined) return '<span>–</span>';
    if (isBonus && v <= 0) return '<span>–</span>';
    if (v === 0) return '<span class="sl-x">✕</span>';
    return '<span class="' + (best ? 'sl-w' + (opp ? ' sl-o' : '') : '') + '">' + (isBonus ? '+' : '') + v + '</span>';
  }

  function closeBtn() { return '<button class="sl-close" type="button" onclick="closeSession()">CLOSE</button>'; }

  function renderGame(cont, game) {
    var players = game.players.slice();
    // Two players: me on the left.
    if (players.length === 2 && players[1].isMe) players.reverse();
    var view = { players: players };
    var rows = rowsOf(view);
    var h = '<div class="sl">';

    if (players.length === 2) {
      var a = players[0], b = players[1], gap = Math.abs(a.score - b.score);
      var badge = gap === 0 ? '<div class="sl-badge sl-tie">TIE</div>'
        : '<div class="sl-badge' + (b.score > a.score ? ' sl-b' : '') + '"><i class="icn icn-trophy"></i> WON BY ' + gap + '</div>';
      h += '<div class="sl-box sl-duel">' +
        '<div class="sl-side">' + avatar(a) + '<div><div class="sl-nm">' + label(a) + '</div><div class="sl-sc">' + a.score + '</div></div></div>' +
        badge +
        '<div class="sl-side sl-r">' + avatar(b) + '<div><div class="sl-nm">' + label(b) + '</div><div class="sl-sc">' + b.score + '</div></div></div></div>';
      h += '<div class="sl-box sl-list">';
      rows.forEach(function (r) {
        if (r.sec) { h += '<div class="sl-sec">' + r.sec + '</div>'; return; }
        var x = r.vals[0], y = r.vals[1], xv = x || 0, yv = y || 0;
        var w = function (v) { return Math.max(0, Math.min(100, Math.round(v / r.max * 100))); };
        h += '<div class="sl-row' + (r.bonus ? ' sl-bonus' : '') + '">' + cell(x, xv >= yv, false, r.bonus) +
          '<div class="sl-bar sl-left"><i style="width:' + w(xv) + '%"></i></div>' +
          '<span class="sl-l">' + esc(r.name) + '</span>' +
          '<div class="sl-bar"><i style="width:' + w(yv) + '%"></i></div>' + cell(y, yv >= xv, true, r.bonus) + '</div>';
      });
      h += '</div>';
    } else {
      // Solo or 3–4 players: one score column each.
      var cols = 'grid-template-columns: minmax(0, 1.5fr) repeat(' + players.length + ', minmax(0, 1fr))';
      h += '<div class="sl-box sl-list"><div class="sl-grid sl-head" style="' + cols + '"><span></span>' +
        players.map(function (p) { return '<span>' + label(p) + '</span>'; }).join('') + '</div>';
      rows.forEach(function (r) {
        if (r.sec) { h += '<div class="sl-sec">' + r.sec + '</div>'; return; }
        var top = Math.max.apply(null, r.vals.map(function (v) { return v || 0; }));
        h += '<div class="sl-grid' + (r.bonus ? ' sl-bonus' : '') + '" style="' + cols + '"><span class="sl-l">' + esc(r.name) + '</span>' +
          r.vals.map(function (v, i) { return cell(v, (v || 0) === top && top > 0, !players[i].isMe, r.bonus); }).join('') + '</div>';
      });
      var best = Math.max.apply(null, players.map(function (p) { return p.score; }));
      h += '<div class="sl-grid sl-total" style="' + cols + '"><span class="sl-l">Total</span>' +
        players.map(function (p) { return '<span class="' + (p.score === best ? 'sl-w' + (p.isMe ? '' : ' sl-o') : '') + '">' + p.score + '</span>'; }).join('') + '</div></div>';
    }

    cont.innerHTML = h + closeBtn() + '</div>';
  }

  function renderSummary(cont) {
    var stats = {}, order = [];
    sessionGames.forEach(function (g) {
      g.players.forEach(function (p) {
        if (!stats[p.name]) { stats[p.name] = { p: p, wins: 0, total: 0, games: 0, best: 0 }; order.push(p.name); }
        var s = stats[p.name];
        s.games++; s.total += p.score; s.best = Math.max(s.best, p.score);
        if (p.name === g.winner) s.wins++;
      });
    });
    order.sort(function (x, y) { return stats[y].wins - stats[x].wins || stats[y].total - stats[x].total; });

    var n = sessionGames.length;
    var h = '<div class="sl"><div class="sl-h">SESSION · ' + n + ' GAME' + (n === 1 ? '' : 'S') + '</div><div class="sl-stand">';
    order.forEach(function (name, i) {
      var s = stats[name];
      h += '<div class="sl-st' + (i === 0 ? ' sl-first' : '') + (s.p.isMe ? ' sl-mine' : '') + '">' + avatar(s.p) +
        '<div class="sl-nm">' + label(s.p) + '</div>' +
        '<div class="sl-rec">' + s.wins + ' – ' + (s.games - s.wins) + '</div>' +
        '<div class="sl-sm">avg ' + Math.round(s.total / s.games) + ' pts · best ' + s.best + '</div></div>';
    });
    h += '</div><div class="sl-h">GAMES</div>';

    sessionGames.forEach(function (g) {
      var ps = g.players.slice().sort(function (x, y) { return y.score - x.score; });
      var top = Math.max(ps[0].score, 1);
      var gap = ps.length > 1 ? ps[0].score - ps[1].score : 0;
      var tie = ps.length > 1 && gap === 0;
      h += '<button class="sl-game" type="button" onclick="setSessionTab(\'game' + g.gameNum + '\')">' +
        '<div class="sl-gn">G' + g.gameNum + '</div><div class="sl-gm">' +
        ps.map(function (p) {
          return '<div class="sl-gl' + (p.isMe ? ' sl-mine' : '') + '"><b>' + (p.isMe ? 'You' : esc(p.name)) + ' ' + p.score +
            '</b><i style="width:' + Math.round(p.score / top * 100) + '%"></i></div>';
        }).join('') + '</div><div class="sl-gw">' +
        (tie ? 'Tie' : '<i class="icn icn-trophy"></i> ' + (ps[0].isMe ? 'You' : esc(ps[0].name)) + (ps.length > 1 ? '<small>+' + gap + '</small>' : '')) +
        '</div></button>';
    });

    cont.innerHTML = h + '<div class="sl-hint">Tap a game to open its scoresheet</div>' + closeBtn() + '</div>';
  }

  function install() {
    var origGame = window.renderSessionGame, origSummary = window.renderSessionSummary;
    if (typeof origGame !== 'function' || typeof origSummary !== 'function') return;
    window.renderSessionGame = function (cont, game) {
      try { renderGame(cont, game); } catch (e) { origGame(cont, game); }
    };
    window.renderSessionSummary = function (cont) {
      try { renderSummary(cont); } catch (e) { origSummary(cont); }
    };
    var title = document.querySelector('#sessionOverlay .session-header-title');
    if (title) title.textContent = 'SCORESHEETS';
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();
})();
