// Profile screen ("player card").
// Presentation layer: profile-settings.js builds the sheet and owns every
// button; this script adds the stats row, groups the rows into tiles and tags
// the on/off rows so profile-layout.css can draw switches. No settings logic.
(function () {
  'use strict';

  function byId(id) { return document.getElementById(id); }
  function stats() { try { return JSON.parse(localStorage.getItem('yum_stats') || '{}') || {}; } catch (e) { return {}; } }
  function unlockedCount() {
    try {
      var u = JSON.parse(localStorage.getItem('yum_achievements') || '{}') || {};
      return Object.keys(u).filter(function (k) { return u[k]; }).length;
    } catch (e) { return 0; }
  }
  function totalAchievements() { try { return ACHIEVEMENTS.length; } catch (e) { return 0; } }

  function group(cls, ids, before) {
    var box = document.createElement('div');
    box.className = cls;
    before.parentNode.insertBefore(box, before);
    ids.forEach(function (id) { var el = byId(id); if (el) box.appendChild(el); });
    return box;
  }

  function build(ov) {
    var sheet = ov.querySelector('.ps-sheet'), ident = ov.querySelector('.ps-identity');
    if (!sheet || !ident || byId('pfStats')) return;

    var title = byId('psTitle');
    if (title) title.textContent = 'PROFILE';

    // The avatar opens the picker; the pencil says so
    var av = byId('psAvatar');
    if (av) {
      var wrap = document.createElement('button');
      wrap.type = 'button'; wrap.className = 'pf-avbtn'; wrap.setAttribute('aria-label', 'Change avatar');
      ident.insertBefore(wrap, av);
      wrap.appendChild(av);
      var pen = document.createElement('span');
      pen.className = 'pf-edit'; pen.textContent = '✎';
      wrap.appendChild(pen);
      wrap.addEventListener('click', function () { var r = byId('psAvatarRow'); if (r) r.click(); });
    }

    var st = document.createElement('div');
    st.id = 'pfStats'; st.className = 'pf-stats';
    st.innerHTML = ['Games', 'Wins', 'Win rate', 'Best'].map(function (l, i) {
      return '<div class="pf-stat"><b id="pfS' + i + '">0</b><span>' + l.toUpperCase() + '</span></div>';
    }).join('');
    ident.parentNode.insertBefore(st, ident.nextSibling);

    var sound = byId('psSoundRow'), lb = byId('psLeaderboardRow');
    if (sound) group('pf-g2', ['psSoundRow', 'ps3DRollRow', 'psSkinRow', 'psAvatarRow'], sound);
    if (lb) group('pf-g3', ['psLeaderboardRow', 'psAchRow', 'psHistoryRow'], lb);

    var d3 = byId('ps3DRollRow');
    if (d3) { var l = d3.querySelector('.ps-row-label'); if (l) l.textContent = '3D dice'; }
    var ach = byId('psAchRow');
    if (ach) { var c = document.createElement('small'); c.id = 'pfAchCount'; c.className = 'pf-count'; ach.appendChild(c); }

    ov.classList.add('pf-on');
  }

  function setText(el, v) { if (el && el.textContent !== v) el.textContent = v; }
  function setOn(row, valueId) {
    var v = byId(valueId);
    if (!row || !v) return;
    var on = /^on$/i.test(v.textContent.trim()) ? '1' : '0';
    if (row.getAttribute('data-pf-on') !== on) {
      row.setAttribute('data-pf-on', on);
      row.setAttribute('role', 'switch');
      row.setAttribute('aria-checked', on === '1' ? 'true' : 'false');
    }
  }

  function sync() {
    var ov = byId('profileSettingsOverlay');
    if (!ov || !ov.classList.contains('show')) return;
    build(ov);
    var s = stats(), g = +s.gamesPlayed || 0, w = +s.gamesWon || 0;
    setText(byId('pfS0'), String(g));
    setText(byId('pfS1'), String(w));
    setText(byId('pfS2'), g ? Math.round(w / g * 100) + '%' : '–');
    setText(byId('pfS3'), s.highScore ? String(s.highScore) : '–');
    var total = totalAchievements();
    setText(byId('pfAchCount'), total ? Math.min(unlockedCount(), total) + ' of ' + total : '');
    setOn(byId('psSoundRow'), 'psSoundValue');
    setOn(byId('ps3DRollRow'), 'ps3DRollValue');
  }
  function safeSync() { try { sync(); } catch (e) {} }

  // The sheet is created the first time it opens.
  var watched = null;
  function watch() {
    var ov = byId('profileSettingsOverlay');
    if (!ov || ov === watched) return;
    watched = ov;
    new MutationObserver(safeSync).observe(ov, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true, characterData: true });
    safeSync();
  }
  new MutationObserver(watch).observe(document.body, { childList: true });
  watch();
})();
