// History button placement (match layout).
// It used to float over the bottom-right corner, on top of the ROLL button.
// During a match it now sits as a small pill next to "Return to lobby",
// above the dice tray. Outside a match it goes back to its floating spot.
(function () {
  'use strict';
  function place() {
    var btn = document.getElementById('sessionBtn'), link = document.getElementById('newGameBtn');
    if (!btn || !link || !link.parentNode) return;
    var inMatch = document.body.classList.contains('ml-on');
    if (inMatch) {
      if (btn.previousElementSibling !== link) {
        link.parentNode.classList.add('ml-links');
        link.insertAdjacentElement('afterend', btn);
        btn.classList.add('ml-hist');
      }
    } else if (btn.parentNode !== document.body) {
      btn.classList.remove('ml-hist');
      document.body.appendChild(btn);
    }
  }
  function init() { place(); setInterval(place, 500); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
