// ─── RATING PROMPT ──────────────────────────────────────────────────────────
// Native apps only: after a win, ask the store's own rating sheet to show.
// Never after a loss or a tie. The store decides whether the sheet really
// appears (iOS shows it at most three times a year), so we also keep our
// own spacing to avoid wasting those chances.
(function () {
  'use strict';

  var cap = window.Capacitor;
  if (!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform())) return;

  var WINS_BEFORE_FIRST = 3;          // wins needed before the first ask
  var DAYS_BETWEEN = 120;             // gap between asks
  var DELAY_MS = 2500;                // let the win screen land first
  var K_WINS = 'yamio_rate_wins', K_LAST = 'yamio_rate_last';

  function num(k) { try { return parseInt(localStorage.getItem(k), 10) || 0; } catch (e) { return 0; } }
  function put(k, v) { try { localStorage.setItem(k, String(v)); } catch (e) {} }

  function won() {
    var overlay = document.getElementById('gameOverlay');
    var view = document.getElementById('egView');
    return !!overlay && overlay.classList.contains('open') && !!view && view.classList.contains('eg-win');
  }

  function ask() {
    if (!won()) return;                       // they already left the win screen
    var plugin = cap.Plugins && cap.Plugins.InAppReview;
    if (!plugin || typeof plugin.requestReview !== 'function') return;
    put(K_LAST, Date.now());
    try { Promise.resolve(plugin.requestReview()).catch(function () {}); } catch (e) {}
  }

  var counted = false;
  function check() {
    var overlay = document.getElementById('gameOverlay');
    var open = !!overlay && overlay.classList.contains('open');
    if (!open) { counted = false; return; }
    if (counted || !won()) return;
    counted = true;                           // once per finished game
    var wins = num(K_WINS) + 1;
    put(K_WINS, wins);
    if (wins < WINS_BEFORE_FIRST) return;
    var last = num(K_LAST);
    if (last && Date.now() - last < DAYS_BETWEEN * 86400000) return;
    setTimeout(ask, DELAY_MS);
  }

  function init() {
    var overlay = document.getElementById('gameOverlay');
    if (!overlay) return;
    new MutationObserver(check).observe(overlay, { attributes: true, attributeFilter: ['class'], subtree: true, childList: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
