// ─── FIREBASE INITIALIZATION ─────────────────────────────────────────
// Required for multiplayer rooms. This file must load after the Firebase SDK
// scripts and before js/app.js.

(function() {
  // Use a first-party authDomain that matches the origin the app is served
  // from. Google sign-in (signInWithPopup/Redirect) runs the OAuth handshake
  // on authDomain's /__/auth/handler. When authDomain is a *different* origin
  // than the app (e.g. yum-game.firebaseapp.com while the app runs on
  // yamio.io), Chrome 115+ storage partitioning in installed PWAs/TWAs
  // isolates that cross-origin handler — the credential completes but can
  // never be read back, so the user appears signed out (no store, no sign-out
  // button). Firebase Hosting serves the auth handler on every connected
  // domain, so matching authDomain to the serving host keeps OAuth same-origin
  // and fixes sign-in inside the installed app.
  const FIRST_PARTY_AUTH_HOSTS = [
    'yamio.io',
    'www.yamio.io',
    'yum-game.web.app',
    'yum-game.firebaseapp.com'
  ];
  const host = (typeof location !== 'undefined' && location.hostname || '').toLowerCase();
  const authDomain = FIRST_PARTY_AUTH_HOSTS.indexOf(host) !== -1
    ? host
    : 'yum-game.firebaseapp.com';

  window.firebaseConfig = {
    apiKey: "AIzaSyBl1XezlXttwyQLBsEJJV0nkxomzL0uhZw",
    authDomain: authDomain,
    databaseURL: "https://yum-game-default-rtdb.firebaseio.com",
    projectId: "yum-game",
    storageBucket: "yum-game.firebasestorage.app",
    messagingSenderId: "418931435506",
    appId: "1:418931435506:web:1f37261a6bf89c596b2d6b"
  };

  // Test mode: `?emu=1` on localhost points the app at the Firebase emulators
  // (tests/online.js starts them), so a test can play a real two-player match
  // against the real database rules and Cloud Functions without touching the
  // live game. It can never switch on for a deployed site: the host must be
  // this machine.
  const EMU = (host === '127.0.0.1' || host === 'localhost') && /[?&]emu=1\b/.test(location.search);
  window.__yumEmu = EMU;
  if (EMU) {
    window.firebaseConfig.projectId = 'demo-yamio';
    window.firebaseConfig.databaseURL = 'http://127.0.0.1:9000?ns=demo-yamio';
  }

  // Server-authoritative timestamp for values the database rules check against
  // `now`. Using the server clock (not the device clock) means a phone whose
  // clock is set wrong can't write timestamps that look "in the future" and get
  // rejected. Falls back to the client clock only if the SDK isn't ready yet.
  window.yumServerTs = function yumServerTs() {
    return (window.firebase && firebase.database && firebase.database.ServerValue)
      ? firebase.database.ServerValue.TIMESTAMP
      : Date.now();
  };

  window.yumServerNow = function yumServerNow() { return Date.now() + (Number(window.__yumServerOffset) || 0); };

  window.ensureFirebaseDb = function ensureFirebaseDb() {
    try {
      if (!window.firebase || !firebase.database) {
        console.warn('Firebase SDK not loaded. Multiplayer unavailable.');
        window.db = null;
        window.yumFirebaseConnected = false;
        return null;
      }

      if (!firebase.apps || firebase.apps.length === 0) {
        firebase.initializeApp(window.firebaseConfig);

        if (firebase.appCheck && !EMU) {
          try {
            if (typeof self !== 'undefined' && /[?&]appCheckDebug=1\b/.test(location.search)) {
              self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
            }
            firebase.appCheck().activate(
              new firebase.appCheck.ReCaptchaV3Provider('6LfU598sAAAAAPxSWlcPjq768nbIJwgU5ZwAka6K'),
              true
            );
          } catch(e) {
            console.warn('App Check activation failed:', e);
          }
        }
      }

      if (EMU && !window.__yumEmuWired) {
        window.__yumEmuWired = true;
        try { firebase.database().useEmulator('127.0.0.1', 9000); } catch (e) {}
        try { firebase.auth().useEmulator('http://127.0.0.1:9099', { disableWarnings: true }); } catch (e) {}
        try { firebase.app().functions('us-central1').useEmulator('127.0.0.1', 5001); } catch (e) {}
      }
      window.db = firebase.database();
      // Server clock offset. Queue entries and heartbeats are stamped with the
      // server's time, so freshness checks must use the server's time too:
      // window.yumServerNow(). Comparing against the phone's own clock made a
      // phone that runs a minute or two fast see every opponent as stale.
      if (!window.__yumOffsetWatched) {
        window.__yumOffsetWatched = true;
        try { window.db.ref('.info/serverTimeOffset').on('value', function (s) { window.__yumServerOffset = Number(s.val()) || 0; }); } catch (e) {}
      }
      // In non-module browser scripts, assigning to window.db usually exposes global db too.
      // Some browsers are stricter, so also eval a var assignment as a fallback for legacy code using db.ref(...).
      try { window.eval('var db = window.db;'); } catch(e) {}

      if (!window.__yumFirebaseConnectionListener && window.db) {
        window.__yumFirebaseConnectionListener = true;
        window.db.ref('.info/connected').on('value', snap => {
          window.yumFirebaseConnected = snap.val() === true;
        });
      }

      return window.db;
    } catch(e) {
      console.warn('Firebase not available:', e);
      window.db = null;
      window.yumFirebaseConnected = false;
      return null;
    }
  };

  // Database rules require auth != null for room reads/writes. Sign the user
  // in anonymously on startup so guests (no Google sign-in) can still play.
  // If a user is already signed in (e.g. via Google), reuse that session.
  // Always reflects the *current* user — a Google sign-in mid-session must
  // not return the stale anonymous user, or createGame/joinGame would write
  // the wrong uid and fail the per-player write rule.
  window.ensureFirebaseAuth = function ensureFirebaseAuth() {
    if (!window.firebase || !firebase.auth) return Promise.resolve(null);
    const auth = firebase.auth();
    if (auth.currentUser) return Promise.resolve(auth.currentUser);
    if (window.__yumFirebaseAuthInFlight) return window.__yumFirebaseAuthInFlight;
    window.__yumFirebaseAuthInFlight = (async () => {
      try {
        let user = await new Promise(resolve => {
          const unsub = auth.onAuthStateChanged(u => { unsub(); resolve(u); });
        });
        if (!user) {
          const cred = await auth.signInAnonymously();
          user = cred.user;
        }
        // Don't return until a real ID token has been minted. The account can
        // look signed in (currentUser set from a restored session) while the
        // Realtime Database connection still has no token attached — every
        // write then fails as if unauthenticated (PERMISSION_DENIED). Forcing
        // getIdToken() here guarantees a valid token exists before any caller
        // starts writing rooms / matchmaking entries.
        if (user) { try { await user.getIdToken(); } catch (e) {} }
        return user;
      } catch(e) {
        console.warn('Firebase auth not ready:', e);
        return null;
      } finally {
        window.__yumFirebaseAuthInFlight = null;
      }
    })();
    return window.__yumFirebaseAuthInFlight;
  };

  window.ensureFirebaseDb();
  window.firebaseAuthReady = window.ensureFirebaseAuth();
})();
