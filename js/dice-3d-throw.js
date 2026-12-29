// 3D dice throw overlay — drag-and-flick gesture, Three.js + cannon-es.
// Exposes window.throw3DDie() → Promise<1-6>. Falls back to random on failure.
//
// Also exposes window.throw3DDice({dice, held, rollsLeft}) which runs a full
// in-overlay roll turn (solo/bot only — multiplayer rolls go through the
// server): the player flicks to roll, taps dice to keep them (they fly to a
// side shelf like the 2D roller), can roll again, and taps a suggested score to
// finish. Resolves with {dice:[5], held:[5], rollsUsed, pick:catId|null,
// skipped}. A legacy throw3DDice(count) call still resolves with a face array.
(function () {
  'use strict';

  let THREE, CANNON;
  let scene, camera, renderer;
  let world, dieBody, dieMesh, floorMesh;
  let dieMats = null;          // single-die face materials (themed by active skin)
  let currentThemeKey = null;  // signature of the skin/colour the textures were built for
  let floorPMat = null, diePMat = null;
  let overlay, canvasEl, statusEl, cancelBtn;
  let rafId = null;
  let lastTime = 0;
  // When nothing is animating, the render loop idles (skips physics + WebGL)
  // so the main thread stays free for DOM button taps. `_wakeUntil` keeps the
  // loop rendering until this timestamp; interactions bump it forward.
  let _wakeUntil = 0;
  function _wakeRender(ms) {
    let t = 0;
    try { t = performance.now(); } catch (_) {}
    const until = t + (ms || 1500);
    if (until > _wakeUntil) _wakeUntil = until;
  }
  let resolveFn = null;
  let dragging = false;
  let throwing = false;
  let pointerSamples = [];
  let lastDragP = null; // previous pointer (x,z) on the drag plane, for tumble-on-drag
  let settleStart = 0;
  let singleRelaxTries = 0;        // leaning-die nudges this throw (who-goes-first roll)
  let singleRestSince = 0;         // when the die was first seen flat and still
  let multiRestSince = 0;          // same, for the turn dice
  let dragPlane;
  let raycaster;
  let pickOffset = { x: 0, z: 0 };

  // ── Multi-die mode state ─────────────────────────────────────────
  // 'single' = drag-and-flick one die (who-goes-first). 'multi' = flick-throw
  // N smaller dice all at once (Pokémon-GO-style swipe). 'spectator' =
  // non-interactive playback of an opponent's throw — meshes are posed from
  // network-streamed transforms, no physics drives them.
  let mode = 'single';
  let _onFrameCb = null, _onOpenCb = null, _onCloseCb = null;
  let _onSpectatorHideCb = null;
  let multiDiceBodies = [];
  let multiDiceMeshes = [];
  let multiThrowing = false;
  let multiReady = false;          // dice are parked, awaiting a flick
  let multiDragging = false;
  let multiPointerSamples = [];
  let multiSettleStart = 0;
  let multiRelaxTries = 0;         // un-stack re-drops performed this throw (capped)
  let multiResolve = null;
  let multiGeom = null;
  let multiMats = null;
  let multiPerDieMats = null;  // per-die material sets when the free colour palette is active
  let multiLanes = [];             // pre-computed {dx,dz} fan offsets per die
  let multiLastDragP = null;
  // Suggestions / kept-shelf state for the in-game multi roll.
  let multiSuggest = false;        // show the "what you can score" strip on settle
  let multiHeldValues = [];        // face values the player is keeping this roll
  let multiSettledResults = null;  // rolled faces after the dice come to rest
  let heldMeshes = [];             // visual-only "kept" dice parked to the side
  let heldTray = null;             // little shelf the kept dice rest on
  let heldGeom = null;
  const HELD_SIZE = 0.5;

  // ── Interactive turn state ───────────────────────────────────────
  // The in-game 3D roll runs the whole turn inside the overlay (solo/bot only —
  // multiplayer rolls go through the server). Five persistent dice live in
  // multiDiceBodies/Meshes; each carries a `_kept` flag. Kept dice park on the
  // side shelf (tap to fly them there) and sit out throws; the rest are flicked.
  let interactiveTurn = false;
  let turnSettled = false;         // dice at rest, awaiting keep / reroll / score
  let turnRollsLeft = 0;           // rolls available when the overlay opened
  let turnRollsUsed = 0;           // physical throws performed this overlay
  let turnPick = null;             // category id the player tapped to score
  let turnResolve = null;          // resolves the interactive-turn promise
  let pendingScoreCat = null;      // category awaiting an in-overlay Confirm
  let yamStrike3D = false;         // running Yam-or-Strike inside the 3D overlay
  let yamStrikeAttempts = 0;       // throws made (1 initial + up to 2 rerolls)
  let luckyPending = false;        // Lucky Dice: awaiting the player to pick a die
  let luckyBody = null;            // the die currently bounce-rerolling (Lucky Dice)
  let luckyValue = 0;              // pre-rolled lucky value (biased to 5/6)
  let luckyStart = 0;              // timestamp the lucky bounce began
  let luckySnapping = false;       // settling the lucky die to its value (block taps)
  let freezePending = false;       // Freeze Dice: awaiting the player to pick a die
  let luckyHalos = [];             // glow rings around the selectable dice (lucky / freeze)
  let flyTweens = [];              // {body, fromP, toP, fromQ, toQ, t, dur, onDone}
  // ── Multiplayer roll state ───────────────────────────────────────
  // In multiplayer the dice values are decided by the server, not physics.
  // The overlay tumbles the dice for show (and broadcasts the tumble to
  // opponents via the stream bridge), then re-faces the in-play dice to the
  // server's authoritative values before resolving. It does NOT own holds or
  // scoring — those stay in the 2D UI.
  let mpRoll = false;              // this overlay is a server-authoritative MP roll
  let mpRollFn = null;             // () => Promise<{dice, roll}> — the server roll
  let mpResolve = null;            // resolves the throw3DDiceMP() promise
  let mpServerResp = null;         // server response once it arrives
  let mpPhysicsSettled = false;    // the tumble has come to rest
  let mpFlicked = false;           // the player has flicked (roll committed)
  let mpFinished = false;          // result delivered / overlay closing
  // ── Multiplayer interactive turn (server-authoritative, solo-style) ──
  // The MP overlay owns the whole turn like solo/bot, but each throw's dice
  // come from the server via authRollFn (not physics), and the dice are steered
  // to rest on those values during the tumble — no post-drop snap. Score-picking
  // works through the same confirmScore3D path solo uses (which routes to the
  // MP-aware 2D confirmScore → server submitScore).
  let authRollFn = null;           // (heldBoolArr) => Promise<{dice:[5], roll}>
  let authTargets = null;          // this throw's authoritative dice, once in
  let authAwaiting = false;        // a server roll is in flight
  let authError = null;            // server roll failed → abort the turn
  let authRollNum = 0;             // latest server roll number (0..3)
  let authFaced = false;           // resting dice re-skinned to server values
  let specFacesApplied = false;    // spectator applied the roller's face values
  let actionsEl = null;            // bottom action row (done)
  let keptEl = null;               // 2D "kept" dice faces shown under the header
  let rerollEl = null;             // floating "Roll again" button on the table
  let scorecardEl = null;          // slide-up scorecard panel (peek / strike a category)
  let bonusEl = null;              // slide-up power-up "bonus" panel (power-up mode only)
  let preBonusEl = null;           // "Use Bonus" button shown before the first throw
  let yamEl = null;                // fireworks + "YAM!" celebration layer over the table
  const TRAY_TOP = 0.16;           // top surface height of the kept shelf
  // SHELF_X depends on WALL_SIDE (declared further down); set after it.

  // Opponent-roll text strip — used by the "who goes first" flow so the
  // player can see what their opponent(s) rolled while throwing their own
  // die. Source of truth lives in first-roll.js; we just render the array.
  let _oppRolls = [];
  function _escOpp(s) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(s);
    return String(s).replace(/[&<>"']/g, c =>
      ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function _renderOppRolls() {
    if (!overlay) return;
    const el = overlay.querySelector('#dice3dOppRolls');
    if (!el) return;
    // In the shared-tray duel an opponent's number appears once their die lands.
    const shown = _oppRolls.filter(r => !duel || !duel.dice.some(d => d.name === r.name && !d.done));
    if (!shown.length) { el.innerHTML = ''; return; }
    el.innerHTML = shown.map(r =>
      '<div class="d3d-opp-item"><span class="d3d-opp-name">' +
      _escOpp(r.name) + '</span> rolled <b>' + (r.val | 0) + '</b></div>'
    ).join('');
  }

  // BoxGeometry material order: [+X, -X, +Y, -Y, +Z, -Z]
  // Standard die: opposite faces sum to 7.
  const FACE_NUMBERS = [1, 6, 2, 5, 3, 4];
  const FACE_KEYS    = ['+X','-X','+Y','-Y','+Z','-Z'];

  const DIE_SIZE = 1.0;
  const DIE_BEVEL = DIE_SIZE * 0.13; // corner/edge radius — gives a soft "casino die" silhouette
  const FLOOR_Y = 0;
  const DRAG_Y = DIE_SIZE; // hover height while dragging

  // Play-area bounds — sized so the die always stays inside the camera's
  // visible footprint on the floor (see initScene for camera/FOV).
  const WALL_FRONT =  2.6;   // wall closest to camera (max +Z)
  const WALL_BACK  = -5.0;   // wall farthest from camera (min -Z)
  const WALL_SIDE  =  2.4;   // ±X side walls
  const DIE_HALF   =  DIE_SIZE / 2;
  // Pointer-drag bounds: keep the die center safely inside the walls.
  const DRAG_X_LIMIT = WALL_SIDE  - DIE_HALF - 0.05;
  const DRAG_Z_MIN   = WALL_BACK  + DIE_HALF + 0.05;
  const DRAG_Z_MAX   = WALL_FRONT - DIE_HALF - 0.05;
  const clamp = (v, lo, hi) => v < lo ? lo : (v > hi ? hi : v);

  // X position of the kept-dice shelf (just inside the left wall). Declared here
  // so it resolves WALL_SIDE without hitting its temporal dead zone.
  const SHELF_X = -(WALL_SIDE - 0.42);

  // ── Sound effects ────────────────────────────────────────────────
  // Reuses the global `soundEnabled` flag and yumSound localStorage key set in
  // app.js so the dice overlay obeys the same mute toggle as the rest of the app.
  let _diceAudioCtx = null;
  let _lastTapTime = 0;
  function diceCtx() {
    if (_diceAudioCtx) return _diceAudioCtx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    _diceAudioCtx = new AC();
    return _diceAudioCtx;
  }
  function soundOn() {
    if (typeof window.soundEnabled === 'boolean') return window.soundEnabled;
    return localStorage.getItem('yumSound') !== 'off';
  }
  function playThrowClatter() {
    if (!soundOn()) return;
    if (typeof SFX !== 'undefined' && typeof SFX.roll === 'function') { SFX.roll(); return; }
    // Fallback if SFX isn't loaded yet
    const ctx = diceCtx(); if (!ctx) return;
    const now = ctx.currentTime;
    for (let i = 0; i < 4; i++) {
      const t = now + i * 0.05;
      const osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(180 + Math.random() * 120, t);
      g.gain.setValueAtTime(0.15, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
      osc.connect(g); g.connect(ctx.destination);
      osc.start(t); osc.stop(t + 0.08);
    }
  }
  function playImpactTap(speed) {
    if (!soundOn()) return;
    const ctx = diceCtx(); if (!ctx) return;
    const now = ctx.currentTime;
    // Throttle so a single step with multiple contact points doesn't stack.
    if (now - _lastTapTime < 0.035) return;
    _lastTapTime = now;
    const vol = Math.min(0.22, 0.05 + speed * 0.018);
    const baseFreq = 160 + Math.random() * 90;
    const osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.5, now + 0.06);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
    osc.connect(g); g.connect(ctx.destination);
    osc.start(now); osc.stop(now + 0.09);
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y,     x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x,     y + h, r);
    ctx.arcTo(x,     y + h, x,     y,     r);
    ctx.arcTo(x,     y,     x + w, y,     r);
    ctx.closePath();
  }

  // Yamio brand palette (mirrors :root vars in css/style.css)
  const BRAND = {
    bg:     '#1a1a2e',
    card:   '#16213e',
    panel:  '#0f3460',
    accent: '#e94560',
    gold:   '#f5a623',
    green:  '#4ecdc4',
    white:  '#f0f0f0'
  };

  // ── Dice-skin → 3D theme ─────────────────────────────────────────
  // The 3D die mirrors whatever skin the player has equipped in the 2D game.
  // The equipped skin id lives in localStorage 'yum_active_dice_skin' and, for
  // the Classic skin, an optional custom face colour in 'yum_custom_dice_color'.
  // A theme is { stops:[[pos,color]…] (face radial gradient), pip, glow? }.
  function _hexRGB(h) {
    h = String(h || '').trim();
    if (h[0] === '#') h = h.slice(1);
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    const n = parseInt(h, 16);
    if (isNaN(n) || h.length < 6) return { r: 248, g: 248, b: 248 };
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  function _toHex(r, g, b) {
    const c = v => ('0' + Math.max(0, Math.min(255, Math.round(v))).toString(16)).slice(-2);
    return '#' + c(r) + c(g) + c(b);
  }
  function _mixHex(a, b, t) {
    const x = _hexRGB(a), y = _hexRGB(b);
    return _toHex(x.r + (y.r - x.r) * t, x.g + (y.g - x.g) * t, x.b + (y.b - x.b) * t);
  }
  const _lighten = (h, t) => _mixHex(h, '#ffffff', t);
  const _darken  = (h, t) => _mixHex(h, '#000000', t);
  function _lum(h) { const { r, g, b } = _hexRGB(h); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; }
  function _rgba(h, a) { const { r, g, b } = _hexRGB(h); return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')'; }
  function _rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0; const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    return { h, s, l };
  }
  function _hslToHex(h, s, l) {
    let r, g, b;
    if (s === 0) { r = g = b = l; }
    else {
      const hue2 = (p, q, t) => {
        if (t < 0) t += 1; if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
      };
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      r = hue2(p, q, h + 1 / 3); g = hue2(p, q, h); b = hue2(p, q, h - 1 / 3);
    }
    return _toHex(r * 255, g * 255, b * 255);
  }
  // Punch up saturation a touch so flat dice read vivid, not washed out.
  function _saturate(hex, amt) {
    const { r, g, b } = _hexRGB(hex);
    const hsl = _rgbToHsl(r, g, b);
    return _hslToHex(hsl.h, Math.min(1, hsl.s * (1 + amt)), hsl.l);
  }
  function _isColoured(hex) {
    try { const c = _hexRGB(hex); return _rgbToHsl(c.r, c.g, c.b).s > 0.2; } catch (_) { return false; }
  }
  // Is this theme a coloured one (as opposed to white / grey / black)?
  function _themeColoured(theme) {
    const st = theme && theme.stops;
    if (!st || !st.length) return false;
    const mid = st[Math.min(st.length - 1, Math.floor(st.length / 2))][1];
    return /^#[0-9a-f]{6}$/i.test(mid) && _isColoured(mid);
  }
  // Coloured dice are finished more matt, with weaker sky reflections, so the
  // white highlights don't bleach the colour. White dice keep the glossy look.
  function tuneDieMaterial(m, theme) {
    if (!m) return;
    const rich = _themeColoured(theme);
    m.roughness = rich ? 0.44 : 0.3;
    m.metalness = 0;
    m.envMapIntensity = rich ? 0.26 : 0.5;
    // Animated skins light their own faces; stepSkinFx() moves that light.
    const fx = !!(theme && theme.fx);
    m.emissiveMap = fx ? m.map : null;
    if (!fx && m.emissive) { m.emissive.setHex(0x000000); m.emissiveIntensity = 1; }
    m.needsUpdate = true;
  }
  // A single base colour expanded into a shaded face gradient + contrasting pip.
  // Holds the true colour across most of the face (only a soft top-left sheen
  // and a darkened rounded edge for depth) so the dice look rich, not pale.
  function _solidTheme(hex, pip) {
    // The face is close to one flat colour: the scene's lights shade the
    // rounded edges and the pip holes, so little is painted in.
    const coloured = _isColoured(hex);
    const base = coloured ? _saturate(hex, 0.2) : _saturate(hex, 0.18);
    return {
      stops: [
        [0,    _lighten(base, coloured ? 0.05 : 0.3)],
        [0.5,  base],
        [1,    _darken(base, coloured ? 0.16 : 0.1)]
      ],
      pip: pip || (_lum(hex) > 0.55 ? '#141414' : '#f8f8f8'),
      _solid: true
    };
  }

  // Premium / gradient skins — explicit stops tuned to match each 2D skin.
  const PREMIUM_THEMES = {
    gold:     { stops: [[0,'#fff7cc'],[0.34,'#ffdd80'],[0.72,'#f5a623'],[1,'#9c6206']], pip:'#2a1500' },
    neon:     { stops: [[0,'#1c2c4a'],[0.5,'#101827'],[1,'#070c16']], pip:'#5fe0d6', glow:'#4ecdc4' },
    ice:      { stops: [[0,'#f2fcff'],[0.4,'#c4ecff'],[1,'#7fcdf2']], pip:'#06283d' },
    fire:     { stops: [[0,'#ffe7a0'],[0.4,'#ffc24a'],[0.74,'#ef5a3a'],[1,'#a01029']], pip:'#250203' },
    galaxy:   { stops: [[0,'#c9a4ff'],[0.4,'#8b48f0'],[0.78,'#251049'],[1,'#0c0a20']], pip:'#f3eeff', glow:'#a855f7' },
    candy:    { stops: [[0,'#fff1f8'],[0.45,'#fbcfe8'],[1,'#f487c0']], pip:'#be185d' },
    ocean:    { stops: [[0,'#1f7fb8'],[0.45,'#0a5f96'],[1,'#072f52']], pip:'#cdeeff' },
    midnight: { stops: [[0,'#2c3a55'],[0.5,'#141d31'],[1,'#020617']], pip:'#9fb0c8', glow:'#64748b' },
    lava:     { stops: [[0,'#ffe55c'],[0.4,'#f59e0b'],[0.72,'#dc2626'],[1,'#6f1414']], pip:'#fff0bd', glow:'#f97316' },
    rosegold: { stops: [[0,'#fff0f5'],[0.45,'#f9b8cc'],[1,'#e58aa0']], pip:'#7d1839' },
    emerald:  { stops: [[0,'#86f2c8'],[0.4,'#10b981'],[1,'#064e3b']], pip:'#eafff6' },
    ruby:     { stops: [[0,'#ff9fb2'],[0.4,'#ff3d60'],[1,'#7a1a1a']], pip:'#fff0f3' },
    sapphire: { stops: [[0,'#a3c7ff'],[0.4,'#3b82f6'],[1,'#1b357f']], pip:'#eef4ff' },
    sunset:   { stops: [[0,'#ffd6a3'],[0.4,'#f97316'],[0.78,'#ec4899'],[1,'#921248']], pip:'#fff6ec' },
    aurora:   { stops: [[0,'#a3f7ff'],[0.34,'#22d3ee'],[0.68,'#a855f7'],[1,'#2f9968']], pip:'#f0fdfa', glow:'#22d3ee' },
    obsidian: { stops: [[0,'#3c4965'],[0.45,'#101a30'],[1,'#000000']], pip:'#aab6c8' },
    phantom:  { stops: [[0,'#f0f3f8'],[0.45,'#cbd5e1'],[1,'#46556b']], pip:'#1f2937', glow:'#cbd5e1' },
    toxic:    { stops: [[0,'#dcfb7e'],[0.4,'#84cc16'],[1,'#33500f']], pip:'#f8ffe6', glow:'#bef264' },
    frost:    { stops: [[0,'#f6fcff'],[0.4,'#aae1ff'],[1,'#0ea5e9']], pip:'#072e47' },
    royal:    { stops: [[0,'#ffe39a'],[0.38,'#fbbf24'],[0.78,'#7c3aed'],[1,'#37106e']], pip:'#fff6d4', glow:'#a855f7' },
    cosmic:   { stops: [[0,'#ffdf94'],[0.3,'#fbbf24'],[0.62,'#1e1b4b'],[1,'#020207']], pip:'#fef3c7', glow:'#a855f7' },
    dragon:   { stops: [[0,'#ff6a6a'],[0.38,'#dc2626'],[0.7,'#1c0303'],[1,'#000000']], pip:'#ffe14d', glow:'#ef4444' },
    mythic:   { stops: [[0,'#b06bff'],[0.33,'#22d3ee'],[0.62,'#fbbf24'],[1,'#ec4899']], pip:'#ffffff', glow:'#ffffff' },
    diamond:  { stops: [[0,'#f5fdff'],[0.4,'#dbeafe'],[0.7,'#ede9fe'],[1,'#aeb8f5']], pip:'#241f5c', glow:'#c7d2fe' },
    celestial:{ stops: [[0,'#bae6fd'],[0.4,'#818cf8'],[0.75,'#c084fc'],[1,'#4c1d95']], pip:'#f0f9ff', glow:'#818cf8' },
    inferno:  { stops: [[0,'#fde047'],[0.4,'#f97316'],[0.75,'#dc2626'],[1,'#7f1d1d']], pip:'#fff7ed', glow:'#f97316' },
    venom:    { stops: [[0,'#bef264'],[0.4,'#65a30d'],[0.75,'#166534'],[1,'#052e16']], pip:'#f7fee7', glow:'#84cc16' },
    eclipse:  { stops: [[0,'#fde68a'],[0.22,'#334155'],[0.62,'#0b1120'],[1,'#000000']], pip:'#fde68a', glow:'#facc15' },
    prism:    { stops: [[0,'#f87171'],[0.3,'#fbbf24'],[0.55,'#22d3ee'],[0.8,'#a78bfa'],[1,'#f472b6']], pip:'#1f1147', glow:'#f472b6' },
    // Animated tier — the faces glow and move while the dice are on the table.
    blaze:    { stops: [[0,'#ffb347'],[0.35,'#e8480c'],[0.75,'#8f1408'],[1,'#2a0705']], pip:'#fff3b0', glow:'#fde047', fx:'blaze' },
    storm:    { stops: [[0,'#4a69a8'],[0.4,'#1c2a4d'],[1,'#060a16']], pip:'#eaf6ff', glow:'#7dd3fc', fx:'storm' },
    plasma:   { stops: [[0,'#ff5be0'],[0.4,'#7c3aed'],[0.75,'#1aa7c9'],[1,'#2a0f66']], pip:'#ffffff', glow:'#f0abfc', fx:'plasma' },
    vortex:   { stops: [[0,'#000000'],[0.25,'#2a0f66'],[0.6,'#6d28d9'],[1,'#05010d']], pip:'#fdf4ff', glow:'#c084fc', fx:'vortex' }
  };
  // Flat colour skins — base colour + pip, expanded into a shaded gradient.
  const SOLID_THEMES = {
    red:    ['#dc2626', '#fff5f5'], blue:  ['#2563eb', '#eef4ff'],
    green:  ['#16a34a', '#effdf3'], purple:['#7c3aed', '#f5efff'],
    orange: ['#ea580c', '#fff4ec'], pink:  ['#db2777', '#fff0f7'],
    black:  ['#1c1c1c', '#eaeaea'], teal:  ['#0d9488', '#eafffb']
  };

  function _activeSkinId() {
    try { return localStorage.getItem('yum_active_dice_skin') || 'classic'; }
    catch (_) { return 'classic'; }
  }
  function _customDieColor() {
    try { return localStorage.getItem('yum_custom_dice_color') || '#f8f8f8'; }
    catch (_) { return '#f8f8f8'; }
  }
  // Identifies the currently-equipped look so we only rebuild textures on change.
  function themeSignature() { return _activeSkinId() + '|' + _customDieColor(); }
  // Resolve the equipped skin to a 3D theme. Classic (the default) honours the
  // custom die colour, which itself defaults to white — so the "original" die
  // is a clean white casino die.
  function resolveDiceTheme() {
    const skin = _activeSkinId();
    if (PREMIUM_THEMES[skin]) return PREMIUM_THEMES[skin];
    if (SOLID_THEMES[skin]) return _solidTheme(SOLID_THEMES[skin][0], SOLID_THEMES[skin][1]);
    return _solidTheme(_customDieColor() || '#f8f8f8');
  }
  // Theme for an explicit skin id (used in spectator mode so an opponent's dice
  // wear *their* equipped skin, not the local player's). Classic/unknown → white.
  function themeForSkin(skinId) {
    if (skinId && PREMIUM_THEMES[skinId]) return PREMIUM_THEMES[skinId];
    if (skinId && SOLID_THEMES[skinId]) return _solidTheme(SOLID_THEMES[skinId][0], SOLID_THEMES[skinId][1]);
    return _solidTheme('#f8f8f8');
  }

  // Rebuild the face textures of the single die + multi dice for the equipped
  // skin. Cheap (six 512² canvases) and only runs when the overlay opens, so a
  // skin change between turns is picked up without reloading the page.
  function applyDiceTheme(force, skinOverride) {
    if (!THREE) return;
    const sig = (skinOverride != null) ? ('opp:' + skinOverride) : themeSignature();
    if (!force && sig === currentThemeKey) return;
    currentThemeKey = sig;
    const theme = (skinOverride != null) ? themeForSkin(skinOverride) : resolveDiceTheme();
    const update = (mats) => {
      if (!mats) return;
      mats.forEach((m, i) => {
        const tex = makeFaceTexture(FACE_NUMBERS[i], theme);
        if (m.map && m.map !== tex) { try { m.map.dispose(); } catch (_) {} }
        m.map = tex;
        tuneDieMaterial(m, theme);
        // Animated skins light their own faces; stepSkinFx() moves that light.
        m.needsUpdate = true;
      });
    };
    update(dieMats);
    update(multiMats);
    currentFx = theme.fx || null;
  }

  // ── Animated skins ──────────────────────────────────────────────
  // Flicker (blaze), lightning flashes (storm), colour flow (plasma) and a slow
  // breathing swirl (vortex), done by driving the faces' own glow every frame.
  let currentFx = null, _fxFlashAt = 0, _fxFlash = 0;
  function stepSkinFx(now) {
    if (!currentFx || !THREE) return;
    const t = now / 1000;
    let r = 1, g = 1, b = 1, k = 0;
    if (currentFx === 'blaze') {
      const f = 0.5 + 0.25 * Math.sin(t * 9.1) + 0.15 * Math.sin(t * 23.7 + 1.3) + 0.1 * Math.sin(t * 41.3);
      k = 0.35 + 0.4 * Math.max(0, f);
      r = 1; g = 0.45 + 0.3 * Math.max(0, f); b = 0.08;
    } else if (currentFx === 'storm') {
      if (now > _fxFlashAt) { _fxFlash = 1; _fxFlashAt = now + 900 + Math.random() * 2200; }
      _fxFlash *= 0.86;
      const strobe = _fxFlash > 0.25 && Math.sin(t * 70) > 0 ? 1 : 0.55;
      k = 0.12 + 2.2 * _fxFlash * strobe;
      r = 0.7; g = 0.9; b = 1;
    } else if (currentFx === 'plasma') {
      const h = (t * 0.22) % 1;
      r = 0.5 + 0.5 * Math.sin(6.283 * h); g = 0.5 + 0.5 * Math.sin(6.283 * (h + 0.33)); b = 0.5 + 0.5 * Math.sin(6.283 * (h + 0.66));
      k = 0.55 + 0.2 * Math.sin(t * 3.1);
    } else if (currentFx === 'vortex') {
      const p = 0.5 + 0.5 * Math.sin(t * 1.6);
      r = 0.6 + 0.4 * p; g = 0.3 + 0.5 * (1 - p); b = 1;
      k = 0.25 + 0.6 * p;
    }
    const apply = mats => { if (mats) mats.forEach(m => { if (m && m.emissive) { m.emissive.setRGB(r, g, b); m.emissiveIntensity = k; } }); };
    apply(dieMats); apply(multiMats);
  }

  // ── Free per-die colour palette ──────────────────────────────────
  // With the Classic skin equipped the player can give each of the five game
  // dice its own colour (yum_per_die_colors). Pip colours mirror the 2D palette
  // foregrounds so the look matches the flat dice exactly.
  const PER_DIE_PIP = {
    '#f8f8f8': '#111111', '#ef4444': '#ffffff', '#f97316': '#ffffff', '#f5a623': '#251400',
    '#22c55e': '#07130a', '#14b8a6': '#031817', '#3b82f6': '#ffffff', '#8b5cf6': '#ffffff',
    '#ec4899': '#ffffff', '#111827': '#ffffff'
  };
  // Returns an array of five themes (one per die) when the free palette applies,
  // otherwise null so callers fall back to the single shared theme.
  function perDieThemes() {
    if (_activeSkinId() !== 'classic') return null;
    let colors = null;
    try { colors = JSON.parse(localStorage.getItem('yum_per_die_colors') || 'null'); }
    catch (_) { return null; }
    if (!Array.isArray(colors) || colors.length !== 5) return null;
    return colors.map(c => {
      const hex = String(c || '#f8f8f8');
      return _solidTheme(hex, PER_DIE_PIP[hex.toLowerCase()]);
    });
  }

  // Build / dispose a set of six face materials for a theme.
  function buildFaceMatSet(theme) {
    return FACE_NUMBERS.map(n => newDieMaterial(n, theme));
  }
  // One die face: the skin's colour texture plus the relief map that sinks
  // the pips into the surface, so they catch the light as the die turns.
  function newDieMaterial(num, theme) {
    const m = new THREE.MeshStandardMaterial({
      map: makeFaceTexture(num, theme),
      normalMap: pipNormalMap(num),
      roughness: 0.4,
      metalness: 0,
      envMapIntensity: 0.4,
      color: 0xffffff
    });
    m.normalScale.set(1.15, 1.15);
    tuneDieMaterial(m, theme);
    return m;
  }

  // Pip centres on a 512 face, shared by the colour texture and the relief.
  const PIP_R = 46;
  const PIP_POS = {
    1: [[256,256]],
    2: [[152,152],[360,360]],
    3: [[144,144],[256,256],[368,368]],
    4: [[152,152],[360,152],[152,360],[360,360]],
    5: [[144,144],[368,144],[256,256],[144,368],[368,368]],
    6: [[152,136],[360,136],[152,256],[360,256],[152,376],[360,376]]
  };
  // Relief for one face: each pip is a shallow drilled hole with a sloped
  // wall and a flat bottom. Built once per number and shared by every skin
  // (never disposed with a material set).
  const _pipNormalMaps = {};
  function pipNormalMap(num) {
    if (_pipNormalMaps[num]) return _pipNormalMaps[num];
    const S = 256, k = S / 512;
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(S, S);
    const d = img.data;
    const R = PIP_R * k, R0 = R * 0.62, STEEP = 1.5;
    const pips = PIP_POS[num].map(q => [q[0] * k, q[1] * k]);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        let nx = 0, ny = 0;
        for (let i = 0; i < pips.length; i++) {
          const dx = x + 0.5 - pips[i][0], dy = y + 0.5 - pips[i][1];
          const r = Math.hypot(dx, dy);
          if (r >= R || r <= R0) continue;
          const u = (R - r) / (R - R0);            // 0 at the rim, 1 at the floor
          const slope = STEEP * 6 * u * (1 - u);   // smoothstep wall
          // The surface rises outward, so the normal leans toward the centre.
          nx = -dx / r * slope; ny = dy / r * slope;   // canvas y runs down
          break;
        }
        const inv = 1 / Math.hypot(nx, ny, 1), o = (y * S + x) * 4;
        d[o] = Math.round((nx * inv * 0.5 + 0.5) * 255);
        d[o + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
        d[o + 2] = Math.round((inv * 0.5 + 0.5) * 255);
        d[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 8;
    _pipNormalMaps[num] = tex;
    return tex;
  }
  function disposeMatSet(set) {
    if (!set) return;
    set.forEach(m => { try { if (m.map) m.map.dispose(); m.dispose(); } catch (_) {} });
  }
  function disposePerDieMats() {
    if (!multiPerDieMats) return;
    multiPerDieMats.forEach(disposeMatSet);
    multiPerDieMats = null;
  }

  // Paints one die face for the given number using the supplied theme. The
  // canvas is filled edge to edge so the rounded corners of the geometry show
  // face colour too; pips get a soft drop shadow, a recessed gradient body, an
  // optional themed glow halo, and a small specular highlight.
  function makeFaceTexture(num, theme) {
    theme = theme || resolveDiceTheme();
    const stops = theme.stops || [[0, '#ffffff'], [1, '#dddddd']];
    const pipColor = theme.pip || '#141414';
    const glow = theme.glow || null;
    const S = 512;
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    const ctx = c.getContext('2d');

    // Themed face — radial gradient from the highlight to the shadow edge.
    const faceGrad = ctx.createRadialGradient(S * 0.32, S * 0.28, 16, S * 0.5, S * 0.5, S * 0.95);
    const boost = !theme._solid && _themeColoured(theme);   // premium gradient skins
    stops.forEach((s, si) => {
      let col = s[1];
      // The pale highlight stop is what washes premium skins out: pull it
      // most of the way to the skin's main colour.
      if (boost && si === 0 && stops.length > 1 && /^#[0-9a-f]{6}$/i.test(col) &&
          /^#[0-9a-f]{6}$/i.test(stops[1][1])) col = _mixHex(col, stops[1][1], 0.6);
      if (boost && /^#[0-9a-f]{6}$/i.test(col) && _isColoured(col)) col = _saturate(col, 0.12);
      faceGrad.addColorStop(s[0], col);
    });
    ctx.fillStyle = faceGrad;
    ctx.fillRect(0, 0, S, S);

    const pipLo = _darken(pipColor, 0.34);
    const pip = (x, y) => {
      // optional themed glow halo (neon / lava / galaxy …)
      if (glow) {
        const gg = ctx.createRadialGradient(x, y, 6, x, y, 66);
        gg.addColorStop(0, _rgba(glow, 0.5));
        gg.addColorStop(1, _rgba(glow, 0));
        ctx.fillStyle = gg;
        ctx.beginPath(); ctx.arc(x, y, 66, 0, Math.PI * 2); ctx.fill();
      }
      // faint contact shade around the rim of the hole
      const sh = ctx.createRadialGradient(x, y, PIP_R - 2, x, y, PIP_R + 9);
      sh.addColorStop(0, 'rgba(0,0,0,0.26)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sh;
      ctx.beginPath(); ctx.arc(x, y, PIP_R + 9, 0, Math.PI * 2); ctx.fill();
      // the hole: flat floor, wall shaded evenly all round (the lights do
      // the directional shading through the relief map)
      const pg = ctx.createRadialGradient(x, y, PIP_R * 0.55, x, y, PIP_R);
      pg.addColorStop(0, pipColor);
      pg.addColorStop(0.72, pipColor);
      pg.addColorStop(1, pipLo);
      ctx.fillStyle = pg;
      ctx.beginPath(); ctx.arc(x, y, PIP_R, 0, Math.PI * 2); ctx.fill();
    };
    PIP_POS[num].forEach(([x, y]) => pip(x, y));

    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 16;
    tex.colorSpace = THREE.SRGBColorSpace;   // paint colours as drawn, not washed out
    return tex;
  }

  // Build a rounded-box geometry: start from a segmented BoxGeometry, then
  // push each vertex outward from the inner box (the cube shrunk by `radius`)
  // along the offset direction so the corners and edges become spherical.
  function makeRoundedBoxGeometry(size, radius, segs) {
    const half = size / 2;
    const inner = half - radius;
    const geo = new THREE.BoxGeometry(size, size, size, segs, segs, segs);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      // nearest point on the inner cube
      const cx = Math.max(-inner, Math.min(inner, x));
      const cy = Math.max(-inner, Math.min(inner, y));
      const cz = Math.max(-inner, Math.min(inner, z));
      const dx = x - cx, dy = y - cy, dz = z - cz;
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-4) {
        const k = radius / len;
        pos.setXYZ(i, cx + dx * k, cy + dy * k, cz + dz * k);
      }
    }
    geo.computeVertexNormals();
    return geo;
  }

  // Draws the Yamio brand dice mark (matches the #yum-mark SVG in index.html).
  // Origin = top-left of the mark, size = side length on the canvas.
  function drawYamioMark(ctx, x, y, size) {
    const s = size / 64; // viewBox is 64x64
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);

    // Warm orange radial glow behind the dice
    const glow = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
    glow.addColorStop(0, 'rgba(255,140,30,0.7)');
    glow.addColorStop(1, 'rgba(255,140,30,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(32, 32, 30, 0, Math.PI * 2); ctx.fill();

    // Drop-shadow ellipse beneath
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath(); ctx.ellipse(32, 58, 22, 3.5, 0, 0, Math.PI * 2); ctx.fill();

    // Rounded-square die face — saturated orange so the small mark reads
    // as "orange" on the floor instead of washing out to beige.
    const dieFace = ctx.createRadialGradient(
      10 + 44 * 0.32, 8 + 44 * 0.28, 2,
      10 + 44 * 0.32, 8 + 44 * 0.28, 44 * 0.95
    );
    dieFace.addColorStop(0,    '#ffd49a');
    dieFace.addColorStop(0.32, '#ffa84a');
    dieFace.addColorStop(0.72, '#ef7a12');
    dieFace.addColorStop(1,    '#a8480a');
    ctx.fillStyle = dieFace;
    roundRect(ctx, 10, 8, 44, 44, 9);
    ctx.fill();
    ctx.strokeStyle = '#4a1f04';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // 6 pips arranged 2 cols × 3 rows
    ctx.fillStyle = '#3a1a05';
    const pips = [[21,19],[43,19],[21,30],[43,30],[21,41],[43,41]];
    for (const [px, py] of pips) {
      ctx.beginPath(); ctx.arc(px, py, 2.9, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  // ── Wooden dice tray ─────────────────────────────────────────────
  // A raised wood rim around the play area (the same bounds the invisible
  // walls use), with chamfered corners and a thin teal inlay on the inside
  // edge. The corners also get physics walls so dice bounce off the wood.
  const TRAY_CHAMFER = 0.75;       // corner cut, along each wall
  const TRAY_RIM_W   = 0.46;       // rim width
  const TRAY_RIM_H   = 0.40;       // rim height above the felt
  function trayOutline(grow) {
    const g = grow || 0, c = TRAY_CHAMFER + g * 0.4142;
    const x = WALL_SIDE + g, zf = WALL_FRONT + g, zb = WALL_BACK - g;
    // Shape space is (x, -z) so that rotating the extrusion flat (-90° about X)
    // lands it back on the table with the right orientation.
    return [
      [-x + c, -zf], [x - c, -zf], [x, -zf + c], [x, -zb - c],
      [x - c, -zb], [-x + c, -zb], [-x, -zb - c], [-x, -zf + c]
    ];
  }
  function _pathFrom(pts, Ctor) {
    const sh = new Ctor();
    pts.forEach((p, i) => i ? sh.lineTo(p[0], p[1]) : sh.moveTo(p[0], p[1]));
    sh.closePath();
    return sh;
  }
  function makeWoodTexture() {
    const S = 512, c = document.createElement('canvas');
    c.width = S; c.height = S;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, S, S);
    g.addColorStop(0, '#8a5a2b'); g.addColorStop(0.35, '#b98345');
    g.addColorStop(0.6, '#7d4c23'); g.addColorStop(1, '#a8733a');
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
    // grain: long wavy streaks
    for (let i = 0; i < 140; i++) {
      const y = Math.random() * S, a = 0.05 + Math.random() * 0.12;
      ctx.strokeStyle = Math.random() < 0.5 ? 'rgba(60,30,10,' + a + ')' : 'rgba(255,220,160,' + (a * 0.6) + ')';
      ctx.lineWidth = 0.6 + Math.random() * 2.2;
      ctx.beginPath(); ctx.moveTo(0, y);
      const amp = 2 + Math.random() * 6, f = 0.004 + Math.random() * 0.01, ph = Math.random() * 6;
      for (let x = 0; x <= S; x += 16) ctx.lineTo(x, y + Math.sin(x * f * 6 + ph) * amp);
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(0.35, 0.35);
    return tex;
  }
  function buildTray() {
    const inner = trayOutline(0), outer = trayOutline(TRAY_RIM_W);
    // Wood rim
    const rimShape = _pathFrom(outer, THREE.Shape);
    rimShape.holes.push(_pathFrom(inner, THREE.Path));
    const rimGeo = new THREE.ExtrudeGeometry(rimShape, {
      depth: TRAY_RIM_H, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 2
    });
    const rim = new THREE.Mesh(rimGeo, new THREE.MeshStandardMaterial({
      map: makeWoodTexture(), roughness: 0.55, metalness: 0.05, envMapIntensity: 0.5
    }));
    rim.rotation.x = -Math.PI / 2;
    rim.castShadow = true; rim.receiveShadow = true;
    scene.add(rim);
    // Teal inlay line along the inside top edge
    const inShape = _pathFrom(trayOutline(0.13), THREE.Shape);
    inShape.holes.push(_pathFrom(trayOutline(0.07), THREE.Path));
    const inlay = new THREE.Mesh(new THREE.ShapeGeometry(inShape), new THREE.MeshStandardMaterial({
      color: 0x4ecdc4, emissive: 0x4ecdc4, emissiveIntensity: 0.55, roughness: 0.4
    }));
    inlay.rotation.x = -Math.PI / 2;
    inlay.position.y = TRAY_RIM_H + 0.052;
    scene.add(inlay);
    // Dark table top outside the tray (hides the felt that extends past the rim)
    const B = 30;
    const outShape = _pathFrom([[-B, -B], [B, -B], [B, B], [-B, B]], THREE.Shape);
    outShape.holes.push(_pathFrom(trayOutline(TRAY_RIM_W * 0.5), THREE.Path));
    const table = new THREE.Mesh(new THREE.ShapeGeometry(outShape), new THREE.MeshStandardMaterial({
      color: 0x0a1024, roughness: 0.95, metalness: 0
    }));
    table.rotation.x = -Math.PI / 2;
    table.position.y = 0.006;
    table.receiveShadow = true;
    scene.add(table);
  }
  // Physics for the four chamfered corners (plane normals point into the tray).
  function addCornerWalls(w, mat) {
    const r = Math.SQRT1_2, c = TRAY_CHAMFER;
    [
      { p: [-WALL_SIDE + c / 2, WALL_FRONT - c / 2], n: [ r, -r] },
      { p: [ WALL_SIDE - c / 2, WALL_FRONT - c / 2], n: [-r, -r] },
      { p: [ WALL_SIDE - c / 2, WALL_BACK  + c / 2], n: [-r,  r] },
      { p: [-WALL_SIDE + c / 2, WALL_BACK  + c / 2], n: [ r,  r] }
    ].forEach(d => {
      const b = new CANNON.Body({ mass: 0, shape: new CANNON.Plane(), material: mat });
      b.position.set(d.p[0], 0, d.p[1]);
      // CANNON.Plane's normal is local +Z; yaw it to face (n.x, n.z).
      b.quaternion.setFromEuler(0, Math.atan2(d.n[0], d.n[1]), 0);
      w.addBody(b);
    });
  }

  // ── Who-goes-first duel ──────────────────────────────────────────
  // The opponents' dice share the tray with yours. You throw on the left
  // half; each opponent die is thrown on the right half at the same moment
  // (or as soon as their roll arrives). An opponent's value is already
  // decided elsewhere (bot RNG / the other player's device), so their throw
  // is simulated ahead of time in a private physics world, its faces are
  // arranged so it lands on that value, and the recording is played back.
  let _duelOpps = [];              // [{name, val|null}] from first-roll.js
  let duel = null;                 // { dice:[...], divider, tintL, tintR, line }
  let duelDivider = null;
  function duelActive() { return mode === 'single' && !!duel && duel.dice.length > 0; }
  function duelAnimating() { return !!duel && duel.dice.some(d => d.playing || (d.live && !d.done)); }

  // ── Live who-goes-first throws (online) ─────────────────────────────
  // Each player streams their own die (about 15 frames a second) to
  // rooms/<code>/players/<id>/frLive while they drag and throw it. The other
  // screens play that stream on the opponent's half, mirrored left to right:
  // everyone throws from the left, so their die comes in on the right.
  // A mirror image of a die is drawn with faces 1 and 6 swapped (the two on
  // the X axis), so the number on top is still the real one.
  // An opponent on an older version sends no stream: their die then gets the
  // simulated throw to their result, as before.
  let _frLastSend = 0;
  function _frRoom() {
    try {
      if (typeof mpMode !== 'undefined' && mpMode && typeof roomRef !== 'undefined' && roomRef &&
          typeof playerId !== 'undefined' && playerId) return roomRef;
    } catch (_) {}
    return null;
  }
  function duelLiveStart() {
    const room = _frRoom();
    if (!room || !duel) return;
    // A stale stream from a previous attempt (a tie) must not replay.
    try { room.child('players/' + playerId + '/frLive').remove(); } catch (_) {}
    duel.liveRefs = [];
    duel.dice.forEach(d => {
      if (!d.id) return;
      const ref = room.child('players/' + d.id + '/frLive');
      const fn = snap => { try { duelLiveFrame(d, snap.val()); } catch (_) {} };
      ref.on('value', fn);
      duel.liveRefs.push({ ref, fn });
    });
  }
  function duelLiveStop() {
    if (!duel || !duel.liveRefs) return;
    duel.liveRefs.forEach(x => { try { x.ref.off('value', x.fn); } catch (_) {} });
    duel.liveRefs = null;
  }
  function duelLiveFrame(d, data) {
    if (!duel || d.done || !data || !Array.isArray(data.f) || data.f.length < 7) return;
    // 'done' only counts after this attempt's live frames (else it is old).
    if (data.ph === 'done' && !d.live) return;
    if (d.frames) return;   // the simulated throw already started
    const f = data.f;
    if (!d.live) {
      d.live = true;
      const dm = d.mats || dieMats;
      if (dm) d.mesh.material = [dm[1], dm[0], dm[2], dm[3], dm[4], dm[5]];
      d.mesh.position.set(-f[0], f[1], f[2]);
      d.mesh.quaternion.set(f[3], -f[4], -f[5], f[6]);
    }
    d.tp = new THREE.Vector3(-f[0], f[1], f[2]);
    d.tq = new THREE.Quaternion(f[3], -f[4], -f[5], f[6]).normalize();
    d.lastLive = performance.now();
    if (data.ph === 'throw' && !d.liveThrown) { d.liveThrown = true; playThrowClatter(); }
    if (data.ph === 'done') d.liveDone = true;
    _wakeRender(2500);
  }
  function duelSend(ph) {
    const room = _frRoom();
    if (!room || !dieBody) return;
    const now = performance.now();
    if (ph !== 'done' && now - _frLastSend < 66) return;
    _frLastSend = now;
    const r = v => Math.round(v * 1000) / 1000;
    const p = dieBody.position, q = dieBody.quaternion;
    try {
      room.child('players/' + playerId + '/frLive').set({ f: [r(p.x), r(p.y), r(p.z), r(q.x), r(q.y), r(q.z), r(q.w)], ph: ph, ts: Date.now() });
    } catch (_) {}
  }
  function duelSkinMats(oppId) {
    try {
      let skin = 'classic';
      if (oppId && typeof allPlayers !== 'undefined' && allPlayers && allPlayers[oppId]) {
        const p = allPlayers[oppId];
        skin = p.skin || (p.liveDice && p.liveDice.skin) || 'classic';
      }
      const theme = themeForSkin(skin);
      return FACE_NUMBERS.map(n => {
        return newDieMaterial(n, theme);
      });
    } catch (_) { return null; }
  }
  function setupDuel() {
    teardownDuel();
    const opps = _duelOpps.slice(0, 3);
    if (!opps.length || !scene) return;
    duel = { dice: [], myThrown: false, extras: [] };
    const tint = (x0, x1, color) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, WALL_FRONT - WALL_BACK),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.10, depthWrite: false }));
      m.rotation.x = -Math.PI / 2;
      m.position.set((x0 + x1) / 2, 0.012, (WALL_FRONT + WALL_BACK) / 2);
      scene.add(m); duel.extras.push(m);
      return m;
    };
    duel.tintL = tint(-WALL_SIDE, 0, 0x4ecdc4);
    duel.tintR = tint(0, WALL_SIDE, 0xc084fc);
    const line = new THREE.Mesh(new THREE.PlaneGeometry(0.05, WALL_FRONT - WALL_BACK - 0.6),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28, depthWrite: false }));
    line.rotation.x = -Math.PI / 2;
    line.position.set(0, 0.014, (WALL_FRONT + WALL_BACK) / 2);
    scene.add(line); duel.extras.push(line);

    opps.forEach((o, i) => {
      // Each opponent's die wears their own skin (a bot's is the classic
      // white die), not the local player's.
      const mats = duelSkinMats(o.id);
      const mesh = new THREE.Mesh(dieMesh.geometry, mats || dieMats);
      mesh.castShadow = true;
      const home = { x: WALL_SIDE / 2, y: DRAG_Y, z: DRAG_Z_MAX - 0.4 - i * 1.35 };
      mesh.position.set(home.x, home.y, home.z);
      scene.add(mesh);
      duel.dice.push({ name: o.name, id: o.id || null, mats: mats, val: null, mesh, home, lane: i, frames: null, f: 0, playing: false, done: false,
                       spin: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize() });
    });
    duelLiveStart();
    // The table already shows the YAMIO logo, so the header says what this is.
    try { const t = overlay && overlay.querySelector('.d3d-title'); if (t) { t.textContent = 'WHO GOES FIRST?'; t.style.letterSpacing = '3px'; } } catch (_) {}
    // Keep your own die on your half.
    if (!duelDivider) {
      duelDivider = new CANNON.Body({ mass: 0, shape: new CANNON.Plane(), material: floorPMat });
      duelDivider.quaternion.setFromEuler(0, -Math.PI / 2, 0);   // normal → -X
    }
    duelDivider.position.set(0, 0, 0);
    if (world.bodies.indexOf(duelDivider) === -1) world.addBody(duelDivider);
    syncDuelValues();
    _renderOppRolls();
    // Name each half so it is clear which die is yours.
    const wrap = canvasEl && canvasEl.parentNode;
    if (wrap) {
      const tag = (cls, text, x) => {
        const el = document.createElement('div');
        el.className = 'd3d-duel-tag ' + cls;
        el.textContent = text;
        wrap.appendChild(el);
        return { el, x };
      };
      duel.tags = [tag('d3d-duel-me', 'YOUR DIE', -WALL_SIDE / 2)];
      opps.forEach((o, i) => { if (i === 0) duel.tags.push(tag('d3d-duel-opp', o.name, WALL_SIDE / 2)); });
      placeDuelTags();
    }
  }
  // Pin each name over the far end of its half of the tray.
  function placeDuelTags() {
    if (!duel || !duel.tags || !camera || !canvasEl) return;
    const w = canvasEl.clientWidth, h = canvasEl.clientHeight;
    if (!w || !h) return;
    duel.tags.forEach(t => {
      const v = new THREE.Vector3(t.x, 0.02, WALL_BACK + 0.75).project(camera);
      t.el.style.left = ((v.x + 1) / 2 * w + canvasEl.offsetLeft) + 'px';
      t.el.style.top = ((1 - v.y) / 2 * h + canvasEl.offsetTop) + 'px';
      // Once that side's die is thrown its name has done its job: fade it so
      // it does not cover a die that lands under it.
      const d0 = duel.dice[0];
      const thrown = t.el.classList.contains('d3d-duel-me') ? duel.myThrown : !!(d0 && (d0.frames || d0.liveThrown));
      const op = thrown ? '0.3' : '';
      if (t.el.style.opacity !== op) t.el.style.opacity = op;
    });
  }
  function teardownDuel() {
    duelLiveStop();
    if (duel) { try { const t = overlay && overlay.querySelector('.d3d-title'); if (t && t.textContent === 'WHO GOES FIRST?') t.textContent = 'YAMIO'; if (t) t.style.letterSpacing = ''; } catch (_) {} }
    if (duel && duel.tags) duel.tags.forEach(t => { try { t.el.remove(); } catch (_) {} });
    if (duel) {
      duel.dice.forEach(d => {
        if (d.mesh) scene.remove(d.mesh);
        if (d.mats) d.mats.forEach(m => { try { if (m.map) m.map.dispose(); m.dispose(); } catch (_) {} });
      });
      duel.extras.forEach(m => { scene.remove(m); try { m.geometry.dispose(); m.material.dispose(); } catch (_) {} });
    }
    duel = null;
    if (duelDivider && world && world.bodies.indexOf(duelDivider) !== -1) world.removeBody(duelDivider);
  }
  // Pull the latest known opponent values in; throw any die that is ready.
  function syncDuelValues() {
    if (!duel) return;
    duel.dice.forEach(d => {
      const o = _duelOpps.find(x => x.name === d.name);
      if (o && o.val >= 1 && o.val <= 6 && d.val === null) d.val = o.val | 0;
      // Each die belongs to one player and is thrown by them alone. A
      // stand-in throws on its own clock; a real opponent's die is thrown
      // as soon as their roll arrives, whether or not you have thrown yours.
      if (o && !d.autoAt) {
        if (o.auto) d.autoAt = performance.now() + 900 + Math.random() * 3300;
        else if (d.val !== null) d.autoAt = performance.now() + 450 + Math.random() * 600;
      }
      // Once the player has thrown, a stand-in follows soon after instead
      // of making them wait.
      if (o && o.auto && d.autoAt && duel.myThrown && !d.frames) {
        d.autoAt = Math.min(d.autoAt, performance.now() + 350 + Math.random() * 1250);
      }
    });
    _wakeRender(1500);
  }
  function startDuelThrow(d) {
    // Private world: floor, the right half's walls and corner walls.
    const w = new CANNON.World({ gravity: new CANNON.Vec3(0, -32, 0) });
    w.allowSleep = true;
    const fm = new CANNON.Material('f'), dm = new CANNON.Material('d');
    w.addContactMaterial(new CANNON.ContactMaterial(fm, dm, { friction: 0.4, restitution: 0.46 }));
    const plane = (px, pz, ex, ey) => {
      const b = new CANNON.Body({ mass: 0, shape: new CANNON.Plane(), material: fm });
      b.position.set(px, 0, pz); b.quaternion.setFromEuler(ex, ey, 0); w.addBody(b);
    };
    plane(0, 0, -Math.PI / 2, 0);                 // floor
    plane(0, WALL_BACK, 0, 0);                    // back
    plane(0, WALL_FRONT, 0, Math.PI);             // front
    plane(0, 0, 0, Math.PI / 2);                  // divider (normal +X)
    plane(WALL_SIDE, 0, 0, -Math.PI / 2);         // right
    addCornerWalls(w, fm);
    const body = new CANNON.Body({
      mass: 1.2, material: dm, allowSleep: true, sleepSpeedLimit: 0.14, sleepTimeLimit: 0.45,
      linearDamping: 0.1, angularDamping: 0.1,
      shape: new CANNON.Box(new CANNON.Vec3(DIE_SIZE / 2, DIE_SIZE / 2, DIE_SIZE / 2))
    });
    body.position.set(d.mesh.position.x, d.mesh.position.y, d.mesh.position.z);
    body.quaternion.set(d.mesh.quaternion.x, d.mesh.quaternion.y, d.mesh.quaternion.z, d.mesh.quaternion.w);
    body.velocity.set((Math.random() - 0.5) * 3, 5 + Math.random() * 2, -(7 + Math.random() * 5));
    body.angularVelocity.set((Math.random() - 0.5) * 30, (Math.random() - 0.5) * 20, (Math.random() - 0.5) * 30);
    w.addBody(body);
    const frames = [];
    let tips = 0;
    for (let i = 0; i < 900; i++) {
      w.step(1 / 60);
      frames.push([body.position.x, body.position.y, body.position.z,
                   body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w]);
      if (i > 50 && (body.sleepState === CANNON.Body.SLEEPING ||
          (body.velocity.length() < 0.05 && body.angularVelocity.length() < 0.05))) {
        // Leaning on a wall: tip it back onto the felt and keep rolling.
        if (topNormalY(body) >= FLAT_MIN || tips >= 5) break;
        tips++;
        tipTowards(body, WALL_SIDE / 2, (WALL_BACK + WALL_FRONT) / 2, 1, tips);
      }
    }
    // Still leaning after all that: lay it down over a few frames.
    if (topNormalY(body) < FLAT_MIN) {
      const q0 = new THREE.Quaternion(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);
      const p0 = { x: body.position.x, y: body.position.y, z: body.position.z };
      const t = flatTarget(body, DIE_HALF);
      for (let k = 1; k <= 18; k++) {
        const e = 1 - Math.pow(1 - k / 18, 3);
        const q = q0.clone().slerp(t.q, e);
        frames.push([p0.x + (t.x - p0.x) * e, p0.y + (t.y - p0.y) * e, p0.z + (t.z - p0.z) * e, q.x, q.y, q.z, q.w]);
      }
      body.quaternion.set(t.q.x, t.q.y, t.q.z, t.q.w);
    }
    for (let k = 0; k < 12; k++) frames.push(frames[frames.length - 1]);   // a beat at rest before it counts
    // Arrange the faces so the side that ends up on top shows the real value.
    const up = topFaceFor(body);
    if (up !== d.val) {
      const nT = NUM_TO_NORMAL[d.val], nU = NUM_TO_NORMAL[up];
      const Rinv = new THREE.Quaternion().setFromUnitVectors(
        new THREE.Vector3(nT[0], nT[1], nT[2]), new THREE.Vector3(nU[0], nU[1], nU[2])).invert();
      const mats = new Array(6);
      for (let s = 0; s < 6; s++) {
        const n = NUM_TO_NORMAL[FACE_NUMBERS[s]];
        const v = new THREE.Vector3(n[0], n[1], n[2]).applyQuaternion(Rinv);
        const rx = Math.round(v.x), ry = Math.round(v.y), rz = Math.round(v.z);
        let num = FACE_NUMBERS[s];
        for (const k in NUM_TO_NORMAL) {
          const a = NUM_TO_NORMAL[k];
          if (a[0] === rx && a[1] === ry && a[2] === rz) { num = +k; break; }
        }
        mats[s] = (d.mats || dieMats)[FACE_NUMBERS.indexOf(num)];
      }
      d.mesh.material = mats;
    }
    d.frames = frames; d.f = 0; d.playing = true;
    playThrowClatter();
    _wakeRender(3000);
  }
  function advanceDuel(dt, now) {
    if (!duel) return;
    placeDuelTags();
    duel.dice.forEach(d => {
      if (d.live && !d.done) {
        // Ease toward the newest streamed pose (frames come ~15 a second).
        const k = 1 - Math.exp(-dt * 18);
        if (d.tp) d.mesh.position.lerp(d.tp, d.liveDone ? Math.max(k, 0.35) : k);
        if (d.tq) d.mesh.quaternion.slerp(d.tq, d.liveDone ? Math.max(k, 0.35) : k);
        const quiet = performance.now() - (d.lastLive || 0);
        if (d.val !== null && d.liveDone && quiet > 250) {
          d.mesh.position.copy(d.tp); d.mesh.quaternion.copy(d.tq);
          d.done = true; _renderOppRolls(); duelResult();
        } else if (d.val !== null && !d.liveDone && quiet > 2500) {
          // Their stream stopped before the end: finish with the simulated throw.
          d.live = false; d.mesh.material = d.mats || dieMats; startDuelThrow(d);
        }
        return;
      }
      if (d.playing) {
        d.f += dt * 60;
        const i = Math.min(d.frames.length - 1, Math.floor(d.f));
        const fr = d.frames[i];
        d.mesh.position.set(fr[0], fr[1], fr[2]);
        d.mesh.quaternion.set(fr[3], fr[4], fr[5], fr[6]);
        if (i >= d.frames.length - 1) { d.playing = false; d.done = true; _renderOppRolls(); duelResult(); }
      } else if (!d.frames && d.autoAt && d.val !== null && performance.now() >= d.autoAt) {
        startDuelThrow(d);
      } else if (!d.frames) {
        // waiting in hand: hover and turn slowly
        d.mesh.position.y = d.home.y + Math.sin(now * 0.004 + d.lane) * 0.08;
        d.mesh.rotateOnAxis(d.spin, dt * 2.2);
      }
    });
  }
  // Light up the winning half once every die on the table has landed.
  function duelResult() {
    if (!duel || duel.myVal == null || duel.dice.some(d => !d.done)) return;
    const best = Math.max.apply(null, duel.dice.map(d => d.val));
    duel.tintL.material.opacity = duel.myVal > best ? 0.32 : 0.06;
    duel.tintR.material.opacity = best > duel.myVal ? 0.32 : 0.06;
    _wakeRender(1500);
  }

  function makeFloorTexture() {
    // 4K canvas — high enough that the YAMIO wordmark stays crisp even when the
    // camera dollies in and views the floor at an angle.
    const S = 4096;
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    const ctx = c.getContext('2d');

    // Dark navy felt — matches the dim band under the header (not light blue).
    const g = ctx.createRadialGradient(S/2, S * 0.40, 80, S/2, S * 0.55, S * 0.72);
    g.addColorStop(0,    '#34477f');
    g.addColorStop(0.55, '#26356a');
    g.addColorStop(1,    '#1a2550');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);

    // ── Felt print ──────────────────────────────────────────────────
    // A flat, screen-printed emblem in the game's own colours (teal + gold):
    // hard edges only — no glows, gradients or soft shadows, which smear
    // into a blur once the felt is viewed at a low angle. Everything is
    // centred on the tray (the felt plane is scaled/offset in initScene so
    // this point is the middle of the tray).
    const cx = S / 2, cy = S * 0.46;
    const TEAL = '#4ecdc4', GOLD = '#f5a623';
    // Tray half-extents in texture pixels (see floorMesh scale in initScene).
    const HX = WALL_SIDE / 0.6 / 16 * S;
    const HZ = (WALL_FRONT - WALL_BACK) / 2 / 0.6 / 16 * S;

    // Border line following the tray, like the edge print on a game table.
    const inset = 120, cut = (TRAY_CHAMFER / 0.6 / 16 * S);
    ctx.strokeStyle = 'rgba(78,205,196,0.55)';
    ctx.lineWidth = 12;
    ctx.lineJoin = 'miter';
    ctx.beginPath();
    {
      const x0 = cx - HX + inset, x1 = cx + HX - inset, y0 = cy - HZ + inset, y1 = cy + HZ - inset, k = cut * 0.8;
      ctx.moveTo(x0 + k, y0); ctx.lineTo(x1 - k, y0); ctx.lineTo(x1, y0 + k); ctx.lineTo(x1, y1 - k);
      ctx.lineTo(x1 - k, y1); ctx.lineTo(x0 + k, y1); ctx.lineTo(x0, y1 - k); ctx.lineTo(x0, y0 + k);
      ctx.closePath();
    }
    ctx.stroke();

    // Centre medallion: two crisp rings.
    const R = HX - inset - 70;
    ctx.strokeStyle = GOLD; ctx.globalAlpha = 0.9; ctx.lineWidth = 14;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = TEAL; ctx.globalAlpha = 0.75; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.arc(cx, cy, R - 34, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 1;

    // Wordmark — solid gold, heavy and wide so it stays legible at an angle.
    const text = 'YAMIO';
    const fontSize = 390;
    ctx.font = `900 ${fontSize}px 'Bebas Neue', 'Impact', 'Arial Narrow', sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const letterSpacing = fontSize * 0.14;
    const widths = text.split('').map(ch => ctx.measureText(ch).width);
    const wordW = widths.reduce((a, b) => a + b, 0) + letterSpacing * (text.length - 1);
    const wordY = cy + 30;
    const eachLetter = fn => { let x = cx - wordW / 2; for (let i = 0; i < text.length; i++) { fn(text[i], x); x += widths[i] + letterSpacing; } };
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0c1226'; ctx.lineWidth = 26;       // dark keyline separates gold from felt
    eachLetter((ch, x) => ctx.strokeText(ch, x, wordY));
    ctx.fillStyle = GOLD;
    eachLetter((ch, x) => ctx.fillText(ch, x, wordY));

    // Five small dice above the word (1-2-3-4-5: a straight), flat teal outline.
    const pipsFor = { 1: [[0,0]], 2: [[-1,-1],[1,1]], 3: [[-1,-1],[0,0],[1,1]], 4: [[-1,-1],[1,-1],[-1,1],[1,1]], 5: [[-1,-1],[1,-1],[0,0],[-1,1],[1,1]] };
    const ds = 124, dgap = 40, rowW = 5 * ds + 4 * dgap, dy = wordY - fontSize * 0.5 - ds - 60;
    for (let i = 0; i < 5; i++) {
      const x = cx - rowW / 2 + i * (ds + dgap);
      ctx.strokeStyle = TEAL; ctx.lineWidth = 9;
      roundRect(ctx, x, dy, ds, ds, 22); ctx.stroke();
      ctx.fillStyle = TEAL;
      for (const [px, py] of pipsFor[i + 1]) {
        ctx.beginPath(); ctx.arc(x + ds / 2 + px * ds * 0.24, dy + ds / 2 + py * ds * 0.24, 12.5, 0, Math.PI * 2); ctx.fill();
      }
    }

    // Tagline under the word.
    ctx.font = `900 104px 'Bebas Neue', 'Impact', 'Arial Narrow', sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = TEAL;
    const tag = 'ROLL  ·  HOLD  ·  SCORE';
    try { ctx.letterSpacing = '14px'; } catch (_) {}
    ctx.fillText(tag, cx, wordY + fontSize * 0.5 + 105);
    try { ctx.letterSpacing = '0px'; } catch (_) {}

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 16;
    return tex;
  }

  // Full-screen gradient backdrop for the scene — deep navy with a soft brand
  // glow up top, so the background reads as a lit room instead of flat black.
  function makeBackgroundTexture() {
    const W = 512, H = 512;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 0, H);
    // Dark navy — matches the dim band under the header.
    g.addColorStop(0,    '#18223e');
    g.addColorStop(0.5,  '#111a31');
    g.addColorStop(1,    '#0a1022');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // soft teal glow near the top centre
    const teal = ctx.createRadialGradient(W * 0.5, H * 0.26, 18, W * 0.5, H * 0.26, H * 0.55);
    teal.addColorStop(0, 'rgba(78,205,196,0.12)');
    teal.addColorStop(1, 'rgba(78,205,196,0)');
    ctx.fillStyle = teal;
    ctx.fillRect(0, 0, W, H);
    // faint warm gold lift lower-centre, under the dice
    const gold = ctx.createRadialGradient(W * 0.5, H * 0.72, 20, W * 0.5, H * 0.72, H * 0.5);
    gold.addColorStop(0, 'rgba(245,166,35,0.08)');
    gold.addColorStop(1, 'rgba(245,166,35,0)');
    ctx.fillStyle = gold;
    ctx.fillRect(0, 0, W, H);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // Equirectangular gradient used only to light/reflect the dice (via PMREM),
  // giving them soft warm + teal highlights without any external HDR file.
  function makeEnvEquirect() {
    const W = 256, H = 128;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0,   '#46588a');
    g.addColorStop(0.5, '#1b2444');
    g.addColorStop(1,   '#0a0e22');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    const warm = ctx.createRadialGradient(W * 0.68, H * 0.30, 4, W * 0.68, H * 0.30, 66);
    warm.addColorStop(0, 'rgba(255,196,90,0.75)');
    warm.addColorStop(1, 'rgba(255,196,90,0)');
    ctx.fillStyle = warm;
    ctx.fillRect(0, 0, W, H);
    const teal = ctx.createRadialGradient(W * 0.26, H * 0.34, 4, W * 0.26, H * 0.34, 58);
    teal.addColorStop(0, 'rgba(78,205,196,0.5)');
    teal.addColorStop(1, 'rgba(78,205,196,0)');
    ctx.fillStyle = teal;
    ctx.fillRect(0, 0, W, H);
    const tex = new THREE.CanvasTexture(c);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    return tex;
  }

  // Resolves once 'Bebas Neue' is loaded (or after a short timeout) so the
  // floor texture is painted with the brand font, not the fallback.
  function ensureBrandFont() {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    return Promise.race([
      document.fonts.load("700 64px 'Bebas Neue'").catch(() => null),
      new Promise(res => setTimeout(res, 1200))
    ]);
  }

  function buildOverlay() {
    overlay = document.createElement('div');
    overlay.id = 'dice3dOverlay';
    overlay.innerHTML =
      '<div class="d3d-title">YAMIO</div>' +
      '<div class="d3d-opp-rolls" id="dice3dOppRolls"></div>' +
      '<div class="d3d-canvas-wrap"><canvas id="dice3dCanvas"></canvas>' +
        '<div class="d3d-kept" id="dice3dKept"></div>' +
        '<div class="d3d-reroll" id="dice3dReroll"></div>' +
        '<div class="d3d-scorecard" id="dice3dScorecard"></div>' +
        '<div class="d3d-scorecard" id="dice3dBonus"></div>' +
        '<div class="d3d-yam" id="dice3dYam"></div></div>' +
      '<div class="d3d-suggest" id="dice3dSuggest"></div>' +
      '<div class="d3d-actions" id="dice3dActions"></div>' +
      '<div class="d3d-prebonus" id="dice3dPreBonus"></div>' +
      '<div class="d3d-status" id="dice3dStatus">Drag the dice and flick to throw</div>' +
      '<button class="d3d-cancel" id="dice3dCancel">Skip throw</button>' +
      '<button class="d3d-exit" id="dice3dExit" type="button" title="Exit 3D roll" aria-label="Exit 3D roll">✕</button>';
    document.body.appendChild(overlay);
    canvasEl = overlay.querySelector('#dice3dCanvas');
    statusEl = overlay.querySelector('#dice3dStatus');
    cancelBtn = overlay.querySelector('#dice3dCancel');
    actionsEl = overlay.querySelector('#dice3dActions');
    keptEl = overlay.querySelector('#dice3dKept');
    rerollEl = overlay.querySelector('#dice3dReroll');
    scorecardEl = overlay.querySelector('#dice3dScorecard');
    bonusEl = overlay.querySelector('#dice3dBonus');
    preBonusEl = overlay.querySelector('#dice3dPreBonus');
    yamEl = overlay.querySelector('#dice3dYam');
    _renderOppRolls();
    cancelBtn.addEventListener('click', () => handleCancelOrExit(false));
    // The corner ✕ is an always-available escape hatch: it forces a way out of
    // the overlay even after the dice settle (when the inline button is hidden),
    // so a mis-tapped 3D roll never traps the player. Exiting mid-turn drops
    // them back to the 2D board with the current dice, where they can score.
    const exitBtn = overlay.querySelector('#dice3dExit');
    if (exitBtn) exitBtn.addEventListener('click', () => handleCancelOrExit(true));
  }

  // Shared handler for the inline Skip/Done button and the always-visible corner
  // ✕. `forceExit` (from the ✕) guarantees the overlay closes even in states the
  // inline button treats as inert.
  function handleCancelOrExit(forceExit) {
    // While choosing a Lucky-Dice / Freeze target, the button just cancels that.
    if (luckyPending) { exitLuckySelect(true); return; }
    if (freezePending) { exitFreezeSelect(true); return; }
    if (mode === 'spectator') {
      // "Hide" the live view of an opponent's roll — purely local; the
      // roll continues on their side and the regular post-roll dice update
      // will appear in the roller card via the existing liveDice channel.
      if (_onSpectatorHideCb) { try { _onSpectatorHideCb(); } catch (_) {} }
      closeOverlay();
      return;
    }
    if (mpRoll) {
      // Server-authoritative MP roll: before the flick this is "Skip throw"
      // (abort, change nothing). Once flicked, the roll is already committed
      // to the server, so the inline button is inert until it resolves — but
      // the ✕ still forces an exit (the roll result still lands via liveDice).
      if (!mpFlicked) finishMpRoll({ skipped: true });
      else if (forceExit) finishMpRoll({ skipped: true });
      return;
    }
    if (interactiveTurn) {
      // After at least one throw the button is a real "Done" (commit the hand
      // as it stands); before any throw it's "Skip" (abort, change nothing).
      if (turnRollsUsed > 0) finalizeTurn(null);
      else finalizeTurn(null, true);
      return;
    }
    if (!resolveFn) {
      // Nothing is waiting on a result (e.g. an already-resolved turn) — the ✕
      // must still be able to dismiss a lingering overlay.
      if (forceExit) closeOverlay();
      return;
    }
    const r = resolveFn; resolveFn = null;
    closeOverlay();
    r(Math.floor(Math.random() * 6) + 1);
  }

  function initScene() {
    scene = new THREE.Scene();
    // Dark-navy fog matching the backdrop.
    scene.fog = new THREE.Fog(0x0c1428, 16, 32);
    scene.background = makeBackgroundTexture();

    const w = canvasEl.clientWidth || 1;
    const h = canvasEl.clientHeight || 1;
    // Slightly wider FOV than before (50°) so the camera covers the full
    // walled play area even on portrait phones.
    camera = new THREE.PerspectiveCamera(50, w / h, 0.1, 100);
    camera.position.set(0, 7.5, 7);
    camera.lookAt(0, 0.2, -1.3);
    // Fresh camera: forget the previous framing so the next resize re-fits it.
    _camNow = null; _camGoal = null; _lastFitKey = ''; onResize._w = 0; onResize._h = 0;
    fitCamera(true);

    renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true, alpha: true });
    // window.__yamioZoom: page zoom on big computer screens (desktop-fit.js),
    // so the canvas keeps one pixel per screen pixel when it is drawn larger.
    renderer.setPixelRatio(Math.min((window.devicePixelRatio || 1) * (window.__yamioZoom || 1), 2.5));
    renderer.setSize(w, h, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Filmic tone mapping for richer, less "flat" colour on the dice + felt.
    // Exposure kept under 1 so the dice don't wash out to pale cream.
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.92;

    // Image-based lighting from a generated gradient env so the dice pick up
    // soft warm/teal highlights (no external HDR needed). Best-effort.
    let envTex = null;
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      pmrem.compileEquirectangularShader && pmrem.compileEquirectangularShader();
      envTex = pmrem.fromEquirectangular(makeEnvEquirect()).texture;
      scene.environment = envTex;
      pmrem.dispose();
    } catch (e) { console.warn('3D env setup skipped', e); }

    scene.add(new THREE.AmbientLight(0xffffff, 0.3));
    const key = new THREE.DirectionalLight(0xffffff, 1.05);
    key.position.set(4, 9, 6);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.radius = 3;
    key.shadow.bias = -0.0004;
    const s = 5;
    key.shadow.camera.left = -s; key.shadow.camera.right = s;
    key.shadow.camera.top = s;   key.shadow.camera.bottom = -s;
    key.shadow.camera.near = 1;  key.shadow.camera.far = 25;
    scene.add(key);
    // Warm gold rim light + teal fill — matches brand accents
    const rim = new THREE.DirectionalLight(0xf5a623, 0.5);
    rim.position.set(-5, 4, -3);
    scene.add(rim);
    const fill = new THREE.DirectionalLight(0x4ecdc4, 0.2);
    fill.position.set(3, 2, -6);
    scene.add(fill);

    // Branded floor: navy-blue felt + the Yamio logo baked into the texture,
    // with a hint of gloss so it catches the lights.
    const floorTex = makeFloorTexture();
    try {
      const maxAniso = renderer.capabilities.getMaxAnisotropy();
      if (maxAniso) floorTex.anisotropy = maxAniso; // keeps the floor logo sharp at grazing angles
    } catch (_) {}
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex, roughness: 0.7, metalness: 0.12, envMapIntensity: 0.5
    });
    floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(16, 16), floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    // Shrink the felt so the baked YAMIO logo fits inside the tray rim, and
    // slide it so the logo sits in the middle of the tray.
    floorMesh.scale.set(0.6, 0.6, 1);
    floorMesh.position.z = (WALL_FRONT + WALL_BACK) / 2 + 0.64 * 0.6;
    floorMesh.receiveShadow = true;
    scene.add(floorMesh);

    // Outer surround — dark navy so the table edges blend into the backdrop.
    const surroundMat = new THREE.MeshStandardMaterial({
      color: 0x0a1024, roughness: 0.95, metalness: 0.0
    });
    const surround = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), surroundMat);
    surround.rotation.x = -Math.PI / 2;
    surround.position.y = -0.02;
    surround.receiveShadow = true;
    scene.add(surround);

    try { buildTray(); } catch (e) { console.warn('3D tray skipped', e); }

    const geo = makeRoundedBoxGeometry(DIE_SIZE, DIE_BEVEL, 8);
    const initTheme = resolveDiceTheme();
    dieMats = FACE_NUMBERS.map(n => newDieMaterial(n, initTheme));
    currentThemeKey = themeSignature();
    currentFx = (resolveDiceTheme() || {}).fx || null;
    dieMesh = new THREE.Mesh(geo, dieMats);
    dieMesh.castShadow = true;
    scene.add(dieMesh);

    world = new CANNON.World({ gravity: new CANNON.Vec3(0, -32, 0) });
    world.allowSleep = true;
    world.broadphase = new CANNON.NaiveBroadphase();

    floorPMat = new CANNON.Material('floor');
    diePMat = new CANNON.Material('die');
    world.addContactMaterial(new CANNON.ContactMaterial(floorPMat, diePMat, {
      friction: 0.4, restitution: 0.46
    }));
    world.addContactMaterial(new CANNON.ContactMaterial(diePMat, diePMat, {
      friction: 0.25, restitution: 0.4
    }));

    const floorBody = new CANNON.Body({ mass: 0, shape: new CANNON.Plane(), material: floorPMat });
    floorBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    world.addBody(floorBody);

    // Invisible walls — keep die in the camera-visible play area.
    const walls = [
      { p: [0, 0, WALL_BACK],   r: [0, 0, 0] },
      { p: [0, 0, WALL_FRONT],  r: [0, Math.PI, 0] },
      { p: [-WALL_SIDE, 0, 0],  r: [0,  Math.PI / 2, 0] },
      { p: [ WALL_SIDE, 0, 0],  r: [0, -Math.PI / 2, 0] }
    ];
    walls.forEach(d => {
      const b = new CANNON.Body({ mass: 0, shape: new CANNON.Plane(), material: floorPMat });
      b.position.set(d.p[0], d.p[1], d.p[2]);
      b.quaternion.setFromEuler(d.r[0], d.r[1], d.r[2]);
      world.addBody(b);
    });

    addCornerWalls(world, floorPMat);

    dieBody = new CANNON.Body({
      mass: 1.2,
      shape: new CANNON.Box(new CANNON.Vec3(DIE_SIZE / 2, DIE_SIZE / 2, DIE_SIZE / 2)),
      material: diePMat,
      allowSleep: true,
      sleepSpeedLimit: 0.14,
      sleepTimeLimit: 0.45,
      linearDamping: 0.1,
      angularDamping: 0.1
    });
    world.addBody(dieBody);

    // Tap sound on each meaningful bounce while the throw is in flight.
    dieBody.addEventListener('collide', (e) => {
      if (!throwing) return;
      const c = e && e.contact;
      const v = c && typeof c.getImpactVelocityAlongNormal === 'function'
        ? Math.abs(c.getImpactVelocityAlongNormal())
        : 0;
      if (v >= 1.4) playImpactTap(v);
    });

    dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -DRAG_Y);
    raycaster = new THREE.Raycaster();
  }

  function resetDie() {
    dieBody.type = CANNON.Body.DYNAMIC;
    dieBody.position.set(duelActive() ? -WALL_SIDE / 2 : 0, 0.9, DRAG_Z_MAX - 0.4);
    dieBody.velocity.set(0, 0, 0);
    dieBody.angularVelocity.set(0, 0, 0);
    dieBody.quaternion.setFromEuler(
      Math.random() * 0.5, Math.random() * 0.5, Math.random() * 0.5
    );
    dieBody.wakeUp();
  }

  // ── Camera framing ─────────────────────────────────────────────────
  // The camera is placed so the whole tray fills the canvas whatever its
  // shape: no empty band above the table, no clipped corners, and a strip
  // kept free at the bottom for the Roll-again row. The view tilts lower as
  // the canvas gets shorter (e.g. once the score chips appear underneath).
  let _camGoal = null, _camNow = null, _fitCam = null, _lastFitKey = '';
  function _computeFit(w, h) {
    const side = 6, top = 16, bottom = h > 380 ? 74 : 52;
    const availW = Math.max(40, w - side * 2), availH = Math.max(40, h - top - bottom);
    const ax = availW / w, yt = 1 - 2 * top / h, yb = -1 + 2 * bottom / h;
    const depth = (WALL_FRONT - WALL_BACK) + TRAY_RIM_W * 2, width = (WALL_SIDE + TRAY_RIM_W) * 2;
    const sinE = Math.max(Math.sin(44 * Math.PI / 180), Math.min(Math.sin(68 * Math.PI / 180), (availH / availW) / (depth / width)));
    const elev = Math.asin(sinE), cosE = Math.cos(elev);
    const pts = [];
    trayOutline(TRAY_RIM_W).forEach(q => { pts.push([q[0], 0, -q[1]]); pts.push([q[0], TRAY_RIM_H, -q[1]]); });
    if (!_fitCam) _fitCam = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    _fitCam.aspect = w / h; _fitCam.updateProjectionMatrix();
    const v = new THREE.Vector3();
    let d = 11, tz = (WALL_FRONT + WALL_BACK) / 2;
    for (let i = 0; i < 24; i++) {
      _fitCam.position.set(0, d * sinE, tz + d * cosE);
      _fitCam.lookAt(0, 0, tz);
      _fitCam.updateMatrixWorld(true);
      let xm = 0, y0 = Infinity, y1 = -Infinity;
      for (let k = 0; k < pts.length; k++) {
        v.set(pts[k][0], pts[k][1], pts[k][2]).project(_fitCam);
        xm = Math.max(xm, Math.abs(v.x)); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
      }
      const scale = Math.max(xm / ax, (y1 - y0) / (yt - yb));
      d = Math.max(4, Math.min(40, d * (1 + (scale - 1) * 0.9)));
      // Shift the look-at point along the table so the tray sits centred in
      // the free area (moving it back lowers the picture).
      tz -= ((y0 + y1) / 2 - (yt + yb) / 2) * d * 0.4142 / sinE * 0.8;
    }
    return { px: 0, py: d * sinE, pz: tz + d * cosE, tz: tz };
  }
  function _applyCam(c) {
    camera.position.set(c.px, c.py, c.pz);
    camera.lookAt(0, 0, c.tz);
    // Keep the fog behind the far rim however far back the camera sits.
    if (scene && scene.fog) {
      const d = Math.hypot(c.py, c.pz - c.tz);
      scene.fog.near = d + 8; scene.fog.far = d + 26;
    }
  }
  function fitCamera(snap) {
    if (!camera || !canvasEl) return;
    const w = canvasEl.clientWidth || 1, h = canvasEl.clientHeight || 1;
    if (w < 20 || h < 20) return;
    const key = w + 'x' + h;
    if (key === _lastFitKey && !snap) return;
    _lastFitKey = key;
    const goal = _computeFit(w, h);
    if (snap || !_camNow) { _camNow = goal; _camGoal = null; _applyCam(goal); }
    else { _camGoal = goal; _wakeRender(900); }
  }
  // Ease the camera to its new framing (called every rendered frame).
  function _stepCamera(dt) {
    if (!_camGoal || !_camNow) return;
    const k = 1 - Math.exp(-dt * 9);
    let far = 0;
    ['px', 'py', 'pz', 'tz'].forEach(f => {
      _camNow[f] += (_camGoal[f] - _camNow[f]) * k;
      far = Math.max(far, Math.abs(_camGoal[f] - _camNow[f]));
    });
    if (far < 0.004) { _camNow = _camGoal; _camGoal = null; }
    else _wakeRender(120);
    _applyCam(_camNow);
  }

  let _resizeObs = null;
  function _watchCanvasSize() {
    if (_resizeObs || typeof ResizeObserver !== 'function' || !canvasEl || !canvasEl.parentNode) return;
    _resizeObs = new ResizeObserver(() => onResize());
    _resizeObs.observe(canvasEl.parentNode);
  }
  function onResize() {
    if (!renderer) return;
    const w = canvasEl.clientWidth || 1;
    const h = canvasEl.clientHeight || 1;
    if (w < 20 || h < 20) return;   // overlay hidden — keep the last good size
    _watchCanvasSize();
    if (onResize._w === w && onResize._h === h) return;
    const first = !onResize._w;
    onResize._w = w; onResize._h = h;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    fitCamera(first);
    // setSize clears the canvas; draw straight away so it never flashes empty.
    try { renderer.render(scene, camera); } catch (_) {}
    _wakeRender(300);
  }

  function pointerNDC(ev) {
    const rect = canvasEl.getBoundingClientRect();
    return {
      x: ((ev.clientX - rect.left) / rect.width) * 2 - 1,
      y: -((ev.clientY - rect.top) / rect.height) * 2 + 1
    };
  }

  function pointerOnDragPlane(ev) {
    const ndc = pointerNDC(ev);
    raycaster.setFromCamera(ndc, camera);
    const hit = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(dragPlane, hit)) return null;
    return hit;
  }

  function hitTestDie(ev) {
    const ndc = pointerNDC(ev);
    raycaster.setFromCamera(ndc, camera);
    return raycaster.intersectObject(dieMesh).length > 0;
  }

  function onPointerDown(ev) {
    if (mode === 'multi') return onPointerDownMulti(ev);
    if (throwing) return;
    // Allow grabbing the die, OR starting a flick anywhere if pointer is below die.
    const hitsDie = hitTestDie(ev);
    if (!hitsDie) {
      // Permissive: still let user flick from anywhere — pickup snaps die under finger.
      // Not in the who-goes-first duel though: the right half and the die on
      // it belong to the opponent, so a touch there does nothing.
      if (duelActive()) {
        const dp = pointerOnDragPlane(ev);
        if (dp && dp.x > 0) {
          const other = duel.dice[0] ? duel.dice[0].name : 'your opponent';
          statusEl.textContent = 'That side is ' + other + "'s. Your die is on the left";
          return;
        }
      }
    }
    ev.preventDefault();
    dragging = true;
    _wakeRender(2500);
    dieBody.type = CANNON.Body.KINEMATIC;
    dieBody.velocity.set(0, 0, 0);
    dieBody.angularVelocity.set(0, 0, 0);
    // Fresh random "in-hand" spin axis so the player can't keep a face up
    // by holding still — tick() applies this every frame while dragging.
    {
      const ax = Math.random() * 2 - 1;
      const ay = Math.random() * 2 - 1;
      const az = Math.random() * 2 - 1;
      const al = Math.hypot(ax, ay, az) || 1;
      dieBody._spinAxis = { x: ax / al, y: ay / al, z: az / al };
      dieBody._spinRate = 9 + Math.random() * 5;
    }
    pointerSamples = [];
    try { canvasEl.setPointerCapture(ev.pointerId); } catch (_) {}
    const p = pointerOnDragPlane(ev);
    if (p) {
      if (hitsDie) {
        pickOffset.x = dieBody.position.x - p.x;
        pickOffset.z = dieBody.position.z - p.z;
      } else {
        pickOffset.x = 0; pickOffset.z = 0;
        const cx = clamp(p.x, -DRAG_X_LIMIT, duelActive() ? -DIE_HALF - 0.05 : DRAG_X_LIMIT);
        const cz = clamp(p.z, DRAG_Z_MIN, DRAG_Z_MAX);
        dieBody.position.set(cx, DRAG_Y, cz);
      }
      pointerSamples.push({ t: performance.now(), x: p.x, z: p.z });
      lastDragP = { x: p.x, z: p.z };
    } else {
      lastDragP = null;
    }
    statusEl.textContent = 'Flick to throw!';
  }

  // Tumble-on-drag: while a die is being held, finger motion spins it like
  // it's rolling under your fingertip. Angle = distance × SPIN_GAIN (well above
  // the natural arc-length-over-radius rate, so the die spins visibly fast).
  const SPIN_GAIN = 9.0;
  function applyTumbleTo(body, dx, dz, gain) {
    const dist = Math.hypot(dx, dz);
    if (dist < 0.0005) return;
    const ax = -dz / dist;        // roll axis = horizontal perpendicular to motion
    const az =  dx / dist;
    const angle = dist * (gain || SPIN_GAIN);
    const half = angle * 0.5;
    const s = Math.sin(half), cw = Math.cos(half);
    const dqx = ax * s, dqy = 0, dqz = az * s, dqw = cw;
    const q = body.quaternion;
    const cx = q.x, cy = q.y, cz = q.z, cw2 = q.w;
    const nx = dqw * cx + dqx * cw2 + dqy * cz - dqz * cy;
    const ny = dqw * cy - dqx * cz + dqy * cw2 + dqz * cx;
    const nz = dqw * cz + dqx * cy - dqy * cx + dqz * cw2;
    const nw = dqw * cw2 - dqx * cx - dqy * cy - dqz * cz;
    q.set(nx, ny, nz, nw);
  }
  function applyTumble(dx, dz) { applyTumbleTo(dieBody, dx, dz); }

  // Rotate a body's quaternion by `angle` radians around an arbitrary axis
  // (world-space premultiply). Used for the continuous in-hand spin so the
  // player can't keep a die at a chosen face by holding still.
  function spinBodyAroundAxis(body, axis, angle) {
    const half = angle * 0.5;
    const s = Math.sin(half), cw = Math.cos(half);
    const dqx = axis.x * s, dqy = axis.y * s, dqz = axis.z * s, dqw = cw;
    const q = body.quaternion;
    const cx = q.x, cy = q.y, cz = q.z, cw2 = q.w;
    const nx = dqw * cx + dqx * cw2 + dqy * cz - dqz * cy;
    const ny = dqw * cy - dqx * cz + dqy * cw2 + dqz * cx;
    const nz = dqw * cz + dqx * cy - dqy * cx + dqz * cw2;
    const nw = dqw * cw2 - dqx * cx - dqy * cy - dqz * cz;
    q.set(nx, ny, nz, nw);
  }

  function onPointerMove(ev) {
    if (mode === 'multi') return onPointerMoveMulti(ev);
    if (!dragging) return;
    const p = pointerOnDragPlane(ev);
    if (!p) return;
    if (lastDragP) applyTumble(p.x - lastDragP.x, p.z - lastDragP.z);
    lastDragP = { x: p.x, z: p.z };
    const tx = clamp(p.x + pickOffset.x, -DRAG_X_LIMIT, duelActive() ? -DIE_HALF - 0.05 : DRAG_X_LIMIT);
    const tz = clamp(p.z + pickOffset.z, DRAG_Z_MIN, DRAG_Z_MAX);
    dieBody.position.set(tx, DRAG_Y, tz);
    const now = performance.now();
    pointerSamples.push({ t: now, x: p.x, z: p.z });
    while (pointerSamples.length > 2 && now - pointerSamples[0].t > 200) {
      pointerSamples.shift();
    }
  }

  function onPointerUp(ev) {
    if (mode === 'multi') return onPointerUpMulti(ev);
    if (!dragging) return;
    dragging = false;
    lastDragP = null;
    try { canvasEl.releasePointerCapture(ev.pointerId); } catch (_) {}

    // Velocity from samples in last ~120ms.
    const now = performance.now();
    while (pointerSamples.length > 2 && now - pointerSamples[0].t > 120) {
      pointerSamples.shift();
    }
    let vx = 0, vz = 0;
    if (pointerSamples.length >= 2) {
      const a = pointerSamples[0];
      const b = pointerSamples[pointerSamples.length - 1];
      const dt = Math.max(0.016, (b.t - a.t) / 1000);
      vx = (b.x - a.x) / dt;
      vz = (b.z - a.z) / dt;
    }

    dieBody.type = CANNON.Body.DYNAMIC;
    dieBody.wakeUp();
    // Stop the in-hand auto-spin now that the die is physics-driven.
    dieBody._spinAxis = null;

    const speed = Math.hypot(vx, vz);
    if (speed < 0.6) {
      // Drop without throw — heavier toss + random spin so the player can't
      // keep a chosen face by releasing softly.
      dieBody.velocity.set(
        (Math.random() - 0.5) * 1.8,
        3.4 + Math.random() * 1.4,
        -1.0 - Math.random() * 1.8
      );
      dieBody.angularVelocity.set(
        (Math.random() - 0.5) * 18,
        (Math.random() - 0.5) * 14,
        (Math.random() - 0.5) * 18
      );
    } else {
      const minS = 4, maxS = 22;
      const mag = Math.max(minS, Math.min(maxS, speed * 1.3));
      const k = mag / Math.max(0.01, speed);
      const VX = vx * k;
      const VZ = vz * k;
      const VY = 4.5 + Math.min(7, speed * 0.35);
      dieBody.velocity.set(VX, VY, VZ);
      const spin = 14 + Math.min(26, speed * 1.8);
      dieBody.angularVelocity.set(
        -VZ * 0.7 + (Math.random() - 0.5) * spin,
        (Math.random() - 0.5) * spin * 0.7,
         VX * 0.7 + (Math.random() - 0.5) * spin
      );
    }

    throwing = true;
    settleStart = performance.now();
    singleRelaxTries = 0; singleRestSince = 0;
    statusEl.textContent = 'Rolling…';
    playThrowClatter();
    if (duelActive()) { duel.myThrown = true; syncDuelValues(); }
  }

  function topFaceFor(body) {
    const q = new THREE.Quaternion(
      body.quaternion.x, body.quaternion.y,
      body.quaternion.z, body.quaternion.w
    );
    const normals = [
      new THREE.Vector3( 1, 0, 0),
      new THREE.Vector3(-1, 0, 0),
      new THREE.Vector3( 0, 1, 0),
      new THREE.Vector3( 0,-1, 0),
      new THREE.Vector3( 0, 0, 1),
      new THREE.Vector3( 0, 0,-1)
    ];
    let bestY = -Infinity, bestIdx = 2;
    for (let i = 0; i < 6; i++) {
      const w = normals[i].clone().applyQuaternion(q);
      if (w.y > bestY) { bestY = w.y; bestIdx = i; }
    }
    return FACE_NUMBERS[bestIdx];
  }

  function topFaceNumber() { return topFaceFor(dieBody); }

  function tick(now) {
    rafId = requestAnimationFrame(tick);
    const dt = lastTime ? Math.min(0.05, (now - lastTime) / 1000) : 1 / 60;
    lastTime = now;

    // Idle guard: when the dice are at rest and nothing is animating, skip the
    // physics step and the WebGL render entirely. The continuous 60fps loop was
    // saturating the mobile main thread, which made the DOM buttons overlaid on
    // the canvas (score chips, SCORECARD, DONE, ROLL AGAIN, BONUS) laggy or
    // unresponsive. The raf above still fires every frame, so the moment an
    // interaction sets one of these flags (or bumps _wakeUntil) rendering
    // resumes on the very next frame.
    // NOTE: don't gate on _onFrameCb — the multiplayer-stream bridge sets it
    // once, globally, for every game (solo included), so keying idle off it kept
    // the loop pinned at 60fps during the solo interactive turn and starved the
    // bottom buttons of taps on mobile. The roller only needs to render while
    // something moves; the opponent already holds the settled frame. Only the
    // spectator view (receiving opponent frames) must render continuously.
    const _busy =
      throwing || multiThrowing || dragging || multiDragging ||
      flyTweens.length > 0 || !!luckyBody || luckyHalos.length > 0 ||
      mode === 'spectator' || duelAnimating() || (duelActive() && !duel.closing);
    if (_busy) _wakeUntil = now + 400;      // keep rendering through the settle tail
    if (!_busy && now >= _wakeUntil) return; // at rest — free the main thread

    world.step(1 / 60, dt, 3);
    // While the player is holding the dice, spin each one around its own
    // axis so the orientation at release is unpredictable (no cheating).
    if (mode === 'single' && dragging && dieBody._spinAxis) {
      spinBodyAroundAxis(dieBody, dieBody._spinAxis, dieBody._spinRate * dt);
    }
    if (mode === 'multi' && multiDragging) {
      for (let i = 0; i < multiDiceBodies.length; i++) {
        const b = multiDiceBodies[i];
        if (b._kept) continue;
        if (b._spinAxis) spinBodyAroundAxis(b, b._spinAxis, b._spinRate * dt);
      }
    }
    // Pulse the Lucky-Dice halos while the player is choosing a die.
    if (luckyHalos.length) {
      const pulse = 0.42 + 0.28 * Math.sin(now * 0.006);
      for (const r of luckyHalos) { if (r.material) r.material.opacity = pulse; }
    }
    // Advance "fly to shelf / back to floor" tweens (kept-dice animations).
    if (flyTweens.length) advanceFlyTweens(dt);
    if (duel) advanceDuel(dt, now);
    // Online who-goes-first: stream my die while I drag and throw it.
    if (duelActive() && (dragging || throwing)) duelSend(dragging ? 'drag' : 'throw');
    if (dieMesh) {
      dieMesh.position.copy(dieBody.position);
      dieMesh.quaternion.copy(dieBody.quaternion);
    }
    for (let i = 0; i < multiDiceMeshes.length; i++) {
      multiDiceMeshes[i].position.copy(multiDiceBodies[i].position);
      multiDiceMeshes[i].quaternion.copy(multiDiceBodies[i].quaternion);
    }
    if ((mode === 'multi' || mode === 'spectator') && _onFrameCb) {
      try { _onFrameCb(); } catch (_) {}
    }
    _stepCamera(dt);
    if (mode !== 'single') renderHeldMarkers();
    stepSkinFx(performance.now());
    renderer.render(scene, camera);

    if (mode === 'single' && throwing) {
      const elapsed = now - settleStart;
      const v = dieBody.velocity.length();
      const a = dieBody.angularVelocity.length();
      const atRest =
        dieBody.sleepState === CANNON.Body.SLEEPING ||
        (elapsed > 900 && v < 0.06 && a < 0.06);
      // The roll only counts once the die lies flat and has stayed still for a
      // beat. A die leaning on a wall is tipped back onto the felt first; if
      // it keeps leaning it is laid down gently.
      let settled = false;
      if (stepFlat(dieBody, now)) {
        singleRestSince = 0;
      } else if (atRest || elapsed > 7500) {
        if (topNormalY(dieBody) < FLAT_MIN) {
          singleRestSince = 0;
          if (elapsed <= 7500 && singleRelaxTries < 5) {
            singleRelaxTries++;
            tipTowards(dieBody, duelActive() ? -WALL_SIDE / 2 : 0, (WALL_BACK + WALL_FRONT) / 2, 1, singleRelaxTries);
            settleStart = now;
          } else {
            startFlat(dieBody, DIE_HALF, now);
          }
        } else if (!singleRestSince) {
          singleRestSince = now;
        } else if (now - singleRestSince >= REST_HOLD_MS) {
          settled = true;
        }
      } else {
        singleRestSince = 0;
      }
      if (settled) {
        throwing = false;
        const val = topFaceNumber();
        statusEl.innerHTML = 'You rolled <b style="color:var(--gold)">' + val + '</b>!';
        const finish = (hold) => setTimeout(() => {
          if (!resolveFn) return;
          if (duel) duel.closing = true;
          const r = resolveFn; resolveFn = null;
          closeOverlay();
          r(val);
        }, hold);
        if (duelActive()) {
          // Let any opponent die that is already in the air land first, then
          // hold a beat on the result so both dice can be read together.
          duel.myVal = val;
          duelSend('done');   // final resting pose for the other screens
          duelResult();
          const t0 = performance.now();
          const wait = () => {
            if (!resolveFn) return;
            const due = !!duel && duel.dice.some(d => d.autoAt && d.val !== null && !d.done);
            if ((duelAnimating() || due) && performance.now() - t0 < 9000) { setTimeout(wait, 120); return; }
            const landed = duel ? duel.dice.filter(d => d.done) : [];
            if (landed.length) {
              statusEl.innerHTML = 'You rolled <b style="color:var(--gold)">' + val + '</b> · ' +
                landed.map(d => _escOpp(d.name) + ' <b style="color:#c084fc">' + d.val + '</b>').join(' · ');
            }
            finish(landed.length ? 1500 : 750);
          };
          wait();
        } else {
          finish(750);
        }
      }
    } else if (mode === 'multi' && multiThrowing) {
      const elapsed = now - multiSettleStart;
      const inPlay = multiDiceBodies.filter(b => !b._kept);
      if (authRollFn && authError) {
        multiThrowing = false;
        abortTurnAuth(authError);
      } else {
        // Identical natural settle for solo AND multiplayer: the dice roll with
        // pure physics and simply come to rest. Only the in-play (non-kept)
        // dice need to settle; kept dice are parked kinematically on the shelf.
        const allSettled = inPlay.length === 0 || inPlay.every(b => {
          if (b.sleepState === CANNON.Body.SLEEPING) return true;
          return elapsed > 900 &&
            b.velocity.length() < 0.07 &&
            b.angularVelocity.length() < 0.07;
        });
        let easing = false;
        for (const b of inPlay) if (stepFlat(b, now)) easing = true;
        if (easing) {
          multiRestSince = 0;
        } else if (!(allSettled || elapsed > 8500)) {
          multiRestSince = 0;
        } else {
          // Before locking in the result, re-drop any die that settled stacked
          // on another or cocked. If we moved any, keep simulating until rest.
          if (elapsed <= 8500 && relaxStacks()) {
            multiSettleStart = now;   // give the nudged dice a fresh settle window
            multiRestSince = 0;
          } else if (layDownLeaning(inPlay, now)) {
            // Out of nudges and a die is still leaning: lay it flat.
            multiRestSince = 0;
          } else if (!multiRestSince) {
            multiRestSince = now;     // flat and still: hold a beat before it counts
          } else if (now - multiRestSince < REST_HOLD_MS) {
            // waiting out the beat
          } else if (authRollFn) {
            // MP (client-authoritative): the physics roll IS the result — same
            // as the solo/bot roll and the who-goes-first roll. Read the settled
            // faces, freeze the dice, and REPORT those values to the server
            // (which records them for the opponent + score validation). No
            // reface: the dice keep exactly the value they landed on, so nothing
            // moves or changes after they come to rest.
            multiThrowing = false;
            const faces = [];
            for (let i = 0; i < multiDiceBodies.length; i++) {
              const b = multiDiceBodies[i];
              const v = b._kept ? (b._value | 0) : topFaceFor(b);
              b._value = v; faces[i] = v;
              if (!b._kept) {
                try { b.velocity.set(0, 0, 0); b.angularVelocity.set(0, 0, 0); b.sleep(); } catch (_) {}
              }
            }
            authTargets = faces.slice();
            reportPhysicsRoll(faces);
            settleTurn();
          } else {
            multiThrowing = false;
            if (mpRoll) mpOnPhysicsSettled();
            else settleTurn();
          }
        }
      }
    }

    // Lucky-Dice bounce: wait for the picked die to come to rest, then snap it
    // to the lucky value and refresh the hand.
    if (luckyBody) {
      const elapsed = now - luckyStart;
      const settled = luckyBody.sleepState === CANNON.Body.SLEEPING ||
        (elapsed > 600 &&
         luckyBody.velocity.length() < 0.12 &&
         luckyBody.angularVelocity.length() < 0.12);
      if (settled || elapsed > 4500) finishLuckyRoll();
    }
  }

  function closeOverlay() {
    const closingMode = mode;
    overlay.classList.remove('open');
    setTimeout(() => {
      if (overlay) overlay.style.display = 'none';
      if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
      lastTime = 0;
      throwing = false; dragging = false;
      multiThrowing = false; multiReady = false; multiDragging = false;
      multiPointerSamples = [];
      multiLastDragP = null;
      multiLanes = [];
      multiSuggest = false;
      multiHeldValues = [];
      multiSettledResults = null;
      interactiveTurn = false;
      turnSettled = false;
      turnRollsLeft = 0;
      turnRollsUsed = 0;
      turnPick = null;
      turnResolve = null;
      yamStrike3D = false;
      yamStrikeAttempts = 0;
      mpRoll = false;
      mpRollFn = null;
      mpResolve = null;
      mpServerResp = null;
      mpPhysicsSettled = false;
      mpFlicked = false;
      mpFinished = false;
      authRollFn = null;
      authTargets = null;
      authAwaiting = false;
      authError = null;
      authRollNum = 0;
      authFaced = false;
      specFacesApplied = false;
      luckyPending = false;
      luckyBody = null;
      luckySnapping = false;
      freezePending = false;
      removeLuckyHalos();
      flyTweens = [];
      teardownMultiDice();
      teardownHeld();
      clearSuggest();
      clearActions();
      clearKept();
      if (dieMesh) dieMesh.visible = true;
      // Restore interactive UI for the next non-spectator open.
      if (cancelBtn) cancelBtn.style.display = '';
      if (canvasEl) canvasEl.style.pointerEvents = '';
      if (overlay) {
        const t = overlay.querySelector('.d3d-title');
        if (t) t.textContent = 'YAMIO';
      }
      _oppRolls = [];
      _renderOppRolls();
      teardownDuel();
      _duelOpps = [];
      mode = 'single';
      if ((closingMode === 'multi' || closingMode === 'spectator') && _onCloseCb) {
        try { _onCloseCb(closingMode); } catch (_) {}
      }
    }, 280);
  }

  function teardownMultiDice() {
    for (const m of multiDiceMeshes) { try { scene && scene.remove(m); } catch (_) {} }
    for (const b of multiDiceBodies) { try { world && world.removeBody(b); } catch (_) {} }
    multiDiceMeshes = [];
    multiDiceBodies = [];
    disposePerDieMats();
  }

  // ── Kept ("held") dice shelf ─────────────────────────────────────
  // Mirrors the 2D roller's two-lane shelf: dice the player is keeping are
  // parked off to the side, value-up, instead of being re-thrown. These are
  // visual-only (no physics body) so a flicked throw never collides with them.
  // BoxGeometry material order [+X,-X,+Y,-Y,+Z,-Z] maps to FACE_NUMBERS, so a
  // given number sits on a known local cube face.
  const NUM_TO_NORMAL = {
    1: [ 1, 0, 0], 6: [-1, 0, 0],
    2: [ 0, 1, 0], 5: [ 0,-1, 0],
    3: [ 0, 0, 1], 4: [ 0, 0,-1]
  };
  function quatForFaceUp(num, yaw) {
    const n = NUM_TO_NORMAL[num] || [0, 1, 0];
    const from = new THREE.Vector3(n[0], n[1], n[2]);
    const up = new THREE.Vector3(0, 1, 0);
    const q = new THREE.Quaternion().setFromUnitVectors(from, up);
    if (yaw) {
      const yq = new THREE.Quaternion().setFromAxisAngle(up, yaw);
      q.premultiply(yq);
    }
    return q;
  }

  // Only the tray platform lives outside multiDiceBodies now; the kept dice are
  // the persistent turn dice themselves (parked on the shelf), so they're torn
  // down by teardownMultiDice().
  function teardownHeld() {
    if (heldTray) { try { scene.remove(heldTray); } catch (_) {} heldTray = null; }
  }
  function removeTray() { teardownHeld(); }

  function removeTray() { teardownHeld(); }

  const TURN_DIE_SIZE = 0.62;
  const TURN_DIE_HALF = TURN_DIE_SIZE / 2;

  // ── Kept dice → flat 2D faces under the header ───────────────────
  // Kept dice leave the 3D floor and show as clear 2D faces in the band under
  // the YAMIO header (easier to read than perspective dice). The physics body
  // is parked off-screen; only the in-play dice stay on the felt.
  function keptIndices() {
    const out = [];
    for (let i = 0; i < multiDiceBodies.length; i++) {
      if (multiDiceBodies[i]._kept) out.push(i);
    }
    return out;
  }

  // Hide a kept die's 3D representation and park its body out of the way.
  function parkKeptBody(b, meshIdx) {
    // A held die stays on the felt in its own front-row slot, value up, as a
    // fixed obstacle the next throw bounces off. The gold "HELD" marker drawn
    // over it (renderHeldMarkers) is what tells it apart.
    b.type = CANNON.Body.STATIC;
    b.collisionResponse = true;
    b.velocity.set(0, 0, 0);
    b.angularVelocity.set(0, 0, 0);
    b._spinAxis = null;
    const wasResting = !!b._lined;
    b._lined = true;
    flyTweens = flyTweens.filter(t => t.body !== b);
    const slot = lineSlot(meshIdx);
    b.position.set(slot.x, slot.y, slot.z);
    const m = multiDiceMeshes[meshIdx];
    if (m) {
      m.visible = true;
      // Canonical faces + value-up pose, unless the die is already showing its
      // value where it stands (MP dice may carry remapped faces).
      if (!authRollFn || !wasResting) {
        m.material = multiPerDieMats ? multiPerDieMats[meshIdx] : (multiMats || m.material);
        b.quaternion.copy(quatForFaceUp(b._value || 1, 0));
      } else {
        const q = squaredQuat(b);
        b.quaternion.set(q.x, q.y, q.z, q.w);
      }
    }
  }

  // ── "HELD" markers ───────────────────────────────────────────────
  // A gold glowing frame and a small HELD label drawn over each held die,
  // positioned from the die's place on screen. `specHeld` carries the held
  // flags when we are only watching an opponent.
  let specHeld = null;
  function heldFlags() {
    if (mode === 'spectator') return specHeld || [];
    return multiDiceBodies.map(b => !!(b && b._kept));
  }
  function renderHeldMarkers() {
    if (!keptEl || !camera || !canvasEl) return;
    const flags = heldFlags();
    const w = canvasEl.clientWidth || 1, h = canvasEl.clientHeight || 1;
    const v = new THREE.Vector3();
    let any = false;
    for (let i = 0; i < 5; i++) {
      let el = keptEl.querySelector('[data-held="' + i + '"]');
      const m = multiDiceMeshes[i];
      if (!flags[i] || !m || mode === 'single') { if (el) el.remove(); continue; }
      any = true;
      if (!el) {
        el = document.createElement('div');
        el.className = 'd3d-held';
        el.setAttribute('data-held', String(i));
        el.innerHTML = '<span class="d3d-held-ring"></span><span class="d3d-held-tag"></span>';
        keptEl.appendChild(el);
      }
      const frozen = !!(multiDiceBodies[i] && multiDiceBodies[i]._frozen);
      const tag = el.lastChild, txt = frozen ? '❄ FROZEN' : 'HELD';
      if (tag.textContent !== txt) tag.textContent = txt;
      // Screen box of the die: project its eight corners.
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      const hs = TURN_DIE_HALF;
      for (let c = 0; c < 8; c++) {
        v.set(c & 1 ? hs : -hs, c & 2 ? hs : -hs, c & 4 ? hs : -hs).applyQuaternion(m.quaternion).add(m.position).project(camera);
        const sx = (v.x + 1) / 2 * w, sy = (1 - v.y) / 2 * h;
        x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
      }
      const st = 'left:' + x0.toFixed(1) + 'px;top:' + y0.toFixed(1) + 'px;width:' + (x1 - x0).toFixed(1) + 'px;height:' + (y1 - y0).toFixed(1) + 'px';
      if (el._st !== st) { el._st = st; el.style.cssText = st; }
    }
    keptEl.classList.toggle('show', any);
  }

  // ── Settled dice line up along the front of the tray ───────────────
  // Once a throw comes to rest the in-play dice hop into a tidy row near the
  // player, one fixed slot per die, so they are easy to read and to tap.
  const LINE_GAP = 0.86;
  function lineSlot(idx) {
    const n = 5;
    return {
      x: clamp((idx - (n - 1) / 2) * LINE_GAP, -DRAG_X_LIMIT, DRAG_X_LIMIT),
      y: TURN_DIE_HALF,
      z: WALL_FRONT - 1.0
    };
  }
  // The die's current pose turned about the vertical axis so its sides sit
  // square to the tray. Keeps whichever face is up (used in MP, where the face
  // textures may be remapped and the geometric top face can't be trusted).
  function squaredQuat(b) {
    const q = new THREE.Quaternion(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
    let best = null, bestH = -1;
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]].forEach(a => {
      const v = new THREE.Vector3(a[0], a[1], a[2]).applyQuaternion(q);
      const h = Math.hypot(v.x, v.z);
      if (h > bestH) { bestH = h; best = v; }
    });
    const ang = Math.atan2(best.x, best.z);
    const snapped = Math.round(ang / (Math.PI / 2)) * (Math.PI / 2);
    const fix = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), snapped - ang);
    return fix.multiply(q);
  }
  function lineUpDice() {
    let k = 0;
    for (let i = 0; i < multiDiceBodies.length; i++) {
      const b = multiDiceBodies[i];
      if (!b || b._kept) continue;
      b._lined = true;
      const toQ = authRollFn ? squaredQuat(b) : quatForFaceUp(b._value || 1, 0);
      startFly(b, lineSlot(i), toQ, null, { dur: 0.38 + k * 0.05 });
      k++;
    }
    if (k) _wakeRender(1500);
  }

  // Return a die to the felt (value-up) so it can be re-thrown next roll.
  function placeFloorDie(b, meshIdx) {
    const m = multiDiceMeshes[meshIdx];
    if (m) m.visible = true;
    b.type = CANNON.Body.KINEMATIC;
    b.collisionResponse = true;
    b.velocity.set(0, 0, 0);
    b.angularVelocity.set(0, 0, 0);
    const slot = lineSlot(meshIdx);   // back to its own place in the front row
    b.position.set(slot.x, slot.y, slot.z);
    b._lined = true;
    // Drop any face re-skin first: quatForFaceUp orients the GEOMETRIC face,
    // which only shows _value when the materials are in canonical order.
    const _pfm = multiDiceMeshes[meshIdx];
    if (_pfm) _pfm.material = multiPerDieMats ? multiPerDieMats[meshIdx] : (multiMats || _pfm.material);
    b.quaternion.copy(quatForFaceUp(b._value || 1, 0));
  }

  // Render the kept dice as 2D faces in the header band. `animateIdx` is the
  // body index that just flew up, so only it plays the fly-in animation.
  function renderKeptRow(animateIdx) {
    if (!keptEl) return;
    if (keptEl.querySelector('.d3d-kept-row, .d3d-kept-label')) keptEl.innerHTML = '';
    renderHeldMarkers();
    _wakeRender(600);
  }

  function clearKept() {
    specHeld = null;
    if (keptEl) { keptEl.innerHTML = ''; keptEl.classList.remove('show'); }
  }

  // Read-only kept row for the spectator overlay — shows which dice the roller
  // is holding (streamed from their live3d.k), with no tap-to-release.
  function renderSpectatorKept(keptArr) {
    if (!keptEl) return;
    specHeld = [];
    if (Array.isArray(keptArr)) {
      for (let i = 0; i < keptArr.length; i++) { const v = keptArr[i] | 0; specHeld[i] = v >= 1 && v <= 6; }
    }
    if (keptEl.querySelector('.d3d-kept-row, .d3d-kept-label')) keptEl.innerHTML = '';
    renderHeldMarkers();
    _wakeRender(600);
  }

  // Smoothly move a (kinematic) die body from where it is to a target pose.
  function startFly(body, toP, toQ, onDone, opts) {
    opts = opts || {};
    body.type = CANNON.Body.KINEMATIC;
    body.velocity.set(0, 0, 0); body.angularVelocity.set(0, 0, 0);
    body._spinAxis = null;
    // Pass through other dice mid-flight so keeping one never nudges another.
    body.collisionResponse = false;
    flyTweens = flyTweens.filter(t => t.body !== body);
    flyTweens.push({
      body: body,
      fromP: new THREE.Vector3(body.position.x, body.position.y, body.position.z),
      toP: new THREE.Vector3(toP.x, toP.y, toP.z),
      fromQ: new THREE.Quaternion(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w),
      toQ: toQ.clone(),
      // noHop: skip the "hop onto the shelf" arc so the MP guided settle reads
      // as the die simply rolling to rest on its (server-chosen) face.
      t: 0, dur: opts.dur || 0.42, noHop: !!opts.noHop, onDone: onDone || null
    });
  }

  function advanceFlyTweens(dt) {
    for (let i = flyTweens.length - 1; i >= 0; i--) {
      const tw = flyTweens[i];
      tw.t += dt;
      const u = Math.min(1, tw.t / tw.dur);
      // easeInOutQuad with a tiny overshoot-free arc
      const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
      const p = tw.fromP.clone().lerp(tw.toP, e);
      // lift slightly mid-flight so the die "hops" onto the shelf (skipped for
      // the flat guided settle so MP dice just roll to rest, no visible pop)
      if (!tw.noHop) p.y += Math.sin(Math.PI * u) * 0.5;
      tw.body.position.set(p.x, p.y, p.z);
      const q = tw.fromQ.clone().slerp(tw.toQ, e);
      tw.body.quaternion.set(q.x, q.y, q.z, q.w);
      if (u >= 1) {
        tw.body.collisionResponse = true;
        if (tw.onDone) { try { tw.onDone(); } catch (_) {} }
        flyTweens.splice(i, 1);
      }
    }
  }

  function makeTurnDieBody() {
    const body = new CANNON.Body({
      mass: 0.6,
      shape: new CANNON.Box(new CANNON.Vec3(TURN_DIE_HALF, TURN_DIE_HALF, TURN_DIE_HALF)),
      material: diePMat,
      allowSleep: true,
      sleepSpeedLimit: 0.16,
      sleepTimeLimit: 0.45,
      linearDamping: 0.1,
      angularDamping: 0.1
    });
    body.addEventListener('collide', (e) => {
      if (!multiThrowing) return;
      const c = e && e.contact;
      const v = c && typeof c.getImpactVelocityAlongNormal === 'function'
        ? Math.abs(c.getImpactVelocityAlongNormal())
        : 0;
      if (v >= 1.4) playImpactTap(v);
    });
    return body;
  }

  // Build the five persistent turn dice from the incoming game state. Kept dice
  // (held && already rolled) start on the shelf; the rest are parked ready to
  // throw. Body index === die index, so the final dice/held arrays map 1:1.
  function setupTurnDice(diceArr, heldArr) {
    teardownMultiDice();
    removeTray();
    buildMultiAssets(TURN_DIE_SIZE);
    // When the free colour palette is active, give each die its own material
    // set so the five dice can wear five different colours on the felt.
    const pdThemes = perDieThemes();
    multiPerDieMats = pdThemes ? pdThemes.map(buildFaceMatSet) : null;
    for (let i = 0; i < 5; i++) {
      const mesh = new THREE.Mesh(multiGeom, multiPerDieMats ? multiPerDieMats[i] : multiMats);
      mesh.castShadow = true;
      scene.add(mesh);
      multiDiceMeshes.push(mesh);

      const body = makeTurnDieBody();
      const v = (diceArr && diceArr[i]) | 0;
      const kept = !!(heldArr && heldArr[i] && v > 0);
      body._kept = kept;
      body._value = kept ? v : 0;
      body.type = CANNON.Body.KINEMATIC;
      body.velocity.set(0, 0, 0);
      body.angularVelocity.set(0, 0, 0);
      world.addBody(body);
      multiDiceBodies.push(body);
      if (kept) parkKeptBody(body, i); // already-kept dice show as 2D faces up top
    }
    renderKeptRow();      // paint any kept dice into the header band
    armNonKept();         // park the rest ready to flick
  }

  // Park the in-play (non-kept) dice in a fan near the player, ready to throw.
  function armNonKept() {
    const nk = [];
    for (let i = 0; i < multiDiceBodies.length; i++) {
      if (!multiDiceBodies[i]._kept) nk.push(i);
    }
    const count = nk.length;
    // Held dice keep the front row, so the dice to throw wait just behind it.
    const anyKept = count < multiDiceBodies.length;
    multiLanes = [];
    for (let k = 0; k < count; k++) {
      const lane = count === 1 ? 0 : (k / (count - 1) - 0.5) * 2.0;
      const dz = (k % 2 === 0 ? 0 : 0.35);
      multiLanes.push({ dx: lane, dz: dz });
    }
    for (let k = 0; k < count; k++) {
      const b = multiDiceBodies[nk[k]];
      b.type = CANNON.Body.KINEMATIC;
      b.velocity.set(0, 0, 0);
      b.angularVelocity.set(0, 0, 0);
      b._lined = false;
      flyTweens = flyTweens.filter(t => t.body !== b);
      b.position.set(multiLanes[k].dx, TURN_DIE_HALF + 0.02, (anyKept ? WALL_FRONT - 2.25 : DRAG_Z_MAX - 0.2) + multiLanes[k].dz);
      // Back to canonical materials for the new throw (any re-skin from the
      // previous MP settle would skew the next remap). The orientation is
      // randomized on the next line, so the face change can't be seen.
      const _am = multiDiceMeshes[nk[k]];
      if (_am) _am.material = multiPerDieMats ? multiPerDieMats[nk[k]] : (multiMats || _am.material);
      b.quaternion.setFromEuler(Math.random() * 0.35, Math.random() * 0.35, Math.random() * 0.35);
      const ax = Math.random() * 2 - 1, ay = Math.random() * 2 - 1, az = Math.random() * 2 - 1;
      const al = Math.hypot(ax, ay, az) || 1;
      b._spinAxis = { x: ax / al, y: ay / al, z: az / al };
      b._spinRate = 9 + Math.random() * 5;
    }
    multiReady = count > 0;
    multiThrowing = false;
    multiDragging = false;
    multiPointerSamples = [];
    multiLastDragP = null;
    multiSettleStart = 0;
    renderPreThrowBonus();   // offer "Use Bonus" while the dice wait for a flick
  }

  function turnSfx(name) {
    try {
      if (typeof SFX !== 'undefined' && typeof SFX[name] === 'function') SFX[name]();
    } catch (_) {}
  }

  // Tap a settled in-play die → keep it: it leaves the felt and pops up as a
  // 2D face in the header band.
  function holdDie(idx) {
    const b = multiDiceBodies[idx];
    if (!b || b._kept) return;
    _wakeRender(2500);
    b._kept = true;
    // MP: _value already holds the server value and the die may be re-skinned,
    // so the geometric top face no longer matches what the player sees.
    // A lined-up die may still be turning into its slot, so trust the value
    // read when it settled rather than its momentary top face.
    b._value = ((authRollFn || b._lined) && b._value) ? b._value : topFaceFor(b);
    flyTweens = flyTweens.filter(t => t.body !== b);
    parkKeptBody(b, idx);
    renderKeptRow(idx);   // animate this die flying up to the row
    turnSfx('hold');
    renderActions();
    updateSettleStatus();
  }

  // Tap a kept face → release it back onto the felt (re-rolls next throw).
  function unholdDie(idx) {
    if (yamStrike3D) return;   // the four locked 1s can't be released
    const b = multiDiceBodies[idx];
    if (!b || !b._kept) return;
    if (b._frozen) {           // a frozen die is locked for the turn
      if (typeof showToast === 'function') showToast('This die is frozen. It carries to next turn.');
      return;
    }
    _wakeRender(2500);
    b._kept = false;
    placeFloorDie(b, idx);
    renderKeptRow();
    turnSfx('unhold');
    renderActions();
    updateSettleStatus();
  }

  function handleSettleTap(ev) {
    ev.preventDefault();
    const ndc = pointerNDC(ev);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(multiDiceMeshes, false);
    if (!hits.length) return;
    const idx = multiDiceMeshes.indexOf(hits[0].object);
    if (idx < 0) return;
    if (multiDiceBodies[idx]._kept) { unholdDie(idx); return; }   // tap a held die again to release it
    if (luckyPending) { luckyBounce(idx); return; }
    if (freezePending) { freezeDie3D(idx); return; }
    holdDie(idx);
  }

  function fullHandValues() {
    return multiDiceBodies.map(b => b._kept ? b._value : (b._value || topFaceFor(b)));
  }

  function updateSettleStatus() {
    if (!turnSettled || !statusEl) return;
    const rolled = multiDiceBodies.filter(b => !b._kept).map(b => b._value);
    statusEl.innerHTML = rolled.length
      ? ('Rolled <b style="color:var(--gold)">' + rolled.join(' · ') + '</b> · tap a die to hold it')
      : 'All dice held. Pick a score';
  }

  // Dice have come to rest: lock in the rolled faces, show what the hand can
  // score, and surface the keep / roll-again / done controls.
  // ── Anti-stacking / cocked-die cleanup ───────────────────────────
  // A die that comes to rest on top of another (elevated) or leaning on its
  // side against a die/wall (cocked) doesn't show a clean top face. We don't
  // lock in the result or reveal the "roll again" controls until every die is
  // lying flat: after the throw settles we detect any such die and shove it off
  // so it topples down and re-settles flat, then re-check — bounded so it always
  // terminates.
  const MAX_RELAX_TRIES = 8;
  // Min y of the most-upward face normal to count a die as "lying flat". 1.0 is
  // perfectly flat; 0.97 ≈ within ~14° of flat. Anything less is on its side and
  // gets knocked over before we show the result.
  const FLAT_MIN = 0.97;

  // y-component of the most-upward face normal: ~1.0 when the die lies flat,
  // lower when it's tilted/cocked.
  function topNormalY(body) {
    const q = new THREE.Quaternion(
      body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w
    );
    const normals = [
      [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]
    ];
    let best = -Infinity;
    for (const n of normals) {
      const y = new THREE.Vector3(n[0], n[1], n[2]).applyQuaternion(q).y;
      if (y > best) best = y;
    }
    return best;
  }

  // How long every die must lie flat and still before the roll counts.
  const REST_HOLD_MS = 320;

  // Let a leaning die fall the way it would on a real table: its foot slides
  // out toward (tx, tz) and it rolls down onto the face that is nearly on
  // top. No hop. `scale` is the die size relative to 1; `attempt` (1, 2, ...)
  // makes each retry a little firmer.
  function tipTowards(b, tx, tz, scale, attempt) {
    const k = Math.max(1, attempt || 1);
    let dx = tx - b.position.x, dz = tz - b.position.z;
    let len = Math.hypot(dx, dz);
    if (len < 1e-3) { const a = Math.random() * Math.PI * 2; dx = Math.cos(a); dz = Math.sin(a); len = 1; }
    dx /= len; dz /= len;
    // The face closest to pointing up, and the axis that turns it fully up.
    const q = new THREE.Quaternion(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
    let best = null;
    [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].forEach(n => {
      const w = new THREE.Vector3(n[0], n[1], n[2]).applyQuaternion(q);
      if (!best || w.y > best.y) best = w;
    });
    const axis = new THREE.Vector3().crossVectors(best, new THREE.Vector3(0, 1, 0));
    if (axis.lengthSq() < 1e-4) axis.set(dz, 0, -dx);
    axis.normalize();
    b.type = CANNON.Body.DYNAMIC;
    b.wakeUp();
    const slide = (0.45 + 0.3 * k) * scale;
    b.velocity.set(dx * slide, k > 2 ? 0.35 * (k - 2) * scale : 0, dz * slide);
    const turn = 1.6 + 0.9 * k;
    b.angularVelocity.set(axis.x * turn, axis.y * turn, axis.z * turn);
  }

  // Where a die would sit if it were laid flat with its current top face up:
  // on the felt, just clear of the walls.
  function flatTarget(body, half, others) {
    const q = new THREE.Quaternion(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);
    const axes = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    let best = null;
    for (const n of axes) {
      const w = new THREE.Vector3(n[0], n[1], n[2]).applyQuaternion(q);
      if (!best || w.y > best.y) best = w;
    }
    const q1 = new THREE.Quaternion().setFromUnitVectors(best.normalize(), new THREE.Vector3(0, 1, 0)).multiply(q);
    const pad = half + 0.18;
    const x = clamp(body.position.x, -WALL_SIDE + pad, WALL_SIDE - pad);
    const z = clamp(body.position.z, WALL_BACK + pad, WALL_FRONT - pad);
    // Resting on another die: straighten it but leave it at its height.
    let y = FLOOR_Y + half;
    (others || []).forEach(o => {
      if (o !== body && Math.hypot(o.position.x - x, o.position.z - z) < half * 2.05) y = Math.max(y, body.position.y);
    });
    return { q: q1, x, y, z };
  }

  // Lay a die flat over a short ease. stepFlat() moves it each frame and
  // returns true while it is still easing.
  const FLAT_MS = 300;
  function startFlat(body, half, now, others) {
    const t = flatTarget(body, half, others);
    body._flat = {
      t0: now,
      q0: new THREE.Quaternion(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w),
      p0: { x: body.position.x, y: body.position.y, z: body.position.z }, t
    };
    body.type = CANNON.Body.KINEMATIC;
    body.velocity.set(0, 0, 0); body.angularVelocity.set(0, 0, 0);
    _wakeRender(1200);
  }
  function stepFlat(body, now) {
    const f = body && body._flat;
    if (!f) return false;
    const k = Math.min(1, (now - f.t0) / FLAT_MS), e = 1 - Math.pow(1 - k, 3);
    const q = f.q0.clone().slerp(f.t.q, e);
    body.position.set(f.p0.x + (f.t.x - f.p0.x) * e, f.p0.y + (f.t.y - f.p0.y) * e, f.p0.z + (f.t.z - f.p0.z) * e);
    body.quaternion.set(q.x, q.y, q.z, q.w);
    body.velocity.set(0, 0, 0); body.angularVelocity.set(0, 0, 0);
    if (k >= 1) {
      body._flat = null;
      body.type = CANNON.Body.DYNAMIC;
      try { body.sleep(); } catch (_) {}
      return false;
    }
    return true;
  }
  function layDownLeaning(inPlay, now) {
    const bad = inPlay.filter(b => topNormalY(b) < FLAT_MIN);
    bad.forEach(b => startFlat(b, TURN_DIE_HALF, now, inPlay));
    return bad.length > 0;
  }

  // Local testing only: prop the dice in play against a wall mid-roll, to
  // exercise the handling above. `noTips` skips straight to the lay-down.
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
    window.__d3dLean = function (noTips) {
      const lean = (b, half, i) => {
        b._flat = null; b.type = CANNON.Body.DYNAMIC;
        b.position.set(-WALL_SIDE + half * 1.25, half * 1.35, -1 + i * half * 2.6);
        b.quaternion.setFromEuler(0.1, 0.3 * i, 0.6);
        b.velocity.set(0, 0, 0); b.angularVelocity.set(0, 0, 0); b.sleep();
      };
      if (mode === 'single' && throwing) { lean(dieBody, DIE_HALF, 0); if (noTips) singleRelaxTries = 99; return topNormalY(dieBody); }
      if (mode === 'multi' && multiThrowing) {
        const ip = multiDiceBodies.filter(b => !b._kept); ip.forEach((b, i) => lean(b, TURN_DIE_HALF, i));
        if (noTips) multiRelaxTries = MAX_RELAX_TRIES; return ip.length;
      }
      return null;
    };
    window.__d3dFlat = function () {
      const bs = mode === 'single' ? [dieBody] : multiDiceBodies.filter(b => !b._kept);
      return bs.map(b => +topNormalY(b).toFixed(3));
    };
  }

  // Returns true if it nudged at least one stacked/cocked die (caller keeps
  // simulating); false when all in-play dice already lie flat on the felt.
  // Rather than teleporting a stacked die away (which looks like it jumps to the
  // wall), we give it a gentle sideways shove + tumble so it topples off the die
  // it's resting on and falls naturally onto the felt right beside it.
  function relaxStacks() {
    if (multiRelaxTries >= MAX_RELAX_TRIES) return false;
    const HALF = TURN_DIE_HALF;
    const inPlay = multiDiceBodies.filter(b => !b._kept);
    const bad = inPlay.filter(b =>
      b.position.y > HALF * 1.55 ||   // sitting on top of another die
      topNormalY(b) < FLAT_MIN        // on its side / cocked — not lying flat
    );
    if (!bad.length) return false;
    multiRelaxTries++;
    const TABLE_CZ = (DRAG_Z_MIN + DRAG_Z_MAX) / 2;  // table centre (z)
    for (const b of bad) {
      // Find the nearest other in-play die — the one it might be resting on.
      let nx = 0, nz = 0, nd = Infinity;
      for (const o of inPlay) {
        if (o === b) continue;
        const d = Math.hypot(b.position.x - o.position.x, b.position.z - o.position.z);
        if (d < nd) { nd = d; nx = b.position.x - o.position.x; nz = b.position.z - o.position.z; }
      }
      let dx, dz;
      if (nd < TURN_DIE_SIZE * 1.4) {
        // Stacked on / against another die → shove away from it so it slides off.
        dx = nx; dz = nz;
      } else {
        // Cocked on its own (likely against a wall) → roll toward open felt at
        // the table centre, where it has room to land flat.
        dx = -b.position.x; dz = TABLE_CZ - b.position.z;
      }
      let len = Math.hypot(dx, dz);
      if (len < 1e-3) {                 // dead-centre → pick a random heading
        const a = Math.random() * Math.PI * 2;
        dx = Math.cos(a); dz = Math.sin(a); len = 1;
      }
      dx /= len; dz /= len;
      // Don't shove into a nearby wall (would just cock it again) — flip away.
      if (b.position.x >  DRAG_X_LIMIT - 0.4 && dx > 0) dx = -dx;
      if (b.position.x < -DRAG_X_LIMIT + 0.4 && dx < 0) dx = -dx;
      if (b.position.z >  DRAG_Z_MAX  - 0.4 && dz > 0) dz = -dz;
      if (b.position.z <  DRAG_Z_MIN  + 0.4 && dz < 0) dz = -dz;

      b.type = CANNON.Body.DYNAMIC;
      b.collisionResponse = true;
      b._spinAxis = null;
      b.wakeUp();
      // Leaning with its foot on the felt (against a wall or another die):
      // let it slide out and fall onto its face, no hop.
      if (b.position.y <= HALF * 1.55) {
        tipTowards(b, b.position.x + dx, b.position.z + dz, TURN_DIE_SIZE, multiRelaxTries);
        continue;
      }
      // Sitting on top of another die. Gentle lift + sideways tip so it topples off and lands right beside the
      // stack — just enough to clear the die below, not a shove across the felt.
      const push = 0.85 + Math.random() * 0.45;
      b.velocity.set(dx * push, 0.6 + Math.random() * 0.35, dz * push);
      // Roll about the axis perpendicular to the push so it tumbles as it goes.
      const spin = 5 + Math.random() * 3;
      b.angularVelocity.set(
        dz * spin + (Math.random() - 0.5) * 3,
        (Math.random() - 0.5) * 3,
        -dx * spin + (Math.random() - 0.5) * 3
      );
    }
    return true;
  }

  function settleTurn() {
    turnSettled = true;
    for (let i = 0; i < multiDiceBodies.length; i++) {
      const b = multiDiceBodies[i];
      // In MP the value was set from the server during the guided settle — keep
      // it (the die is already oriented to it); only read the physics face solo.
      if (!b._kept && !authRollFn) b._value = topFaceFor(b);
      // Freeze the settled in-play dice. Otherwise, later frames that re-run the
      // physics step (e.g. when holding a die wakes the render loop) re-integrate
      // these not-fully-asleep bodies and nudge them a degree or two — a jog the
      // opponent sees as a "little spin" on every hold. Sleeping them keeps their
      // pose exactly put; a re-roll wakes them again via armNonKept/multiFlick.
      if (!b._kept) {
        try { b.velocity.set(0, 0, 0); b.angularVelocity.set(0, 0, 0); b.sleep(); } catch (_) {}
      }
    }
    if (yamStrike3D) { settleYamStrike(); return; }
    lineUpDice();
    updateSettleStatus();
    renderKeptRow();
    const hand = fullHandValues();
    renderSuggest(hand);
    renderActions();
    if (isYamHand(hand)) celebrateYam();
  }

  // ── YAM! celebration ─────────────────────────────────────────────
  // Five of a kind → a firework burst, a flash, and a "YAM!" popup over the
  // table, plus the celebratory chime. Self-contained so it works inside the
  // 3D overlay (the 2D #yumRollFlash reads the 2D dice, which aren't set yet).
  function isYamHand(vals) {
    return Array.isArray(vals) && vals.length === 5 &&
      vals.every(v => v > 0 && v === vals[0]);
  }
  function playYamFanfare() {
    if (!soundOn()) return;
    try { if (window.SFX && typeof SFX.yum === 'function') { SFX.yum(); return; } } catch (_) {}
    const ctx = diceCtx(); if (!ctx) return;
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(f, now + i * 0.09);
      g.gain.setValueAtTime(0.0001, now + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.18, now + i * 0.09 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.09 + 0.26);
      o.connect(g); g.connect(ctx.destination);
      o.start(now + i * 0.09); o.stop(now + i * 0.09 + 0.28);
    });
  }
  function celebrateYam() {
    if (!yamEl) return;
    const COLORS = ['#f5a623', '#e94560', '#4ecdc4', '#ffd166', '#a855f7', '#22c55e'];
    const N = 30;
    let sparks = '';
    for (let i = 0; i < N; i++) {
      const ang = (i / N) * Math.PI * 2 + Math.random() * 0.35;
      const dist = 110 + Math.random() * 140;
      const tx = (Math.cos(ang) * dist).toFixed(0);
      const ty = (Math.sin(ang) * dist).toFixed(0);
      const c = COLORS[i % COLORS.length];
      const delay = (Math.random() * 0.12).toFixed(2);
      sparks += '<i class="d3d-yam-spark" style="--tx:' + tx + 'px;--ty:' + ty +
        'px;--c:' + c + ';animation-delay:' + delay + 's"></i>';
    }
    yamEl.innerHTML =
      '<div class="d3d-yam-burst">' + sparks + '</div>' +
      '<div class="d3d-yam-card">' +
        '<div class="d3d-yam-title">YAM!</div>' +
        '<div class="d3d-yam-sub">5 OF A KIND</div>' +
      '</div>';
    yamEl.classList.remove('show');
    void yamEl.offsetWidth;     // restart the animations
    yamEl.classList.add('show');
    playYamFanfare();
    clearTimeout(yamEl._t);
    yamEl._t = setTimeout(() => {
      if (yamEl) { yamEl.classList.remove('show'); yamEl.innerHTML = ''; }
    }, 1950);
  }
  function clearYam() {
    if (!yamEl) return;
    clearTimeout(yamEl._t);
    yamEl.classList.remove('show');
    yamEl.innerHTML = '';
  }

  // ── "What you can score" suggestions strip ───────────────────────
  // Reuses possibilities.js's computation against the full hand. Tapping a chip
  // ends the turn with that category as the pick; the toggle writes the dice
  // back and opens its score modal.
  function _escSug(s) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(s);
    return String(s).replace(/[&<>"']/g, c =>
      ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  // Self-contained scoring computation so the 3D overlay always shows options,
  // even if possibilities.js hasn't loaded (or a stale copy is cached). Falls
  // back to the shared helper when present, otherwise reads the game globals.
  function turnPossibilities(hand) {
    try {
      if (typeof window.computeDicePossibilities === 'function') {
        const r = window.computeDicePossibilities(hand);
        if (Array.isArray(r) && r.length) return r;
      }
    } catch (_) {}
    try {
      if (typeof categories === 'undefined' || !Array.isArray(categories)) return [];
      if (!hand.every(v => v > 0)) return [];
      const sc = (typeof scores !== 'undefined' && scores) ? scores : {};
      return categories
        .filter(c => sc[c.id] === undefined)
        .map(c => { let p = 0; try { p = c.calc(hand) | 0; } catch (_) {} return { cat: c, points: p }; })
        .filter(o => o.points > 0)
        .sort((a, b) => b.points - a.points || (b.cat.max || 0) - (a.cat.max || 0));
    } catch (_) { return []; }
  }
  function turnStrikes() {
    try {
      if (typeof window.computeStrikeSuggestions === 'function') {
        const r = window.computeStrikeSuggestions();
        if (Array.isArray(r) && r.length) return r;
      }
    } catch (_) {}
    try {
      if (typeof categories === 'undefined' || !Array.isArray(categories)) return [];
      const sc = (typeof scores !== 'undefined' && scores) ? scores : {};
      return categories
        .filter(c => sc[c.id] === undefined)
        .map(c => ({ cat: c }))
        .sort((a, b) => (a.cat.max || 0) - (b.cat.max || 0));
    } catch (_) { return []; }
  }

  // When the best score this hand can make is low, suggest striking a HARD-to-fill
  // category rather than wasting a useful one: strike Ones (only when there's no 1
  // on the table), and strike Yam — or, if Yam is already gone, Large Straight /
  // Four of a Kind. Only offers categories that would actually score 0 (a strike).
  const SMART_STRIKE_MAX = 20;
  function smartStrikeSuggestions(hand) {
    try {
      if (typeof categories === 'undefined' || !Array.isArray(categories)) return [];
      const sc = (typeof scores !== 'undefined' && scores) ? scores : {};
      const byId = id => categories.find(c => c.id === id);
      const avail = id => sc[id] === undefined && !!byId(id);
      const isStrike = id => {
        const c = byId(id);
        try { return !!c && (c.calc(hand) | 0) === 0; } catch (_) { return false; }
      };
      const has1 = hand.some(v => v === 1);
      const ids = [];
      // Strike Ones if there's no 1 showing (holding for 1s is pointless).
      if (avail('ones') && !has1 && isStrike('ones')) ids.push('ones');
      // The hardest category: Yam. If Yam is already taken, the next hardest.
      if (avail('yum')) {
        if (isStrike('yum')) ids.push('yum');
      } else {
        if (avail('lgStraight') && isStrike('lgStraight')) ids.push('lgStraight');
        if (avail('fourKind') && isStrike('fourKind')) ids.push('fourKind');
      }
      return ids.map(byId).filter(Boolean);
    } catch (_) { return []; }
  }

  function renderSuggest(hand) {
    if (!overlay) return;
    const el = overlay.querySelector('#dice3dSuggest');
    if (!el) return;
    const opts = turnPossibilities(hand) || [];
    const bestPts = opts.length ? (opts[0].points | 0) : 0;
    // Only push the "strike a tough one" options when this hand can't score well.
    const smart = (bestPts < SMART_STRIKE_MAX) ? smartStrikeSuggestions(hand) : [];

    // Icon tiles: each option is a small square — the category's own icon, the
    // points and a short name. Best glows gold, strikes are red.
    const icon = cat => {
      try {
        if (typeof renderIcon === 'function' && cat.icon) return renderIcon(cat.icon);
      } catch (_) {}
      return '';
    };
    const tile = (cat, cls, value) =>
      '<button class="d3d-sug-chip' + cls + '" data-cat="' + _escSug(cat.id) + '">' +
        '<span class="d3d-sug-ic">' + icon(cat) + '</span>' +
        '<span class="d3d-sug-pts">' + value + '</span>' +
        '<span class="d3d-sug-name">' + _escSug(cat.name) + '</span>' +
      '</button>';
    let html = '';
    let tiles = '';
    let title = 'Tap to score';
    if (opts.length) {
      tiles += opts.slice(0, 6).map(({ cat, points }, i) =>
        tile(cat, i === 0 ? ' d3d-sug-best' : '', points | 0)).join('');
    }
    if (smart.length) {
      tiles += smart.map(cat => tile(cat, ' d3d-sug-strike', 'Strike')).join('');
      if (!opts.length) title = 'No score. Strike a tough one';
    }
    if (!opts.length && !smart.length) {
      // No score and nothing tough to sacrifice — surface the cheapest strike.
      const strikes = turnStrikes() || [];
      tiles += strikes.slice(0, 5).map(({ cat }) => tile(cat, ' d3d-sug-strike', 'Strike')).join('');
      title = 'No score. Strike one';
    }
    if (tiles) {
      // One row up to six tiles; more than that splits into two even rows.
      const count = (tiles.match(/d3d-sug-chip/g) || []).length;
      const cols = count <= 6 ? Math.max(count, 4) : Math.ceil(count / 2);
      html = '<div class="d3d-sug-title' + (opts.length ? '' : ' d3d-sug-strike-title') + '">' +
        title + '</div><div class="d3d-sug-list" style="--d3d-cols:' + cols + '">' + tiles + '</div>';
    }

    if (!html) { el.innerHTML = ''; el.classList.remove('show'); return; }
    el.innerHTML = html;
    el.classList.add('show');
    el.querySelectorAll('.d3d-sug-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        promptScore(btn.getAttribute('data-cat'));
      });
    });
  }

  function clearSuggest() {
    pendingScoreCat = null;
    if (!overlay) return;
    const el = overlay.querySelector('#dice3dSuggest');
    if (el) { el.innerHTML = ''; el.classList.remove('show'); }
  }

  // ── In-overlay score confirm ─────────────────────────────────────
  // Tapping a category shows a Confirm/✕ prompt right here instead of dumping
  // the player back to the 2D modal. Confirm commits the score directly.
  function promptScore(catId) {
    if (!catId) return;
    const cat = (typeof categories !== 'undefined' && Array.isArray(categories))
      ? categories.find(c => c.id === catId) : null;
    if (!cat) { finalizeTurn(catId); return; }   // fallback to the 2D modal
    let pts = 0;
    try { pts = cat.calc(fullHandValues()) | 0; } catch (_) {}
    pendingScoreCat = catId;
    closeScorecard();
    const el = overlay && overlay.querySelector('#dice3dSuggest');
    if (!el) { finalizeTurn(catId); return; }
    const label = pts > 0
      ? ('Score <b>' + _escSug(cat.name) + '</b> · <b style="color:var(--gold)">+' + pts + '</b>')
      : ('Strike <b>' + _escSug(cat.name) + '</b> · <b style="color:var(--accent)">0</b>');
    el.innerHTML =
      '<div class="d3d-confirm">' +
        '<span class="d3d-confirm-label">' + label + '</span>' +
        '<div class="d3d-confirm-btns">' +
          '<button class="d3d-confirm-yes" type="button">Confirm</button>' +
          '<button class="d3d-confirm-no" type="button" title="Back">✕</button>' +
        '</div>' +
      '</div>';
    el.classList.add('show');
    el.querySelector('.d3d-confirm-yes').addEventListener('click', confirmScore3D);
    el.querySelector('.d3d-confirm-no').addEventListener('click', cancelScore3D);
  }
  function cancelScore3D() {
    pendingScoreCat = null;
    renderSuggest(fullHandValues());
  }
  // Commit the picked category's score straight from the 3D overlay: write the
  // final hand to the 2D game, set the modal state, close the overlay and let
  // the 2D confirmScore commit it (applying Double Points etc.) — no 2D modal.
  function confirmScore3D() {
    const catId = pendingScoreCat;
    pendingScoreCat = null;
    if (!catId) return;
    const hand = fullHandValues();
    const cat = (typeof categories !== 'undefined' && Array.isArray(categories))
      ? categories.find(c => c.id === catId) : null;
    let pts = 0;
    if (cat) { try { pts = cat.calc(hand) | 0; } catch (_) {} }
    try {
      if (Array.isArray(dice)) for (let i = 0; i < 5 && i < dice.length; i++) dice[i] = hand[i] | 0;
      if (Array.isArray(held)) for (let i = 0; i < 5 && i < held.length; i++) held[i] = !!(multiDiceBodies[i] && multiDiceBodies[i]._kept);
      if (typeof rolled !== 'undefined') rolled = true;
      if (typeof rollsLeft !== 'undefined') rollsLeft = 0;
      if (typeof activeModal !== 'undefined') activeModal = catId;
      if (typeof selectedScore !== 'undefined') selectedScore = pts;
    } catch (_) {}
    // Multiplayer: submit NOW, before closing the overlay. The old relay set
    // activeModal, closed the overlay, and only called confirmScore() 360ms
    // later — in MP that window let room-snapshot updates disturb the shared
    // state (and a renderDice() throw abort the whole relay), silently dropping
    // the score. Calling confirmScore() synchronously means its MP branch reads
    // activeModal/currentTurnId exactly as just set and kicks off the server
    // submit immediately; the overlay close follows.
    const isMp = (typeof mpMode !== 'undefined' && mpMode);
    if (isMp) {
      // MP: resolve the turn with the picked category and let the roll-toggle
      // apply the dice to the 2D card and open the normal score modal. The old
      // in-overlay confirmScore() submit raced the overlay close and silently
      // dropped the score; routing through the 2D modal uses the same reliable
      // server-submit path as manual play.
      finalizeTurn(catId);
      return;
    }
    finalizeTurn(null, true);   // close the overlay without the toggle's writeback
    // Solo/bot: unchanged — wait out the overlay fade, then commit locally.
    // Separate try/catch per call: a renderDice() failure must never stop the
    // score from being committed.
    setTimeout(() => {
      try { if (typeof renderDice === 'function') renderDice(true); } catch (_) {}
      try { if (typeof confirmScore === 'function') confirmScore(); } catch (e) { console.warn('confirmScore (3D) failed', e); }
    }, 360);
  }

  // Bottom row owns "Done" (+ "Scorecard"); "Roll again" floats on the table.
  // In power-up mode the "Bonus" button normally rides next to "Roll again";
  // when no rolls are left (so that floating row is hidden) surface Bonus here
  // instead, so the player can still see their power-ups at the end of the roll.
  function renderActions() {
    if (!actionsEl) return;
    clearPreThrowBonus();   // settle UI takes over from the pre-throw bonus button
    const rollsRemain = turnRollsLeft - turnRollsUsed;
    const nonKept = multiDiceBodies.filter(b => !b._kept).length;
    const bonusHere = powerupActive() && (rollsRemain <= 0 || nonKept === 0);
    const invN = powerupInventory().length;
    const bonusBtn = bonusHere
      ? '<button class="d3d-act-btn d3d-act-bonus" data-act="bonus">⚡ Bonus' +
          (invN ? ' (' + invN + ')' : '') + '</button>'
      : '';
    actionsEl.innerHTML =
      '<div class="d3d-act-row">' +
        bonusBtn +
        '<button class="d3d-act-btn d3d-act-card" data-act="card">Scorecard</button>' +
        '<button class="d3d-act-btn d3d-act-done" data-act="done">Done</button>' +
      '</div>';
    actionsEl.classList.add('show');
    if (cancelBtn) cancelBtn.style.display = 'none';
    actionsEl.querySelectorAll('[data-act]').forEach(btn => {
      btn.addEventListener('click', () => {
        const a = btn.getAttribute('data-act');
        if (a === 'card') openScorecard();
        else if (a === 'bonus') openBonus();
        else finalizeTurn(null);
      });
    });
    renderReroll();
  }

  function clearActions() {
    if (actionsEl) { actionsEl.innerHTML = ''; actionsEl.classList.remove('show'); }
    clearReroll();
    closeScorecard();
    closeBonus();
    clearPreThrowBonus();
    clearYam();
  }

  // Floating "Roll again" button on the table, with reroll dots showing how
  // many rolls are left. Pops in (CSS) so the player notices they can re-roll.
  function renderReroll() {
    if (!rerollEl) return;
    const nonKept = multiDiceBodies.filter(b => !b._kept).length;
    const rollsRemain = turnRollsLeft - turnRollsUsed;
    if (!turnSettled || rollsRemain <= 0 || nonKept === 0) { clearReroll(); return; }
    const lit = Math.max(0, Math.min(3, rollsRemain));
    let pips = '';
    for (let i = 0; i < 3; i++) pips += '<i class="d3d-rr-pip' + (i < lit ? ' on' : '') + '"></i>';
    // Rebuilding the element replays its CSS pop animation each time. A compact
    // "Scorecard" button sits to the right so the player can peek at what's left
    // or strike a category; in power-up mode a "Bonus" button sits to the left
    // so they can see the power-ups they've earned.
    const inv = powerupInventory();
    const bonusBtn = powerupActive()
      ? '<button class="d3d-rr-bonus" type="button" title="Your power-ups">' +
          '<span class="d3d-rr-bonus-icon">⚡</span>' +
          '<span class="d3d-rr-bonus-label">BONUS</span>' +
          (inv.length ? '<span class="d3d-rr-bonus-count">' + inv.length + '</span>' : '') +
        '</button>'
      : '';
    rerollEl.innerHTML =
      '<div class="d3d-rr-row">' +
        bonusBtn +
        '<button class="d3d-rr-btn" type="button">' +
          '<span class="d3d-rr-top"><span class="d3d-rr-icon">↻</span>' +
          '<span class="d3d-rr-label">ROLL AGAIN</span></span>' +
          '<span class="d3d-rr-pips">' + pips + '</span>' +
        '</button>' +
        '<button class="d3d-rr-card" type="button" title="View scorecard">' +
          '<span class="d3d-rr-card-icon">▤</span>' +
          '<span class="d3d-rr-card-label">SCORE<br>CARD</span>' +
        '</button>' +
      '</div>';
    rerollEl.classList.add('show');
    const btn = rerollEl.querySelector('.d3d-rr-btn');
    if (btn) btn.addEventListener('click', rerollTurn);
    const cardBtn = rerollEl.querySelector('.d3d-rr-card');
    if (cardBtn) cardBtn.addEventListener('click', openScorecard);
    const bonusBtnEl = rerollEl.querySelector('.d3d-rr-bonus');
    if (bonusBtnEl) bonusBtnEl.addEventListener('click', openBonus);
  }

  function clearReroll() {
    if (rerollEl) { rerollEl.innerHTML = ''; rerollEl.classList.remove('show'); }
  }

  // ── Scorecard peek panel ─────────────────────────────────────────
  // Slides up over the table so the player can see every category — what's
  // already taken and what each open one would score with the current hand —
  // and tap an open one to score or strike it (opens the regular score modal).
  function scorecardOpen() {
    return !!(scorecardEl && scorecardEl.classList.contains('show'));
  }
  function openScorecard() {
    if (!scorecardEl) return;
    if (scorecardOpen()) { closeScorecard(); return; } // toggle
    closeBonus();                                       // only one panel at a time
    renderScorecardPanel();
    scorecardEl.classList.add('show');
    // Don't let taps fall through to the dice while the panel is up.
    if (canvasEl) canvasEl.style.pointerEvents = 'none';
  }
  function closeScorecard() {
    if (!scorecardEl) return;
    scorecardEl.classList.remove('show');
    scorecardEl.innerHTML = '';
    // Re-enable die taps if we're still in the settled interactive state.
    if (canvasEl && mode === 'multi') canvasEl.style.pointerEvents = '';
  }

  function renderScorecardPanel() {
    if (!scorecardEl) return;
    if (typeof categories === 'undefined' || !Array.isArray(categories)) {
      scorecardEl.innerHTML =
        '<div class="d3d-sc-sheet"><div class="d3d-sc-head">' +
        '<span class="d3d-sc-title">Scorecard</span>' +
        '<button class="d3d-sc-close" type="button">✕</button></div>' +
        '<div class="d3d-sc-note">Scorecard unavailable right now.</div></div>';
      scorecardEl.querySelector('.d3d-sc-close').addEventListener('click', closeScorecard);
      return;
    }
    const sc = (typeof scores !== 'undefined' && scores) ? scores : {};
    const hand = fullHandValues();
    const handReady = hand.every(v => v > 0);

    const rowFor = (c) => {
      const taken = sc[c.id] !== undefined;
      if (taken) {
        const val = sc[c.id] | 0;
        const right = val === 0
          ? '<span class="d3d-sc-val struck">✕</span>'
          : '<span class="d3d-sc-val">' + val + '</span>';
        return '<div class="d3d-sc-row taken">' +
          '<span class="d3d-sc-name">' + _escSug(c.name) + '</span>' + right + '</div>';
      }
      let pts = 0;
      try { pts = handReady ? (c.calc(hand) | 0) : 0; } catch (_) { pts = 0; }
      const right = '<span class="d3d-sc-pts' + (pts > 0 ? ' scores' : ' zero') + '">' +
        (handReady ? (pts > 0 ? '+' + pts : 'strike') : '–') + '</span>';
      return '<button class="d3d-sc-row open" type="button" data-cat="' + _escSug(c.id) + '">' +
        '<span class="d3d-sc-name">' + _escSug(c.name) + '</span>' + right + '</button>';
    };

    const section = (title, items) =>
      '<div class="d3d-sc-sec-title">' + title + '</div>' + items.map(rowFor).join('');
    const upper = categories.filter(c => c.section === 'upper');
    const lower = categories.filter(c => c.section === 'lower');

    // Upper-bonus progress hint (mirrors the 2D scorecard's 63-for-35 rule).
    let bonusHint = '';
    try {
      const ids = (typeof UPPER_IDS !== 'undefined' && Array.isArray(UPPER_IDS))
        ? UPPER_IDS : upper.map(c => c.id);
      const target = (typeof BONUS_TARGET !== 'undefined') ? BONUS_TARGET : 63;
      const bonus = (typeof upperBonusPoints === 'function') ? upperBonusPoints() : 25;
      let sum = 0;
      ids.forEach(id => { if (sc[id] !== undefined) sum += sc[id] | 0; });
      bonusHint = '<div class="d3d-sc-bonus">Upper: <b>' + sum + '</b> / ' + target +
        ' &nbsp;·&nbsp; +' + bonus + ' bonus at ' + target + '</div>';
    } catch (_) {}

    scorecardEl.innerHTML =
      '<div class="d3d-sc-sheet">' +
        '<div class="d3d-sc-head">' +
          '<span class="d3d-sc-title">Scorecard</span>' +
          '<button class="d3d-sc-close" type="button" title="Close">✕</button>' +
        '</div>' +
        '<div class="d3d-sc-note">Tap an open category to score or strike it.</div>' +
        '<div class="d3d-sc-grid">' +
          '<div class="d3d-sc-col">' + section('UPPER', upper) + bonusHint + '</div>' +
          '<div class="d3d-sc-col">' + section('LOWER', lower) + '</div>' +
        '</div>' +
      '</div>';

    scorecardEl.querySelector('.d3d-sc-close').addEventListener('click', closeScorecard);
    scorecardEl.querySelectorAll('.d3d-sc-row.open').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-cat');
        if (id) promptScore(id);   // closes the scorecard, shows the confirm bar
      });
    });
  }

  // ── Power-up "bonus" peek panel (power-up mode only) ─────────────
  function powerupActive() {
    try { return typeof powerupMode !== 'undefined' && !!powerupMode; }
    catch (_) { return false; }
  }
  function powerupInventory() {
    try {
      return (typeof playerPowerups !== 'undefined' && Array.isArray(playerPowerups))
        ? playerPowerups : [];
    } catch (_) { return []; }
  }
  // After consuming a power-up from inside the 3D overlay, refresh the 2D power-up
  // bar (and DB) so the count isn't stale once the overlay closes.
  function syncPowerupUI() {
    try { if (typeof renderPowerupBar === 'function') renderPowerupBar(); } catch (_) {}
    try { if (typeof syncPowerupsToDb === 'function') syncPowerupsToDb(); } catch (_) {}
  }
  function bonusPanelOpen() {
    return !!(bonusEl && bonusEl.classList.contains('show'));
  }
  function openBonus() {
    if (!bonusEl) return;
    if (bonusPanelOpen()) { closeBonus(); return; } // toggle
    closeScorecard();                                // only one panel at a time
    renderBonusPanel();
    bonusEl.classList.add('show');
    if (canvasEl) canvasEl.style.pointerEvents = 'none';
  }
  function closeBonus() {
    if (!bonusEl) return;
    bonusEl.classList.remove('show');
    bonusEl.innerHTML = '';
    if (canvasEl && mode === 'multi') canvasEl.style.pointerEvents = '';
  }

  function renderBonusPanel() {
    if (!bonusEl) return;
    const inv = powerupInventory();
    const defs = (typeof POWERUPS !== 'undefined' && Array.isArray(POWERUPS)) ? POWERUPS : [];
    const countMap = {};
    inv.forEach(id => { countMap[id] = (countMap[id] || 0) + 1; });
    const ids = Object.keys(countMap);
    let body, note;
    if (!ids.length) {
      note = 'Bonus power-ups you\'ve earned this game.';
      body = '<div class="d3d-sc-note">No power-ups yet. Roll a YAM (5 of a kind) or hit the upper bonus to earn one.</div>';
    } else {
      note = 'Tap a power-up to use it.';
      body = '<div class="d3d-bonus-list">' + ids.map(id => {
        const p = defs.find(x => x.id === id) || { name: id, desc: '', icon: '' };
        const cnt = countMap[id];
        return '<button class="d3d-bonus-row" type="button" data-pup="' + _escSug(id) + '">' +
          '<span class="d3d-bonus-ic">' + (p.icon || '⚡') + '</span>' +
          '<span class="d3d-bonus-text">' +
            '<span class="d3d-bonus-name">' + _escSug(p.name) +
              (cnt > 1 ? ' <b>×' + cnt + '</b>' : '') + '</span>' +
            '<span class="d3d-bonus-desc">' + _escSug(p.desc || '') + '</span>' +
          '</span>' +
          '<span class="d3d-bonus-use">USE</span>' +
        '</button>';
      }).join('') + '</div>';
    }
    bonusEl.innerHTML =
      '<div class="d3d-sc-sheet">' +
        '<div class="d3d-sc-head">' +
          '<span class="d3d-sc-title">Power-Ups</span>' +
          '<button class="d3d-sc-close" type="button" title="Close">✕</button>' +
        '</div>' +
        '<div class="d3d-sc-note">' + note + '</div>' +
        body +
      '</div>';
    bonusEl.querySelector('.d3d-sc-close').addEventListener('click', closeBonus);
    bonusEl.querySelectorAll('.d3d-bonus-row[data-pup]').forEach(btn => {
      btn.addEventListener('click', () => useBonusPowerup(btn.getAttribute('data-pup')));
    });
  }

  // Activate a power-up from inside the 3D overlay. Extra Roll / Double Points
  // map cleanly and keep the player in the 3D roll; Yam-or-Strike and Chance
  // Roll set up the dice directly, so they hand the turn back to the 2D board.
  function useBonusPowerup(id) {
    if (typeof activatePowerup !== 'function') {
      if (typeof showToast === 'function') showToast('Power-ups unavailable right now.');
      return;
    }
    const toast = (m) => { if (typeof showToast === 'function') showToast(m); };
    switch (id) {
      case 'extraRoll': {
        activatePowerup('extraRoll');     // 2D: rollsLeft++ and consume
        turnRollsLeft += 1;               // 3D: grant the extra throw this turn
        closeBonus();
        if (!turnSettled) statusEl.textContent = 'Extra roll granted. Flick to throw!';
        refreshBonusButtons();
        break;
      }
      case 'doublePoints': {
        activatePowerup('doublePoints');  // 2D flag, applied when you score
        closeBonus();
        toast('Double Points armed. Score any category to double it!');
        refreshBonusButtons();
        break;
      }
      case 'undoMove': {
        activatePowerup('undoMove');      // operates on the 2D scorecard
        closeBonus();
        refreshBonusButtons();
        break;
      }
      case 'yamOrStrike': {
        // First-roll only — play it out right here in the 3D overlay.
        if (turnRollsUsed > 0) { toast('Use this before your first throw.'); return; }
        let yumOpen = true;
        try { yumOpen = !(typeof scores !== 'undefined' && scores && scores.yum !== undefined); } catch (_) {}
        if (!yumOpen) { toast("Yum slot already taken. Can't use Yam or Strike!"); return; }
        if (typeof consumePowerup === 'function') { try { consumePowerup('yamOrStrike'); } catch (_) {} }
        syncPowerupUI();
        closeBonus();
        startYamStrike3D();
        break;
      }
      case 'chanceRoll': {
        // Sets the dice directly — only valid before the first throw; then hand
        // the turn back to the board.
        if (turnRollsUsed > 0) { toast('Use this before your first throw.'); return; }
        closeBonus();
        finalizeTurn(null, true);         // close the 3D overlay (no writeback)
        setTimeout(() => { try { activatePowerup('chanceRoll'); } catch (_) {} }, 360);
        break;
      }
      case 'luckyDice': {
        // Rerolls one settled die with lucky odds — needs dice on the table.
        if (!turnSettled) { toast('Lucky Dice rerolls a die after you roll.'); return; }
        if (!multiDiceBodies.some(b => !b._kept)) { toast('No dice on the table to lucky-reroll.'); return; }
        closeBonus();
        enterLuckySelect();
        break;
      }
      case 'freezeDie': {
        // Locks a settled die and carries it to next turn — needs rolled dice.
        if (!turnSettled) { toast('Freeze locks a die after you roll.'); return; }
        if (!multiDiceBodies.some(b => !b._kept)) { toast('No dice on the table to freeze.'); return; }
        closeBonus();
        enterFreezeSelect();
        break;
      }
      default:
        toast('That power-up is used from the board.');
        break;
    }
  }

  // ── "Use Bonus" button shown before the first throw (power-up mode) ──
  // Mirrors the bottom action-row bonus button, but visible while the dice are
  // armed and waiting for a flick, so power-ups can be used before throwing.
  function renderPreThrowBonus() {
    if (!preBonusEl) return;
    const show = interactiveTurn && powerupActive() && !yamStrike3D &&
      multiReady && !turnSettled && !multiThrowing;
    if (!show) { clearPreThrowBonus(); return; }
    const invN = powerupInventory().length;
    preBonusEl.innerHTML =
      '<button class="d3d-act-btn d3d-act-bonus" type="button">⚡ Use Bonus' +
        (invN ? ' (' + invN + ')' : '') + '</button>';
    preBonusEl.classList.add('show');
    const b = preBonusEl.querySelector('button');
    if (b) b.addEventListener('click', openBonus);
  }
  function clearPreThrowBonus() {
    if (preBonusEl) { preBonusEl.innerHTML = ''; preBonusEl.classList.remove('show'); }
  }
  // Refresh whichever bonus buttons are currently on screen (counts change when
  // a power-up is consumed).
  function refreshBonusButtons() {
    if (!turnSettled) renderPreThrowBonus();
    else renderActions();
  }

  // ── Yam-or-Strike, played inside the 3D overlay ──────────────────
  // Lock four dice as 1s on the shelf, then auto-throw the fifth die up to three
  // times trying for a 1. Five 1s → YAM (fireworks); otherwise the Yum slot is
  // struck. Scoring is handed to the 2D resolveYamOrStrike so the special points
  // and auto-commit match the board version.
  const YAM_MAX_ATTEMPTS = 3;
  function startYamStrike3D() {
    yamStrike3D = true;
    yamStrikeAttempts = 0;          // counted per flick in onPointerUpMulti
    try { if (typeof yamOrStrikeActive !== 'undefined') yamOrStrikeActive = true; } catch (_) {}
    // Lock the first four dice as 1s (parked on the shelf); the fifth is in play.
    for (let i = 0; i < multiDiceBodies.length; i++) {
      const b = multiDiceBodies[i];
      if (i < 4) { b._kept = true; b._value = 1; parkKeptBody(b, i); }
      else { b._kept = false; }
    }
    renderKeptRow();
    clearPreThrowBonus();
    clearSuggest();
    clearActions();
    turnSettled = false;
    if (cancelBtn) cancelBtn.style.display = 'none';
    armNonKept();                  // fan the lone in-play die, ready to flick
    statusEl.textContent = 'YAM OR STRIKE: flick the die for a 1!';
  }

  function settleYamStrike() {
    const inPlay = multiDiceBodies.find(b => !b._kept);
    const v = inPlay ? (inPlay._value || topFaceFor(inPlay)) : 0;
    renderKeptRow();
    if (v === 1) {
      statusEl.innerHTML = 'YAM! Five <b style="color:var(--gold)">1</b>s!';
      celebrateYam();
      setTimeout(() => finishYamStrike(true), 1500);
      return;
    }
    if (yamStrikeAttempts >= YAM_MAX_ATTEMPTS) {
      statusEl.innerHTML = 'Rolled <b style="color:var(--accent)">' + v + '</b>. Yum struck!';
      setTimeout(() => finishYamStrike(false), 1200);
      return;
    }
    // Not a 1 yet, throws remain — re-arm the die so the player flicks again.
    const left = YAM_MAX_ATTEMPTS - yamStrikeAttempts;
    turnSettled = false;
    armNonKept();
    statusEl.innerHTML = 'Rolled <b>' + v + '</b>. Need a 1! ' + left +
      ' flick' + (left === 1 ? '' : 's') + ' left';
  }

  // Conclude: push the final hand to the 2D game and let resolveYamOrStrike
  // score the Yum slot (YAM points or strike), then close the overlay.
  function finishYamStrike(success) {
    yamStrike3D = false;
    clearReroll();
    const inPlay = multiDiceBodies.find(b => !b._kept);
    const v = inPlay ? (inPlay._value || 1) : 1;
    try {
      if (Array.isArray(dice)) { dice[0] = dice[1] = dice[2] = dice[3] = 1; dice[4] = v; }
      if (Array.isArray(held)) { held[0] = held[1] = held[2] = held[3] = true; held[4] = false; }
      if (typeof rolled !== 'undefined') rolled = true;
    } catch (_) {}
    finalizeTurn(null, true);   // close the overlay without the normal writeback
    setTimeout(() => {
      try {
        if (typeof renderDice === 'function') renderDice(true);
        if (typeof resolveYamOrStrike === 'function') resolveYamOrStrike(success);
      } catch (_) {}
    }, 360);
  }

  // ── Lucky Dice, played inside the 3D overlay ─────────────────────
  // After a roll, a halo glows around each die on the table; tap one and it
  // bounce-rerolls in place (biased to 5/6) while the others stay still. It's a
  // free reroll — it doesn't use up a roll.
  function showLuckyHalos(color) {
    removeLuckyHalos();
    if (!THREE || !scene) return;
    const c = (color == null) ? 0x6fe9df : color;
    for (let i = 0; i < multiDiceBodies.length; i++) {
      if (multiDiceBodies[i]._kept) continue;
      const geo = new THREE.RingGeometry(TURN_DIE_SIZE * 0.62, TURN_DIE_SIZE * 1.05, 36);
      const mat = new THREE.MeshBasicMaterial({
        color: c, transparent: true, opacity: 0.6,
        side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false
      });
      const ring = new THREE.Mesh(geo, mat);
      ring.rotation.x = -Math.PI / 2;
      const b = multiDiceBodies[i];
      ring.position.set(b.position.x, 0.04, b.position.z);
      scene.add(ring);
      luckyHalos.push(ring);
    }
  }
  function removeLuckyHalos() {
    for (const r of luckyHalos) {
      try { scene.remove(r); r.geometry.dispose(); r.material.dispose(); } catch (_) {}
    }
    luckyHalos = [];
  }

  function enterLuckySelect() {
    luckyPending = true;
    clearReroll();
    clearActions();           // focus the player on picking a die
    clearSuggest();
    showLuckyHalos();
    statusEl.textContent = '✨ Lucky Dice: tap a die to bounce-reroll it (free)';
    if (cancelBtn) { cancelBtn.style.display = ''; cancelBtn.textContent = 'Cancel'; }
  }
  function exitLuckySelect(restoreUI) {
    luckyPending = false;
    removeLuckyHalos();
    if (cancelBtn) cancelBtn.style.display = 'none';
    if (restoreUI && turnSettled) {
      updateSettleStatus();
      renderKeptRow();
      renderSuggest(fullHandValues());
      renderActions();
    }
  }

  function luckyBounce(idx) {
    const b = multiDiceBodies[idx];
    if (!b || b._kept) return;
    if (typeof consumePowerup === 'function') { try { consumePowerup('luckyDice'); } catch (_) {} }
    syncPowerupUI();           // keep the 2D power-up bar in sync
    luckyPending = false;
    removeLuckyHalos();
    if (cancelBtn) cancelBtn.style.display = 'none';
    // Freeze every other die so only the picked one moves.
    for (const o of multiDiceBodies) {
      if (o === b) continue;
      o.type = CANNON.Body.STATIC;
      o.velocity.set(0, 0, 0); o.angularVelocity.set(0, 0, 0);
    }
    // Lucky odds: 2/3 chance of a 5 or 6.
    luckyValue = Math.random() < (2 / 3)
      ? (Math.random() < 0.5 ? 5 : 6)
      : (Math.floor(Math.random() * 4) + 1);
    // Toss it up with a tumble, staying roughly in place.
    b.type = CANNON.Body.DYNAMIC;
    b.collisionResponse = true;
    b._spinAxis = null;
    b.wakeUp();
    b.velocity.set((Math.random() - 0.5) * 1.2, 4.2 + Math.random() * 1.2, (Math.random() - 0.5) * 1.2);
    const spin = 16;
    b.angularVelocity.set(
      (Math.random() - 0.5) * spin, (Math.random() - 0.5) * spin, (Math.random() - 0.5) * spin
    );
    luckyBody = b;
    luckyStart = performance.now();
    statusEl.textContent = '✨ Lucky roll…';
    playThrowClatter();
  }

  // The lucky die has come to rest: settle it flat showing the lucky value, then
  // refresh the suggestions / controls. Never changes the roll count.
  function finishLuckyRoll() {
    const b = luckyBody;
    luckyBody = null;
    if (!b) return;
    luckySnapping = true;
    b._value = luckyValue;
    const toP = { x: b.position.x, y: TURN_DIE_HALF, z: b.position.z };
    const toQ = quatForFaceUp(luckyValue, Math.random() * Math.PI * 2);
    startFly(b, toP, toQ, () => {
      try { b.type = CANNON.Body.STATIC; b.collisionResponse = true; } catch (_) {}
      luckySnapping = false;
      if (!turnSettled) return;
      updateSettleStatus();
      renderKeptRow();
      renderSuggest(fullHandValues());
      renderActions();
    });
  }

  // ── Freeze Dice, played inside the 3D overlay ────────────────────
  // After a roll, a halo glows around each die on the table; tap one and it is
  // locked (kept this turn) and carries its value into your next turn.
  function enterFreezeSelect() {
    freezePending = true;
    clearReroll();
    clearActions();
    clearSuggest();
    showLuckyHalos(0x64b5f6);   // ice-blue halo for freeze
    statusEl.textContent = '❄ Freeze: tap a die to lock it (carries to next turn)';
    if (cancelBtn) { cancelBtn.style.display = ''; cancelBtn.textContent = 'Cancel'; }
  }
  function exitFreezeSelect(restoreUI) {
    freezePending = false;
    removeLuckyHalos();
    if (cancelBtn) cancelBtn.style.display = 'none';
    if (restoreUI && turnSettled) {
      updateSettleStatus();
      renderKeptRow();
      renderSuggest(fullHandValues());
      renderActions();
    }
  }
  function freezeDie3D(idx) {
    const b = multiDiceBodies[idx];
    if (!b || b._kept) return;
    const val = b._value || topFaceFor(b);
    if (typeof consumePowerup === 'function') { try { consumePowerup('freezeDie'); } catch (_) {} }
    // Stage the 2D carry-over (3D die index === game die index).
    try { if (typeof freezeDieIndex !== 'undefined') freezeDieIndex = idx; } catch (_) {}
    try { if (typeof frozenDieValue !== 'undefined') frozenDieValue = val; } catch (_) {}
    syncPowerupUI();
    freezePending = false;
    removeLuckyHalos();
    if (cancelBtn) cancelBtn.style.display = 'none';
    b._frozen = true;          // locked — can't be released this turn
    holdDie(idx);              // keep it on the shelf for the rest of the turn
    statusEl.innerHTML = '❄ Die frozen (<b style="color:var(--gold)">' + val +
      '</b>). Carries to next turn';
  }

  // Re-arm the in-play dice for another flick (keeps the kept dice on the shelf).
  function rerollTurn() {
    if (turnRollsUsed >= turnRollsLeft) return;
    if (multiDiceBodies.filter(b => !b._kept).length === 0) return;
    _wakeRender(2500);
    turnSettled = false;
    clearSuggest();
    clearActions();
    if (cancelBtn) { cancelBtn.style.display = ''; cancelBtn.textContent = 'Skip throw'; }
    armNonKept();
    const keptN = multiDiceBodies.filter(b => b._kept).length;
    statusEl.textContent = keptN ? 'Flick to roll the rest' : 'Grab the dice and flick to throw';
  }

  // End the turn and resolve the promise the toggle is awaiting.
  function finalizeTurn(pick, skipped) {
    if (!turnResolve) return;
    const r = turnResolve; turnResolve = null;
    let result;
    if (skipped) {
      result = { skipped: true, rollsUsed: 0, dice: null, held: null, pick: null };
    } else {
      result = {
        skipped: false,
        rollsUsed: turnRollsUsed,
        dice: multiDiceBodies.map(b => b._kept ? b._value : (b._value || topFaceFor(b))),
        held: multiDiceBodies.map(b => !!b._kept),
        pick: pick || null
      };
    }
    closeOverlay();
    r(result);
  }

  function buildMultiAssets(size) {
    const bevel = size * 0.13;
    if (multiGeom) { try { multiGeom.dispose(); } catch (_) {} }
    multiGeom = makeRoundedBoxGeometry(size, bevel, 8);
    if (!multiMats) {
      const theme = resolveDiceTheme();
      multiMats = FACE_NUMBERS.map(n => newDieMaterial(n, theme));
    }
  }

  function setupMultiDice(count) {
    teardownMultiDice();
    // Smaller dice so all 5 fit in the play area together.
    const SIZE = 0.62;
    const HALF = SIZE / 2;
    buildMultiAssets(SIZE);

    // Pre-compute fan offsets so the dice spread sideways around the finger.
    multiLanes = [];
    for (let i = 0; i < count; i++) {
      const lane = count === 1 ? 0 : (i / (count - 1) - 0.5) * 2.0; // -1..1
      const dz = (i % 2 === 0 ? 0 : 0.35);                          // light zig-zag
      multiLanes.push({ dx: lane, dz: dz });
    }

    // Park the dice in a fan near the player. Kinematic so they don't fall
    // while you line up a flick. On pickup they follow your finger and
    // tumble; on release the swipe vector becomes their velocity.
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(multiGeom, multiMats);
      mesh.castShadow = true;
      scene.add(mesh);
      multiDiceMeshes.push(mesh);

      const body = new CANNON.Body({
        mass: 0.6,
        shape: new CANNON.Box(new CANNON.Vec3(HALF, HALF, HALF)),
        material: diePMat,
        allowSleep: true,
        sleepSpeedLimit: 0.16,
        sleepTimeLimit: 0.45,
        linearDamping: 0.1,
        angularDamping: 0.1
      });
      const lane = multiLanes[i];
      body.position.set(lane.dx, HALF + 0.02, DRAG_Z_MAX - 0.2 + lane.dz);
      body.quaternion.setFromEuler(
        Math.random() * 0.35, Math.random() * 0.35, Math.random() * 0.35
      );
      body.type = CANNON.Body.KINEMATIC;
      body.velocity.set(0, 0, 0);
      body.angularVelocity.set(0, 0, 0);
      // Per-die "auto spin" axis used while the dice are held in the hand —
      // prevents the player from picking a face by holding still.
      const ax = Math.random() * 2 - 1;
      const ay = Math.random() * 2 - 1;
      const az = Math.random() * 2 - 1;
      const al = Math.hypot(ax, ay, az) || 1;
      body._spinAxis = { x: ax / al, y: ay / al, z: az / al };
      body._spinRate = 9 + Math.random() * 5; // rad/s — ~1.5-2 rotations/sec
      body.addEventListener('collide', (e) => {
        if (!multiThrowing) return;
        const c = e && e.contact;
        const v = c && typeof c.getImpactVelocityAlongNormal === 'function'
          ? Math.abs(c.getImpactVelocityAlongNormal())
          : 0;
        if (v >= 1.4) playImpactTap(v);
      });
      world.addBody(body);
      multiDiceBodies.push(body);
    }
    multiReady = true;
    multiThrowing = false;
    multiDragging = false;
    multiPointerSamples = [];
    multiLastDragP = null;
    multiSettleStart = 0;
  }

  // Move every multi die so it sits at (fingerX + lane.dx, fingerZ + lane.dz),
  // hovering at DRAG_Y. The whole group "tracks" the finger as one handful.
  function placeMultiAtFinger(px, pz) {
    // Only the in-play (non-kept) dice follow the finger; kept dice stay parked
    // on the shelf. Lanes are assigned across the throwable dice in order.
    let li = 0;
    for (let i = 0; i < multiDiceBodies.length; i++) {
      const b = multiDiceBodies[i];
      if (b._kept) continue;
      const lane = multiLanes[li++] || { dx: 0, dz: 0 };
      const tx = clamp(px + lane.dx, -DRAG_X_LIMIT, DRAG_X_LIMIT);
      const tz = clamp(pz + lane.dz, DRAG_Z_MIN, DRAG_Z_MAX);
      b.position.set(tx, DRAG_Y, tz);
    }
  }

  function multiFlick(vx, vz, speed) {
    const minS = 4, maxS = 22;
    const mag = Math.max(minS, Math.min(maxS, speed * 1.3));
    const k = mag / Math.max(0.01, speed);
    const VX = vx * k;
    const VZ = vz * k;
    const VY = 3.8 + Math.min(7, speed * 0.35);
    multiDiceBodies.forEach((b) => {
      if (b._kept) return; // kept dice sit out the throw
      b.type = CANNON.Body.DYNAMIC;
      b.wakeUp();
      b._spinAxis = null;
      const jitter = 1.5;
      b.velocity.set(
        VX + (Math.random() - 0.5) * jitter,
        VY + (Math.random() - 0.5) * 0.8,
        VZ + (Math.random() - 0.5) * jitter
      );
      const spin = 16 + Math.min(28, speed * 2.0);
      b.angularVelocity.set(
        -VZ * 0.7 + (Math.random() - 0.5) * spin,
        (Math.random() - 0.5) * spin * 0.7,
         VX * 0.7 + (Math.random() - 0.5) * spin
      );
    });
  }

  function multiSoftDrop() {
    // Weak / no flick → still toss the dice in the air with heavy spin so
    // they can't be released face-up.
    multiDiceBodies.forEach((b) => {
      if (b._kept) return; // kept dice sit out the throw
      b.type = CANNON.Body.DYNAMIC;
      b.wakeUp();
      b._spinAxis = null;
      b.velocity.set(
        (Math.random() - 0.5) * 2.2,
        3.4 + Math.random() * 1.6,
        -1.2 - Math.random() * 2.4
      );
      const spin = 18;
      b.angularVelocity.set(
        (Math.random() - 0.5) * spin,
        (Math.random() - 0.5) * spin,
        (Math.random() - 0.5) * spin
      );
    });
  }

  function onPointerDownMulti(ev) {
    // A Lucky bounce/snap is animating — ignore taps.
    if (luckyBody || luckySnapping) return;
    // After the dice settle in an interactive turn, taps pick dice to keep
    // (fly to the shelf) or un-keep them — they don't start a new throw. During
    // Yam-or-Strike there's no keeping: the player flicks the lone armed die.
    if (!yamStrike3D && interactiveTurn && turnSettled) { _wakeRender(2500); handleSettleTap(ev); return; }
    if (!multiThrowing && interactiveTurn && !yamStrike3D && raycaster) {
      raycaster.setFromCamera(pointerNDC(ev), camera);
      const hit = raycaster.intersectObjects(multiDiceMeshes, false)[0];
      const hi = hit ? multiDiceMeshes.indexOf(hit.object) : -1;
      if (hi >= 0 && multiDiceBodies[hi]._kept) {
        ev.preventDefault();
        _wakeRender(2500);
        unholdDie(hi);
        if (!multiDiceBodies[hi]._kept) armNonKept();   // it joins the dice waiting to be thrown
        return;
      }
    }
    if (!multiReady || multiThrowing) return;
    ev.preventDefault();
    multiDragging = true;
    _wakeRender(2500);
    multiPointerSamples = [];
    try { canvasEl.setPointerCapture(ev.pointerId); } catch (_) {}
    const p = pointerOnDragPlane(ev);
    if (p) {
      multiPointerSamples.push({ t: performance.now(), x: p.x, z: p.z });
      multiLastDragP = { x: p.x, z: p.z };
      // Lift the in-play dice off the floor and snap them to the finger.
      multiDiceBodies.forEach(b => {
        if (b._kept) return;
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
      });
      placeMultiAtFinger(p.x, p.z);
    }
    statusEl.textContent = 'Spin them up. Flick to throw!';
  }

  function onPointerMoveMulti(ev) {
    if (!multiDragging) return;
    const p = pointerOnDragPlane(ev);
    if (!p) return;
    if (multiLastDragP) {
      const dx = p.x - multiLastDragP.x;
      const dz = p.z - multiLastDragP.z;
      // Tumble each in-play die under the fingertip. Slightly lower gain than
      // the single-die mode so the cluster doesn't spin as a chaotic blur.
      for (let i = 0; i < multiDiceBodies.length; i++) {
        if (multiDiceBodies[i]._kept) continue;
        applyTumbleTo(multiDiceBodies[i], dx, dz, 7.5);
      }
    }
    multiLastDragP = { x: p.x, z: p.z };
    placeMultiAtFinger(p.x, p.z);
    const now = performance.now();
    multiPointerSamples.push({ t: now, x: p.x, z: p.z });
    while (multiPointerSamples.length > 2 && now - multiPointerSamples[0].t > 200) {
      multiPointerSamples.shift();
    }
  }

  function onPointerUpMulti(ev) {
    if (!multiDragging) return;
    multiDragging = false;
    multiLastDragP = null;
    try { canvasEl.releasePointerCapture(ev.pointerId); } catch (_) {}

    const now = performance.now();
    while (multiPointerSamples.length > 2 && now - multiPointerSamples[0].t > 120) {
      multiPointerSamples.shift();
    }
    let vx = 0, vz = 0;
    if (multiPointerSamples.length >= 2) {
      const a = multiPointerSamples[0];
      const b = multiPointerSamples[multiPointerSamples.length - 1];
      const dt = Math.max(0.016, (b.t - a.t) / 1000);
      vx = (b.x - a.x) / dt;
      vz = (b.z - a.z) / dt;
    }
    const speed = Math.hypot(vx, vz);
    if (speed < 0.6) multiSoftDrop();
    else multiFlick(vx, vz, speed);

    if (yamStrike3D) yamStrikeAttempts++;     // each flick is an attempt
    else if (interactiveTurn) turnRollsUsed++;
    multiReady = false;
    multiThrowing = true;
    multiRelaxTries = 0; multiRestSince = 0;
    multiSettleStart = performance.now();
    clearPreThrowBonus();
    closeBonus();
    statusEl.textContent = 'Rolling…';
    playThrowClatter();
    // Multiplayer: the flick *is* the roll — ask the server for the
    // authoritative dice exactly once, in parallel with the tumble.
    if (mpRoll && !mpFlicked) { mpFlicked = true; startMpServerRoll(); }
    // MP interactive turn (client-authoritative): the physics decides the
    // dice; we report them to the server AFTER the tumble settles (see the
    // settle branch), so nothing is fetched here. Just clear any stale error.
    if (authRollFn) { authError = null; authAwaiting = false; }
  }

  let libsPromise = null;
  function ensureLibs() {
    if (THREE && CANNON) return Promise.resolve();
    if (libsPromise) return libsPromise;
    // The engine ships with the game (vendor/), so 3D rolls work offline, in
    // the native apps and when the CDN is slow or blocked. The CDN copy is
    // only a fallback if the local file cannot be loaded.
    const load = (local, remote) =>
      import(new URL(local, document.baseURI).href).catch(() => import(remote));
    libsPromise = Promise.all([
      load('vendor/three/three.module.min.js', 'https://unpkg.com/three@0.160.0/build/three.module.js'),
      load('vendor/cannon-es/cannon-es.js', 'https://unpkg.com/cannon-es@0.20.0/dist/cannon-es.js')
    ]).then(([t, c]) => { THREE = t; CANNON = c; })
      .catch(err => { libsPromise = null; throw err; }); // let the next roll retry
    return libsPromise;
  }

  window.throw3DDie = function () {
    return Promise.all([ensureLibs(), ensureBrandFont()]).then(() => {
      if (!overlay) buildOverlay();
      if (!renderer) {
        try { initScene(); }
        catch (e) {
          console.warn('3D dice init failed', e);
          return Math.floor(Math.random() * 6) + 1;
        }
      }
      mode = 'single';
      teardownMultiDice();
      teardownHeld();
      clearSuggest();
      clearActions();
      clearKept();
      multiSuggest = false;
      multiSettledResults = null;
      interactiveTurn = false;
      turnSettled = false;
      turnResolve = null;
      if (dieMesh) dieMesh.visible = true;
      applyDiceTheme();
      try { setupDuel(); } catch (e) { console.warn('3D duel setup skipped', e); teardownDuel(); }
      resetDie();
      statusEl.textContent = duelActive() ? 'Your die is on the left. Drag it and flick to throw' : 'Drag the dice and flick to throw';
      cancelBtn.textContent = 'Skip throw';
      overlay.style.display = 'flex';
      requestAnimationFrame(() => {
        overlay.classList.add('open');
        onResize();
      });

      if (!canvasEl._d3dBound) {
        canvasEl._d3dBound = true;
        canvasEl.addEventListener('pointerdown', onPointerDown);
        canvasEl.addEventListener('pointermove', onPointerMove);
        canvasEl.addEventListener('pointerup', onPointerUp);
        canvasEl.addEventListener('pointercancel', onPointerUp);
        window.addEventListener('resize', onResize);
      }

      if (!rafId) {
        lastTime = 0;
        rafId = requestAnimationFrame(tick);
        _wakeRender(2500);
      }

      return new Promise(res => { resolveFn = res; });
    }).catch(e => {
      console.warn('throw3DDie failed, using random fallback', e);
      return Math.floor(Math.random() * 6) + 1;
    });
  };

  // Run a full in-overlay roll turn (solo/bot only). The player flicks to roll,
  // taps dice to keep them (they fly to the side shelf), can roll again, and
  // taps a suggested score to finish. Resolves with:
  //   { dice:[5], held:[5], rollsUsed, pick: catId|null, skipped: bool }
  //
  // Back-compat: if called the old way — throw3DDice(count) — it still resolves
  // with an array of rolled faces so any legacy caller keeps working.
  // ── MP interactive-turn helper (client-authoritative, solo-style) ──
  // The dice have settled on their physics faces; report those values to the
  // server (which records them as this throw's dice for the opponent + score
  // validation). Runs after the tumble — the dice already show the result, so
  // there is no reface and nothing moves.
  function reportPhysicsRoll(faces) {
    if (!authRollFn) return;
    authAwaiting = true; authError = null;
    const heldArr = multiDiceBodies.map(b => !!b._kept);
    let p;
    try { p = authRollFn(heldArr, faces); } catch (e) { p = Promise.reject(e); }
    Promise.resolve(p).then(resp => {
      authAwaiting = false;
      if (resp && Array.isArray(resp.dice) && resp.dice.length === 5) {
        authRollNum = Number(resp.roll) || authRollNum;
        // Safety net: if the server did NOT honour our physics dice (e.g. the
        // updated rollDice function isn't deployed yet), correct the dice to the
        // server's values so the score can never mismatch what's shown. With the
        // updated server the values match → this is a no-op, no visible motion.
        const srv = resp.dice;
        let mismatch = false;
        for (let i = 0; i < multiDiceBodies.length; i++) {
          if (multiDiceBodies[i]._kept) continue;
          if ((srv[i] | 0) !== (faces[i] | 0)) { mismatch = true; break; }
        }
        if (mismatch) {
          authTargets = srv.slice();
          refaceToServer(srv, () => { try { settleTurn(); } catch (_) {} });
        }
      } else {
        authError = new Error('bad server response');
      }
    }).catch(err => {
      authAwaiting = false;
      authError = err || new Error('roll failed');
      if (window.showToast) showToast('Roll sync failed. Try again');
    });
  }

  // Re-skin a die so the face physics left pointing up SHOWS `targetVal`,
  // without moving anything. The 6 face materials are re-assigned in the order
  // given by a real cube rotation (the one that carries the target face onto
  // the current up face), so the whole die stays a coherent standard die —
  // opposite faces still sum to 7. Visually indistinguishable from the die
  // having simply landed on that number.
  function remapDieMaterials(meshIdx, body, targetVal) {
    const mesh = multiDiceMeshes[meshIdx];
    if (!mesh || !THREE) return;
    const base = multiPerDieMats ? multiPerDieMats[meshIdx] : multiMats;
    if (!base) return;
    const up = topFaceFor(body);        // geometric top face (canonical mapping)
    if (!targetVal || targetVal === up) { mesh.material = base; return; }
    const nT = NUM_TO_NORMAL[targetVal], nU = NUM_TO_NORMAL[up];
    if (!nT || !nU) return;
    const R = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(nT[0], nT[1], nT[2]),
      new THREE.Vector3(nU[0], nU[1], nU[2]));
    const Rinv = R.clone().invert();
    const mats = new Array(6);
    for (let s = 0; s < 6; s++) {
      const n = NUM_TO_NORMAL[FACE_NUMBERS[s]];
      const v = new THREE.Vector3(n[0], n[1], n[2]).applyQuaternion(Rinv);
      const rx = Math.round(v.x), ry = Math.round(v.y), rz = Math.round(v.z);
      let num = FACE_NUMBERS[s];
      for (const k in NUM_TO_NORMAL) {
        const a = NUM_TO_NORMAL[k];
        if (a[0] === rx && a[1] === ry && a[2] === rz) { num = +k; break; }
      }
      mats[s] = base[FACE_NUMBERS.indexOf(num)];
    }
    mesh.material = mats;
  }

  // Make the naturally-settled dice show the server's values (MP): set each
  // in-play die's value and re-skin its faces. No motion — the roll already
  // ended exactly like a solo roll.
  function applyAuthFaces(targets) {
    authFaced = true;
    for (let i = 0; i < multiDiceBodies.length; i++) {
      const b = multiDiceBodies[i];
      if (b._kept) continue;
      const val = (targets[i] | 0) || topFaceFor(b);
      b._value = val;
      try { remapDieMaterials(i, b, val); } catch (_) {}
      // Freeze the die at its resting pose. remapDieMaterials paints the current
      // top face to the server value; if physics kept nudging the body afterward
      // the geometric top face could rotate past an edge and show a neighbouring
      // (wrong) number. Zeroing motion + sleeping locks in the shown value.
      try { b.velocity.set(0, 0, 0); b.angularVelocity.set(0, 0, 0); b.sleep(); } catch (_) {}
    }
  }

  // The server roll failed (not your turn / no rolls / network) — end the turn
  // and let the toggle surface the error. No dice change locally.
  function abortTurnAuth(err) {
    authError = null; authTargets = null; authAwaiting = false;
    const r = turnResolve; turnResolve = null;
    closeOverlay();
    if (r) { try { r({ skipped: false, authError: err || new Error('roll failed') }); } catch (_) {} }
  }

  window.throw3DDice = function (arg, legacyOpts) {
    const optsIn = (arg && typeof arg === 'object') ? arg : (legacyOpts || {});
    const legacyCount = (typeof arg === 'number') ? Math.max(1, Math.min(5, arg | 0)) : 0;
    const legacy = legacyCount > 0;

    const startDice = Array.isArray(optsIn.dice) ? optsIn.dice.slice(0, 5) : [0, 0, 0, 0, 0];
    const startHeld = Array.isArray(optsIn.held) ? optsIn.held.slice(0, 5) : [false, false, false, false, false];
    while (startDice.length < 5) startDice.push(0);
    while (startHeld.length < 5) startHeld.push(false);
    const rollsLeft = Math.max(1, Math.min(3, (optsIn.rollsLeft | 0) || 1));

    const randomResult = () => {
      const d = [], h = [];
      for (let i = 0; i < 5; i++) {
        h.push(!!startHeld[i] && startDice[i] > 0);
        d.push(h[i] ? startDice[i] : Math.floor(Math.random() * 6) + 1);
      }
      return { dice: d, held: h, rollsUsed: 1, pick: null, skipped: false };
    };
    const legacyRandomArr = () => {
      const a = [];
      const k = startHeld.filter((b, i) => !(b && startDice[i] > 0)).length || legacyCount;
      for (let i = 0; i < (legacy ? legacyCount : k); i++) a.push(Math.floor(Math.random() * 6) + 1);
      return a;
    };

    const activeN = startHeld.filter((b, i) => !(b && startDice[i] > 0)).length;

    return Promise.all([ensureLibs(), ensureBrandFont()]).then(() => {
      if (!overlay) buildOverlay();
      if (!renderer) {
        try { initScene(); }
        catch (e) {
          console.warn('3D dice init failed', e);
          if (typeof optsIn.authRoll === 'function') return { fallback: true };
          return legacy ? legacyRandomArr() : randomResult();
        }
      }
      mode = 'multi';
      interactiveTurn = true;
      turnSettled = false;
      turnRollsLeft = rollsLeft;
      turnRollsUsed = 0;
      turnPick = null;
      yamStrike3D = false;
      yamStrikeAttempts = 0;
      luckyPending = false;
      luckyBody = null;
      freezePending = false;
      flyTweens = [];
      authRollFn = (typeof optsIn.authRoll === 'function') ? optsIn.authRoll : null;
      authTargets = null;
      authAwaiting = false;
      authError = null;
      authRollNum = 0;
      authFaced = false;
      // Park the single die out of view so it doesn't share the scene visibly.
      if (dieBody) { dieBody.type = CANNON.Body.STATIC; dieBody.position.set(0, -20, 0); }
      if (dieMesh) dieMesh.visible = false;
      clearSuggest();
      clearActions();
      setupTurnDice(startDice, startHeld);
      applyDiceTheme();
      // Broadcast the full die count in MP so the spectator poses all five
      // transforms 1:1 by index (kept dice stream from off-screen).
      if (_onOpenCb) { try { _onOpenCb(authRollFn ? (multiDiceMeshes.length || 5) : (activeN || 5)); } catch (_) {} }
      const keptN = startHeld.filter((b, i) => b && startDice[i] > 0).length;
      statusEl.textContent = keptN
        ? 'Kept dice are on the shelf. Flick to roll the rest'
        : 'Grab the dice and flick to throw';
      cancelBtn.textContent = 'Skip throw';
      overlay.style.display = 'flex';
      requestAnimationFrame(() => {
        overlay.classList.add('open');
        onResize();
      });

      if (!canvasEl._d3dBound) {
        canvasEl._d3dBound = true;
        canvasEl.addEventListener('pointerdown', onPointerDown);
        canvasEl.addEventListener('pointermove', onPointerMove);
        canvasEl.addEventListener('pointerup', onPointerUp);
        canvasEl.addEventListener('pointercancel', onPointerUp);
        window.addEventListener('resize', onResize);
      }

      if (!rafId) {
        lastTime = 0;
        rafId = requestAnimationFrame(tick);
        _wakeRender(2500);
      }

      return new Promise(res => {
        // For a legacy numeric call, adapt the rich result back to a face array
        // of just the dice that were rolled this turn.
        turnResolve = legacy
          ? (r => {
              if (!r || r.skipped) { res(legacyRandomArr()); return; }
              const arr = [];
              for (let i = 0; i < 5; i++) if (!r.held[i]) arr.push(r.dice[i]);
              res(arr.length ? arr : legacyRandomArr());
            })
          : res;
      });
    }).catch(e => {
      console.warn('throw3DDice failed, using fallback', e);
      if (typeof optsIn.authRoll === 'function') return { fallback: true };
      return legacy ? legacyRandomArr() : randomResult();
    });
  };

  // ── Multiplayer roll: server-authoritative 3D throw ─────────────
  // Runs one roll inside the overlay: the player flicks the unheld dice for a
  // real tumble (broadcast live to opponents via the stream bridge), while the
  // server is asked for the authoritative faces in parallel. Once the tumble
  // rests AND the server answers, the in-play dice are re-faced to the server
  // values and the promise resolves with { skipped, resp, dice, roll }. Holds
  // and scoring stay in the 2D UI — this owns a single roll, not the turn.
  //
  //   opts.dice   [5]   current face values (0 for un-rolled)
  //   opts.held   [5]   which dice are being kept (stay on the shelf)
  //   opts.roll   ()=>Promise<{dice:[5], roll:Number}>  the server roll call
  function startMpServerRoll() {
    let p;
    try { p = mpRollFn ? mpRollFn() : null; }
    catch (e) { p = Promise.reject(e); }
    Promise.resolve(p).then(resp => {
      if (resp && Array.isArray(resp.dice) && resp.dice.length === 5) {
        mpServerResp = resp;
        maybeFinishMpRoll();
      } else {
        finishMpRoll({ error: new Error('bad server response') });
      }
    }).catch(err => { finishMpRoll({ error: err || new Error('roll failed') }); });
  }

  function mpOnPhysicsSettled() {
    mpPhysicsSettled = true;
    if (!mpServerResp) statusEl.textContent = 'Locking it in…';
    maybeFinishMpRoll();
  }

  function maybeFinishMpRoll() {
    if (mpFinished) return;
    if (!mpPhysicsSettled || !mpServerResp) return;
    const resp = mpServerResp;
    refaceToServer(resp.dice, () => finishMpRoll({ resp: resp }));
  }

  // Snap each in-play (non-kept) die to its server face, value-up, with a short
  // fly so the change reads as the dice "settling" rather than a hard pop.
  function refaceToServer(serverDice, done) {
    const nonKept = [];
    for (let i = 0; i < multiDiceBodies.length; i++) {
      if (!multiDiceBodies[i]._kept) nonKept.push(i);
    }
    if (!nonKept.length) { done(); return; }
    statusEl.innerHTML = 'Rolled!';
    let pending = nonKept.length;
    for (const i of nonKept) {
      const b = multiDiceBodies[i];
      const val = (serverDice[i] | 0) || topFaceFor(b);
      b._value = val;
      const toP = { x: b.position.x, y: TURN_DIE_HALF, z: b.position.z };
      // Rotate the die onto its value face with the SMALLEST possible turn:
      // of the four orientations that put `val` up, pick the one closest to the
      // die's current resting pose. A random yaw made the die visibly spin
      // (a big "flip"); the nearest orientation just tips the correct face up,
      // so it reads as a small settle instead.
      const cur = new THREE.Quaternion(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
      let toQ = quatForFaceUp(val, 0), bestDot = -Infinity;
      for (let k = 0; k < 4; k++) {
        const q = quatForFaceUp(val, k * Math.PI / 2);
        const d = Math.abs(q.dot(cur));   // closeness of the two orientations
        if (d > bestDot) { bestDot = d; toQ = q; }
      }
      startFly(b, toP, toQ, () => {
        try { b.type = CANNON.Body.STATIC; } catch (_) {}
        if (--pending === 0) done();
      });
    }
  }

  function finishMpRoll(result) {
    if (mpFinished) return;
    mpFinished = true;
    mpRoll = false;
    const r = mpResolve; mpResolve = null;
    let payload;
    if (result.error) payload = { skipped: false, error: result.error };
    else if (result.skipped) payload = { skipped: true };
    else payload = {
      skipped: false,
      resp: result.resp,
      dice: result.resp.dice.slice(),
      roll: Number(result.resp.roll) || 0
    };
    // On a real result, hold the settled frame briefly so the roller (and any
    // spectators watching the stream) see the final faces before we fade out.
    const delay = (result.error || result.skipped) ? 0 : 550;
    setTimeout(() => {
      closeOverlay();
      if (r) r(payload);
    }, delay);
  }

  window.throw3DDiceMP = function (opts) {
    const o = opts || {};
    const startDice = Array.isArray(o.dice) ? o.dice.slice(0, 5) : [0, 0, 0, 0, 0];
    const startHeld = Array.isArray(o.held) ? o.held.slice(0, 5) : [false, false, false, false, false];
    while (startDice.length < 5) startDice.push(0);
    while (startHeld.length < 5) startHeld.push(false);

    return Promise.all([ensureLibs(), ensureBrandFont()]).then(() => {
      if (!overlay) buildOverlay();
      if (!renderer) {
        try { initScene(); }
        catch (e) { console.warn('3D MP dice init failed', e); return { fallback: true }; }
      }
      if (!renderer) return { fallback: true };  // WebGL unavailable — 2D fallback
      mode = 'multi';
      interactiveTurn = false;
      turnSettled = false;
      turnResolve = null;
      turnRollsUsed = 0;
      yamStrike3D = false;
      luckyPending = false; luckyBody = null;
      freezePending = false;
      flyTweens = [];
      mpRoll = true;
      mpRollFn = (typeof o.roll === 'function') ? o.roll : null;
      mpServerResp = null;
      mpPhysicsSettled = false;
      mpFlicked = false;
      mpFinished = false;
      // Park the single die out of view so it doesn't share the scene visibly.
      if (dieBody) { dieBody.type = CANNON.Body.STATIC; dieBody.position.set(0, -20, 0); }
      if (dieMesh) dieMesh.visible = false;
      clearSuggest();
      clearActions();
      setupTurnDice(startDice, startHeld);
      applyDiceTheme();
      if (overlay) {
        const _t = overlay.querySelector('.d3d-title');
        if (_t) _t.textContent = 'YAMIO';
      }
      // Broadcast to opponents with the full die count so the spectator poses
      // all five transforms 1:1 by index (kept dice stream from off-screen).
      if (_onOpenCb) { try { _onOpenCb(multiDiceMeshes.length || 5); } catch (_) {} }
      const keptN = startHeld.filter((b, i) => b && startDice[i] > 0).length;
      statusEl.textContent = keptN
        ? 'Kept dice are on the shelf. Flick to roll the rest'
        : 'Grab the dice and flick to throw';
      cancelBtn.textContent = 'Skip throw';
      cancelBtn.style.display = '';
      canvasEl.style.pointerEvents = '';   // spectator mode may have disabled input
      overlay.style.display = 'flex';
      requestAnimationFrame(() => {
        overlay.classList.add('open');
        onResize();
      });

      if (!canvasEl._d3dBound) {
        canvasEl._d3dBound = true;
        canvasEl.addEventListener('pointerdown', onPointerDown);
        canvasEl.addEventListener('pointermove', onPointerMove);
        canvasEl.addEventListener('pointerup', onPointerUp);
        canvasEl.addEventListener('pointercancel', onPointerUp);
        window.addEventListener('resize', onResize);
      }

      if (!rafId) {
        lastTime = 0;
        rafId = requestAnimationFrame(tick);
        _wakeRender(2500);
      }

      return new Promise(res => { mpResolve = res; });
    }).catch(e => {
      console.warn('throw3DDiceMP failed', e);
      return { fallback: true };  // never opened / no server roll made — safe 2D fallback
    });
  };

  // ── Spectator mode: render an opponent's live 3D throw ───────────
  // No physics, no pointer input — just pose `count` multi-style dice from
  // network-streamed transforms. Returns { setFrame, close } once ready.
  window.dice3DSpectate = function (opts) {
    const o = opts || {};
    const n = Math.max(1, Math.min(5, (o.count | 0) || 5));
    return Promise.all([ensureLibs(), ensureBrandFont()]).then(() => {
      if (!overlay) buildOverlay();
      if (!renderer) {
        try { initScene(); }
        catch (e) { console.warn('3D dice init failed (spectator)', e); return null; }
      }
      mode = 'spectator';
      multiSuggest = false;
      multiSettledResults = null;
      interactiveTurn = false;
      turnSettled = false;
      turnResolve = null;
      teardownHeld();
      clearSuggest();
      clearActions();
      clearKept();
      if (dieBody) { dieBody.type = CANNON.Body.STATIC; dieBody.position.set(0, -20, 0); }
      if (dieMesh) dieMesh.visible = false;
      setupMultiDice(n);
      // Show the opponent's equipped skin on their streamed dice (defaults to
      // classic white when the broadcast omits a skin id).
      applyDiceTheme(false, o.skin || 'classic');
      // Freeze all bodies — meshes will follow body.position which we slam
      // each frame from the incoming stream.
      multiDiceBodies.forEach(b => {
        b.type = CANNON.Body.STATIC;
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
        b._spinAxis = null;
      });
      multiReady = false; multiThrowing = false; multiDragging = false;

      const title = overlay.querySelector('.d3d-title');
      if (title) title.textContent = (o.title || 'OPPONENT').toUpperCase();
      statusEl.textContent = o.status || 'Watching opponent…';
      cancelBtn.textContent = 'Hide';
      cancelBtn.style.display = '';
      canvasEl.style.pointerEvents = 'none';
      overlay.style.display = 'flex';
      requestAnimationFrame(() => {
        overlay.classList.add('open');
        onResize();
      });

      if (!rafId) {
        lastTime = 0;
        rafId = requestAnimationFrame(tick);
        _wakeRender(2500);
      }

      // Opponent throw sounds. The stream carries no physics, so bounces are
      // read from the motion between streamed frames: a die that was falling
      // and stops or turns back up hit the felt, a die whose sideways motion
      // reverses hit a wall. Measured per frame (the roller streams about 15
      // a second), not per second, so a slow phone on the roller's side, whose
      // throw plays slower, still gives its bounces.
      let specPrev = [];
      function specImpacts(transforms) {
        let best = 0;
        for (let i = 0; i < transforms.length; i++) {
          const t = transforms[i];
          if (!t || !t.p) { specPrev[i] = null; continue; }
          const prev = specPrev[i];
          let d = null;
          if (prev) {
            d = [t.p[0] - prev.p[0], t.p[1] - prev.p[1], t.p[2] - prev.p[2]];
            if (Math.hypot(d[0], d[1], d[2]) > 2.5) d = null;  // dice jumped (lined up for a new throw)
            else if (prev.d) {
              const pd = prev.d;
              // 0.066s between frames turns a per-frame move into a speed.
              if (pd[1] < -0.06 && d[1] > pd[1] * 0.35) best = Math.max(best, -pd[1] / 0.066);
              for (const k of [0, 2]) {
                if (Math.abs(pd[k]) > 0.12 && pd[k] * d[k] < 0) best = Math.max(best, Math.abs(pd[k]) / 0.066 * 0.8);
              }
            }
          }
          specPrev[i] = { p: t.p.slice(), d: d };
        }
        if (best > 0) playImpactTap(Math.max(2, Math.min(best, 12)));
      }

      return {
        setFrame(transforms) {
          if (mode !== 'spectator' || !transforms) return;
          const len = Math.min(transforms.length, multiDiceBodies.length);
          for (let i = 0; i < len; i++) {
            const t = transforms[i];
            if (!t || !t.p || !t.q) continue;
            multiDiceBodies[i].position.set(t.p[0], t.p[1], t.p[2]);
            multiDiceBodies[i].quaternion.set(t.q[0], t.q[1], t.q[2], t.q[3]);
          }
          try { specImpacts(transforms); } catch (_) {}
        },
        playThrow() {
          if (mode !== 'spectator') return;
          specPrev = [];
          playThrowClatter();
        },
        setStatus(text) {
          if (statusEl) statusEl.textContent = text || '';
        },
        setKept(keptArr) {
          if (mode !== 'spectator') return;
          try { renderSpectatorKept(keptArr); } catch (_) {}
        },
        setFaces(vals) {
          if (mode !== 'spectator') return;
          if (!vals || !Array.isArray(vals)) {
            if (specFacesApplied) {
              specFacesApplied = false;   // new throw — canonical materials
              for (let i = 0; i < multiDiceMeshes.length; i++) {
                const base = multiPerDieMats ? multiPerDieMats[i] : multiMats;
                if (multiDiceMeshes[i] && base) multiDiceMeshes[i].material = base;
              }
            }
            return;
          }
          // Re-apply on EVERY streamed frame that carries values, not just the
          // first. remapDieMaterials keys off the die's current resting face, so
          // if the streamed dice are still micro-settling when the values first
          // arrive, a one-shot paint bakes the wrong face and the numbers appear
          // to "change" once the dice come fully to rest. Re-painting each frame
          // (idempotent — values only stream once the roller is at rest) keeps
          // the top face locked to the true value. specFacesApplied is kept only
          // to detect the null → canonical reset for the next throw.
          specFacesApplied = true;
          for (let i = 0; i < multiDiceBodies.length && i < vals.length; i++) {
            const v = vals[i] | 0;
            if (v >= 1 && v <= 6) {
              try { remapDieMaterials(i, multiDiceBodies[i], v); } catch (_) {}
            }
          }
        },
        close() {
          if (mode === 'spectator') closeOverlay();
        }
      };
    }).catch(e => {
      console.warn('dice3DSpectate failed', e);
      return null;
    });
  };

  // ── Public bridge for the multiplayer streaming module ───────────
  window.dice3DBridge = {
    isMultiActive() {
      return mode === 'multi' && (multiReady || multiDragging || multiThrowing);
    },
    isSpectatorActive() { return mode === 'spectator'; },
    getMode() { return mode; },
    getMultiState() {
      if (mode !== 'multi') return null;
      const transforms = [];
      for (let i = 0; i < multiDiceMeshes.length; i++) {
        const m = multiDiceMeshes[i];
        transforms.push({
          p: [m.position.x, m.position.y, m.position.z],
          q: [m.quaternion.x, m.quaternion.y, m.quaternion.z, m.quaternion.w]
        });
      }
      return {
        n: multiDiceMeshes.length,
        ready: multiReady,
        dragging: multiDragging,
        throwing: multiThrowing,
        transforms: transforms,
        // Per-die kept value (0 = not kept) so opponents can see what we hold.
        kept: multiDiceBodies.map(b => b._kept ? (b._value | 0) : 0),
        // Server face values, present only after the resting dice were
        // re-skinned — the spectator applies the same re-skin so both screens
        // show identical final faces.
        faces: (authFaced && authTargets) ? authTargets.slice() : null
      };
    },
    setOnFrame(fn) { _onFrameCb = (typeof fn === 'function') ? fn : null; },
    setOnOpen(fn)  { _onOpenCb  = (typeof fn === 'function') ? fn : null; },
    setOnClose(fn) { _onCloseCb = (typeof fn === 'function') ? fn : null; },
    setOnSpectatorHide(fn) {
      _onSpectatorHideCb = (typeof fn === 'function') ? fn : null;
    },
    // Source-of-truth set by first-roll.js: list of {name, val} for every
    // opponent whose roll is already in. Rendered into the overlay strip
    // so the player can see opponents' results while throwing their own die.
    setOpponentRolls(arr) {
      _oppRolls = Array.isArray(arr) ? arr.slice() : [];
      _renderOppRolls();
    },
    // Who-goes-first: every opponent, rolled or not ({name, val|null}), so
    // their dice can share the tray and be thrown alongside the player's.
    setFirstRollOpponents(arr) {
      _duelOpps = Array.isArray(arr) ? arr.map(o => ({ name: String(o.name), val: o.val == null ? null : (o.val | 0), auto: !!o.auto, id: o.id || null })) : [];
      try { syncDuelValues(); } catch (_) {}
    }
  };
})();
