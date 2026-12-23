// Ranked ladder screens: the top players board, a player's profile with
// their recent ranked matches, and the end of season reward. All rank data is
// written by the server (functions/index.js); this script only reads it.
(function () {
  'use strict';

  var REWARDS = [5, 10, 25, 50, 100, 150, 200, 250, 300];   // credits per tier, same order as the tiers (server: SEASON_REWARDS)
  var BOARD_SIZE = 50;

  function R() { return window.YumRanked || null; }
  function byId(id) { return document.getElementById(id); }
  function num(v) { v = Number(v); return isFinite(v) ? v : 0; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function initials(name) {
    return (String(name || 'P').trim().split(/\s+/).map(function (w) { return w[0]; }).join('').slice(0, 2) || 'P').toUpperCase();
  }
  function avatar(id, name, isMe) {
    if (id === 'google' && !isMe) return '<span class="rb-initials">' + esc(initials(name)) + '</span>';
    try {
      if (window.YumAvatars && typeof window.YumAvatars.markup === 'function') return window.YumAvatars.markup(id || 'classic', name);
    } catch (e) {}
    return '<span class="rb-initials">' + esc(initials(name)) + '</span>';
  }
  function myName() {
    try { var el = byId('playerName'); if (el && el.value && el.value.trim()) return el.value.trim(); } catch (e) {}
    try { if (typeof playerName === 'string' && playerName) return playerName; } catch (e) {}
    return 'You';
  }
  function myAvatar() { try { return window.YumAvatars.getCurrentId(); } catch (e) { return 'classic'; } }
  function daysLeft() {
    var d = new Date(), end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    return Math.max(1, Math.ceil((end - d.getTime()) / 86400000));
  }
  function ago(ts) {
    var m = Math.max(0, Math.round((Date.now() - num(ts)) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    var h = Math.round(m / 60);
    if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
    var dd = Math.round(h / 24);
    return dd + (dd === 1 ? ' day ago' : ' days ago');
  }
  var MODES = {
    normal:  { name: 'Classic',  icon: 'icn-gamepad' },
    powerup: { name: 'Power-Up', icon: 'icn-bolt' },
    megayam: { name: 'Mega Yam', icon: 'icn-trophy' }
  };
  function modeOf(id) { return MODES[id] || MODES.normal; }

  function sheet(id, cls) {
    var ov = byId(id);
    if (ov) return ov;
    ov = document.createElement('div');
    ov.id = id;
    ov.className = 'rb-overlay ' + (cls || '');
    ov.addEventListener('click', function (e) { if (e.target === ov) ov.classList.remove('open'); });
    document.body.appendChild(ov);
    return ov;
  }
  function close(id) { var ov = byId(id); if (ov) ov.classList.remove('open'); }

  // ── the ladder ──────────────────────────────────────────────────────
  var boardRows = null, boardAt = 0, boardLoading = false;
  var rankMap = null;       // uid -> rank points, for everyone who has played ranked

  function fetchBoard(force) {
    if (boardLoading) return;
    if (!force && boardRows && Date.now() - boardAt < 30000) return;
    if (!window.db) return;
    boardLoading = true;
    window.db.ref('ranked').orderByChild('rating').limitToLast(200).once('value').then(function (snap) {
      var rows = [], r = R();
      rankMap = {};
      snap.forEach(function (c) {
        var v = r.inSeason(c.val());
        rankMap[c.key] = num(v.rating) || 1000;
        // Only players who have a ranked game this season are on the board.
        if (num(v.games) > 0) rows.push({ uid: c.key, name: v.name || 'Player', avatar: v.avatar || 'classic', rating: num(v.rating), wins: num(v.wins), losses: num(v.losses) });
      });
      rows.sort(function (a, b) { return b.rating - a.rating || b.wins - a.wins; });
      boardRows = rows; boardAt = Date.now(); boardLoading = false;
      renderBoard();
      paintLeaderboardBadges();
    }).catch(function () { boardLoading = false; boardRows = boardRows || []; rankMap = rankMap || {}; boardAt = Date.now(); renderBoard(); });
  }

  function rowHtml(row, pos, isMe) {
    var r = R(), t = r.tierOf(row.rating);
    return '<button type="button" class="rb-row' + (isMe ? ' rb-me' : '') + (pos && pos <= 3 ? ' rb-top' + pos : '') + '" data-uid="' + esc(row.uid) + '">' +
      '<span class="rb-pos">' + (pos ? pos : '50+') + '</span>' +
      '<span class="rb-av ' + r.frameClass(row.rating) + '">' + avatar(row.avatar, row.name, isMe) + '</span>' +
      '<span class="rb-who"><b>' + esc(row.name) + (isMe ? ' (you)' : '') + '</b>' +
        '<i>' + row.wins + 'W ' + row.losses + 'L</i></span>' +
      '<span class="rb-rp rk-' + t.id + '">' + r.badge(row.rating) + row.rating + '</span>' +
    '</button>';
  }

  function myCardHtml() {
    var r = R(), rec = r.record(), rating = r.myRating(), t = r.tierOf(rating), n = r.nextTier(t);
    var peak = Math.max(num(rec.peak), rating);
    var d = daysLeft();
    return '<div class="rk-card rk-' + t.id + ' rb-mycard" id="rbMyCard">' +
      r.badge(rating, true) +
      '<div class="rk-card-main">' +
        '<div class="rk-card-top"><b>' + t.name.toUpperCase() + '</b><span>' + rating + ' RP</span></div>' +
        '<div class="rk-bar"><i style="width:' + r.tierPct(rating) + '%"></i></div>' +
        '<div class="rk-card-sub">' + (n ? (n.min - rating) + ' RP to ' + n.name : 'Top rank') +
          ' · ' + num(rec.wins) + 'W ' + num(rec.losses) + 'L · Peak ' + peak + '</div>' +
      '</div>' +
    '</div>' +
    '<div class="rb-season"><span><i class="icn icn-trophy"></i> ' + esc(r.seasonName()) + '</span>' +
      '<span>Ends in ' + d + (d === 1 ? ' day' : ' days') + '</span></div>';
  }

  function rewardsHtml() {
    var r = R(), tiers = r.tiers, html = '';
    for (var i = tiers.length - 1; i >= 0; i--) {
      html += '<div class="rb-rw rk-' + tiers[i].id + '">' + r.badge(tiers[i].min || 1) +
        '<b>' + tiers[i].name + '</b>' +
        '<span>' + (tiers[i].min ? tiers[i].min + ' RP' : '') + '</span>' +
        (i >= 4 && window.YumAvatars ? '<i class="rb-rw-av" title="' + tiers[i].name + ' avatar">' + window.YumAvatars.markup('rank' + tiers[i].id) + '</i>' : '') +
        '<em><i class="icn icn-coin"></i> ' + REWARDS[i] + '</em></div>';
    }
    return '<div class="rb-rw-note">When the season ends you get credits for the highest tier you reached. Ranks then move halfway back to 1000. Reaching Diamond or higher also unlocks that rank\'s avatar for good.</div>' + html;
  }

  var boardTab = 'top';
  function renderBoard() {
    var ov = byId('rbBoard'), r = R();
    if (!ov || !r || !ov.classList.contains('open')) return;
    var body = byId('rbBody'), mine = byId('rbMine'), card = byId('rbCard');
    card.innerHTML = myCardHtml();
    byId('rbTabTop').classList.toggle('active', boardTab === 'top');
    byId('rbTabRw').classList.toggle('active', boardTab === 'rewards');
    mine.innerHTML = '';
    if (boardTab === 'rewards') { body.innerHTML = rewardsHtml(); return; }
    if (!boardRows) { body.innerHTML = '<div class="rb-empty">Loading the ladder…</div>'; return; }
    var uid = r.myUid(), rec = r.record(), html = '', myPos = 0;
    boardRows.forEach(function (row, i) { if (row.uid === uid) myPos = i + 1; });
    boardRows.slice(0, BOARD_SIZE).forEach(function (row, i) { html += rowHtml(row, i + 1, row.uid === uid); });
    body.innerHTML = html || '<div class="rb-empty">No ranked players yet this season.<br>Win a Find Match game to get on the board.</div>';
    // My own row stays in view when I am not in the list shown.
    if (uid && num(rec.games) > 0 && (!myPos || myPos > BOARD_SIZE)) {
      mine.innerHTML = rowHtml({ uid: uid, name: myName(), avatar: myAvatar(), rating: r.myRating(), wins: num(rec.wins), losses: num(rec.losses) },
        myPos && myPos <= 200 ? myPos : 0, true);
    }
  }

  function openBoard() {
    if (!R()) return;
    var ov = sheet('rbBoard');
    if (!ov.firstChild) {
      ov.innerHTML =
        '<div class="rb-sheet" role="dialog" aria-modal="true" aria-label="Ranked ladder">' +
          '<div class="rb-head"><div class="rb-title"><i class="icn icn-rank"></i> RANKED LADDER</div>' +
            '<button type="button" class="rb-close" aria-label="Close"><i class="icn icn-close"></i></button></div>' +
          '<div id="rbCard"></div>' +
          '<div class="rb-tabs">' +
            '<button type="button" class="rb-tab" id="rbTabTop">TOP PLAYERS</button>' +
            '<button type="button" class="rb-tab" id="rbTabRw">SEASON REWARDS</button>' +
          '</div>' +
          '<div class="rb-body" id="rbBody"></div>' +
          '<div class="rb-mine" id="rbMine"></div>' +
        '</div>';
      ov.querySelector('.rb-close').addEventListener('click', function () { close('rbBoard'); });
      byId('rbTabTop').addEventListener('click', function () { boardTab = 'top'; renderBoard(); });
      byId('rbTabRw').addEventListener('click', function () { boardTab = 'rewards'; renderBoard(); });
      ov.addEventListener('click', function (e) {
        var row = e.target.closest ? e.target.closest('.rb-row') : null;
        if (row) {
          var uid = row.getAttribute('data-uid'), found = null;
          (boardRows || []).forEach(function (x) { if (x.uid === uid) found = x; });
          openProfile(uid, found || { name: myName(), avatar: myAvatar() });
        } else if (e.target.closest && e.target.closest('#rbMyCard')) {
          var me = R().myUid();
          if (me) openProfile(me, { name: myName(), avatar: myAvatar() });
        }
      });
    }
    boardTab = 'top';
    ov.classList.add('open');
    renderBoard();
    fetchBoard(false);
  }

  // ── a player's profile ──────────────────────────────────────────────
  var profileFor = null;

  function bestBox(mode, value, fav) {
    var m = modeOf(mode);
    return '<div class="rb-best' + (fav === m.name ? ' rb-fav' : '') + '"><i class="icn ' + m.icon + '"></i>' +
      '<b>' + (num(value) > 0 ? num(value) : 0) + '</b><span>' + m.name + '</span>' +
      (fav === m.name ? '<em>FAVOURITE</em>' : '') + '</div>';
  }
  function statBox(label, value) { return '<div class="rb-stat"><b>' + value + '</b><span>' + label + '</span></div>'; }

  function renderProfile(uid, hint, data) {
    var ov = byId('rbProfile'), r = R();
    if (!ov || profileFor !== uid) return;
    var isMe = uid === r.myUid();
    var rec = data ? r.inSeason(data.ranked) : null;
    var played = !!(data && data.ranked);
    var name = (isMe ? myName() : '') || (data && data.ranked && data.ranked.name) || (hint && hint.name) || (data && data.board && data.board.name) || 'Player';
    var av = (isMe ? myAvatar() : '') || (data && data.ranked && data.ranked.avatar) || (hint && hint.avatar) || (data && data.board && data.board.avatar) || 'classic';
    var rating = rec ? (isMe ? r.myRating() : num(rec.rating) || 1000) : 1000;
    var t = r.tierOf(rating), nt = r.nextTier(t);
    var wins = rec ? num(rec.wins) : 0, losses = rec ? num(rec.losses) : 0;
    var rate = wins + losses > 0 ? Math.round(wins / (wins + losses) * 100) + '%' : '0%';
    var peak = rec ? Math.max(num(rec.peak), rating) : rating;

    // Best rank ever reached, with its badge and the day it was reached.
    var peakHtml = '';
    if (played) {
      var bestRec = (data.ranked && data.ranked.best) || {};
      var top = Math.max(num(bestRec.rating), peak);
      var at = num(bestRec.rating) >= peak ? num(bestRec.at) : 0;
      var pt = r.tierOf(top);
      var when = '';
      if (at > 0) { try { when = new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); } catch (e) { when = ''; } }
      peakHtml = '<div class="rb-peak rk-' + pt.id + '">' + r.badge(top, true) +
        '<div class="rb-peak-main"><span>PEAK RANK</span><b>' + pt.name.toUpperCase() + ' <i>' + top + ' RP</i></b></div>' +
        '<div class="rb-peak-when">' + (when ? '<span>Reached</span><b>' + esc(when) + '</b>' : '') + '</div>' +
      '</div>';
    }

    var hist = [];
    if (data && data.history) Object.keys(data.history).forEach(function (k) { hist.push(data.history[k]); });
    hist.sort(function (a, b) { return num(b.at) - num(a.at); });
    // Casual games (private rooms, vs bot, Yam World) the player's own game logged.
    var casual = [];
    if (data && data.casual) Object.keys(data.casual).forEach(function (k) { var c = data.casual[k]; if (c && typeof c === 'object') casual.push(c); });

    // Favourite mode: the one they have won most in, else played most ranked.
    var fav = '';
    var b = (data && data.board) || {};
    var best = [['normal', num(b.classicWins)], ['powerup', num(b.powerupWins)], ['megayam', num(b.megayamWins)]].sort(function (x, y) { return y[1] - x[1]; });
    if (best[0][1] > 0) fav = modeOf(best[0][0]).name;
    else if (hist.length) {
      var c = {};
      hist.forEach(function (h) { c[h.mode] = (c[h.mode] || 0) + 1; });
      fav = modeOf(Object.keys(c).sort(function (x, y) { return c[y] - c[x]; })[0]).name;
    }
    if (isMe) {
      // My own bests are on this device even before they reach the server.
      try { var st = JSON.parse(localStorage.getItem('yum_stats') || '{}') || {}; b = Object.assign({}, st, b); } catch (e) {}
    }

    // One list, newest first: ranked matches show the points won or lost,
    // casual ones say where they were played.
    var KIND = { bot: 'vs Bot', online: 'Online', world: 'Yam World' };
    var all = hist.map(function (h) { return { r: h, at: num(h.at) }; })
      .concat(casual.map(function (c) { return { c: c, at: num(c.at) }; }))
      .sort(function (x, y) { return y.at - x.at; }).slice(0, 20);
    var histHtml = '';
    all.forEach(function (it) {
      if (it.r) {
        var h = it.r;
        var o = h.outcome === 'win' ? 'W' : (h.outcome === 'loss' ? 'L' : 'T');
        var d = num(h.delta);
        histHtml += '<div class="rb-h rb-h-' + o + '">' +
          '<span class="rb-h-o">' + o + '</span>' +
          '<span class="rb-h-who"><b>' + esc(h.oppName || 'Player') + '</b>' +
            '<i>Ranked · <span class="icn ' + modeOf(h.mode).icon + '"></span> ' + modeOf(h.mode).name + ' · ' +
            (h.forfeit ? 'Forfeit' : num(h.mine) + ' to ' + num(h.theirs)) + ' · ' + ago(h.at) + '</i></span>' +
          '<span class="rb-h-d">' + (d > 0 ? '+' : '') + d + '</span>' +
        '</div>';
      } else {
        var c = it.c, oc = c.won ? 'W' : 'L';
        var m = modeOf(c.mode === 'classic' ? 'normal' : (c.mode === 'world' ? 'powerup' : c.mode));
        histHtml += '<div class="rb-h rb-h-' + oc + '">' +
          '<span class="rb-h-o">' + oc + '</span>' +
          '<span class="rb-h-who"><b>' + esc(c.oppName || 'Player') + '</b>' +
            '<i>' + (KIND[c.kind] || 'Match') + (c.kind === 'world' ? '' : ' · <span class="icn ' + m.icon + '"></span> ' + m.name) + ' · ' +
            num(c.mine) + ' to ' + num(c.theirs) + ' · ' + ago(c.at) + '</i></span>' +
        '</div>';
      }
    });
    if (!histHtml) histHtml = '<div class="rb-empty">' + (data ? 'No matches yet.' : 'Loading…') + '</div>';

    var actions = '';
    if (!isMe && window.YumFriends && typeof window.YumFriends.isFriend === 'function') {
      actions = window.YumFriends.isFriend(uid)
        ? '<button type="button" class="rb-btn rb-btn-ghost" id="rbFriendBtn" disabled><i class="icn icn-check"></i> FRIENDS</button>' +
          '<button type="button" class="rb-btn" id="rbInviteBtn"><i class="icn icn-bolt"></i> INVITE TO PLAY</button>'
        : '<button type="button" class="rb-btn" id="rbFriendBtn"><i class="icn icn-players"></i> ADD FRIEND</button>';
    }

    ov.innerHTML =
      '<div class="rb-sheet rb-psheet" role="dialog" aria-modal="true" aria-label="Player profile">' +
        '<div class="rb-head"><div class="rb-title">PLAYER PROFILE</div>' +
          '<button type="button" class="rb-close" aria-label="Close"><i class="icn icn-close"></i></button></div>' +
        '<div class="rb-phead rk-' + t.id + '">' +
          '<span class="rb-av rb-av-big ' + r.frameClass(rating) + '">' + avatar(av, name, isMe) + '</span>' +
          '<div class="rb-pname"><b>' + esc(name) + (isMe ? ' (you)' : '') + '</b>' +
            '<span class="rb-prp">' + (played ? esc(r.seasonName()) : 'No ranked match yet') + '</span></div>' +
        '</div>' +
        // The same rank banner as on the ladder; a new player starts in Bronze at 1000.
        '<div class="rk-card rk-' + t.id + ' rb-pcard">' +
          r.badge(rating, true) +
          '<div class="rk-card-main">' +
            '<div class="rk-card-top"><b>' + t.name.toUpperCase() + '</b><span>' + rating + ' RP</span></div>' +
            '<div class="rk-bar"><i style="width:' + r.tierPct(rating) + '%"></i></div>' +
            '<div class="rk-card-sub">' + (nt ? (nt.min - rating) + ' RP to ' + nt.name : 'Top rank') +
              ' · ' + wins + 'W ' + losses + 'L · Peak ' + peak + '</div>' +
          '</div>' +
        '</div>' +
        peakHtml +
        '<div class="rb-stats rb-stats3">' +
          statBox('Wins', wins) + statBox('Losses', losses) + statBox('Win rate', rate) +
        '</div>' +
        '<div class="rb-label">BEST SCORE BY MODE</div>' +
        '<div class="rb-bests">' +
          bestBox('normal', b.bestClassic, fav) + bestBox('powerup', b.bestPowerup, fav) + bestBox('megayam', b.bestMegayam, fav) +
        '</div>' +
        '<div class="rb-wins"><span><i class="icn icn-players"></i> <b>' + num(b.onlineWins) + '</b> online wins</span>' +
          '<span><i class="icn icn-bot"></i> <b>' + num(b.botWins != null ? b.botWins : b.botGameWins) + '</b> vs bot wins</span></div>' +
        (actions ? '<div class="rb-actions">' + actions + '</div>' : '') +
        '<div class="rb-label">RECENT MATCHES</div>' +
        '<div class="rb-body rb-hist">' + histHtml + '</div>' +
      '</div>';
    ov.querySelector('.rb-close').addEventListener('click', function () { close('rbProfile'); });
    var fb = byId('rbFriendBtn');
    if (fb && !fb.disabled) fb.addEventListener('click', function () {
      if (window.YumFriends.add(uid, name, av)) {
        if (typeof showToast === 'function') showToast('<i class="icn icn-check"></i> Friend added!');
        renderProfile(uid, hint, data);
      }
    });
    var ib = byId('rbInviteBtn');
    if (ib) ib.addEventListener('click', function () { close('rbProfile'); close('rbBoard'); window.YumFriends.invite(uid); });
  }

  function openProfile(uid, hint) {
    if (!uid || !R()) return;
    var ov = sheet('rbProfile', 'rb-over2');
    profileFor = uid;
    ov.classList.add('open');
    renderProfile(uid, hint, null);
    if (!window.db) { renderProfile(uid, hint, {}); return; }
    var get = function (path) { return window.db.ref(path).once('value').then(function (s) { return s.val(); }).catch(function () { return null; }); };
    Promise.all([get('ranked/' + uid), get('rankedHistory/' + uid), get('leaderboard/' + uid), get('matchHistory/' + uid)]).then(function (v) {
      renderProfile(uid, hint, { ranked: v[0], history: v[1], board: v[2], casual: v[3] });
    });
  }

  // ── end of season ───────────────────────────────────────────────────
  var seasonAsked = {};
  function checkSeason() {
    var r = R();
    if (!r || !window.YumCloud || typeof window.YumCloud.claimSeasonReward !== 'function') return;
    var uid = r.myUid(), raw = r.raw();
    if (!uid || !raw || typeof raw !== 'object') return;
    var rolled = raw.season && raw.season !== r.seasonId() && num(raw.games) > 0;
    var owed = raw.last && raw.last.season && !raw.last.claimed;
    if (!rolled && !owed) return;
    var key = uid + ':' + (rolled ? raw.season : raw.last.season);
    if (seasonAsked[key]) return;
    // Only bring it up in the lobby, never in the middle of a game.
    var lobby = byId('lobbyOverlay');
    if (!lobby || lobby.style.display === 'none') return;
    seasonAsked[key] = true;
    window.YumCloud.claimSeasonReward().then(function (res) { if (res && res.reward > 0) showSeason(res); }).catch(function () { seasonAsked[key] = false; });
  }

  function showSeason(res) {
    var r = R(), tiers = r.tiers, t = tiers[Math.max(0, Math.min(tiers.length - 1, num(res.tier)))];
    var month = r.months[Math.max(0, Math.min(11, parseInt(String(res.season).slice(5), 10) - 1))] || 'Last';
    var ov = sheet('rbSeason', 'rb-over2 rb-center');
    ov.innerHTML =
      '<div class="rb-pop rk-' + t.id + '" role="dialog" aria-modal="true" aria-label="Season ended">' +
        '<div class="rb-pop-kicker">' + esc(month.toUpperCase()) + ' SEASON ENDED</div>' +
        r.badge(t.min || 1, true) +
        '<div class="rb-pop-tier">' + t.name.toUpperCase() + '</div>' +
        '<div class="rb-pop-sub">Your best was ' + num(res.peak) + ' RP</div>' +
        '<div class="rb-pop-reward"><i class="icn icn-coin"></i> +' + num(res.reward) + ' credits</div>' +
        '<div class="rb-pop-sub">New season: you start at ' + num(res.newRating) + ' RP</div>' +
        '<button type="button" class="rb-btn rb-pop-btn">PLAY THE NEW SEASON</button>' +
      '</div>';
    ov.querySelector('.rb-pop-btn').addEventListener('click', function () { close('rbSeason'); });
    ov.classList.add('open');
  }

  // ── entry points ────────────────────────────────────────────────────
  // A Profile button on the opponent scorecard (real players only).
  function paintViewerButton() {
    var bar = byId('oppModBar');
    if (!bar) return;
    var btn = byId('rbViewerProfile');
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'rbViewerProfile';
      btn.type = 'button';
      btn.className = 'opp-mod-btn rb-viewer-btn';
      btn.innerHTML = '<i class="icn icn-players"></i> Profile';
      btn.addEventListener('click', function () {
        var cur = window._currentOppViewer;
        if (!cur || !cur.id || cur.id === 'bot' || cur.id === 'me') return;
        var p = (typeof allPlayers === 'object' && allPlayers && allPlayers[cur.id]) || {};
        openProfile(cur.id, { name: cur.name || p.name, avatar: p.avatar });
      });
      bar.insertBefore(btn, bar.firstChild);
    }
  }
  // A Ranked tab on the existing leaderboard that jumps to the ladder.
  function paintLeaderboardTab() {
    var tabs = document.querySelector('#leaderboardOverlay .lb-tabs');
    if (!tabs || byId('lbTabRanked')) return;
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'lb-tab'; b.id = 'lbTabRanked';
    b.innerHTML = '<i class="icn icn-rank"></i> Ranked';
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      if (typeof window.closeLeaderboard === 'function') window.closeLeaderboard();
      openBoard();
    });
    tabs.appendChild(b);
  }

  // Tier badge beside each name on the Online / vs Bot leaderboard, for
  // players who have played ranked.
  function paintLeaderboardBadges() {
    var ov = byId('leaderboardOverlay'), r = R();
    if (!ov || !r || !ov.classList.contains('show')) return;
    if (!rankMap) { fetchBoard(false); return; }
    if (Date.now() - boardAt > 60000) fetchBoard(false);
    var me = r.myUid();
    Array.prototype.forEach.call(ov.querySelectorAll('#lbWorld .lb-row[data-uid]'), function (row) {
      var name = row.querySelector('.lb-name');
      if (!name) return;
      var uid = row.getAttribute('data-uid');
      var rating = uid === me && r.raw() && r.raw().rating ? r.myRating() : rankMap[uid];
      var want = rating ? r.tierOf(rating).id : '';
      var have = name.querySelector('.rk-badge');
      r.frame(row.querySelector('.lb-av'), rating || 0);
      if ((have ? have.getAttribute('data-t') : '') === want) return;
      if (have) have.remove();
      if (!want) return;
      name.insertAdjacentHTML('afterbegin', r.badge(rating));
      name.querySelector('.rk-badge').setAttribute('data-t', want);
    });
  }

  window.YumBoard = { open: openBoard, profile: openProfile, showSeason: showSeason };

  function tick() { try { paintViewerButton(); paintLeaderboardTab(); paintLeaderboardBadges(); checkSeason(); } catch (e) {} }
  function init() { tick(); setInterval(tick, 700); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
