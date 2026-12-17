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
  var lastSize = '', hiddenSize = '', lastScroll = 0;
  var armed = null;   // my power-up that is switched on but not scored with yet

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
        var ic = c.firstElementChild ? c.firstElementChild.outerHTML : '';
        var nm = document.createElement('span');
        nm.className = 'pst-nm';
        var bare = c.cloneNode(true);
        if (bare.firstElementChild) bare.removeChild(bare.firstElementChild);
        nm.textContent = (bare.textContent || '').replace(/\s*×\d+\s*$/, '').trim();
        chips.push({
          pid: c.getAttribute('title') || '', count: m ? +m[1] : 1,
          html: ic + nm.outerHTML, active: c.classList.contains('lb-pup-active')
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

  // Double Points (and Chance Roll) leave the inventory when switched on but
  // only count as used once a score is confirmed with them.
  function doubleOn() {
    try { return typeof doublePointsActive !== 'undefined' && !!doublePointsActive; } catch (e) { return false; }
  }

  // Not enough room above the dice tray: fall back to the text under names.
  function fits(el) {
    var tray = byId('mlTray') || document.querySelector('.dice-section');
    if (!tray) return true;
    // Page position, so the answer does not change as the page scrolls.
    // The tray's top is taken two ways and the higher one wins: mobile
    // browsers can report a fixed element's box against a viewport that is
    // taller than what is actually visible.
    var vv = window.visualViewport;
    var seen = Math.min(window.innerHeight, vv && vv.height ? vv.height : window.innerHeight,
      document.documentElement.clientHeight || window.innerHeight);
    var tr = tray.getBoundingClientRect();
    var trayTop = Math.min(tr.top, seen - tr.height);
    return el.getBoundingClientRect().bottom + (window.scrollY || 0) <= trayTop - 2;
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
      prev = {}; fx = []; lastSig = ''; lastSize = ''; hiddenSize = ''; armed = null;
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
          if (has >= had) return;
          if (p.me && !armed && doubleOn()) armed = { key: p.key, pid: pid, html: before[pid].html };
          else fx.push({ key: p.key, pid: pid, html: before[pid].html, type: 'used', until: now + FX_MS });
        });
        Object.keys(cur).forEach(function (pid) {
          var had = before[pid] ? before[pid].count : 0;
          if (cur[pid].count <= had) return;
          // Switched off again: it simply goes back, nothing was earned.
          if (armed && armed.key === p.key && armed.pid === pid) { armed = null; return; }
          fx.push({ key: p.key, pid: pid, type: 'new', until: now + FX_MS });
        });
      }
      prev[p.key] = cur;
    });
    if (armed && !doubleOn()) {
      fx.push({ key: armed.key, pid: armed.pid, html: armed.html, type: 'used', until: now + FX_MS });
      armed = null;
    }
    fx = fx.filter(function (f) { return f.until > now; });

    var html = players.map(function (p) {
      var body = p.chips.map(function (c) {
        var isNew = fx.some(function (f) { return f.key === p.key && f.pid === c.pid && f.type === 'new'; });
        return chip(c, isNew ? 'pst-new' : '', isNew ? 'NEW' : '');
      }).join('');
      if (armed && armed.key === p.key) body += chip({ html: armed.html, count: 1, active: true }, '', 'ACTIVE');
      fx.forEach(function (f) {
        if (f.key === p.key && f.type === 'used') body += chip({ html: f.html, count: 1 }, 'pst-used', 'USED');
      });
      if (!body) body = '<span class="pst-none">No power-ups</span>';
      var label = document.createElement('span');
      label.textContent = p.me ? 'You' : p.name;
      return '<div class="ml-pups-row' + (p.me ? ' me' : '') + (p.turn ? ' turn' : '') + '"><div class="ml-pups-who">' +
        label.innerHTML + '</div><div class="ml-pups-list">' + body + '</div></div>';
    }).join('');

    var changed = html !== lastSig;
    if (changed) { lastSig = html; el.innerHTML = '<div class="ml-pups-in">' + html + '</div>'; }
    // Measuring forces a layout pass, so only do it when the chips or the
    // screen size changed, and never while the page is being scrolled.
    // (Reading sizes is cheap as long as nothing was changed first.)
    var tray = byId('mlTray');
    var size = window.innerWidth + 'x' + window.innerHeight + 'x' + (window.visualViewport ? Math.round(window.visualViewport.height) : 0) + ':' + (tray ? tray.offsetHeight : 0) + ':' + (el.parentNode ? el.parentNode.offsetHeight - el.offsetHeight : 0);
    if (!changed && size === lastSize && (el.style.display !== 'none' || hiddenSize === size)) return;
    if (!changed && now - lastScroll < 500) return;
    lastSize = size;
    el.style.display = '';
    document.body.classList.add('ml-pups-on');
    // Prefer one full line per player. If that is too tall, show only the
    // opponent's line (mine are in the dice tray); if even that is too tall, hide.
    el.classList.remove('ml-pups-tight');
    if (!fits(el)) {
      if (players.length === 2) el.classList.add('ml-pups-tight');
      if (!fits(el)) { el.style.display = 'none'; hiddenSize = size; document.body.classList.remove('ml-pups-on'); }
    }
  }

  function init() {
    tick(); setInterval(tick, 250);
    window.addEventListener('scroll', function () { lastScroll = Date.now(); }, { passive: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
