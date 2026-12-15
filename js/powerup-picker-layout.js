// Power-up picker ("showcase on the tray").
// Presentation layer: powerup-mode.js still renders one button per power-up in
// #powerupPickerGrid, each with its own pick handler. Here a tap only selects a
// tile and shows it large on the tray; the confirm button then runs that
// tile's original handler. No game logic.
(function () {
  'use strict';

  function byId(id) { return document.getElementById(id); }

  var show, opp, confirmBtn, selected = null;

  function build() {
    var grid = byId('powerupPickerGrid');
    var sheet = grid && grid.parentNode;
    if (!sheet || byId('ppShow')) return !!sheet;

    opp = document.createElement('div');
    opp.id = 'ppOpp';
    show = document.createElement('div');
    show.id = 'ppShow';
    show.innerHTML = '<div class="pp-felt"><div class="pp-rays"></div><div class="pp-icon"></div><div class="pp-name"></div><div class="pp-desc"></div></div>';
    sheet.insertBefore(opp, grid);
    sheet.insertBefore(show, grid);

    var gap = document.createElement('div');
    gap.className = 'pp-gap';
    confirmBtn = document.createElement('button');
    confirmBtn.id = 'ppConfirm';
    confirmBtn.type = 'button';
    sheet.appendChild(gap);
    sheet.appendChild(confirmBtn);

    // A tap on a tile selects it instead of picking straight away.
    grid.addEventListener('click', function (e) {
      var btn = e.target.closest && e.target.closest('.pup-pick-btn');
      if (!btn || !grid.contains(btn)) return;
      e.stopPropagation();
      e.preventDefault();
      if (!btn.disabled) select(btn, true);
    }, true);

    // Confirm: a short "taken" burst on the showcase, then the tile's own
    // handler runs (it closes the picker).
    var taking = false;
    confirmBtn.addEventListener('click', function () {
      var btn = selected;
      if (taking || !btn || btn.disabled || !document.body.contains(btn) || typeof btn.onclick !== 'function') return;
      var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (still) { btn.onclick.call(btn, new MouseEvent('click')); return; }
      taking = true;
      show.classList.add('pp-take');
      setTimeout(function () {
        show.classList.remove('pp-take');
        taking = false;
        if (document.body.contains(btn) && typeof btn.onclick === 'function') btn.onclick.call(btn, new MouseEvent('click'));
      }, 420);
    });

    new MutationObserver(reset).observe(grid, { childList: true });
    var modal = byId('powerupPickerModal');
    if (modal) new MutationObserver(function () {
      if (!modal.classList.contains('open') && opp.innerHTML) opp.innerHTML = '';
    }).observe(modal, { attributes: true, attributeFilter: ['class'] });
    reset();
    return true;
  }

  function text(btn, sel) {
    var el = btn.querySelector(sel);
    return el ? el.textContent.trim() : '';
  }

  function select(btn, animate) {
    var grid = byId('powerupPickerGrid');
    grid.querySelectorAll('.pup-pick-btn.pp-sel').forEach(function (b) { if (b !== btn) b.classList.remove('pp-sel'); });
    btn.classList.add('pp-sel');
    selected = btn;

    var icon = btn.querySelector('.pup-pick-icon');
    var name = text(btn, '.pup-pick-name');
    show.style.setProperty('--pup-col', btn.style.getPropertyValue('--pup-col') || '#4ecdc4');
    show.querySelector('.pp-icon').innerHTML = icon ? icon.innerHTML : '';
    show.querySelector('.pp-name').textContent = name;
    show.querySelector('.pp-desc').textContent = text(btn, '.pup-pick-desc');
    if (animate) {
      show.classList.remove('pp-swap');
      void show.offsetWidth;
      show.classList.add('pp-swap');
    }
    // The picker opens at game start ("start") or as a reward during play.
    var starting = /'start'/.test(btn.getAttribute('onclick') || '');
    confirmBtn.textContent = (starting ? 'START WITH ' : 'TAKE ') + name.toUpperCase();
    confirmBtn.style.setProperty('--pup-col', btn.style.getPropertyValue('--pup-col') || '#4ecdc4');
    confirmBtn.disabled = false;
  }

  // The grid was (re)built: start on the first power-up that can be picked.
  function reset() {
    var grid = byId('powerupPickerGrid');
    if (!grid || !show) return;
    selected = null;
    var first = grid.querySelector('.pup-pick-btn:not([disabled])');
    if (first) select(first, false);
    else confirmBtn.disabled = true;
  }

  // While the picker is open, the bot's own choice goes in a chip at the top
  // instead of a toast over the tiles.
  function hookBotToast() {
    var orig = window._botPowerupToast;
    if (typeof orig !== 'function' || orig.__ppHooked) return;
    var wrapped = function (html) {
      var modal = byId('powerupPickerModal');
      if (opp && modal && modal.classList.contains('open') && / chose /.test(String(html))) {
        opp.innerHTML = String(html).replace(/!\s*$/, '');
        return;
      }
      return orig.apply(this, arguments);
    };
    wrapped.__ppHooked = true;
    window._botPowerupToast = wrapped;
  }

  function init() {
    if (!build()) return;
    hookBotToast();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
