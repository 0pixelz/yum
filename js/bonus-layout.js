// Daily bonus popup ("chips on the table").
// Presentation layer: daily-bonus-challenge-overlay.js renders the week,
// owns the streak and the claim. This script moves the seven days onto a
// table tray as chips and folds the progress bar and reward box into one
// short note. No reward logic lives here.
(function () {
  'use strict';

  function byId(id) { return document.getElementById(id); }
  function text(el) { return el ? (el.textContent || '').trim() : ''; }

  function build(ov) {
    var sheet = ov.querySelector('.dbo-sheet'), grid = ov.querySelector('.dbo-streak-grid');
    if (!sheet || !grid || byId('bnTray')) return;

    var title = ov.querySelector('.dbo-header-title');
    if (title) title.textContent = 'DAILY BONUS';
    var wallet = ov.querySelector('.dbo-wallet');
    if (wallet) {
      var n = parseInt(text(wallet), 10) || 0;
      wallet.insertAdjacentText('beforeend', n === 1 ? ' credit' : ' credits');
    }
    var close = ov.querySelector('.dbo-close');
    if (close) close.setAttribute('aria-label', 'Close');

    var m = /streak\s+(\d+)/i.exec(text(ov.querySelector('.dbo-progress-label')));
    var streak = m ? m[1] : '1';

    var tray = document.createElement('div');
    tray.id = 'bnTray'; tray.className = 'bn-tray';
    tray.innerHTML = '<div class="bn-felt"><div class="bn-streak"><b>' + streak + '</b><span>DAY<br>STREAK</span></div></div>';
    grid.parentNode.insertBefore(tray, grid);
    tray.firstChild.appendChild(grid);

    grid.querySelectorAll('.dbo-day').forEach(function (day) {
      var claimed = day.classList.contains('claimed'), today = day.classList.contains('today'), bonus = day.classList.contains('bonus');
      var amt = text(day.querySelector('.dbo-day-amt')), num = text(day.querySelector('.dbo-day-num'));
      var chip = claimed ? '<i class="icn icn-check"></i>' : amt;
      day.innerHTML = '<div class="bn-chip">' + chip + '</div><div class="bn-day">' + (today && !claimed ? 'TODAY' : num) + '</div>';
      if (bonus && !claimed) day.classList.add('bn-gift');
    });

    var note = document.createElement('div');
    note.className = 'bn-note';
    var b = document.createElement('b'), s = document.createElement('span');
    b.textContent = text(ov.querySelector('.dbo-feature-name'));
    s.textContent = text(ov.querySelector('.dbo-feature-desc'));
    note.appendChild(b); note.appendChild(s);
    tray.insertAdjacentElement('afterend', note);
  }

  function apply() {
    var ov = byId('dboBonusOverlay');
    if (!ov) return;
    if (!ov.__bnWatched) {
      ov.__bnWatched = true;
      new MutationObserver(apply).observe(ov, { childList: true });
    }
    if (!ov.classList.contains('bn-on')) ov.classList.add('bn-on');
    build(ov);
  }

  function init() {
    apply();
    new MutationObserver(function () { var ov = byId('dboBonusOverlay'); if (ov && !ov.__bnWatched) apply(); })
      .observe(document.body, { childList: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
