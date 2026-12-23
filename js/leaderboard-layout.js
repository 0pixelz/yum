// Leaderboard ("score table").
// Presentation layer: leaderboard.js fetches, ranks and renders the rows and
// owns the tabs and the tap-to-view card. This script adds the column header,
// the "your rank" box and the lost / rate cells that leaderboard-layout.css
// lays out as a table. No ranking logic.
(function () {
  'use strict';

  function byId(id) { return document.getElementById(id); }

  function decorateRows(world) {
    var rows = world.querySelectorAll('.lb-row');
    world.classList.toggle('lt-has-rows', rows.length > 0);
    var myRank = '';
    rows.forEach(function (row, i) {
      if (row.classList.contains('me')) myRank = String(i + 1);
      if (i < 3 && !row.classList.contains('lt-top')) { row.classList.add('lt-top'); row.setAttribute('data-lt-rank', String(i + 1)); }
      if (row.querySelector('.lt-l')) return;
      var sub = row.querySelector('.lb-sub');
      var m = sub ? /(\d+)\s*lost\D+(\d+)%/.exec(sub.textContent) : null;
      var lost = document.createElement('div'); lost.className = 'lt-l'; lost.textContent = m ? m[1] : '–';
      var rate = document.createElement('div'); rate.className = 'lt-p'; rate.textContent = m ? m[2] + '%' : '–';
      row.appendChild(lost); row.appendChild(rate);
    });
    return myRank;
  }

  function sync() {
    var ov = byId('leaderboardOverlay');
    if (!ov || !ov.classList.contains('show')) return;
    var world = byId('lbWorld'), mine = byId('lbMyStats');
    if (!world || !mine) return;

    if (!byId('ltHead')) {
      var head = document.createElement('div');
      head.id = 'ltHead'; head.className = 'lt-head';
      head.innerHTML = '<span></span><span>PLAYER</span><span>WON</span><span>LOST</span><span>RATE</span>';
      world.parentNode.insertBefore(head, world);
    }
    if (!ov.classList.contains('lt-on')) ov.classList.add('lt-on');
    // The Yam World board counts stages, not wins and losses.
    var wt = byId('lbTabWorld'), hd = byId('ltHead');
    var want = (wt && wt.classList.contains('active')) ? 'world' : 'wins';
    if (hd && hd.getAttribute('data-kind') !== want) {
      hd.setAttribute('data-kind', want);
      hd.innerHTML = want === 'world'
        ? '<span></span><span>PLAYER</span><span>STAGES</span><span></span><span></span>'
        : '<span></span><span>PLAYER</span><span>WON</span><span>LOST</span><span>RATE</span>';
    }

    var myRank = decorateRows(world);

    // "Your rank" joins the won / lost / win-rate boxes (they are rebuilt on every tab switch)
    var box = byId('ltRank');
    if (!box && mine.children.length) {
      box = document.createElement('div');
      box.className = 'lb-stat'; box.id = 'ltRank';
      box.innerHTML = '<div class="lb-stat-val" id="ltRankVal"></div><div class="lb-stat-label">Your rank</div>';
      mine.insertBefore(box, mine.firstChild);
    }
    var val = byId('ltRankVal');
    var text = myRank ? myRank : '–';
    if (val && val.textContent !== text) val.textContent = text;
  }
  function safeSync() { try { sync(); } catch (e) {} }

  // The sheet is created the first time it opens.
  var watched = null;
  function watch() {
    var ov = byId('leaderboardOverlay');
    if (!ov || ov === watched) return;
    watched = ov;
    new MutationObserver(safeSync).observe(ov, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });
    safeSync();
  }
  new MutationObserver(watch).observe(document.body, { childList: true });
  watch();
})();
