// ─── LOGIN FEATURE FINALIZER ────────────────────────────────────────
// Final compatibility layer. Owns the logged-in menu buttons and restores
// the upgraded multiplayer lobby actions without loading the old reward UI.

(function() {
  const PROFILE_KEY = 'yum_google_profile';
  const ACTIVE_KEY = 'yum_active_dice_skin';
  const OWNED_KEY = 'yum_store_owned_skins';
  const COLOR_KEY = 'yum_custom_dice_color';

  const PALETTE = [
    ['white', '#f8f8f8', '#111'], ['red', '#ef4444', '#fff'], ['orange', '#f97316', '#fff'],
    ['gold', '#f5a623', '#251400'], ['green', '#22c55e', '#07130a'], ['teal', '#14b8a6', '#031817'],
    ['blue', '#3b82f6', '#fff'], ['purple', '#8b5cf6', '#fff'], ['pink', '#ec4899', '#fff'], ['black', '#111827', '#fff']
  ];
  const DOT_FACES = ['⚀','⚁','⚂','⚃','⚄','⚅'];
  const SKINS = [
    { id:'gold', name:'Gold Dice', cost:5, style:'background:linear-gradient(135deg,#fff7cc,#f5a623);color:#251400' },
    { id:'neon', name:'Neon Dice', cost:8, style:'background:#101827;color:#4ecdc4;border:1px solid rgba(78,205,196,.6)' },
    { id:'ice', name:'Ice Dice', cost:10, style:'background:linear-gradient(135deg,#e0f7ff,#8fd8ff);color:#06283d' },
    { id:'fire', name:'Fire Dice', cost:15, style:'background:linear-gradient(135deg,#ffd166,#e94560);color:#180004' },
    { id:'galaxy', name:'Galaxy Dice', cost:25, style:'background:radial-gradient(circle at 30% 20%,#a855f7,#0f172a 68%);color:#f8fafc;border:1px solid rgba(168,85,247,.7)' },
    { id:'emerald', name:'Emerald Dice', cost:40, style:'background:linear-gradient(135deg,#10b981,#064e3b);color:#ecfdf5;border:1px solid rgba(16,185,129,.7)' },
    { id:'ruby', name:'Ruby Dice', cost:60, style:'background:linear-gradient(135deg,#ff4d6d,#7f1d1d);color:#fff1f3;border:1px solid rgba(244,63,94,.7)' },
    { id:'sapphire', name:'Sapphire Dice', cost:90, style:'background:linear-gradient(135deg,#3b82f6,#1e3a8a);color:#dbeafe;border:1px solid rgba(96,165,250,.7)' },
    { id:'sunset', name:'Sunset Dice', cost:130, style:'background:linear-gradient(135deg,#f97316,#ec4899);color:#fff7ed' },
    { id:'aurora', name:'Aurora Dice', cost:175, style:'background:linear-gradient(135deg,#22d3ee,#a855f7,#10b981);color:#f0fdfa;border:1px solid rgba(167,139,250,.6)' },
    { id:'obsidian', name:'Obsidian Dice', cost:225, style:'background:linear-gradient(135deg,#0f172a,#000);color:#94a3b8;border:1px solid rgba(148,163,184,.5)' },
    { id:'phantom', name:'Phantom Dice', cost:300, style:'background:radial-gradient(circle,#cbd5e1,#475569 70%);color:#f1f5f9;border:1px solid rgba(203,213,225,.5)' },
    { id:'toxic', name:'Toxic Dice', cost:400, style:'background:linear-gradient(135deg,#84cc16,#365314);color:#f7fee7;box-shadow:inset 0 0 8px rgba(132,204,22,.5)' },
    { id:'lava', name:'Lava Dice', cost:525, style:'background:radial-gradient(circle at 30% 30%,#fde047,#dc2626 60%,#7f1d1d);color:#fef9c3' },
    { id:'frost', name:'Frost Dice', cost:700, style:'background:linear-gradient(135deg,#f0f9ff,#0ea5e9);color:#082f49;border:1px solid rgba(125,211,252,.8)' },
    { id:'royal', name:'Royal Dice', cost:900, style:'background:linear-gradient(135deg,#fbbf24,#7c3aed);color:#fef3c7;border:1px solid rgba(251,191,36,.7)' },
    { id:'cosmic', name:'Cosmic Dice', cost:1150, style:'background:radial-gradient(circle at 25% 25%,#fbbf24 0%,#1e1b4b 35%,#000 80%);color:#fef3c7;border:1px solid rgba(168,85,247,.6)' },
    { id:'dragon', name:'Dragon Dice', cost:1450, style:'background:linear-gradient(135deg,#dc2626,#000,#dc2626);color:#fde047;border:1px solid rgba(220,38,38,.8);box-shadow:inset 0 0 10px rgba(220,38,38,.4)' },
    { id:'mythic', name:'Mythic Dice', cost:1750, style:'background:conic-gradient(from 45deg,#a855f7,#22d3ee,#fbbf24,#ec4899,#a855f7);color:#fff;border:1px solid rgba(255,255,255,.6)' },
    { id:'diamond', name:'Diamond Dice', cost:2000, style:'background:linear-gradient(135deg,#e0f7ff,#fff,#fce7f3,#dbeafe,#fff);color:#0f172a;border:1px solid rgba(255,255,255,.8);box-shadow:0 0 18px rgba(255,255,255,.55)' },
    // ── ELITE tier: a heartbeat halo pulses around these dice (halo = "r,g,b") ──
    { id:'celestial', name:'Celestial Dice', cost:2500, halo:'129,140,248', style:'background:linear-gradient(135deg,#38bdf8,#818cf8,#c084fc);color:#f0f9ff;border:1px solid rgba(129,140,248,.7)' },
    { id:'inferno', name:'Inferno Dice', cost:3000, halo:'249,115,22', style:'background:radial-gradient(circle at 30% 30%,#fde047,#f97316 45%,#7f1d1d);color:#fff7ed;border:1px solid rgba(249,115,22,.7)' },
    { id:'venom', name:'Venom Dice', cost:3500, halo:'132,204,22', style:'background:linear-gradient(135deg,#a3e635,#166534,#052e16);color:#f7fee7;border:1px solid rgba(132,204,22,.7)' },
    { id:'eclipse', name:'Eclipse Dice', cost:4000, halo:'250,204,21', style:'background:radial-gradient(circle at 50% 42%,#334155 0%,#0b1120 62%,#000 100%);color:#fde68a;border:1px solid rgba(250,204,21,.6)' },
    { id:'prism', name:'Prism Dice', cost:5000, halo:'236,72,153', style:'background:conic-gradient(from 0deg,#f87171,#fbbf24,#a3e635,#22d3ee,#a78bfa,#f472b6,#f87171);color:#1f1147;border:1px solid rgba(255,255,255,.7)' },
    { id:'blaze', name:'Blaze Dice', cost:6500, fx:true, style:'background:radial-gradient(circle at 50% 100%,#fde047,#f97316 40%,#7f1d1d 80%);color:#fff7d6;border:1px solid rgba(255,170,60,.85)' },
    { id:'storm', name:'Storm Dice', cost:8000, fx:true, style:'background:linear-gradient(160deg,#334a78,#17223f 50%,#080d1c);color:#eaf6ff;border:1px solid rgba(125,211,252,.8)' },
    { id:'plasma', name:'Plasma Dice', cost:10000, fx:true, style:'background:linear-gradient(115deg,#ff2bd6,#7c3aed,#22d3ee);color:#fff;border:1px solid rgba(240,171,252,.85)' },
    { id:'vortex', name:'Vortex Dice', cost:12500, fx:true, style:'background:conic-gradient(#05010d,#6d28d9,#f0abfc,#1e1b4b,#05010d);color:#fdf4ff;border:1px solid rgba(192,132,252,.85)' }
  ];

  function loadJSON(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback)); }
    catch(e) { return fallback; }
  }
  function saveJSON(key, value) { localStorage.setItem(key, JSON.stringify(value)); }
  function isLoggedIn() {
    // Any real account profile (Apple/email/Google all store type 'google') OR a
    // live Firebase session (device/guest users still have a uid). The purchase
    // server only requires a Firebase auth session — credits are deducted there —
    // so don't gate the store on Google specifically.
    const p = loadJSON(PROFILE_KEY, null);
    if (p && (p.uid || p.email)) return true;
    try {
      if (window.firebase && firebase.auth && firebase.auth().currentUser) return true;
    } catch (e) {}
    return false;
  }
  function credits() {
    return isLoggedIn() && typeof window.getYumCredits === 'function' ? window.getYumCredits() : 0;
  }
  function spend(amount, reason) {
    return typeof window.spendYumCredits === 'function' && window.spendYumCredits(amount, reason);
  }
  function owned() {
    const list = loadJSON(OWNED_KEY, ['classic']);
    if (!list.includes('classic')) list.push('classic');
    return [...new Set(list)];
  }
  function setOwned(list) { saveJSON(OWNED_KEY, [...new Set(['classic', ...list])]); }
  function activeSkin() { return localStorage.getItem(ACTIVE_KEY) || 'classic'; }
  function colorPair() {
    const saved = localStorage.getItem(COLOR_KEY) || '#f8f8f8';
    return PALETTE.find(p => p[1].toLowerCase() === saved.toLowerCase()) || PALETTE[0];
  }
  function toast(msg) { if (window.showToast) showToast(msg); }

  function injectStyles() {
    if (document.getElementById('loginFeatureFinalizerStyles')) return;
    const s = document.createElement('style');
    s.id = 'loginFeatureFinalizerStyles';
    s.textContent = `
      #skinStoreUpgradeOverlay.final-store{z-index:995}
      .ssu-wallet-note{color:var(--muted);font-size:.72rem;font-weight:900;margin-top:2px}
      .ssu-login-lock{padding:16px;text-align:center;color:var(--muted);font-weight:900}
      .ssu-preview span{font-family:Arial, sans-serif}
      /* Heartbeat halo on the ELITE skin preview swatches (--halo = "r,g,b"). */
      .ssu-preview span.ssu-preview-halo{animation:ssuHeartbeat 1.5s ease-in-out infinite}
      @keyframes ssuHeartbeat{
        0%{box-shadow:0 0 0 0 rgba(var(--halo),.6),0 0 6px 1px rgba(var(--halo),.4)}
        12%{box-shadow:0 0 0 3px rgba(var(--halo),0),0 0 11px 2px rgba(var(--halo),.55)}
        24%{box-shadow:0 0 0 1px rgba(var(--halo),.5),0 0 7px 1px rgba(var(--halo),.4)}
        38%{box-shadow:0 0 0 5px rgba(var(--halo),0),0 0 14px 3px rgba(var(--halo),.6)}
        58%,100%{box-shadow:0 0 0 0 rgba(var(--halo),0),0 0 6px 1px rgba(var(--halo),.35)}
      }
      @media (prefers-reduced-motion: reduce){ .ssu-preview span.ssu-preview-halo{animation:none} }
      .yum-hidden-when-logged-out{display:none!important}
      .waiting-upgrade-card{width:min(420px,92vw);border:1px solid rgba(255,255,255,.10);background:rgba(255,255,255,.055);border-radius:18px;padding:12px;margin:12px 0 8px}
      .waiting-upgrade-title{color:var(--gold);font-family:'Bebas Neue',cursive;letter-spacing:2px;font-size:1.1rem;margin-bottom:8px;text-align:left}
      .wup-player{display:flex;align-items:center;gap:9px;background:rgba(0,0,0,.18);border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:9px 10px;margin-top:7px}
      .wup-avatar{width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,var(--accent),var(--gold));color:#111;font-weight:1000;overflow:hidden}
      .wup-avatar svg, .wup-avatar img{width:100%;height:100%;display:block;border-radius:inherit;object-fit:cover}
      .wup-avatar:has(svg), .wup-avatar:has(img){background:rgba(0,0,0,0.35)}
      .wup-info{flex:1;min-width:0;text-align:left}.wup-name{color:var(--white);font-weight:1000;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.wup-meta{color:var(--muted);font-size:.64rem;font-weight:900;margin-top:1px}
      .wup-badge{border-radius:999px;padding:4px 8px;font-size:.6rem;font-weight:1000;letter-spacing:.6px;border:1px solid rgba(245,166,35,.36);color:var(--gold);background:rgba(245,166,35,.10)}
      .wup-badge.ready{border-color:rgba(78,205,196,.4);color:var(--green);background:rgba(78,205,196,.10)}
      .wup-actions{display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:10px}.wup-btn{border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.08);color:var(--white);border-radius:999px;padding:8px 11px;font-family:Nunito,sans-serif;font-weight:900;letter-spacing:.5px;cursor:pointer}
      .wup-btn.ready{border-color:rgba(78,205,196,.34);color:var(--green);background:rgba(78,205,196,.10)}.wup-btn.share{border-color:rgba(245,166,35,.4);color:var(--gold);background:rgba(245,166,35,.11)}
    `;
    document.head.appendChild(s);
  }

  function applyClassicColor(bg) {
    const p = PALETTE.find(x => x[1].toLowerCase() === String(bg).toLowerCase()) || PALETTE[0];
    localStorage.setItem(COLOR_KEY, p[1]);
    localStorage.setItem(ACTIVE_KEY, 'classic');
    document.documentElement.style.setProperty('--yum-custom-die-bg', p[1]);
    document.documentElement.style.setProperty('--yum-custom-die-fg', p[2]);
    try { if (typeof renderDice === 'function') renderDice(false); } catch(e) {}
  }

  window.setClassicDiceColor = function(bg) { applyClassicColor(bg); renderFinalSkinStore(); };

  window.equipSkin = function(id) {
    if (id !== 'classic' && !owned().includes(id)) return;
    localStorage.setItem(ACTIVE_KEY, id);
    const skinClasses = ['skin-classic', ...SKINS.map(s => `skin-${s.id}`)];
    document.body.classList.remove(...skinClasses);
    document.body.classList.add(id === 'classic' ? 'skin-classic' : `skin-${id}`);
    try { if (typeof renderDice === 'function') renderDice(false); } catch(e) {}
    renderFinalSkinStore();
    toast(id === 'classic' ? 'Original dice equipped' : 'Skin equipped');
  };

  window.buySkin = async function(id) {
    if (!isLoggedIn()) return toast('Sign in to use the Skin Store');
    const skin = SKINS.find(s => s.id === id);
    if (!skin) return toast('Open the Skin Store to browse available skins');
    const list = owned();
    if (list.includes(id)) return window.equipSkin(id);
    // Reconcile with the server wallet before judging affordability. The local
    // mirror can read high (spent elsewhere, or a legacy balance the server
    // never had), which would fire a purchase the server rejects and surface a
    // confusing "not enough credits" after the tap. Hydrating first means the
    // check matches what the server will actually allow.
    if (typeof window.hydrateYumCreditsFromFirebase === 'function') {
      try { await window.hydrateYumCreditsFromFirebase(); } catch (e) {}
    }
    if (credits() < skin.cost) {
      renderFinalSkinStore();
      return toast(`Need ${skin.cost} credits`);
    }

    if (!window.YumCloud || typeof window.YumCloud.purchaseSkin !== 'function') {
      return toast('Store unavailable. Reload and try again');
    }
    try {
      const resp = await window.YumCloud.purchaseSkin({ skinId: id });
      // The server returns the authoritative post-purchase wallet. Apply it
      // immediately so the deducted balance shows even if the follow-up
      // hydrate is skipped or races, which previously let credits never drop.
      if (resp && typeof window.applyYumCreditWallet === 'function') {
        window.applyYumCreditWallet({ credits: resp.credits, earned: resp.earned, spent: resp.spent });
      }
    } catch (err) {
      const msg = String((err && err.message) || '');
      if (/already owned/i.test(msg)) {
        // Already paid for on another device — unlock locally, no charge.
        list.push(id);
        setOwned(list);
        window.equipSkin(id);
        return;
      }
      // Any other failure (insufficient credits, network) must NOT unlock the
      // skin. Re-sync so a stale local balance stops offering a purchase the
      // server will keep rejecting.
      if (typeof window.hydrateYumCreditsFromFirebase === 'function') {
        try { await window.hydrateYumCreditsFromFirebase(); } catch (e) {}
      }
      return toast('Not enough credits for this skin');
    }
    if (typeof window.hydrateYumCreditsFromFirebase === 'function') {
      try { await window.hydrateYumCreditsFromFirebase(); } catch (e) {}
    }
    list.push(id);
    setOwned(list);
    window.equipSkin(id);
    toast(`${skin.name} unlocked!`);
  };

  function ensureStoreOverlay() {
    let overlay = document.getElementById('skinStoreUpgradeOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'skinStoreUpgradeOverlay';
      document.body.appendChild(overlay);
    }
    overlay.classList.add('final-store');
    overlay.onclick = e => { if (e.target === overlay) window.closeSkinStore(); };
    return overlay;
  }

  function renderFinalSkinStore() {
    injectStyles();
    const overlay = ensureStoreOverlay();
    const loggedIn = isLoggedIn();
    const c = loggedIn ? credits() : 0;
    const list = owned();
    const active = activeSkin();
    const walletBlock = loggedIn
      ? `<div class="ssu-credit"><div><div class="ssu-small">Your credit wallet</div><div class="ssu-wallet-note">Earn credits from Daily Bonus and Daily Challenge</div></div><div class="ssu-credit-num" id="ssuCredits">${c}</div></div>`
      : '';
    let premiumSection;
    if (!loggedIn) {
      premiumSection = `<div class="ssu-section"><div class="ssu-section-title">PREMIUM CREDIT SKINS</div><div class="ssu-login-lock">Sign in with Google to unlock premium skins, Daily Bonus, and Daily Challenge credits.</div></div>`;
    } else {
      const skins = SKINS.map(skin => {
        const isOwned = list.includes(skin.id);
        const isActive = active === skin.id;
        const haloCls = skin.halo ? ' ssu-preview-halo' : '';
        const haloVar = skin.halo ? `;--halo:${skin.halo}` : '';
        const preview = DOT_FACES.map(face => `<span class="ssu-preview-die${haloCls}" style="${skin.style}${haloVar}">${face}</span>`).join('');
        let action = '';
        if (isActive) action = `<button class="ssu-action active" disabled><i class="icn icn-check"></i> EQUIPPED</button>`;
        else if (isOwned) action = `<button class="ssu-action" onclick="equipSkin('${skin.id}')">EQUIP</button>`;
        else if (c >= skin.cost) action = `<button class="ssu-action" onclick="buySkin('${skin.id}')">UNLOCK · ${skin.cost} CREDITS</button>`;
        else action = `<button class="ssu-action locked" disabled>LOCKED · NEED ${skin.cost} CREDITS</button>`;
        return `<div class="ssu-card ${isActive ? 'active' : ''}"><div class="ssu-card-top"><div class="ssu-name">${skin.name}</div><div class="ssu-cost">${skin.cost} credits</div></div><div class="ssu-preview">${preview}</div>${action}</div>`;
      }).join('');
      premiumSection = `<div class="ssu-section"><div class="ssu-section-title">PREMIUM CREDIT SKINS</div><div class="ssu-skins">${skins}</div></div>`;
    }
    overlay.innerHTML = `<div class="ssu-sheet"><div class="ssu-head"><div class="ssu-title"><i class="icn icn-palette"></i> SKIN STORE</div><button class="ssu-close" onclick="closeSkinStore()"><i class="icn icn-close"></i></button></div>${walletBlock}<div id="ssuContent">${premiumSection}</div></div>`;
  }

  window.openSkinStore = function() {
    renderFinalSkinStore();
    ensureStoreOverlay().classList.add('open');
    // Pull the authoritative wallet before the player can act. The local mirror
    // can sit stale-high — credits spent on another device, or a legacy balance
    // the server never recorded — which would otherwise show an UNLOCK button
    // the server then rejects with "not enough credits". Re-render once the true
    // balance lands so the store only ever offers buys the server will honor.
    if (typeof window.hydrateYumCreditsFromFirebase === 'function') {
      Promise.resolve(window.hydrateYumCreditsFromFirebase())
        .then(() => renderFinalSkinStore())
        .catch(() => {});
    }
  };
  window.closeSkinStore = function() { const overlay = document.getElementById('skinStoreUpgradeOverlay'); if (overlay) overlay.classList.remove('open'); };

  // The daily bonus claim is owned by daily-bonus-challenge-overlay.js, which
  // hydrates the streak from Firebase before awarding. Always route the menu
  // button through the overlay so we can never write the wrong streak from
  // stale localStorage.
  const finalClaimDaily = function() {
    if (!isLoggedIn()) return toast('Sign in with Google to claim daily bonus');
    if (typeof window.openDailyReward === 'function') return window.openDailyReward();
  };

  // The three lobby buttons (Skin Store / Daily Bonus / Daily Challenge) are
  // replaced by a single "Rewards & Store" hub button owned by
  // rewards-store-hub.js. We just ensure any leftover legacy buttons are
  // cleaned up here and close the legacy reward overlay on logout.
  function refreshButtons() {
    ['mainSkinStoreBtn', 'dailyRewardMenuBtn', 'dailyChallengeMenuBtn'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.remove();
    });
    if (!isLoggedIn()) {
      const rewardOverlay = document.getElementById('dailyRewardOverlay');
      if (rewardOverlay) rewardOverlay.classList.remove('open');
    }
  }

  function getPlayers() { try { return allPlayers || {}; } catch(e) { return {}; } }
  function myId() { try { return playerId || ''; } catch(e) { return ''; } }
  function hostId() {
    const players = getPlayers();
    const entries = Object.entries(players).sort((a, b) => (a[1].joined || 0) - (b[1].joined || 0));
    return entries[0] ? entries[0][0] : '';
  }
  function currentReady() {
    try { const id = myId(); return !!(id && getPlayers()[id] && getPlayers()[id].ready); }
    catch(e) { return false; }
  }

  window.toggleLobbyReady = function() {
    try { if (!roomRef || !myId()) return; roomRef.child('players/' + myId() + '/ready').set(!currentReady()); }
    catch(e) {}
  };

  window.copyRoomCodeUpgrade = async function() {
    let code = '';
    const display = document.getElementById('displayCode');
    if (display) code = display.textContent.trim();
    if (!code || code.includes('-')) return;
    try { await navigator.clipboard.writeText(code); toast('Room code copied'); }
    catch(e) { toast(code); }
  };

  function renderWaitingUpgrade() {
    const wait = document.getElementById('waitingOverlay');
    if (!wait || wait.style.display === 'none') return;
    let card = document.getElementById('waitingUpgradeCard');
    if (!card) {
      card = document.createElement('div');
      card.id = 'waitingUpgradeCard';
      card.className = 'waiting-upgrade-card';
      const playersEl = document.getElementById('waitingPlayers');
      if (playersEl) playersEl.insertAdjacentElement('afterend', card);
      else wait.appendChild(card);
    }
    const players = getPlayers();
    const hId = hostId();
    const esc = (window.escapeHtml || function(s){ return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); });
    const rows = Object.entries(players).sort((a, b) => (a[1].joined || 0) - (b[1].joined || 0)).map(([id, p]) => {
      const initial = esc(String(p.name || '?').charAt(0).toUpperCase());
      const isHost = id === hId;
      const isMe = id === myId();
      const ready = !!p.ready;
      let avatarHtml = initial;
      if (window.YumAvatars) {
        if (isMe) {
          avatarHtml = window.YumAvatars.markupForProfile();
        } else if (p.avatar) {
          avatarHtml = window.YumAvatars.markup(p.avatar, p.name);
        }
      }
      return `<div class="wup-player"><div class="wup-avatar">${avatarHtml}</div><div class="wup-info"><div class="wup-name">${esc(p.name || 'Player')}${isMe ? ' · You' : ''}</div><div class="wup-meta">${isHost ? 'Host' : 'Guest'} · ${ready ? 'Ready' : 'Not ready'}</div></div><div class="wup-badge ${ready ? 'ready' : ''}">${isHost ? 'HOST' : ready ? 'READY' : 'WAIT'}</div></div>`;
    }).join('') || '<div class="ssu-small">Waiting for players…</div>';
    card.innerHTML = `<div class="waiting-upgrade-title">LOBBY PLAYERS</div>${rows}<div class="wup-actions"><button class="wup-btn ready" onclick="toggleLobbyReady()">${currentReady() ? '<i class="icn icn-check"></i> Ready' : 'Mark Ready'}</button><button class="wup-btn" onclick="copyRoomCodeUpgrade()"><i class="icn icn-clipboard"></i> Copy Code</button><button class="wup-btn share" onclick="shareLobby()"><i class="icn icn-handshake"></i> Share Lobby</button></div>`;
  }

  function patchWaitingRender() {
    ['createGame', 'joinGame', 'startGame'].forEach(name => {
      const original = window[name];
      if (typeof original !== 'function' || original.__finalLobbyPatched) return;
      const patched = function(...args) {
        const result = original.apply(this, args);
        setTimeout(renderWaitingUpgrade, 300);
        return result;
      };
      patched.__finalLobbyPatched = true;
      // Keep the markers of the wrappers underneath, so the scripts that
      // re-check on a timer see their own and do not wrap again.
      Object.keys(original).forEach(function (k) { if (k.indexOf('__') === 0 && !(k in patched)) patched[k] = original[k]; });
      window[name] = patched;
    });
  }

  function listenLobbyPlayers() {
    try {
      if (!roomRef || window.__finalLobbyListening) return;
      window.__finalLobbyListening = true;
      roomRef.child('players').on('value', () => setTimeout(renderWaitingUpgrade, 0));
    } catch(e) {}
  }

  function init() {
    injectStyles();
    window.claimDailyReward = finalClaimDaily;
    window.openDailyReward = finalClaimDaily;
    window.yumRefreshMenuButtons = refreshButtons;
    refreshButtons();
    patchWaitingRender();
    renderWaitingUpgrade();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  setInterval(() => {
    refreshButtons();
    patchWaitingRender();
    renderWaitingUpgrade();
    listenLobbyPlayers();
  }, 700);
})();
