// ─── DESKTOP FIT ─────────────────────────────────────────────────────
// Yamio is laid out as a phone column (about 460px wide). In a computer
// browser that column is small, the lobby uses only part of the window and
// in a match the dice panel sits far below the scorecard. On big windows,
// zoom the whole page so it is laid out as if the screen were about
// DESIGN_H tall, which is what the layouts are tuned for on phones.
//
// Only for computers (mouse or trackpad), never inside the native app.
//
// With CSS zoom on the root, some browsers also enlarge viewport units
// (100dvh comes out taller than the window). After zooming we measure it;
// if that happens every rule that uses vh/dvh/svh/lvh gets a copy right
// after it, divided by --yz, so full height screens still fit. The copy is
// placed right after the original so the cascade order is unchanged.
// If clicks no longer land where elements are drawn, the zoom is removed.

(function () {
  'use strict';

  var DESIGN_H = 820;   // layout height the phone screens are tuned for
  var MIN_ZOOM = 1.08;  // below this the gain is not worth it
  var MAX_ZOOM = 1.8;
  var MIN_LAYOUT_W = 560;

  function isNativeApp() {
    try { return !!(window.Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform()); }
    catch (_) { return false; }
  }
  function isComputer() {
    try { return matchMedia('(hover: hover) and (pointer: fine)').matches; }
    catch (_) { return false; }
  }
  if (isNativeApp() || !isComputer()) return;
  if (!('zoom' in document.documentElement.style)) return;

  var root = document.documentElement;
  var current = 1;
  var vhFixed = false;      // rules have their compensated copies
  var broken = false;       // pointer check failed once: stay off
  var done = new WeakSet(); // stylesheets already processed
  var VH_RE = /(-?\d*\.?\d+)(d|s|l)?vh\b/g;

  function wanted() {
    var h = window.innerHeight, w = window.innerWidth;
    var z = Math.min(MAX_ZOOM, h / DESIGN_H, w / MIN_LAYOUT_W);
    return z >= MIN_ZOOM ? Math.round(z * 100) / 100 : 1;
  }

  // Copy every vh based declaration of a rule into a new rule placed right
  // after it, with each length divided by --yz.
  function fixRules(list, owner) {
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (r.cssRules && r.cssRules.length && !r.selectorText) {
        fixRules(r.cssRules, r); // @media, @supports
        continue;
      }
      if (!r.style || !r.selectorText) continue;
      var decl = '';
      for (var j = 0; j < r.style.length; j++) {
        var prop = r.style[j];
        var val = r.style.getPropertyValue(prop);
        if (!val || val.indexOf('vh') < 0) continue;
        VH_RE.lastIndex = 0;
        if (!VH_RE.test(val)) continue;
        var nv = val.replace(VH_RE, function (m) { return 'calc(' + m + ' / var(--yz, 1))'; });
        var imp = r.style.getPropertyPriority(prop) ? ' !important' : '';
        decl += prop + ': ' + nv + imp + '; ';
      }
      if (!decl) continue;
      try {
        owner.insertRule(r.selectorText + ' { ' + decl + '}', i + 1);
        i++; // skip the copy we just inserted
      } catch (_) {}
    }
  }

  function fixSheet(sheet) {
    if (!sheet || done.has(sheet)) return;
    var rules;
    try { rules = sheet.cssRules; } catch (_) { done.add(sheet); return; } // cross origin
    if (!rules) return;
    done.add(sheet);
    fixRules(rules, sheet);
  }

  function fixAllSheets() {
    for (var i = 0; i < document.styleSheets.length; i++) fixSheet(document.styleSheets[i]);
  }

  // Does 100vh come out taller than the window once zoomed?
  function vhInflated() {
    var p = document.createElement('div');
    p.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:100vh;visibility:hidden;pointer-events:none';
    document.body.appendChild(p);
    var h = p.getBoundingClientRect().height;
    p.remove();
    return h > window.innerHeight * 1.02;
  }

  // Do click coordinates still match where elements are drawn?
  function pointerOk() {
    var p = document.createElement('div');
    p.style.cssText = 'position:fixed;left:30px;top:30px;width:60px;height:60px;z-index:2147483647;opacity:0';
    document.body.appendChild(p);
    var r = p.getBoundingClientRect();
    var hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    var hit2 = document.elementFromPoint(r.left + r.width - 3, r.top + r.height - 3);
    p.remove();
    return hit === p && hit2 === p;
  }

  function apply() {
    if (broken || !document.body) return;
    var z = wanted();
    if (z === current) return;
    current = z;
    root.style.zoom = z === 1 ? '' : String(z);
    root.classList.toggle('yz-on', z !== 1);
    window.__yamioZoom = z;
    if (z === 1) { root.style.setProperty('--yz', '1'); return; }
    if (!pointerOk()) {
      broken = true; current = 1; window.__yamioZoom = 1;
      root.style.zoom = ''; root.classList.remove('yz-on'); root.style.setProperty('--yz', '1');
      return;
    }
    root.style.setProperty('--yz', '1');
    if (vhInflated()) {
      if (!vhFixed) { vhFixed = true; fixAllSheets(); }
      root.style.setProperty('--yz', String(z));
    }
  }

  // Styles added later by scripts (<style> tags) need the same treatment.
  function watchNewStyles() {
    if (typeof MutationObserver !== 'function') return;
    new MutationObserver(function (muts) {
      if (!vhFixed) return;
      for (var i = 0; i < muts.length; i++) {
        var added = muts[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var n = added[j];
          if (n.tagName === 'STYLE' || n.tagName === 'LINK') {
            if (n.sheet) fixSheet(n.sheet);
            else n.addEventListener('load', function () { fixSheet(this.sheet); }, { once: true });
          }
        }
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  var t = 0;
  function onResize() { clearTimeout(t); t = setTimeout(apply, 120); }

  function init() {
    apply();
    watchNewStyles();
    window.addEventListener('resize', onResize);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
