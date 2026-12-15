// Power-up strip (Power-Up games).
// Presentation layer: app.js renders each player's power-ups as small text
// under their name on the leaderboard. This script reads those and shows
// them as chips in the space between the scorecard and the dice tray, with
// an animation when one is earned and a strike when one is used.
(function () {
  'use strict';

  var FX_MS = 1700;
  var prev = {};      // player key -> { pid: count }
  var fx = [];        // { key, pid, html, type: 'used' | 'new', until }
  var lastSig = '';

  function byId(id) { return document.getElementById(id); }

  function on() {
    try { if (typeof powerupMode === 'undefined' || !powerupMode) return false; } catch (e) { return false; }
    return !!document.querySelector('#lbRows .lb-row') && document.body.classList.contains('ml-on');
  }

  // One entry per leaderboard row, in the order shown.
  function read() {
    var out = [];
    document.querySelectorAll('#lbRows .lb-row').forEach(function (row, i) {
      var nameEl = row.querySelector('.lb-name'), name = '';
      if (nameEl) for (var n = nameEl.firstChild; n; n = n.nextSibling) if (n.nodeType === 3) name += n.textContent;
      name = name.trim() || 'Player';
      var me = row.classList.contains('me');
      var chips = [];
      row.querySelectorAll('.lb-pups .lb-pup-icon').forEach(function (c) {
        var m = /×(\d+)\s*$/.exec(c.textContent || '');
        chips.push({
          pid: c.getAttribute('title') || '', count: m ? +m[1] : 1,
          html: c.innerHTML.replace(/\s*×\d+\s*$/, ''), active: c.classList.contains('lb-pup-active')
        });
      });
      out.push({ key: (me ? 'me:' : 'p' + i + ':') + name, name: name, me: me, turn: row.classList.contains('lb-turn'), chips: chips });
    });
    return out;
  }

  function host() {
    var el = byId('mlPups');
    if (el) return el;
    var btn = byId('newGameBtn');
    if (!btn || !btn.parentNode) return null;
    el = document.createElement('div');
    el.id = 'mlPups'; el.className = 'ml-pups';
    btn.parentNode.insertAdjacentElement('afterend', el);
    return el;
  }

  function chip(c, cls, tag) {
    return '<span class="pst ' + cls + (c.active ? ' pst-armed' : '') + '">' + c.html +
      (c.count > 1 ? '<b class="pst-n">×' + c.count + '</b>' : '') + (tag ? '<em>' + tag + '</em>' : '') + '</span>';
  }

  function tick() {
    var el = byId('mlPups');
    if (!on()) {
      if (el) el.style.display = 'none';
      document.body.classList.remove('ml-pups-on');
      prev = {}; fx = []; lastSig = '';
      return;
    }
    el = host();
    if (!el) return;
    var now = Date.now(), players = read();

    players.forEach(function (p) {
      var cur = {}, before = prev[p.key];
      p.chips.forEach(function (c) { cur[c.pid] = c; });
      if (before) {
        Object.keys(before).forEach(function (pid) {
          var had = before[pid].count, has = cur[pid] ? cur[pid].count : 0;
          if (has < had) fx.push({ key: p.key, pid: pid, html: before[pid].html, type: 'used', until: now + FX_MS });
        });
        Object.keys(cur).forEach(function (pid) {
          var had = before[pid] ? before[pid].count : 0;
          if (cur[pid].count > had) fx.push({ key: p.key, pid: pid, type: 'new', until: now + FX_MS });
        });
      }
      prev[p.key] = cur;
    });
    fx = fx.filter(function (f) { return f.until > now; });

    var html = players.map(function (p) {
      var body = p.chips.map(function (c) {
        var isNew = fx.some(function (f) { return f.key === p.key && f.pid === c.pid && f.type === 'new'; });
        return chip(c, isNew ? 'pst-new' : '', isNew ? 'NEW' : '');
      }).join('');
      fx.forEach(function (f) {
        if (f.key === p.key && f.type === 'used') body += chip({ html: f.html, count: 1 }, 'pst-used', 'USED');
      });
      if (!body) body = '<span class="pst-none">No power-ups</span>';
      var label = document.createElement('span');
      label.textContent = p.me ? 'You' : p.name;
      return '<div class="ml-pups-row' + (p.me ? ' me' : '') + (p.turn ? ' turn' : '') + '"><div class="ml-pups-who">' +
        label.innerHTML + '</div><div class="ml-pups-list">' + body + '</div></div>';
    }).join('');

    var sig = html;
    if (sig !== lastSig) { lastSig = sig; el.innerHTML = '<div class="ml-pups-title">POWER-UPS</div>' + html; }
    el.style.display = '';
    document.body.classList.add('ml-pups-on');
  }

  function init() { tick(); setInterval(tick, 250); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
