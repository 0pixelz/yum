// ─── ADS (AdMob in the iOS app, AdSense H5 Games Ads on yamio.io) ───────────
// Two kinds of ads, in the iOS app (AdMob) and on the yamio.io website
// (AdSense Ad Placement API, adBreak). Off in the Android app and elsewhere:
//   • Rewarded: the player taps "Watch an ad +50 credits" in the Skin Store or
//     on the game-over screen. The credits come from the claimAdReward Cloud
//     Function, which caps how many a player can claim per day.
//   • Interstitial: a full-screen ad after every 3rd finished game against the
//     bot, shown when the player leaves the game-over screen. Never online,
//     never in Quick Match (ranked stand-in), never during a match.
//
// Replace the TEST ids below with the real AdMob ids (and the
// GADApplicationIdentifier in ios/App/App/Info.plist) before release.
// On the web, Google shows test ads while localStorage yamio_ad_test is '1'
// (or the page has ?adtest=1), and real ads only once AdSense approves the site.
(function () {
  'use strict';

  const CONFIG = {
    testing: true,
    rewardedId: 'ca-app-pub-3940256099942544/1712485313',     // Google test id
    interstitialId: 'ca-app-pub-3940256099942544/4411468910', // Google test id
    webClient: 'ca-pub-9919945102760064',
    reward: 50,
    interstitialEvery: 3
  };

  const cap = window.Capacitor;
  const isNative = !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
  const platform = cap && typeof cap.getPlatform === 'function' ? cap.getPlatform() : 'web';
  const AdMob = isNative && cap.Plugins ? cap.Plugins.AdMob : null;
  const host = location.hostname;
  let webTest = false;
  try {
    if (/[?&]adtest=1\b/.test(location.search)) localStorage.setItem('yamio_ad_test', '1');
    webTest = localStorage.getItem('yamio_ad_test') === '1';
  } catch (e) {}
  const isWeb = !isNative && (/(^|\.)yamio\.io$/.test(host) || webTest);
  const enabled = !!(AdMob && platform === 'ios') || isWeb;

  const LEFT_KEY = 'yamio_ad_left';     // {day, left} last known from server
  const GAMES_KEY = 'yamio_ad_botgames'; // finished bot games since last interstitial

  let ready = false;         // SDK initialized
  let rewardedLoaded = false;
  let rewardedLoading = false;
  let interLoaded = false;
  let interLoading = false;
  let showing = false;
  let earned = false;
  let interDue = false;
  let webShowFn = null;      // web: Google says a rewarded ad is ready
  let webAsking = false;     // web: a reward adBreak is pending

  function toast(msg) { try { if (typeof showToast === 'function') showToast(msg); } catch (e) {} }
  function today() { const d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function adsLeft() {
    try {
      const v = JSON.parse(localStorage.getItem(LEFT_KEY) || 'null');
      if (v && v.day === today()) return Number(v.left) || 0;
    } catch (e) {}
    return 10;
  }
  function setAdsLeft(n) { try { localStorage.setItem(LEFT_KEY, JSON.stringify({ day: today(), left: n })); } catch (e) {} }
  // Same test the credit wallet uses: a real account (Apple, Google or email)
  // plus a live Firebase session for the Cloud Function call.
  function signedIn() {
    try {
      if (typeof window.isYumLoggedIn === 'function' && !window.isYumLoggedIn()) return false;
      return !!(window.firebase && firebase.auth && firebase.auth().currentUser);
    } catch (e) {}
    return false;
  }

  // ── Setup: consent (GDPR), Apple tracking prompt, then the SDK ───────────
  async function init() {
    if (!enabled) return;
    try {
      try {
        const info = await AdMob.requestConsentInfo();
        if (info && info.isConsentFormAvailable && info.status === 'REQUIRED') {
          await AdMob.showConsentForm();
        }
      } catch (e) {}
      try {
        const t = await AdMob.trackingAuthorizationStatus();
        if (t && t.status === 'notDetermined') await AdMob.requestTrackingAuthorization();
      } catch (e) {}
      await AdMob.initialize({ initializeForTesting: CONFIG.testing });
      ready = true;
      listen();
      loadRewarded();
      loadInterstitial();
    } catch (e) {}
  }

  function listen() {
    AdMob.addListener('onRewardedVideoAdReward', function () { earned = true; });
    AdMob.addListener('onRewardedVideoAdDismissed', function () {
      showing = false;
      rewardedLoaded = false;
      if (earned) grant();
      earned = false;
      loadRewarded();
      refreshButtons();
    });
    AdMob.addListener('onRewardedVideoAdFailedToShow', function () {
      showing = false; rewardedLoaded = false; earned = false;
      toast('Ad not available right now');
      loadRewarded();
      refreshButtons();
    });
    AdMob.addListener('interstitialAdDismissed', function () {
      showing = false; interLoaded = false; loadInterstitial();
    });
    AdMob.addListener('interstitialAdFailedToShow', function () {
      showing = false; interLoaded = false; loadInterstitial();
    });
  }

  async function loadRewarded() {
    if (!ready || rewardedLoaded || rewardedLoading) return;
    rewardedLoading = true;
    try {
      await AdMob.prepareRewardVideoAd({ adId: CONFIG.rewardedId, isTesting: CONFIG.testing });
      rewardedLoaded = true;
    } catch (e) {
      setTimeout(loadRewarded, 60000);
    } finally {
      rewardedLoading = false;
      refreshButtons();
    }
  }

  async function loadInterstitial() {
    if (!ready || interLoaded || interLoading) return;
    interLoading = true;
    try {
      await AdMob.prepareInterstitial({ adId: CONFIG.interstitialId, isTesting: CONFIG.testing });
      interLoaded = true;
    } catch (e) {
      setTimeout(loadInterstitial, 90000);
    } finally {
      interLoading = false;
    }
  }

  // ── Web (AdSense Ad Placement API) ───────────────────────────────────────
  function adBreak(o) { (window.adsbygoogle = window.adsbygoogle || []).push(o); }
  function initWeb() {
    const sc = document.createElement('script');
    sc.async = true;
    sc.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + CONFIG.webClient;
    sc.setAttribute('data-ad-client', CONFIG.webClient);
    sc.setAttribute('data-ad-frequency-hint', '120s');
    if (webTest) sc.setAttribute('data-adbreak-test', 'on');
    sc.crossOrigin = 'anonymous';
    document.head.appendChild(sc);
    window.adsbygoogle = window.adsbygoogle || [];
    try { adBreak({ preloadAdBreaks: 'on', sound: 'on' }); } catch (e) {}
    ready = true;
  }
  function pauseGameAudio(on) {
    window.__yumAdPlaying = on;
    try { document.querySelectorAll('audio').forEach(a => { if (on) { a.__adWasPlaying = !a.paused; a.pause(); } else if (a.__adWasPlaying) a.play().catch(() => {}); }); } catch (e) {}
  }
  // Ask Google for a rewarded ad. The button only appears once Google calls
  // beforeReward, which means an ad is ready to play.
  function askWebReward() {
    if (!isWeb || !ready || webShowFn || webAsking || showing) return;
    if (!signedIn() || adsLeft() <= 0) return;
    webAsking = true;
    try {
      adBreak({
        type: 'reward',
        name: 'credits',
        beforeAd: function () { showing = true; pauseGameAudio(true); },
        afterAd: function () { showing = false; pauseGameAudio(false); },
        beforeReward: function (showAdFn) { webShowFn = showAdFn; refreshButtons(); },
        adDismissed: function () { toast('Watch the whole ad to get credits'); },
        adViewed: function () { grant(); },
        adBreakDone: function () {
          webShowFn = null; webAsking = false; showing = false;
          refreshButtons();
        }
      });
    } catch (e) { webAsking = false; }
  }

  // ── Rewarded ─────────────────────────────────────────────────────────────
  async function watchForCredits() {
    if (!enabled || showing) return;
    if (!signedIn()) { toast('Sign in to earn credits'); return; }
    if (adsLeft() <= 0) { toast('No more ads today. Come back tomorrow'); return; }
    if (isWeb) {
      if (!webShowFn) { toast('No ad available right now'); return; }
      const fn = webShowFn; webShowFn = null;
      try { fn(); } catch (e) {}
      return;
    }
    if (!rewardedLoaded) { toast('Ad is loading. Try again in a moment'); loadRewarded(); return; }
    showing = true;
    earned = false;
    try {
      await AdMob.showRewardVideoAd();
    } catch (e) {
      showing = false; rewardedLoaded = false;
      toast('Ad not available right now');
      loadRewarded();
    }
  }

  async function grant() {
    if (!window.YumCloud || typeof YumCloud.claimAdReward !== 'function') return;
    try {
      const res = await YumCloud.claimAdReward();
      if (res) {
        setAdsLeft(Number(res.left) || 0);
        if (typeof window.applyYumCreditWallet === 'function') window.applyYumCreditWallet(res);
        else if (typeof window.hydrateYumCreditsFromFirebase === 'function') window.hydrateYumCreditsFromFirebase();
        toast('+' + (res.reward || CONFIG.reward) + ' credits');
        rerenderStore();
      }
    } catch (e) {
      const msg = String((e && e.message) || '');
      if (/daily limit/i.test(msg)) { setAdsLeft(0); toast('No more ads today. Come back tomorrow'); }
      else if (/too soon/i.test(msg)) toast('Wait a few seconds before the next ad');
      else toast('Could not add credits. Check your connection');
    }
    refreshButtons();
  }

  function rerenderStore() {
    const ov = document.getElementById('skinStoreUpgradeOverlay');
    if (ov && ov.classList.contains('open') && typeof window.openSkinStore === 'function') {
      try { window.openSkinStore(); } catch (e) {}
    }
  }

  // ── Buttons ──────────────────────────────────────────────────────────────
  function buttonHtml(cls) {
    const left = adsLeft();
    const off = left <= 0;
    const label = off ? 'No more ads today' : 'Watch an ad <b>+' + CONFIG.reward + ' credits</b>';
    return '<button class="yad-btn ' + cls + (off ? ' off' : '') + '" type="button"' + (off ? ' disabled' : '') +
      ' onclick="YumAds.watchForCredits()"><i class="icn icn-coin icn-gold"></i> ' + label + '</button>';
  }

  function injectStyles() {
    if (document.getElementById('yadStyles')) return;
    const st = document.createElement('style');
    st.id = 'yadStyles';
    st.textContent = `
      .yad-btn { display:flex; align-items:center; justify-content:center; gap:8px; width:100%;
        border:1px solid rgba(46,204,113,.45); background:rgba(46,204,113,.14); color:#7cf0a8;
        border-radius:14px; padding:11px 12px; font:inherit; font-size:.85rem; font-weight:700;
        letter-spacing:.3px; cursor:pointer; }
      .yad-btn b { color:#fff; font-weight:800; }
      .yad-btn:active { transform:scale(.97); }
      .yad-btn.off { opacity:.5; cursor:default; }
      .yad-strip { margin:10px 0; }
      .yad-store { margin:-4px 0 12px; }
    `;
    document.head.appendChild(st);
  }

  function addStoreButton() {
    const ov = document.getElementById('skinStoreUpgradeOverlay');
    if (!ov) return;
    const wallet = ov.querySelector('.ssu-credit');
    if (!wallet || !signedIn()) return;
    let slot = ov.querySelector('.yad-store');
    if (isWeb && !webShowFn && adsLeft() > 0) {
      if (slot) slot.remove();
      if (ov.classList.contains('open')) askWebReward();
      return;
    }
    if (!slot) {
      slot = document.createElement('div');
      slot.className = 'yad-store';
      wallet.parentNode.insertBefore(slot, wallet.nextSibling);
    }
    const html = buttonHtml('');
    if (slot.innerHTML !== html) slot.innerHTML = html;
  }

  function addGameOverButton() {
    const box = document.querySelector('#gameOverlay .gameover-box');
    const btns = box && box.querySelector('.gameover-btns');
    if (!btns) return;
    let slot = box.querySelector('.yad-strip');
    if (!signedIn()) { if (slot) slot.remove(); return; }
    if (isWeb && !webShowFn && adsLeft() > 0) {
      if (slot) slot.remove();
      askWebReward();
      return;
    }
    if (!slot) {
      slot = document.createElement('div');
      slot.className = 'yad-strip';
      btns.parentNode.insertBefore(slot, btns);
    }
    const html = buttonHtml('');
    if (slot.innerHTML !== html) slot.innerHTML = html;
  }

  function refreshButtons() {
    if (!enabled) return;
    addStoreButton();
    const go = document.getElementById('gameOverlay');
    if (go && go.classList.contains('open')) addGameOverButton();
  }

  // ── Interstitial pacing ──────────────────────────────────────────────────
  function countBotGame() {
    const bot = typeof botMode !== 'undefined' && botMode;
    const online = typeof mpMode !== 'undefined' && mpMode;
    if (!bot || online || window.__yumQuickMatch) return;
    let n = (Number(localStorage.getItem(GAMES_KEY)) || 0) + 1;
    if (n >= CONFIG.interstitialEvery) { interDue = true; n = 0; }
    try { localStorage.setItem(GAMES_KEY, String(n)); } catch (e) {}
  }

  async function maybeInterstitial() {
    if (!interDue) return;
    interDue = false;
    if (isWeb) {
      if (!ready || showing) return;
      try {
        adBreak({
          type: 'next',
          name: 'between-games',
          beforeAd: function () { showing = true; pauseGameAudio(true); },
          afterAd: function () { showing = false; pauseGameAudio(false); }
        });
      } catch (e) {}
      return;
    }
    if (!ready || !interLoaded || showing) { loadInterstitial(); return; }
    showing = true;
    try { await AdMob.showInterstitial(); }
    catch (e) { showing = false; interLoaded = false; loadInterstitial(); }
  }

  function watchGameOver() {
    const go = document.getElementById('gameOverlay');
    if (!go || go.__yadWatch || typeof MutationObserver !== 'function') return;
    go.__yadWatch = true;
    let wasOpen = go.classList.contains('open');
    new MutationObserver(function () {
      const open = go.classList.contains('open');
      if (open && !wasOpen) {
        countBotGame();
        setTimeout(addGameOverButton, 0);
      } else if (!open && wasOpen) {
        // Player left the results (Rematch or Quit): the natural break.
        setTimeout(maybeInterstitial, 250);
      }
      wasOpen = open;
    }).observe(go, { attributes: true, attributeFilter: ['class'] });
  }

  function watchStore() {
    if (document.body.__yadStoreWatch || typeof MutationObserver !== 'function') return;
    document.body.__yadStoreWatch = true;
    new MutationObserver(function () {
      const ov = document.getElementById('skinStoreUpgradeOverlay');
      if (ov && !ov.querySelector('.yad-store') && ov.querySelector('.ssu-credit')) addStoreButton();
    }).observe(document.body, { childList: true, subtree: true });
  }

  window.YumAds = {
    enabled: enabled,
    watchForCredits: watchForCredits,
    _state: function () { return { web: isWeb, ready, rewardedLoaded, interLoaded, interDue, webReady: !!webShowFn, left: adsLeft() }; }
  };

  if (!enabled) return;
  function start() {
    injectStyles();
    watchGameOver();
    watchStore();
    if (isWeb) { setTimeout(initWeb, 1500); return; }
    // Let the splash and login settle before the consent / tracking prompts.
    setTimeout(init, 4000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
