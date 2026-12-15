// Sound effects, version 2.
// Replaces the simple beeps in app.js with richer synthesized sounds (still no
// audio files) and adds sounds for taps, sheets, toasts, turns and power-ups.
// Everything goes through one bus: gain -> compressor -> output, with a short
// echo send for a little space. The mute toggle (soundEnabled) is unchanged.
(function () {
  'use strict';
  if (typeof SFX === 'undefined') return;

  var buses = new WeakMap();
  function bus(ctx) {
    var b = buses.get(ctx);
    if (b) return b;
    var out = ctx.createGain(); out.gain.value = 1.25;
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 18; comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.18;
    out.connect(comp); comp.connect(ctx.destination);
    var send = ctx.createGain(); send.gain.value = 1;
    var delay = ctx.createDelay(0.5); delay.delayTime.value = 0.11;
    var fb = ctx.createGain(); fb.gain.value = 0.28;
    var damp = ctx.createBiquadFilter(); damp.type = 'lowpass'; damp.frequency.value = 2600;
    send.connect(delay); delay.connect(damp); damp.connect(fb); fb.connect(delay); damp.connect(out);
    var len = ctx.sampleRate, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    b = { out: out, send: send, noise: buf };
    buses.set(ctx, b);
    return b;
  }

  // One voice: oscillator with a quick attack and exponential decay.
  // o: { f, to, type, t, dur, vol, attack, echo }
  function tone(ctx, o) {
    var b = bus(ctx), t = o.t, dur = o.dur || 0.2, vol = o.vol || 0.15, a = o.attack || 0.004;
    var osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.f, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g); g.connect(b.out);
    if (o.echo) { var s = ctx.createGain(); s.gain.value = o.echo; g.connect(s); s.connect(b.send); }
    osc.start(t); osc.stop(t + dur + 0.02);
  }
  // A struck bar: fundamental plus two quieter, shorter overtones.
  function bell(ctx, f, t, dur, vol, echo) {
    tone(ctx, { f: f, t: t, dur: dur, vol: vol, echo: echo });
    tone(ctx, { f: f * 2.76, t: t, dur: dur * 0.45, vol: vol * 0.28 });
    tone(ctx, { f: f * 5.4, t: t, dur: dur * 0.2, vol: vol * 0.12 });
  }
  // Filtered noise burst. o: { t, dur, vol, type, f, to, q, echo }
  function noise(ctx, o) {
    var b = bus(ctx), t = o.t, dur = o.dur || 0.05;
    var src = ctx.createBufferSource(); src.buffer = b.noise;
    var flt = ctx.createBiquadFilter(); flt.type = o.type || 'bandpass'; flt.Q.value = o.q || 1.2;
    flt.frequency.setValueAtTime(o.f || 2000, t);
    if (o.to) flt.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.vol || 0.15, t + (o.attack || 0.003));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(flt); flt.connect(g); g.connect(b.out);
    if (o.echo) { var s = ctx.createGain(); s.gain.value = o.echo; g.connect(s); s.connect(b.send); }
    src.start(t, Math.random() * 0.5, dur + 0.05);
  }
  function sparkle(ctx, t, n, vol) {
    for (var i = 0; i < n; i++) tone(ctx, { f: 2200 + Math.random() * 3200, t: t + i * 0.045 + Math.random() * 0.02, dur: 0.12, vol: vol * (0.6 + Math.random() * 0.4), echo: 0.5 });
  }

  var C5 = 523.25, D5 = 587.33, E5 = 659.25, F5 = 698.46, G5 = 783.99, A5 = 880, B5 = 987.77, C6 = 1046.5, E6 = 1318.5, G6 = 1568, C7 = 2093;

  // Each sound is (ctx, t). They only schedule audio, so they can also be
  // rendered offline for testing.
  var SOUNDS = {
    // Dice on wood: a run of clacks that thins out, each a click plus a knock.
    roll: function (ctx, t) {
      var n = 7 + Math.floor(Math.random() * 3), at = t;
      for (var i = 0; i < n; i++) {
        var v = 0.36 * (1 - i / (n + 2)) * (0.7 + Math.random() * 0.3);
        noise(ctx, { t: at, dur: 0.028, vol: v, f: 2600 + Math.random() * 2200, q: 2.5 });
        tone(ctx, { f: 170 + Math.random() * 90, to: 90, t: at, dur: 0.05, vol: v * 0.7, type: 'triangle' });
        at += 0.035 + Math.random() * 0.03 + i * 0.012;
      }
    },
    hold: function (ctx, t) {
      noise(ctx, { t: t, dur: 0.02, vol: 0.1, type: 'highpass', f: 3000 });
      tone(ctx, { f: 520, to: 780, t: t, dur: 0.09, vol: 0.16, type: 'triangle' });
      tone(ctx, { f: 1560, t: t + 0.02, dur: 0.07, vol: 0.05 });
    },
    unhold: function (ctx, t) {
      noise(ctx, { t: t, dur: 0.018, vol: 0.07, type: 'highpass', f: 3000 });
      tone(ctx, { f: 700, to: 440, t: t, dur: 0.09, vol: 0.13, type: 'triangle' });
    },
    // Points banked: two rising marimba notes and a small shimmer.
    score: function (ctx, t) {
      bell(ctx, C5, t, 0.22, 0.2, 0.25);
      bell(ctx, G5, t + 0.085, 0.3, 0.22, 0.35);
      tone(ctx, { f: C7, t: t + 0.1, dur: 0.12, vol: 0.04, echo: 0.6 });
    },
    scratch: function (ctx, t) {
      noise(ctx, { t: t, dur: 0.16, vol: 0.2, f: 2400, to: 500, q: 1.6 });
      tone(ctx, { f: 150, to: 70, t: t + 0.11, dur: 0.16, vol: 0.2, type: 'triangle' });
    },
    yum: function (ctx, t) {
      [C5, E5, G5, C6, E6].forEach(function (f, i) { bell(ctx, f, t + i * 0.075, 0.32, 0.17, 0.4); });
      [C5, E5, G5, C6].forEach(function (f) { tone(ctx, { f: f, t: t + 0.42, dur: 0.9, vol: 0.09, type: 'triangle', attack: 0.02, echo: 0.4 }); });
      tone(ctx, { f: 130.8, t: t + 0.42, dur: 0.6, vol: 0.14, type: 'triangle' });
      noise(ctx, { t: t + 0.4, dur: 0.5, vol: 0.05, type: 'highpass', f: 6000, attack: 0.05 });
      sparkle(ctx, t + 0.45, 9, 0.05);
    },
    win: function (ctx, t) {
      var seq = [[C5, 0], [E5, 0.11], [G5, 0.22], [C6, 0.33], [G5, 0.5], [C6, 0.61], [E6, 0.72]];
      seq.forEach(function (n) { bell(ctx, n[0], t + n[1], 0.3, 0.16, 0.35); tone(ctx, { f: n[0] / 2, t: t + n[1], dur: 0.2, vol: 0.06, type: 'triangle' }); });
      [C5, E5, G5, C6, E6].forEach(function (f) { tone(ctx, { f: f, t: t + 0.9, dur: 1.1, vol: 0.085, type: 'triangle', attack: 0.02, echo: 0.45 }); });
      tone(ctx, { f: 130.8, t: t + 0.9, dur: 0.9, vol: 0.15, type: 'triangle' });
      sparkle(ctx, t + 0.95, 12, 0.05);
    },
    lose: function (ctx, t) {
      [[G5 / 2, 0], [F5 / 2, 0.22], [293.66, 0.44]].forEach(function (n, i) {
        tone(ctx, { f: n[0], t: t + n[1], dur: i === 2 ? 0.7 : 0.3, vol: 0.16, type: 'triangle', attack: 0.015, echo: 0.3 });
        tone(ctx, { f: n[0] * 1.19, t: t + n[1], dur: i === 2 ? 0.6 : 0.25, vol: 0.06, attack: 0.015 });
      });
    },
    // Interface
    tap: function (ctx, t) {
      noise(ctx, { t: t, dur: 0.012, vol: 0.06, type: 'highpass', f: 4000 });
      tone(ctx, { f: 980, to: 720, t: t, dur: 0.04, vol: 0.07, type: 'triangle' });
    },
    open: function (ctx, t) {
      noise(ctx, { t: t, dur: 0.2, vol: 0.12, f: 500, to: 2600, q: 0.9, attack: 0.05 });
      tone(ctx, { f: 420, to: 760, t: t + 0.03, dur: 0.14, vol: 0.05 });
    },
    close: function (ctx, t) {
      noise(ctx, { t: t, dur: 0.16, vol: 0.11, f: 2200, to: 450, q: 0.9, attack: 0.03 });
    },
    turn: function (ctx, t) {
      bell(ctx, G5, t, 0.25, 0.13, 0.4);
      bell(ctx, C6, t + 0.11, 0.4, 0.14, 0.5);
    },
    coin: function (ctx, t) {
      tone(ctx, { f: B5, t: t, dur: 0.08, vol: 0.12, type: 'square' });
      tone(ctx, { f: E6, t: t + 0.07, dur: 0.32, vol: 0.12, type: 'square', echo: 0.3 });
      bell(ctx, E6, t + 0.07, 0.3, 0.08, 0.3);
    },
    warn: function (ctx, t) {
      tone(ctx, { f: 233, t: t, dur: 0.1, vol: 0.14, type: 'triangle' });
      tone(ctx, { f: 196, t: t + 0.11, dur: 0.16, vol: 0.14, type: 'triangle' });
    },
    pop: function (ctx, t) {
      tone(ctx, { f: 420, to: 900, t: t, dur: 0.07, vol: 0.1 });
    },
    // A power-up switching on: a rising sweep into three bright notes.
    powerup: function (ctx, t) {
      tone(ctx, { f: 220, to: 1320, t: t, dur: 0.22, vol: 0.1, type: 'sawtooth' });
      noise(ctx, { t: t, dur: 0.22, vol: 0.06, f: 800, to: 5000, q: 1.5, attack: 0.08 });
      [E5, A5, E6].forEach(function (f, i) { bell(ctx, f, t + 0.2 + i * 0.06, 0.3, 0.14, 0.45); });
      sparkle(ctx, t + 0.3, 5, 0.04);
    },
    // A power-up earned: like a small prize.
    earn: function (ctx, t) {
      [G5, C6, E6, G6].forEach(function (f, i) { bell(ctx, f, t + i * 0.06, 0.28, 0.13, 0.45); });
      sparkle(ctx, t + 0.22, 6, 0.045);
    }
  };

  var last = {};
  var GAP = { yum: 900, win: 1500, lose: 1500, tap: 45, open: 200, close: 200 };
  function play(name) {
    try {
      if (typeof soundEnabled !== 'undefined' && !soundEnabled) return;
      var fn = SOUNDS[name];
      if (!fn) return;
      var now = Date.now();
      if (last[name] && now - last[name] < (GAP[name] || 90)) return;
      last[name] = now;
      if (SFX._log) SFX._log.push(name);
      var ctx = _ctx();
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
      fn(ctx, ctx.currentTime + 0.005);
    } catch (e) {}
  }

  Object.keys(SOUNDS).forEach(function (k) { SFX[k] = function () { play(k); }; });
  SFX._sounds = SOUNDS;
  window.SFX = SFX;

  // ── Where the new sounds play ──
  // Taps on buttons and tiles that have no sound of their own.
  var OWN = '.die, .die-wrap, .die-hold-btn, #rollBtn, .roll-btn, .btn-roll, .btn-confirm, #ppConfirm, #soundToggle, .howto-close, .ach-close';
  var TAPPABLE = 'button, [role="button"], .ht-tab, .ach-card, .pup-pick-btn, .quick-btn, .score-row, .mn-tab, .lb-row, .pst, a.lobby-btn';
  document.addEventListener('click', function (e) {
    var el = e.target;
    if (!el || !el.closest || el.closest(OWN)) return;
    if (el.closest(TAPPABLE)) play('tap');
  }, true);

  // Sheets sliding in and out.
  var SHEETS = ['howToPlayOverlay', 'achOverlay', 'modalBackdrop', 'powerupPickerModal', 'botModeModal', 'findMatchModeModal'];
  function watchSheets() {
    SHEETS.forEach(function (id) {
      var el = document.getElementById(id);
      if (!el || el.__sfx) return;
      el.__sfx = true;
      var was = el.classList.contains('open');
      new MutationObserver(function () {
        var is = el.classList.contains('open');
        if (is === was) return;
        was = is;
        play(is ? 'open' : 'close');
      }).observe(el, { attributes: true, attributeFilter: ['class'] });
    });
  }

  // Toasts: the sound follows the kind of message.
  function wrap(name, before) {
    var cur = window[name];
    if (typeof cur !== 'function' || cur.__sfx) return;
    var w = function () { try { before.apply(this, arguments); } catch (e) {} return cur.apply(this, arguments); };
    w.__sfx = true;
    for (var k in cur) w[k] = cur[k];
    window[name] = w;
  }
  function toastSound(msg) {
    var s = String(msg == null ? '' : msg).replace(/<[^>]*>/g, ' ');
    if (/credit|reward|bonus|unlocked|complete|claimed/i.test(s)) return play('coin');
    if (/double points|extra roll|golden dice|chance roll|yam or strike|wildcard|copycat|power-?up/i.test(s)) return play(/earn|\+1|new/i.test(s) ? 'earn' : 'powerup');
    if (/wait|not your turn|already|can't|cannot|failed|error|invalid|sign in|first/i.test(s)) return play('warn');
    play('pop');
  }
  function hook() {
    wrap('showToast', toastSound);
    wrap('showTurnToast', function () { play('turn'); });
    watchSheets();
  }
  function init() { hook(); setInterval(hook, 2000); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
