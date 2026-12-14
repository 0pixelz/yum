// Who-goes-first screen ("tray duel").
// Presentation layer: first-roll.js builds and updates the same elements; this
// script only tags them so firstroll-layout.css can draw the tray, real pips
// and the result line. No game logic.
(function () {
  'use strict';

  function byId(id) { return document.getElementById(id); }

  // first-roll.js writes a die glyph (⚀–⚅) or a dash into each die.
  function valueOf(die) {
    var cp = (die.textContent || '').trim().codePointAt(0);
    return cp >= 0x2680 && cp <= 0x2685 ? cp - 0x2680 + 1 : 0;
  }

  function tag() {
    var wrap = byId('frPlayers');
    if (!wrap) return;
    var cols = wrap.querySelectorAll('.fro-player');
    if (!cols.length) return;
    var n = String(cols.length);
    if (wrap.style.getPropertyValue('--fr-n') !== n) wrap.style.setProperty('--fr-n', n);
    var many = cols.length > 2;
    if (wrap.classList.contains('fr-many') !== many) wrap.classList.toggle('fr-many', many);

    var mine = -1;
    try { mine = frMyIdx; } catch (e) {}
    var vals = [], winner = -1;
    cols.forEach(function (col, i) {
      if (col.classList.contains('fr-me') !== (i === mine)) col.classList.toggle('fr-me', i === mine);
      var die = col.querySelector('.fro-die');
      if (!die) return;
      var v = valueOf(die);
      vals.push(v);
      if (die.classList.contains('winner')) winner = i;
      if (v) { if (die.getAttribute('data-fr-v') !== String(v)) die.setAttribute('data-fr-v', v); }
      else if (die.hasAttribute('data-fr-v')) die.removeAttribute('data-fr-v');
    });

    // Once there is a winner, say why under the banner.
    var sub = byId('frSub');
    if (sub && winner >= 0 && !sub.textContent) {
      var rest = vals.filter(function (_, i) { return i !== winner; });
      sub.textContent = (rest.length === 1 ? vals[winner] + ' beats ' + rest[0] : 'Highest roll: ' + vals[winner]) +
        ' · starting the game…';
    }
  }

  function init() {
    var wrap = byId('frPlayers');
    if (!wrap) return;
    new MutationObserver(tag).observe(wrap, {
      childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class']
    });
    tag();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
