// Ranked ladder (client side). Rank points (RP) are written by the server
// only (functions/index.js: settleRanked, forfeitRanked, settleRankedStandin);
// this script reads them, shows the rank badge around the game, and asks the
// server to settle a match when it ends.
(function () {
  'use strict';

  var START = 1000;
  var TIERS = [
    { id: 'bronze',   name: 'Bronze',   min: 0 },
    { id: 'silver',   name: 'Silver',   min: 1050 },
    { id: 'gold',     name: 'Gold',     min: 1150 },
    { id: 'platinum', name: 'Platinum', min: 1300 },
    { id: 'diamond',  name: 'Diamond',  min: 1450 },
    { id: 'master',   name: 'Master',   min: 1600 },
    { id: 'elite',    name: 'Elite Master', min: 1750 },
    { id: 'grandmaster', name: 'Grandmaster', min: 1900 },
    { id: 'legend',   name: 'Legend',   min: 2100 }
  ];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function byId(id) { return document.getElementById(id); }
  function num(v) { v = Number(v); return isFinite(v) ? v : 0; }
  function tierOf(rating) {
    var t = TIERS[0], i;
    for (i = 0; i < TIERS.length; i++) if (rating >= TIERS[i].min) t = TIERS[i];
    return t;
  }
  function nextTier(t) { var i = TIERS.indexOf(t); return i >= 0 && i < TIERS.length - 1 ? TIERS[i + 1] : null; }
  // How far through its tier a rating is, 0 to 100.
  function tierPct(rating) {
    var t = tierOf(rating), n = nextTier(t);
    if (!n) return 100;
    var lo = t.id === 'bronze' ? 900 : t.min;
    return Math.max(4, Math.min(100, Math.round((rating - lo) / (n.min - lo) * 100)));
  }
  function seasonName() { return MONTHS[new Date().getUTCMonth()] + ' season'; }
  function currentSeasonId() { var d = new Date(); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); }

  // ── data ────────────────────────────────────────────────────────────
  var CACHE_KEY = 'yamio_ranked_me';
  var me = null;            // my record as last seen
  var others = {};          // uid -> { rating, at }
  var listeningFor = null;

  try { me = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch (e) { me = null; }

  // A record from an earlier season, shown the way the server will roll it.
  function inSeason(r) {
    if (!r || typeof r !== 'object') return { rating: START, games: 0, wins: 0, losses: 0 };
    if (r.season && r.season !== currentSeasonId()) {
      return { rating: Math.round(START + (num(r.rating) - START) * 0.5), games: 0, wins: 0, losses: 0,
               last: r.games > 0 ? { season: r.season, rating: r.rating } : r.last };
    }
    return r;
  }
  function myRecord() { return inSeason(me); }
  function myRating() { return num(myRecord().rating) || START; }
  function myUid() {
    try { var u = window.firebase && firebase.auth && firebase.auth().currentUser; return u ? u.uid : null; } catch (e) { return null; }
  }
  function setMe(r) {
    me = r;
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(r)); } catch (e) {}
    paint();
  }
  function listen() {
    var uid = myUid();
    if (!uid || !window.db || listeningFor === uid) return;
    listeningFor = uid;
    try {
      window.db.ref('ranked/' + uid).on('value', function (s) { setMe(s.val() || { rating: START, games: 0 }); }, function () { listeningFor = null; });
    } catch (e) { listeningFor = null; }
  }
  // `playedOnly`: null for someone who has never played a ranked match.
  function ratingOf(uid, playedOnly) {
    if (!uid) return null;
    if (uid === myUid()) return myRating();
    var c = others[uid], now = Date.now();
    if (!c || now - c.at > 60000) {
      others[uid] = { rating: c ? c.rating : null, played: c ? c.played : false, at: now };
      try {
        window.db.ref('ranked/' + uid).once('value').then(function (s) {
          others[uid] = { rating: num(inSeason(s.val()).rating) || START, played: !!s.val(), at: Date.now() };
          paint();
        }).catch(function () {});
      } catch (e) {}
    }
    if (playedOnly && !others[uid].played) return null;
    return others[uid].rating;
  }
  // The Quick Match stand-in gets a steady rank near the player's own.
  function standinRating(name) {
    var h = 0, s = String(name || ''), i;
    for (i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973;
    return Math.max(900, myRating() + (h % 141) - 70);
  }

  // ── badges ──────────────────────────────────────────────────────────
  function badge(rating, big) {
    var t = tierOf(rating);
    return '<span class="rk-badge rk-' + t.id + (big ? ' rk-big' : '') + '" title="' + t.name + '"><i class="icn icn-rank"></i></span>';
  }
  function pill(rating) {
    var t = tierOf(rating);
    return '<span class="rk-pill rk-' + t.id + '"><i class="icn icn-rank"></i>' + t.name.toUpperCase() + '</span>';
  }

  // Every ranked avatar wears a border in its tier colour.
  function frameClass(rating) {
    var t = rating ? tierOf(rating) : null;
    return t ? 'rk-ring rk-' + t.id : '';
  }
  function frame(el, rating) {
    if (!el) return;
    var want = frameClass(rating);
    if ((el.getAttribute('data-rk') || '') === want) return;
    (el.getAttribute('data-rk') || '').split(' ').forEach(function (c) { if (c) el.classList.remove(c); });
    want.split(' ').forEach(function (c) { if (c) el.classList.add(c); });
    el.setAttribute('data-rk', want);
  }

  // Friends list: tier badge beside each friend who has played ranked.
  function paintFriends() {
    var rows = document.querySelectorAll('#frList .fr-row[data-uid]');
    Array.prototype.forEach.call(rows, function (row) {
      var name = row.querySelector('.fr-name');
      if (!name) return;
      var r = ratingOf(row.getAttribute('data-uid'), true);
      var want = r ? tierOf(r).id : '';
      var have = name.querySelector('.rk-badge');
      if ((have ? have.getAttribute('data-t') : '') === want) return;
      if (have) have.remove();
      if (!want) return;
      name.insertAdjacentHTML('afterbegin', badge(r));
      name.querySelector('.rk-badge').setAttribute('data-t', want);
    });
    placeReact();
    fitNames();
  }

  // The reaction button sits on the chip's second line, beside the power-ups,
  // so the name keeps the whole first line.
  function placeReact() {
    if (!document.body.classList.contains('ml-on')) return;
    var btns = document.querySelectorAll('#lbRows .lb-row > .lb-react-btn');
    Array.prototype.forEach.call(btns, function (btn) {
      var col = btn.parentNode.querySelector('.lb-name-col');
      if (!col) return;
      var line = col.querySelector('.lb-pups');
      if (!line) { line = document.createElement('div'); line.className = 'lb-pups'; col.appendChild(line); }
      line.appendChild(btn);
    });
  }

  // A chip shows the whole name: the text shrinks until it fits on one line,
  // and a name too long even for that wraps onto a second line.
  function fitNames() {
    var names = document.querySelectorAll('body.ml-on #lbRows .lb-name');
    Array.prototype.forEach.call(names, function (el) {
      var key = el.textContent + '|' + el.clientWidth + '|' + (el.querySelector('.rk-badge') ? 1 : 0);
      if (el.getAttribute('data-fit') === key) return;
      el.style.fontSize = ''; el.style.whiteSpace = 'nowrap';
      var size = parseFloat(getComputedStyle(el).fontSize) || 12.5, min = 9.5;
      while (el.scrollWidth > el.clientWidth + 0.5 && size > min) { size -= 0.5; el.style.fontSize = size + 'px'; }
      el.style.whiteSpace = '';
      el.setAttribute('data-fit', key);
    });
  }
  function watchChips() {
    var box = byId('lbRows');
    if (!box || box.__rkWatch || typeof MutationObserver !== 'function') return;
    box.__rkWatch = true;
    new MutationObserver(function () { try { paintChips(); } catch (e) {} }).observe(box, { childList: true });
  }

  function online() {
    try { return (typeof mpMode !== 'undefined' && mpMode) || (typeof botMode !== 'undefined' && botMode && !!window.__yumQuickMatch); } catch (e) { return false; }
  }
  function ratingForRow(pid) {
    try {
      if (typeof botMode !== 'undefined' && botMode) {
        if (!window.__yumQuickMatch) return null;
        return pid === 'me' ? myRating() : standinRating(typeof botName === 'string' ? botName : '');
      }
      if (typeof mpMode !== 'undefined' && mpMode) return ratingOf(pid);
    } catch (e) {}
    return null;
  }

  function paintChips() {
    var rows = document.querySelectorAll('#lbRows .lb-row[data-pid]');
    Array.prototype.forEach.call(rows, function (row) {
      var name = row.querySelector('.lb-name');
      if (!name) return;
      var r = online() ? ratingForRow(row.getAttribute('data-pid')) : null;
      var have = name.querySelector('.rk-badge');
      var want = r ? tierOf(r).id : '';
      frame(row.querySelector('.lb-avatar'), r);
      if (have && have.getAttribute('data-t') === want) return;
      if (have) have.remove();
      if (!want) return;
      name.insertAdjacentHTML('afterbegin', badge(r));
      name.querySelector('.rk-badge').setAttribute('data-t', want);
    });
    fitNames();
  }

  // A chip shows the whole name: the text shrinks until it fits on one line,
  // and a name too long even for that wraps onto a second line.
  function fitNames() {
    var names = document.querySelectorAll('body.ml-on #lbRows .lb-name');
    Array.prototype.forEach.call(names, function (el) {
      var key = el.textContent + '|' + el.clientWidth + '|' + (el.querySelector('.rk-badge') ? 1 : 0);
      if (el.getAttribute('data-fit') === key) return;
      el.style.fontSize = ''; el.style.whiteSpace = 'nowrap';
      var size = parseFloat(getComputedStyle(el).fontSize) || 12.5, min = 9.5;
      while (el.scrollWidth > el.clientWidth + 0.5 && size > min) { size -= 0.5; el.style.fontSize = size + 'px'; }
      el.style.whiteSpace = '';
      el.setAttribute('data-fit', key);
    });
  }
  function watchChips() {
    var box = byId('lbRows');
    if (!box || box.__rkWatch || typeof MutationObserver !== 'function') return;
    box.__rkWatch = true;
    new MutationObserver(function () { try { paintChips(); } catch (e) {} }).observe(box, { childList: true });
  }

  var viewerPid = null;
  function paintViewer() {
    var h = byId('oppHName'), ov = byId('oppViewer');
    if (!h || !ov) return;
    var open = ov.classList.contains('open') || ov.style.display === 'flex' || ov.style.display === 'block';
    var r = (open && online() && viewerPid) ? ratingForRow(viewerPid) : null;
    var have = h.querySelector('.rk-pill');
    var want = r ? tierOf(r).id : '';
    if (!want) frame(byId('oppAvatar'), 0);
    if (have && have.getAttribute('data-t') === want) return;
    if (have) have.remove();
    if (!want) return;
    frame(byId('oppAvatar'), r);
    h.insertAdjacentHTML('beforeend', ' ' + pill(r));
    h.querySelector('.rk-pill').setAttribute('data-t', want);
  }

  function paintLobby() {
    // Rank line in the lobby's Play Online block, between the tagline and the button.
    var cta = document.querySelector('.mn-hero .mn-cta');
    var old = document.querySelectorAll('.mn-cta .rk-find, .lobby-btn-find .rk-find');
    for (var i = 0; i < old.length; i++) old[i].remove();
    if (cta) {
      var t = tierOf(myRating());
      var key = t.id + ':' + myRating();
      var chip = cta.parentNode.querySelector('.rk-find');
      if (!chip) {
        chip = document.createElement('div'); chip.className = 'rk-find'; cta.parentNode.insertBefore(chip, cta);
        chip.addEventListener('click', openBoard);
      }
      if (chip.getAttribute('data-k') !== key) {
        chip.setAttribute('data-k', key);
        chip.className = 'rk-find rk-' + t.id;
        chip.innerHTML = '<span role="button" tabindex="0" aria-label="Open the ranked ladder"><i class="icn icn-rank"></i>' + t.name.toUpperCase() + '<b>' + myRating() + ' RP</b><i class="rk-find-go"></i></span>';
      }
    }
    var modal = byId('findMatchModeModal');
    if (!modal) return;
    var card = byId('rkCard');
    if (!card) {
      var sub = modal.querySelector('.pup-picker-sub');
      if (!sub) return;
      card = document.createElement('div');
      card.id = 'rkCard'; card.className = 'rk-card';
      sub.insertAdjacentElement('afterend', card);
      card.addEventListener('click', openBoard);
    }
    var rec = myRecord(), rating = myRating(), t = tierOf(rating), n = nextTier(t);
    var k = [rating, rec.games, rec.wins, rec.losses, currentSeasonId()].join(':');
    if (card.getAttribute('data-k') === k) return;
    card.setAttribute('data-k', k);
    card.className = 'rk-card rk-' + t.id;
    var last = rec.last && rec.last.rating ? 'Last season: ' + tierOf(num(rec.last.rating)).name : '';
    card.innerHTML =
      badge(rating, true) +
      '<div class="rk-card-main">' +
        '<div class="rk-card-top"><b>' + t.name.toUpperCase() + '</b><span>' + rating + ' RP</span></div>' +
        '<div class="rk-bar"><i style="width:' + tierPct(rating) + '%"></i></div>' +
        '<div class="rk-card-sub">' + (n ? (n.min - rating) + ' RP to ' + n.name : 'Top rank') +
          ' · ' + (num(rec.games) ? num(rec.wins) + 'W ' + num(rec.losses) + 'L' : seasonName()) +
          (last ? ' · ' + last : '') + '</div>' +
      '</div>';
  }

  function openBoard() { if (window.YumBoard && typeof window.YumBoard.open === 'function') window.YumBoard.open(); }
  function paint() { try { paintChips(); paintViewer(); paintLobby(); paintFriends(); } catch (e) {} }

  // ── result panel on the game over screen ────────────────────────────
  function clearResult() { var el = byId('rkResult'); if (el) el.remove(); }
  function showResult(res) {
    clearResult();
    var box = document.querySelector('#gameOverlay .gameover-box'), btns = box && box.querySelector('.gameover-btns');
    if (!box || !btns || !res || !res.ranked) return;
    var before = num(res.before), after = num(res.rating), delta = after - before;
    var t0 = tierOf(before), t1 = tierOf(after), n = nextTier(t1);
    var moved = TIERS.indexOf(t1) - TIERS.indexOf(t0);
    var gift = moved > 0 && TIERS.indexOf(t1) >= 4;   // Diamond and above come with an avatar
    var note = moved > 0 ? 'Promoted to ' + t1.name + '!' + (gift ? ' New avatar unlocked' : '')
             : moved < 0 ? 'Dropped to ' + t1.name
             : res.capped ? 'No change: played this opponent too often today'
             : n ? (n.min - after) + ' RP to ' + n.name : 'Top rank';
    var el = document.createElement('div');
    el.id = 'rkResult';
    el.className = 'rk-result rk-' + t1.id + (moved > 0 ? ' rk-promo' : '') + (delta < 0 ? ' rk-down' : '');
    el.innerHTML =
      badge(after, true) +
      '<div class="rk-res-main">' +
        '<div class="rk-res-top"><b>' + t1.name.toUpperCase() + '</b><span id="rkResRp">' + before + ' RP</span></div>' +
        '<div class="rk-bar"><i id="rkResFill" style="width:' + (moved ? (moved > 0 ? 4 : 100) : tierPct(before)) + '%"></i></div>' +
        '<div class="rk-res-note">' + note + '</div>' +
      '</div>' +
      '<div class="rk-res-delta">' + (delta > 0 ? '+' : '') + delta + '</div>';
    box.insertBefore(el, btns);
    // Count the points and slide the bar to where the rating landed.
    var t = Date.now(), still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTimeout(function () { var f = byId('rkResFill'); if (f) f.style.width = tierPct(after) + '%'; }, 350);
    (function tick() {
      var rp = byId('rkResRp'); if (!rp) return;
      var k = still ? 1 : Math.max(0, Math.min(1, (Date.now() - t - 350) / 900));
      rp.textContent = Math.round(before + delta * (1 - Math.pow(1 - k, 3))) + ' RP';
      if (k < 1) requestAnimationFrame(tick);
    })();
  }

  function cloud(name, arg) {
    if (!window.YumCloud || typeof window.YumCloud[name] !== 'function') return Promise.resolve(null);
    return window.YumCloud[name](arg).catch(function () { return null; });
  }

  var settledGame = null;   // the game the result panel was last requested for
  function settleOnline(code, tries) {
    cloud('settleRanked', { roomId: code }).then(function (res) {
      if (res && res.ranked) { showResult(res); return; }
      // The last score may not have reached the server yet: try once more.
      if (!res && tries > 0) setTimeout(function () { settleOnline(code, tries - 1); }, 1800);
    });
  }

  if (typeof showGameOver === 'function') {
    var origOver = showGameOver;
    showGameOver = function (players) {
      clearResult();
      var r = origOver.apply(this, arguments);
      try {
        if (typeof mpMode !== 'undefined' && mpMode && typeof roomCode === 'string' && roomCode) {
          settledGame = roomCode;
          settleOnline(roomCode, 2);
        } else if (typeof botMode !== 'undefined' && botMode && window.__yumQuickMatch && Array.isArray(players) && players.length > 1) {
          var tied = players[0].score === players[1].score;
          if (!tied && settledGame !== botScores) {
            settledGame = botScores;
            var mine = players[0].isMe ? players[0] : players[1], theirs = players[0].isMe ? players[1] : players[0];
            var mode = (typeof powerupMode !== 'undefined' && powerupMode) ? 'powerup' : (window.megaYamMode ? 'megayam' : 'normal');
            var av = '';
            try { av = window.YumAvatars.getCurrentId(); } catch (e) {}
            cloud('settleRankedStandin', {
              won: !!players[0].isMe, mode: mode,
              name: String(mine.name || '').replace(/\s*\(you\)\s*$/i, ''), avatar: av,
              oppName: theirs.name, oppAvatar: window.__yumQuickMatchAvatarId || '',
              mine: mine.score, theirs: theirs.score
            }).then(showResult);
          }
        }
      } catch (e) {}
      return r;
    };
  }

  // Walking out of an online game that is still going is a forfeit.
  if (typeof leaveGame === 'function') {
    var origLeave = leaveGame;
    leaveGame = function () {
      var code = null, finished = false;
      try {
        if (typeof mpMode !== 'undefined' && mpMode && typeof roomCode === 'string') code = roomCode;
        finished = settledGame === code;
      } catch (e) {}
      var r = origLeave.apply(this, arguments);
      if (code && !finished) {
        cloud('forfeitRanked', { roomId: code }).then(function (res) {
          if (res && res.ranked && res.delta && typeof showToast === 'function') {
            showToast(res.delta < 0 ? 'Left the match. ' + res.delta + ' RP' : 'Opponent left. +' + res.delta + ' RP');
          }
        });
      }
      settledGame = null;
      return r;
    };
  }

  // The opponent left or dropped out: claim the result once it is final.
  var leftFor = null;
  function watchPlayerLeft() {
    var ov = byId('playerLeftOverlay');
    if (!ov) return;
    var open = ov.style.display && ov.style.display !== 'none';
    var code = null;
    try { code = (typeof mpMode !== 'undefined' && mpMode && typeof roomCode === 'string') ? roomCode : null; } catch (e) {}
    if (!open || !code) { if (!open) leftFor = null; return; }
    if (leftFor === code) return;
    leftFor = code;
    var claim = function (tries) {
      cloud('settleRanked', { roomId: code }).then(function (res) {
        if (res && res.ranked) {
          settledGame = code;
          if (res.delta && typeof showToast === 'function') showToast('Opponent left. ' + (res.delta > 0 ? '+' : '') + res.delta + ' RP');
        } else if (!res && tries > 0) {
          setTimeout(function () { if (leftFor === code) claim(tries - 1); }, 24000);
        }
      });
    };
    claim(2);
  }

  if (typeof window.openOppViewer === 'function' || typeof openOppViewer === 'function') {
    var origOpen = window.openOppViewer || openOppViewer;
    var wrappedOpen = function (targetId) {
      viewerPid = targetId;
      var r = origOpen.apply(this, arguments);
      setTimeout(paint, 0);
      return r;
    };
    try { openOppViewer = wrappedOpen; } catch (e) {}
    window.openOppViewer = wrappedOpen;
  }

  window.YumRanked = {
    myRating: myRating, tierOf: tierOf, record: myRecord, showResult: showResult,
    tiers: TIERS, nextTier: nextTier, tierPct: tierPct, badge: badge, pill: pill, inSeason: inSeason,
    raw: function () { return me; }, myUid: myUid, ratingOf: ratingOf, frameClass: frameClass,
    frame: frame, seasonName: seasonName, seasonId: currentSeasonId, months: MONTHS
  };

  function tick() { listen(); paint(); watchPlayerLeft(); watchChips(); }
  function init() { tick(); setInterval(tick, 800); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
