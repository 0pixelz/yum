// Where players come from: links like yamio.io/?src=tiktok (utm_source works
// too). The first source a device arrives with is kept, sent once as a visit,
// and once more as a sign-up when the player signs in. Totals are counted on
// the server (trackSource) under sources/<src> in the database.
(function () {
  'use strict';
  var KEY = 'yamio_src';           // { src, at }
  var SENT = 'yamio_src_sent';     // '1' once the visit was counted
  var SIGNUP = 'yamio_src_signup'; // uid whose sign-up was counted
  var RE = /^[a-z0-9_-]{1,24}$/;

  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  function readSource() {
    try {
      var q = new URLSearchParams(location.search);
      var raw = (q.get('src') || q.get('utm_source') || '').trim().toLowerCase();
      if (!raw) return;
      if (RE.test(raw) && !get(KEY)) set(KEY, JSON.stringify({ src: raw, at: Date.now() }));
      // Tidy the address bar; keep any other parameters.
      q.delete('src'); q.delete('utm_source'); q.delete('utm_medium'); q.delete('utm_campaign');
      var rest = q.toString();
      history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash);
    } catch (e) {}
  }

  function stored() {
    try { var v = JSON.parse(get(KEY) || 'null'); return v && RE.test(v.src) ? v.src : ''; } catch (e) { return ''; }
  }
  function user() {
    try { return window.firebase && firebase.auth && firebase.auth().currentUser; } catch (e) { return null; }
  }
  function realSignIn(u) {
    if (!u || u.isAnonymous) return false;
    return typeof window.isYumLoggedIn !== 'function' || window.isYumLoggedIn();
  }

  var busy = false;
  async function tick() {
    var src = stored();
    if (!src || busy || !window.YumCloud || !YumCloud.trackSource) return;
    var u = user();
    if (!u) return;
    busy = true;
    try {
      if (get(SENT) !== '1') {
        await YumCloud.trackSource({ src: src, event: 'visit' });
        set(SENT, '1');
      }
      if (realSignIn(u) && get(SIGNUP) !== u.uid) {
        await YumCloud.trackSource({ src: src, event: 'signup' });
        set(SIGNUP, u.uid);
      }
    } catch (e) {
      // Bad source or a network blip: try again on the next tick.
      if (e && /invalid-argument/.test(String(e.code || e.message))) set(KEY, '');
    }
    busy = false;
  }

  readSource();
  if (stored()) {
    setTimeout(tick, 3000);
    // Cheap local checks; the server is only called when something is new.
    var timer = setInterval(function () {
      if (!stored() || (get(SENT) === '1' && realSignIn(user()) && get(SIGNUP) === (user() || {}).uid)) {
        if (!stored()) clearInterval(timer);
        return;
      }
      tick();
    }, 5000);
  }
})();
