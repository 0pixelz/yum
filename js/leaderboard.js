// ─── LEADERBOARD ─────────────────────────────────────────────────────
// Adds a world-ranking leaderboard reachable from Profile Settings.
//
// Tracks the player's own Online and vs-Bot results (wins / losses /
// win-rate %) in localStorage, mirrors the running totals to a public
// Firebase node (`leaderboard/$uid`), and renders a global ranking that
// can be filtered between Online and vs Bot play.
//
// Solo games (no opponents, not the bot) are ignored — they belong to
// neither board.

(function() {
  const STATS_KEY = 'yum_stats';
  const GOOGLE_PROFILE_KEY = 'yum_google_profile';
  const DEVICE_PROFILE_KEY = 'yum_device_profile';

  let activeBoard = 'online'; // 'online' | 'bot'
  let worldRows = null;       // cached last fetch
  let worldLoading = false;
  let rowByUid = {};          // uid -> row, for the tap-to-view player detail

  // ── storage helpers ──────────────────────────────────────────────
  function readJSON(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback)); }
    catch(e) { return fallback; }
  }
  function loadStats() { return readJSON(STATS_KEY, {}); }
  function saveStats(s) {
    try { localStorage.setItem(STATS_KEY, JSON.stringify(s)); } catch(e) {}
  }
  function num(v) { return (typeof v === 'number' && isFinite(v) && v > 0) ? v : 0; }

  function googleProfile() { return readJSON(GOOGLE_PROFILE_KEY, null); }
  function deviceProfile() { return readJSON(DEVICE_PROFILE_KEY, null); }

  function myName() {
    const g = googleProfile();
    if (g && g.name) return g.name;
    const d = deviceProfile();
    if (d && d.name) return d.name;
    try { if (typeof playerName === 'string' && playerName) return playerName; } catch(e) {}
    return 'Player';
  }

  function myAvatarId() {
    try {
      if (window.YumAvatars && typeof window.YumAvatars.getCurrentId === 'function') {
        return window.YumAvatars.getCurrentId();
      }
    } catch(e) {}
    return 'classic';
  }

  function initials(name) {
    return String(name || 'P').trim().split(/\s+/)
      .map(s => s[0]).join('').slice(0, 2).toUpperCase() || 'P';
  }

  function avatarMarkup(avatarId, name, isMe) {
    // The 'google' avatar resolves against the *local* signed-in photo, so it
    // only makes sense for our own row — others fall back to initials.
    if (avatarId === 'google' && !isMe) {
      return `<span class="ya-initials">${esc(initials(name))}</span>`;
    }
    try {
      if (window.YumAvatars && typeof window.YumAvatars.markup === 'function') {
        return window.YumAvatars.markup(avatarId || 'classic', name);
      }
    } catch(e) {}
    return esc(initials(name));
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ── stat math ────────────────────────────────────────────────────
  function boardStats(stats, board) {
    if (board === 'bot') {
      return { wins: num(stats.botGameWins), losses: num(stats.botGameLosses) };
    }
    return { wins: num(stats.onlineWins), losses: num(stats.onlineLosses) };
  }
  function winRate(wins, losses) {
    const total = wins + losses;
    return total ? Math.round((wins / total) * 100) : 0;
  }

  // ── record a finished game ───────────────────────────────────────
  // Called from the showGameOver patch. `mode` is 'online' or 'bot'.
  function recordResult(mode, iWon, score, gameMode) {
    const stats = loadStats();
    if (mode === 'bot') {
      if (iWon) stats.botGameWins = num(stats.botGameWins) + 1;
      else      stats.botGameLosses = num(stats.botGameLosses) + 1;
    } else {
      if (iWon) stats.onlineWins = num(stats.onlineWins) + 1;
      else      stats.onlineLosses = num(stats.onlineLosses) + 1;
    }
    // Per-game-mode win/loss (combined bot + online) so the matchmaking screen
    // can show a record for the mode you're about to play. gameMode is one of
    // 'classic' | 'powerup' | 'megayam'.
    const gm = (gameMode === 'powerup' || gameMode === 'megayam') ? gameMode : 'classic';
    const wKey = gm + 'Wins', lKey = gm + 'Losses';
    if (iWon) stats[wKey] = num(stats[wKey]) + 1;
    else      stats[lKey] = num(stats[lKey]) + 1;
    // Track the best final score per game mode (across bot + online).
    const s = num(score);
    if (s > 0) {
      const key = gameMode === 'powerup' ? 'bestPowerup'
                : gameMode === 'megayam' ? 'bestMegayam'
                : 'bestClassic';
      if (s > num(stats[key])) stats[key] = s;
    }
    saveStats(stats);
    syncToFirebase(stats);
  }

  // ── Firebase sync (public ranking) ───────────────────────────────
  function leaderboardRef() {
    try {
      if (typeof window.ensureFirebaseDb === 'function') window.ensureFirebaseDb();
      if (!window.db || !window.db.ref) return null;
      return window.db.ref('leaderboard');
    } catch(e) { return null; }
  }

  function currentUid() {
    try {
      if (window.firebase && firebase.auth && firebase.auth().currentUser) {
        return firebase.auth().currentUser.uid;
      }
    } catch(e) {}
    return null;
  }

  // Only players with an account are ranked. Guests keep their stats on the
  // device but get no public row.
  function signedIn() {
    try {
      const u = window.firebase && firebase.auth && firebase.auth().currentUser;
      return !!(u && !u.isAnonymous);
    } catch(e) { return false; }
  }

  // Yam World progress (stages cleared) lives on the device.
  function worldProgress() {
    try {
      if (typeof window.yamWorldProgress === 'function') {
        const p = window.yamWorldProgress() || {};
        return { cleared: num(p.cleared), total: num(p.total) };
      }
    } catch(e) {}
    return { cleared: 0, total: 0 };
  }

  // ── Recent casual matches (private rooms and vs bot) ─────────────
  // Ranked matches keep their own server-written history; this is the list
  // for everything else, shown on the player profile. Newest ten are kept.
  const MATCH_KEEP = 10;
  function logMatch(row) {
    try {
      const uid = currentUid();
      if (!uid || !signedIn() || !window.db) return;
      const ref = window.db.ref('matchHistory/' + uid);
      ref.push({
        at: Date.now(),
        kind: row.kind,
        mode: String(row.mode || 'classic').slice(0, 12),
        oppName: String(row.oppName || 'Player').slice(0, 20),
        mine: Math.min(100000, num(row.mine)),
        theirs: Math.min(100000, num(row.theirs)),
        won: !!row.won
      }).then(() => ref.once('value')).then(snap => {
        const keys = Object.keys(snap.val() || {}).sort();
        const drop = {};
        keys.slice(0, Math.max(0, keys.length - MATCH_KEEP)).forEach(k => { drop[k] = null; });
        if (Object.keys(drop).length) return ref.update(drop);
      }).catch(() => {});
    } catch(e) {}
  }
  // Decide whether a finished game belongs in the casual list, then log it.
  function logFinished(isBot, gameMode, me, opps, iWon) {
    const opp = opps.slice().sort((a, b) => (b.score || 0) - (a.score || 0))[0] || {};
    const row = { mode: gameMode, oppName: opp.name || (isBot ? 'Bot' : 'Player'), mine: me.score || 0, theirs: opp.score || 0, won: iWon };
    if (isBot) {
      if (window.__yumQuickMatch) return; // a Find Match game: ranked, logged by the server
      row.kind = window.yamWorldActive ? 'world' : 'bot';
      logMatch(row);
      return;
    }
    row.kind = 'online';
    let code = null;
    try { code = (typeof roomCode === 'string' && roomCode) ? roomCode : null; } catch(e) {}
    if (!code || !window.db) { logMatch(row); return; }
    window.db.ref('rooms/' + code + '/mode').once('value')
      .then(s => { if (s.val() !== 'matchmaking') logMatch(row); })
      .catch(() => {});
  }

  function syncToFirebase(stats) {
    const ref = leaderboardRef();
    if (!ref) return Promise.resolve();
    const write = () => {
      const uid = currentUid();
      if (!uid) return Promise.resolve();
      if (!signedIn()) {
        // Clear any row this guest published before guests were left out.
        return ref.child(uid).remove().catch(() => {});
      }
      const onlineWins   = num(stats.onlineWins);
      const onlineLosses = num(stats.onlineLosses);
      const botWins      = num(stats.botGameWins);
      const botLosses    = num(stats.botGameLosses);
      const payload = {
        name: String(myName()).slice(0, 20),
        avatar: String(myAvatarId()).slice(0, 30),
        acct: true, // written only by signed-in players (the rules check it)
        onlineWins, onlineLosses, botWins, botLosses,
        totalWins: onlineWins + botWins,
        bestClassic: num(stats.bestClassic),
        bestPowerup: num(stats.bestPowerup),
        bestMegayam: num(stats.bestMegayam),
        // Per-mode win/loss (combined bot + online) for the matchmaking record.
        classicWins:  num(stats.classicWins),  classicLosses:  num(stats.classicLosses),
        powerupWins:  num(stats.powerupWins),  powerupLosses:  num(stats.powerupLosses),
        megayamWins:  num(stats.megayamWins),  megayamLosses:  num(stats.megayamLosses),
        worldStages: worldProgress().cleared,
        updatedAt: Date.now()
      };
      return ref.child(uid).set(payload).catch(e => {
        console.warn('Leaderboard sync failed:', e);
      });
    };
    if (window.firebaseAuthReady && typeof window.firebaseAuthReady.then === 'function') {
      return window.firebaseAuthReady.then(write).catch(() => {});
    }
    return write();
  }

  // Push the player's identity/totals up at least once per session so the
  // board has a fresh row even before their first recorded game this load.
  function syncOnce() {
    const stats = loadStats();
    if (num(stats.onlineWins) + num(stats.onlineLosses) +
        num(stats.botGameWins) + num(stats.botGameLosses) + worldProgress().cleared === 0) {
      return; // nothing to publish yet
    }
    syncToFirebase(stats);
  }

  function fetchWorld() {
    const ref = leaderboardRef();
    if (!ref) return Promise.resolve(null);
    // Order by totalWins so the query is index-backed; we re-sort per board
    // client-side. Cap the pull so a large board stays cheap on mobile.
    return ref.orderByChild('totalWins').limitToLast(200).once('value')
      .then(snap => {
        const rows = [];
        snap.forEach(child => {
          const v = child.val() || {};
          if (v.acct !== true) return; // guest or not yet confirmed as an account
          rows.push({
            uid: child.key,
            name: v.name || 'Player',
            avatar: v.avatar || 'classic',
            onlineWins: num(v.onlineWins),
            onlineLosses: num(v.onlineLosses),
            botWins: num(v.botWins),
            botLosses: num(v.botLosses),
            bestClassic: num(v.bestClassic),
            bestPowerup: num(v.bestPowerup),
            bestMegayam: num(v.bestMegayam),
            worldStages: num(v.worldStages)
          });
        });
        return rows;
      })
      .catch(e => { console.warn('Leaderboard fetch failed:', e); return null; });
  }

  // ── styles ───────────────────────────────────────────────────────
  function injectStyles() {
    if (document.getElementById('leaderboardStyles')) return;
    const style = document.createElement('style');
    style.id = 'leaderboardStyles';
    style.textContent = `
      #leaderboardOverlay {
        position: fixed; inset: 0;
        height: 100dvh; /* dynamic viewport so a tall sheet + its close stays on-screen */
        background: rgba(0,0,0,0.72);
        z-index: 9998;
        display: none; align-items: center; justify-content: center;
        padding: 20px;
      }
      #leaderboardOverlay.show { display: flex; }
      .lb-sheet {
        background: var(--card, #1a1a3e);
        border: 1px solid rgba(255,255,255,0.1);
        border-radius: 18px;
        padding: 20px;
        max-width: 460px; width: 100%;
        max-height: 88dvh; overflow-y: auto;
        color: var(--white, #fff);
        font-family: Nunito, sans-serif;
        box-shadow: 0 22px 70px rgba(0,0,0,0.55);
      }
      .lb-header {
        display: flex; align-items: center; justify-content: space-between;
        margin-bottom: 14px;
      }
      .lb-title {
        font-family: 'Bebas Neue', cursive;
        font-size: 1.5rem; letter-spacing: 2.5px;
        color: var(--gold, #f5a623);
      }
      .lb-close {
        background: rgba(255,255,255,0.06);
        border: 1px solid rgba(255,255,255,0.12);
        color: var(--white, #fff);
        border-radius: 999px;
        width: 34px; height: 34px; cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center;
      }
      .lb-tabs {
        display: flex; gap: 8px; margin-bottom: 14px;
      }
      .lb-tab {
        flex: 1;
        background: rgba(255,255,255,0.05);
        border: 1px solid rgba(255,255,255,0.08);
        border-radius: 12px;
        padding: 9px 10px;
        color: var(--muted, #aab);
        font-family: Nunito, sans-serif;
        font-weight: 900; font-size: .85rem;
        letter-spacing: .4px;
        cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      }
      .lb-tab.active {
        background: rgba(245,166,35,0.16);
        border-color: rgba(245,166,35,0.45);
        color: var(--gold, #f5a623);
      }
      .lb-mystats {
        display: flex; gap: 8px;
        background: rgba(255,255,255,0.04);
        border: 1px solid rgba(255,255,255,0.08);
        border-radius: 14px;
        padding: 12px;
        margin-bottom: 16px;
      }
      .lb-stat { flex: 1; text-align: center; }
      .lb-stat-val {
        font-family: 'Bebas Neue', cursive;
        font-size: 1.7rem; line-height: 1;
        color: var(--white, #fff);
      }
      .lb-stat-val.win { color: #4ecdc4; }
      .lb-stat-val.loss { color: #ff6b85; }
      .lb-stat-val.rate { color: var(--gold, #f5a623); }
      .lb-stat-label {
        font-size: .66rem; letter-spacing: 1.2px; text-transform: uppercase;
        color: var(--muted, #aab); margin-top: 4px; font-weight: 800;
      }
      .lb-section-label {
        font-family: 'Bebas Neue', cursive;
        font-size: .8rem; letter-spacing: 2px;
        color: var(--muted, #aab); margin: 4px 4px 8px;
      }
      .lb-row {
        display: flex; align-items: center; gap: 12px;
        background: rgba(255,255,255,0.04);
        border: 1px solid rgba(255,255,255,0.07);
        border-radius: 12px;
        padding: 9px 12px; margin-bottom: 7px;
      }
      .lb-row.me {
        background: rgba(245,166,35,0.12);
        border-color: rgba(245,166,35,0.4);
      }
      .lb-rank {
        flex: 0 0 30px; text-align: center;
        font-family: 'Bebas Neue', cursive; font-size: 1.25rem;
        color: var(--muted, #aab);
      }
      .lb-av {
        width: 36px; height: 36px; flex: 0 0 auto;
        border-radius: 50%; overflow: hidden;
        background: rgba(0,0,0,0.35);
        display: inline-flex; align-items: center; justify-content: center;
        font-family: 'Bebas Neue', cursive; font-size: 1rem; color: #fff;
        border: 1px solid rgba(255,255,255,0.15);
      }
      .lb-av svg, .lb-av img { width: 100%; height: 100%; display: block; object-fit: cover; }
      .lb-who { flex: 1; min-width: 0; }
      .lb-name {
        font-weight: 900; font-size: .9rem;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .lb-sub { font-size: .68rem; color: var(--muted, #aab); margin-top: 1px; }
      .lb-wins {
        flex: 0 0 auto; text-align: right;
      }
      .lb-wins-val {
        font-family: 'Bebas Neue', cursive; font-size: 1.25rem; color: #4ecdc4;
      }
      .lb-wins-label {
        font-size: .6rem; letter-spacing: 1px; text-transform: uppercase;
        color: var(--muted, #aab);
      }
      .lb-empty, .lb-loading {
        text-align: center; color: var(--muted, #aab);
        font-size: .85rem; padding: 22px 10px;
      }
    `;
    document.head.appendChild(style);
  }

  // ── overlay ──────────────────────────────────────────────────────
  function buildOverlay() {
    if (document.getElementById('leaderboardOverlay')) return;
    const ov = document.createElement('div');
    ov.id = 'leaderboardOverlay';
    ov.innerHTML = `
      <div class="lb-sheet" role="dialog" aria-modal="true" aria-labelledby="lbTitle">
        <div class="lb-header">
          <div class="lb-title" id="lbTitle">LEADERBOARD</div>
          <button type="button" class="lb-close" id="lbClose" aria-label="Close">
            <i class="icn icn-close"></i>
          </button>
        </div>
        <div class="lb-tabs">
          <button type="button" class="lb-tab" id="lbTabOnline" data-board="online">
            <i class="icn icn-players"></i> Online
          </button>
          <button type="button" class="lb-tab" id="lbTabBot" data-board="bot">
            <i class="icn icn-bot"></i> vs Bot
          </button>
          <button type="button" class="lb-tab" id="lbTabWorld" data-board="world">
            <svg class="icn" viewBox="0 0 24 24" aria-hidden="true" style="background:none;-webkit-mask:none;mask:none"><circle cx="12" cy="12" r="6" fill="currentColor"/><ellipse cx="12" cy="12" rx="11" ry="3.4" fill="none" stroke="currentColor" stroke-width="1.6" transform="rotate(-20 12 12)"/></svg> World
          </button>
        </div>
        <div class="lb-mystats" id="lbMyStats"></div>
        <div class="lb-section-label">WORLD RANKING</div>
        <div id="lbWorld"></div>
      </div>
    `;
    document.body.appendChild(ov);

    ov.addEventListener('click', e => { if (e.target === ov) closeLeaderboard(); });
    document.getElementById('lbClose').addEventListener('click', closeLeaderboard);
    ov.querySelectorAll('.lb-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        activeBoard = btn.getAttribute('data-board');
        renderTabs();
        renderMyStats();
        renderWorld();
      });
    });
  }

  function renderTabs() {
    const on = document.getElementById('lbTabOnline');
    const bot = document.getElementById('lbTabBot');
    if (on)  on.classList.toggle('active', activeBoard === 'online');
    if (bot) bot.classList.toggle('active', activeBoard === 'bot');
    const world = document.getElementById('lbTabWorld');
    if (world) world.classList.toggle('active', activeBoard === 'world');
  }

  function renderMyStats() {
    const el = document.getElementById('lbMyStats');
    if (!el) return;
    if (activeBoard === 'world') {
      const p = worldProgress();
      const pct = p.total ? Math.round(p.cleared / p.total * 100) : 0;
      el.innerHTML = `
        <div class="lb-stat"><div class="lb-stat-val win">${p.cleared}</div><div class="lb-stat-label">Cleared</div></div>
        <div class="lb-stat"><div class="lb-stat-val loss">${Math.max(0, p.total - p.cleared)}</div><div class="lb-stat-label">To go</div></div>
        <div class="lb-stat"><div class="lb-stat-val rate">${pct}%</div><div class="lb-stat-label">Complete</div></div>
      `;
      return;
    }
    const { wins, losses } = boardStats(loadStats(), activeBoard);
    el.innerHTML = `
      <div class="lb-stat"><div class="lb-stat-val win">${wins}</div><div class="lb-stat-label">Won</div></div>
      <div class="lb-stat"><div class="lb-stat-val loss">${losses}</div><div class="lb-stat-label">Lost</div></div>
      <div class="lb-stat"><div class="lb-stat-val rate">${winRate(wins, losses)}%</div><div class="lb-stat-label">Win rate</div></div>
    `;
  }

  function boardWins(row, board) {
    if (board === 'world') return num(row.worldStages);
    return board === 'bot' ? row.botWins : row.onlineWins;
  }
  function boardLosses(row, board) {
    if (board === 'world') return 0;
    return board === 'bot' ? row.botLosses : row.onlineLosses;
  }

  // Win-milestone diamonds for ANY player, from their own win count — so the
  // ranking shows everyone who's earned them (not just the local player).
  function diamondsFor(wins) {
    const n = [50, 100, 200, 500].filter(t => (Number(wins) || 0) >= t).length;
    return n ? '<span class="lb-gems" style="margin-left:5px;font-size:0.9em;letter-spacing:1px">' + '💎'.repeat(n) + '</span>' : '';
  }

  function renderWorld() {
    const el = document.getElementById('lbWorld');
    if (!el) return;

    if (worldLoading) {
      el.innerHTML = `<div class="lb-loading"><i class="icn icn-refresh"></i> Loading world ranking…</div>`;
      return;
    }
    if (worldRows === null) {
      el.innerHTML = `<div class="lb-empty">World ranking unavailable offline. Your stats above are saved on this device.</div>`;
      return;
    }

    const board = activeBoard;
    const ranked = worldRows
      .map(r => ({ ...r, w: boardWins(r, board), l: boardLosses(r, board) }))
      .filter(r => r.w + r.l > 0)
      .sort((a, b) => b.w - a.w || winRate(b.w, b.l) - winRate(a.w, a.l));

    const guestNote = signedIn() ? '' : `<div class="lb-empty" style="padding:12px 14px">Sign in to appear on the leaderboard.</div>`;
    if (!ranked.length) {
      el.innerHTML = guestNote || (board === 'world'
        ? `<div class="lb-empty">Nobody has cleared a Yam World stage yet. Be the first!</div>`
        : `<div class="lb-empty">No ${board === 'bot' ? 'vs-bot' : 'online'} games ranked yet. Play a match to claim a spot!</div>`);
      return;
    }

    const uid = currentUid();
    const medal = ['#f5d76e', '#d3d3d3', '#cd7f32'];

    rowByUid = {};
    el.innerHTML = guestNote + ranked.slice(0, 100).map((r, i) => {
      rowByUid[r.uid] = r;
      const isMe = uid && r.uid === uid;
      const rankHtml = i < 3
        ? `<i class="icn icn-medal" style="color:${medal[i]}"></i>`
        : (i + 1);
      const rate = winRate(r.w, r.l);
      return `<div class="lb-row lb-row-tap${isMe ? ' me' : ''}" data-uid="${esc(r.uid)}" role="button" tabindex="0" title="Tap to see best scores">
        <div class="lb-rank">${rankHtml}</div>
        <div class="lb-av">${avatarMarkup(r.avatar, r.name, isMe)}</div>
        <div class="lb-who">
          <div class="lb-name">${esc((r.name || '').replace(/\s*[◆💎]+\s*$/g, '').trim())}${isMe ? ' (you)' : ''}${board === 'world' ? '' : diamondsFor(r.w)}</div>
          <div class="lb-sub">${board === 'world' ? r.w + ' stages cleared' : r.l + ' lost · ' + rate + '% win rate'}</div>
        </div>
        <div class="lb-wins">
          <div class="lb-wins-val">${r.w}</div>
          <div class="lb-wins-label">${board === 'world' ? 'Stages' : 'Wins'}</div>
        </div>
        ${board === 'world' ? '<div class="lt-l"></div><div class="lt-p"></div>' : ''}
      </div>`;
    }).join('');

    // Delegate row taps → open the per-player best-scores card. Attached once;
    // the #lbWorld element persists across innerHTML re-renders.
    if (!el.__lbTapBound) {
      el.__lbTapBound = true;
      el.addEventListener('click', (e) => {
        const row = e.target.closest('.lb-row-tap');
        if (!row || !row.dataset.uid) return;
        // The full profile (rank, record, best scores, recent matches) when it
        // is loaded; the small best-scores card otherwise.
        const r = rowByUid[row.dataset.uid];
        if (r && window.YumBoard && typeof window.YumBoard.profile === 'function') {
          window.YumBoard.profile(r.uid, { name: r.name, avatar: r.avatar });
        } else {
          showPlayerDetail(row.dataset.uid);
        }
      });
    }
  }

  // ── Per-player detail card (best score in each mode) ─────────────
  function fmtBest(v) { return num(v) > 0 ? String(num(v)) : '—'; }

  function ensureDetailStyles() {
    if (document.getElementById('lbPlayerDetailStyles')) return;
    const s = document.createElement('style');
    s.id = 'lbPlayerDetailStyles';
    s.textContent = `
      .lb-row-tap { cursor: pointer; transition: background 0.12s; }
      .lb-row-tap:hover, .lb-row-tap:focus { background: rgba(255,255,255,0.06); outline: none; }
      #lbPlayerDetail {
        position: fixed; inset: 0; z-index: 10000;
        background: rgba(0,0,0,0.72);
        display: none; align-items: center; justify-content: center; padding: 20px;
      }
      #lbPlayerDetail.show { display: flex; }
      .lbpd-card {
        position: relative;
        background: linear-gradient(145deg, var(--card,#1a1a3e), #14143a);
        border: 1px solid rgba(78,205,196,0.35);
        border-radius: 20px; padding: 22px 20px 18px;
        width: min(90vw, 340px); color: var(--white,#fff);
        font-family: Nunito, sans-serif;
        box-shadow: 0 22px 70px rgba(0,0,0,0.6);
      }
      .lbpd-close {
        position: absolute; top: 10px; right: 10px;
        background: rgba(255,255,255,0.08); border: none; color: var(--muted,#aab);
        width: 30px; height: 30px; border-radius: 50%; cursor: pointer;
      }
      .lbpd-head { display: flex; align-items: center; gap: 12px; margin-bottom: 16px; }
      .lbpd-av { width: 46px; height: 46px; flex-shrink: 0; }
      .lbpd-av .ya-die, .lbpd-av svg, .lbpd-av img, .lbpd-av .ya-initials { width: 46px !important; height: 46px !important; border-radius: 12px; }
      .lbpd-name { font-family: 'Bebas Neue', cursive; font-size: 1.4rem; letter-spacing: 1.5px; color: var(--gold,#f5a623); }
      .lbpd-label { font-size: 0.7rem; letter-spacing: 2px; text-transform: uppercase; color: var(--muted,#aab); margin-bottom: 8px; font-weight: 800; }
      .lbpd-rows { display: flex; flex-direction: column; gap: 8px; }
      .lbpd-r {
        display: flex; align-items: center; justify-content: space-between;
        background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.07);
        border-radius: 12px; padding: 10px 14px;
      }
      .lbpd-m { display: inline-flex; align-items: center; gap: 8px; font-weight: 800; font-size: 0.9rem; }
      .lbpd-v { font-family: 'Bebas Neue', cursive; font-size: 1.5rem; letter-spacing: 1px; color: var(--green,#4ecdc4); }
      .lbpd-wins { text-align: center; font-size: 0.72rem; color: var(--muted,#aab); margin-top: 14px; letter-spacing: 0.5px; }
    `;
    document.head.appendChild(s);
  }

  function showPlayerDetail(playerUid) {
    const r = rowByUid[playerUid];
    if (!r) return;
    ensureDetailStyles();
    let ov = document.getElementById('lbPlayerDetail');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'lbPlayerDetail';
      ov.addEventListener('click', (e) => { if (e.target === ov) ov.classList.remove('show'); });
      document.body.appendChild(ov);
    }
    const meUid = currentUid();
    const isMe = meUid && r.uid === meUid;
    ov.innerHTML =
      '<div class="lbpd-card">' +
        '<button class="lbpd-close" type="button" aria-label="Close"><i class="icn icn-close"></i></button>' +
        '<div class="lbpd-head">' +
          '<div class="lbpd-av">' + avatarMarkup(r.avatar, r.name, isMe) + '</div>' +
          '<div class="lbpd-name">' + esc(r.name) + (isMe ? ' (you)' : '') + '</div>' +
        '</div>' +
        '<div class="lbpd-label">Best score by mode</div>' +
        '<div class="lbpd-rows">' +
          '<div class="lbpd-r"><span class="lbpd-m"><i class="icn icn-gamepad"></i> Classic</span><span class="lbpd-v">' + fmtBest(r.bestClassic) + '</span></div>' +
          '<div class="lbpd-r"><span class="lbpd-m"><i class="icn icn-bolt"></i> Power-Up</span><span class="lbpd-v">' + fmtBest(r.bestPowerup) + '</span></div>' +
          '<div class="lbpd-r"><span class="lbpd-m"><i class="icn icn-trophy"></i> Mega Yam</span><span class="lbpd-v">' + fmtBest(r.bestMegayam) + '</span></div>' +
        '</div>' +
        '<div class="lbpd-wins">' + num(r.onlineWins) + ' online · ' + num(r.botWins) + ' vs-bot wins</div>' +
      '</div>';
    ov.querySelector('.lbpd-close').addEventListener('click', () => ov.classList.remove('show'));
    ov.classList.add('show');
  }

  function refreshWorld() {
    worldLoading = true;
    renderWorld();
    fetchWorld().then(rows => {
      worldRows = rows;
      worldLoading = false;
      renderWorld();
    });
  }

  // Ask the server (once per visit) to confirm account rows written before
  // the board went accounts-only and to clear leftover guest rows; reload the
  // list if that changed anything.
  let tidied = false;
  function tidyBoard() {
    if (tidied || !window.YumCloud || typeof window.YumCloud.leaderboardSweep !== 'function') return;
    tidied = true;
    Promise.resolve().then(() => window.YumCloud.leaderboardSweep()).then(r => {
      if (r && (r.kept || r.removed)) refreshWorld();
    }).catch(() => { tidied = false; });
  }

  function openLeaderboard() {
    injectStyles();
    buildOverlay();
    // Make sure our own latest totals are on the board before we read it.
    syncToFirebase(loadStats());
    renderTabs();
    renderMyStats();
    refreshWorld();
    tidyBoard();
    const ov = document.getElementById('leaderboardOverlay');
    if (ov) ov.classList.add('show');
  }

  function closeLeaderboard() {
    const ov = document.getElementById('leaderboardOverlay');
    if (ov) ov.classList.remove('show');
  }

  window.openLeaderboard = openLeaderboard;
  window.closeLeaderboard = closeLeaderboard;

  // ── hook game-over to record results ─────────────────────────────
  function installGameOverHook() {
    if (typeof window.showGameOver !== 'function') return false;
    if (window.showGameOver.__leaderboardPatched) return true;
    const orig = window.showGameOver;
    const patched = function(players) {
      const r = orig.apply(this, arguments);
      try {
        if (Array.isArray(players) && players.length) {
          const me = players.find(p => p.isMe);
          const opps = players.filter(p => !p.isMe);
          const isBot = (typeof botMode !== 'undefined' && botMode === true);
          const isOnline = (typeof mpMode !== 'undefined' && mpMode === true) && opps.length > 0;
          if (me && (isBot || isOnline)) {
            const maxScore = players.reduce((m, p) => Math.max(m, p.score || 0), 0);
            const iWon = (me.score || 0) >= maxScore; // ties count as a win
            let gameMode = 'classic';
            try {
              if (typeof powerupMode !== 'undefined' && powerupMode) gameMode = 'powerup';
              else if (window.megaYamMode) gameMode = 'megayam';
            } catch (e) {}
            // Read before recordResult: Yam World clears its flag on game over.
            const wasWorld = !!window.yamWorldActive;
            recordResult(isBot ? 'bot' : 'online', iWon, me.score || 0, gameMode);
            try { logFinished(isBot, wasWorld ? 'world' : gameMode, me, opps, iWon); } catch (e) {}
          }
        }
      } catch(e) { console.warn('Leaderboard record failed:', e); }
      return r;
    };
    patched.__leaderboardPatched = true;
    window.showGameOver = patched;
    return true;
  }

  // showGameOver is also wrapped by achievements.js; retry until it exists
  // so we layer on top of whatever is current.
  (function waitForGameOver() {
    if (installGameOverHook()) return;
    let tries = 0;
    const t = setInterval(() => {
      if (installGameOverHook() || ++tries > 40) clearInterval(t);
    }, 250);
  })();

  // Publish identity/totals shortly after auth settles.
  if (window.firebaseAuthReady && typeof window.firebaseAuthReady.then === 'function') {
    window.firebaseAuthReady.then(() => setTimeout(syncOnce, 1200)).catch(() => {});
  } else {
    setTimeout(syncOnce, 2500);
  }

  // ── public API (used by matchmaking to show an opponent's record) ────────
  function fetchPlayerRow(uid) {
    const ref = leaderboardRef();
    if (!ref || !uid) return Promise.resolve(null);
    return ref.child(uid).once('value')
      .then(snap => snap.val() || null)
      .catch(() => null);
  }
  // Map a room/matchmaking mode ('normal'|'powerup'|'megayam') to the
  // leaderboard's per-mode key prefix ('classic'|'powerup'|'megayam').
  function modeKey(roomMode) {
    return roomMode === 'powerup' ? 'powerup'
         : roomMode === 'megayam' ? 'megayam'
         : 'classic';
  }
  // Returns {wins, losses, rate} for a leaderboard row. Uses the OVERALL online
  // record — the same numbers as the World Ranking — so the matchmaking line is
  // always consistent with the leaderboard. (Per-mode counters are still tracked
  // for later use, but they only started accruing recently and stay sparse, so
  // reading them made the matchmaking line look "reset" next to the full totals.)
  function modeRecord(row, _roomMode) {
    const wins   = num(row && row.onlineWins);
    const losses = num(row && row.onlineLosses);
    return { wins, losses, rate: winRate(wins, losses) };
  }
  // My own overall online record, straight from local stats (no fetch).
  function myRecord(_roomMode) {
    const stats = loadStats();
    const wins   = num(stats.onlineWins);
    const losses = num(stats.onlineLosses);
    return { wins, losses, rate: winRate(wins, losses) };
  }
  window.YumLeaderboard = Object.assign(window.YumLeaderboard || {}, {
    getPlayerStats: fetchPlayerRow,
    winRate: winRate,
    modeKey: modeKey,
    modeRecord: modeRecord,
    getMyRecord: myRecord
  });
})();
