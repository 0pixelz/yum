// Dice skin store ("showcase").
// Presentation layer: login-feature-finalizer.js renders the store (wallet,
// one card per skin) and owns buying/equipping. This script reads those
// cards, shows the picked skin on a table tray with one main button, and
// lists every skin as a small tile. Purchases still go through buySkin().
(function () {
  'use strict';

  // Pip positions on a 3x3 grid for faces 1-6 (index 0 = one pip).
  var PIPS = [[5], [3, 7], [3, 5, 7], [1, 3, 7, 9], [1, 3, 5, 7, 9], [1, 3, 4, 6, 7, 9]];
  var SHOW = [4, 2, 5, 0, 3];
  var PALETTE = [
    ['#f8f8f8', '#111'], ['#ef4444', '#fff'], ['#f97316', '#fff'], ['#f5a623', '#251400'], ['#22c55e', '#07130a'],
    ['#14b8a6', '#031817'], ['#3b82f6', '#fff'], ['#8b5cf6', '#fff'], ['#ec4899', '#fff'], ['#111827', '#fff']
  ];
  var WHITE = '#f8f8f8';

  var selected = null;   // skin id shown on the tray
  var slot = null;       // classic die being recoloured (0-4)

  function byId(id) { return document.getElementById(id); }
  function text(el) { return el ? (el.textContent || '').trim() : ''; }
  function load(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch (e) { return fallback; }
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function dieColors() {
    var c = load('yum_per_die_colors', null);
    if (!Array.isArray(c) || c.length !== 5) return [WHITE, WHITE, WHITE, WHITE, WHITE];
    return c.map(function (x) { return pair(x)[0]; });
  }
  function pair(color) {
    for (var i = 0; i < PALETTE.length; i++) if (PALETTE[i][0].toLowerCase() === String(color).toLowerCase()) return PALETTE[i];
    return PALETTE[0];
  }

  // Skins as the store rendered them, plus the free classic dice.
  function readSkins(ov) {
    var list = [{ id: 'classic', name: 'Classic', cost: 0, style: 'background:#f8f8f8;color:#111', halo: false }];
    ov.querySelectorAll('.ssu-card').forEach(function (card) {
      var name = text(card.querySelector('.ssu-name')).replace(/\s+Dice$/i, '');
      var die = card.querySelector('.ssu-preview span');
      list.push({
        id: name.toLowerCase(), name: name,
        cost: parseInt(text(card.querySelector('.ssu-cost')), 10) || 0,
        style: die ? (die.getAttribute('style') || '') : '',
        halo: !!(die && die.classList.contains('ssu-preview-halo'))
      });
    });
    return list;
  }

  function state(ov) {
    var wallet = byId('ssuCredits');
    var owned = load('yum_store_owned_skins', []);
    if (!Array.isArray(owned)) owned = [];
    return {
      loggedIn: !!wallet,
      credits: wallet ? (parseInt(text(wallet), 10) || 0) : 0,
      owned: owned.concat(['classic']),
      active: localStorage.getItem('yum_active_dice_skin') || 'classic',
      skins: readSkins(ov)
    };
  }

  // Animated skins get their moving look from css/animated-skins.css.
  var FX_SKINS = ['blaze', 'storm', 'plasma', 'vortex'];
  function dieHtml(skin, face, cls, extra) {
    var on = PIPS[face], cells = '';
    for (var i = 1; i <= 9; i++) cells += '<i' + (on.indexOf(i) !== -1 ? ' class="p"' : '') + '></i>';
    var fx = FX_SKINS.indexOf(skin.id) !== -1 ? ' ks-fx-' + skin.id : '';
    return '<span class="ks-die ' + cls + fx + (skin.halo ? ' ssu-preview-halo' : '') + '" style="' + esc(skin.style) + '"' + (extra || '') + '>' + cells + '</span>';
  }

  function build(ov) {
    var sheet = ov.querySelector('.ssu-sheet'), head = ov.querySelector('.ssu-head');
    if (!sheet || !head || byId('ksShow')) return false;
    var title = ov.querySelector('.ssu-title');
    if (title) title.textContent = 'DICE SKINS';
    var close = ov.querySelector('.ssu-close');
    if (close) {
      close.setAttribute('aria-label', 'Close');
      var pill = document.createElement('div');
      pill.id = 'ksWallet'; pill.className = 'ks-wallet';
      head.insertBefore(pill, close);
    }
    var show = document.createElement('div');
    show.id = 'ksShow'; show.className = 'ks-tray';
    show.innerHTML = '<div class="ks-felt"><div class="ks-big" id="ksBig"></div><div class="ks-name" id="ksName"></div>' +
      '<div class="ks-sub" id="ksSub"></div><div class="ks-swatches" id="ksSwatches"></div>' +
      '<button type="button" class="ks-btn" id="ksBtn"></button><button type="button" class="ks-reset" id="ksReset">Reset colours to white</button></div>';
    head.insertAdjacentElement('afterend', show);
    var lab = document.createElement('div');
    lab.id = 'ksLabel'; lab.className = 'ks-label';
    var grid = document.createElement('div');
    grid.id = 'ksGrid'; grid.className = 'ks-grid';
    var content = byId('ssuContent');
    sheet.insertBefore(lab, content || null);
    sheet.insertBefore(grid, content || null);

    grid.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('.ks-tile') : null;
      if (!t) return;
      selected = t.getAttribute('data-ks-id'); slot = null;
      fill(ov);
    });
    byId('ksBig').addEventListener('click', function (e) {
      var d = e.target.closest ? e.target.closest('[data-ks-slot]') : null;
      if (!d) return;
      var i = +d.getAttribute('data-ks-slot');
      slot = slot === i ? null : i;
      fill(ov);
    });
    byId('ksSwatches').addEventListener('click', function (e) {
      var s = e.target.closest ? e.target.closest('[data-ks-color]') : null;
      if (!s || slot === null || typeof window.setDieColor !== 'function') return;
      window.setDieColor(slot, s.getAttribute('data-ks-color'));
      fill(ov);
    });
    byId('ksReset').addEventListener('click', function () {
      if (typeof window.resetDieColors === 'function') window.resetDieColors();
      slot = null; fill(ov);
    });
    byId('ksBtn').addEventListener('click', function () {
      var act = this.getAttribute('data-ks-act'), id = this.getAttribute('data-ks-id');
      if (act === 'equip' && typeof window.equipSkin === 'function') window.equipSkin(id);
      else if (act === 'buy' && typeof window.buySkin === 'function') window.buySkin(id);
    });
    return true;
  }

  function fill(ov) {
    var st = state(ov), skins = st.skins;
    var cur = null;
    skins.forEach(function (s) { if (s.id === selected) cur = s; });
    if (!cur) skins.forEach(function (s) { if (s.id === st.active) cur = s; });
    if (!cur) cur = skins[0];
    selected = cur.id;
    var classic = cur.id === 'classic';
    if (!classic) slot = null;

    ov.classList.toggle('ks-out', !st.loggedIn);
    var pill = byId('ksWallet');
    if (pill) {
      pill.style.display = st.loggedIn ? '' : 'none';
      pill.innerHTML = '<i class="icn icn-coin"></i> ' + st.credits + (st.credits === 1 ? ' credit' : ' credits');
    }

    // Tray: five dice in the picked skin (classic shows each die's own colour).
    var colors = dieColors();
    byId('ksBig').innerHTML = SHOW.map(function (face, i) {
      if (!classic) return dieHtml(cur, face, 'ks-bigdie');
      var p = pair(colors[i]);
      return dieHtml({ style: 'background:' + p[0] + ';color:' + p[1] }, i, 'ks-bigdie ks-pick' + (slot === i ? ' ks-sel' : ''),
        ' data-ks-slot="' + i + '" role="button" aria-label="Dice ' + (i + 1) + ' colour"');
    }).join('');
    byId('ksName').textContent = cur.name.toUpperCase() + ' DICE';

    var isActive = st.active === cur.id, isOwned = st.owned.indexOf(cur.id) !== -1;
    var sub = byId('ksSub'), sw = byId('ksSwatches'), btn = byId('ksBtn'), reset = byId('ksReset');
    var picking = classic && slot !== null;
    sub.style.display = picking ? 'none' : '';
    sw.style.display = picking ? '' : 'none';
    sw.innerHTML = picking ? PALETTE.map(function (p) {
      return '<button type="button" class="ks-swatch' + (colors[slot].toLowerCase() === p[0] ? ' ks-sel' : '') + '" style="background:' + p[0] + '" data-ks-color="' + p[0] + '" aria-label="Colour"></button>';
    }).join('') : '';
    reset.style.display = classic && colors.some(function (c) { return c.toLowerCase() !== WHITE; }) ? '' : 'none';

    var cls = 'ks-btn', label, act = '';
    if (classic) sub.textContent = 'Free · tap a die to change its colour';
    else if (isOwned) sub.textContent = 'You own this skin';
    else sub.textContent = cur.cost + ' credits · you have ' + st.credits;
    if (isActive) { cls += ' ks-equipped'; label = '✓ EQUIPPED'; }
    else if (isOwned) { cls += ' ks-equip'; label = 'EQUIP'; act = 'equip'; }
    else if (st.credits >= cur.cost) { label = 'UNLOCK · ' + cur.cost + ' CREDITS'; act = 'buy'; }
    else { cls += ' ks-locked'; label = 'NEED ' + (cur.cost - st.credits) + ' MORE CREDITS'; }
    btn.className = cls; btn.textContent = label; btn.disabled = !act;
    btn.setAttribute('data-ks-act', act); btn.setAttribute('data-ks-id', cur.id);

    var ownedCount = skins.filter(function (s) { return st.owned.indexOf(s.id) !== -1; }).length;
    byId('ksLabel').textContent = st.loggedIn ? 'ALL SKINS · ' + ownedCount + ' OF ' + skins.length + ' OWNED' : 'FREE DICE';
    byId('ksGrid').innerHTML = skins.map(function (s) {
      var a = st.active === s.id, o = st.owned.indexOf(s.id) !== -1, tag;
      if (a) tag = '<b class="ks-t-on">✓ ON</b>';
      else if (o) tag = '<b class="ks-t-own">OWNED</b>';
      else if (st.credits >= s.cost) tag = '<b class="ks-t-can">' + s.cost + '</b>';
      else tag = '<b class="ks-t-no">' + s.cost + '</b>';
      return '<button type="button" class="ks-tile' + (s.id === cur.id ? ' ks-sel' : '') + (a ? ' ks-act' : '') + (!a && !o && st.credits < s.cost ? ' ks-far' : '') +
        '" data-ks-id="' + esc(s.id) + '">' + dieHtml(s, 4, 'ks-tiledie') + '<i>' + esc(s.name) + '</i>' + tag + '</button>';
    }).join('');
  }

  function apply() {
    var ov = byId('skinStoreUpgradeOverlay');
    if (!ov) return;
    if (!ov.__ksWatched) {
      ov.__ksWatched = true;
      new MutationObserver(apply).observe(ov, { childList: true, attributes: true, attributeFilter: ['class'] });
    }
    if (!ov.classList.contains('open')) { selected = null; slot = null; return; }
    if (!ov.querySelector('.ssu-sheet')) return;
    if (!ov.classList.contains('ks-on')) ov.classList.add('ks-on');
    if (build(ov)) fill(ov);
  }

  function init() {
    apply();
    new MutationObserver(function () { if (!byId('skinStoreUpgradeOverlay') || !byId('skinStoreUpgradeOverlay').__ksWatched) apply(); })
      .observe(document.body, { childList: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
