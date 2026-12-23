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
// The AdMob app id is GADApplicationIdentifier in ios/App/App/Info.plist.
// On the web, Google shows test ads while localStorage yamio_ad_test is '1'
// (or the page has ?adtest=1), and real ads only once AdSense approves the site.
(function () {
  'use strict';

  const CONFIG = {
    testing: false,
    rewardedId: 'ca-app-pub-9919945102760064/9103391328',     // Rewarded credits
    interstitialId: 'ca-app-pub-9919945102760064/7790309658', // Between games
    webClient: 'ca-pub-9919945102760064',
    noAdsProduct: 'io.yamio.app.removeads', // App Store non-consumable, $2.99
    // Stripe Payment Link for Remove ads on the website ($2.99 CAD). The
    // stripeWebhook Cloud Function sets users/$uid/noAds when it is paid.
    webPayLink: 'https://buy.stripe.com/8x2eVfdwdgPJaFJaoxg7e00',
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
  const IAP = isNative && platform === 'ios' && cap.Plugins ? cap.Plugins.NativePurchases : null;

  const LEFT_KEY = 'yamio_ad_left';     // {day, left} last known from server
  const GAMES_KEY = 'yamio_ad_botgames'; // finished bot games since last interstitial
  const NOADS_KEY = 'yamio_no_ads';      // '1' once Remove ads is bought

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
  let noAdsPrice = '';       // localized App Store price, e.g. "$2.99"
  let buying = false;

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

  // ── Setup: Apple tracking prompt, consent (GDPR), then the SDK ───────────
  // iOS only shows the tracking prompt while the app is in front and nothing
  // else is on screen; otherwise the request ends without asking and the
  // answer stays "not determined". So ask, check again, and keep trying until
  // the player has really answered. No ad code starts before that.
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function withTimeout(p, ms) { return Promise.race([p, wait(ms).then(function () { return null; })]); }
  async function trackingDecided() {
    try {
      const t = await withTimeout(AdMob.trackingAuthorizationStatus(), 4000);
      return !!t && t.status !== 'notDetermined';
    } catch (e) { return true; } // no such prompt on this system
  }
  async function askTracking() {
    for (let i = 0; i < 8; i++) {
      if (await trackingDecided()) return true;
      if (document.visibilityState === 'visible') {
        try { await withTimeout(AdMob.requestTrackingAuthorization(), 60000); } catch (e) {}
        if (await trackingDecided()) return true;
      }
      await wait(2500);
    }
    return false;
  }
  let initBusy = false;
  async function init() {
    if (!enabled || ready || initBusy) return;
    initBusy = true;
    try {
      if (!(await askTracking())) { initBusy = false; return; } // try again when the app comes back
      try {
        const info = await withTimeout(AdMob.requestConsentInfo(), 8000);
        if (info && info.isConsentFormAvailable && info.status === 'REQUIRED') {
          await AdMob.showConsentForm();
        }
      } catch (e) {}
      await AdMob.initialize({ initializeForTesting: CONFIG.testing });
      ready = true;
      listen();
      loadRewarded();
      loadInterstitial();
    } catch (e) {}
    initBusy = false;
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
    // Never show Google's sample ads to real players.
    if (!CONFIG.testing && /^ca-app-pub-3940256099942544\//.test(CONFIG.interstitialId)) return;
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
    // index.html already has the AdSense tag on the website (Google's crawler
    // needs it in the page source); only add one if it is missing.
    if (document.getElementById('adsbygoogle-js')) {
      window.adsbygoogle = window.adsbygoogle || [];
      try { adBreak({ preloadAdBreaks: 'on', sound: 'on' }); } catch (e) {}
      ready = true;
      return;
    }
    const sc = document.createElement('script');
    sc.id = 'adsbygoogle-js';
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
        adDismissed: function () { toast('Ad not finished. Watch the whole ad to get credits'); },
        adViewed: function () { grant(); },
        adBreakDone: function () {
          webShowFn = null; webAsking = false; showing = false;
          refreshButtons();
        }
      });
    } catch (e) { webAsking = false; }
  }

  // ── Remove ads (App Store purchase, saved on the account) ────────────────
  // Turns off the between-games ads. The optional "watch for credits" ads stay,
  // since the player chooses those.
  function noAds() { try { return localStorage.getItem(NOADS_KEY) === '1'; } catch (e) { return false; } }
  function setNoAds() {
    try { localStorage.setItem(NOADS_KEY, '1'); } catch (e) {}
    interDue = false;
    refreshButtons();
  }
  function currentUid() {
    try { const u = firebase.auth().currentUser; return u ? u.uid : ''; } catch (e) { return ''; }
  }
  // Follow the account's flag so a purchase on the iPhone also clears the
  // ads on yamio.io (and on a new phone).
  let watchedUid = '';
  function watchAccountFlag() {
    const uid = currentUid();
    if (!uid || uid === watchedUid || !window.db) return;
    watchedUid = uid;
    try {
      window.db.ref('users/' + uid + '/noAds').on('value', snap => {
        if (snap.val()) { setNoAds(); return; }
        // Refunded on the web: the account flag is gone, so ads come back.
        // (On iPhone the App Store purchase itself keeps them off.)
        if (isWeb && noAds()) { try { localStorage.removeItem(NOADS_KEY); } catch (e) {} refreshButtons(); }
      }, () => {});
    } catch (e) {}
  }
  async function linkPurchase(tx) {
    if (!tx || !tx.jwsRepresentation || !currentUid()) return;
    if (!window.YumCloud || typeof YumCloud.claimNoAds !== 'function') return;
    try { await YumCloud.claimNoAds({ jws: tx.jwsRepresentation }); } catch (e) {}
  }
  async function checkOwned(link) {
    if (!IAP) return false;
    try {
      const r = await IAP.getPurchases({ productType: 'inapp' });
      const tx = (r && r.purchases || []).find(t => t.productIdentifier === CONFIG.noAdsProduct);
      if (tx) { setNoAds(); if (link) linkPurchase(tx); return true; }
    } catch (e) {}
    return false;
  }
  async function initIap() {
    if (!IAP) return;
    try {
      const r = await IAP.getProducts({ productIdentifiers: [CONFIG.noAdsProduct], productType: 'inapp' });
      const p = r && r.products && r.products[0];
      if (p && p.priceString) noAdsPrice = p.priceString;
    } catch (e) {}
    await checkOwned(true);
    refreshButtons();
  }
  async function buyNoAds() {
    if (!IAP || buying || noAds()) return;
    buying = true; refreshButtons();
    try {
      const tx = await IAP.purchaseProduct({ productIdentifier: CONFIG.noAdsProduct, productType: 'inapp', quantity: 1 });
      if (tx && tx.productIdentifier === CONFIG.noAdsProduct) {
        setNoAds();
        toast('Ads removed. Thanks for supporting Yamio!');
        linkPurchase(tx);
      }
    } catch (e) {
      const msg = String((e && e.message) || '');
      if (!/cancel/i.test(msg)) toast('Purchase did not go through');
    }
    buying = false; refreshButtons();
  }
  async function restoreNoAds() {
    if (!IAP || buying) return;
    buying = true; refreshButtons();
    try { await IAP.restorePurchases(); } catch (e) {}
    const ok = await checkOwned(true);
    toast(ok ? 'Purchase restored. Ads are off' : 'No purchase found for this Apple ID');
    buying = false; refreshButtons();
  }

  function buyOnWeb() {
    const uid = currentUid();
    if (!CONFIG.webPayLink) return;
    if (!uid || !signedIn()) { toast('Sign in first, so Remove ads is saved on your account'); return; }
    const sep = CONFIG.webPayLink.indexOf('?') < 0 ? '?' : '&';
    location.href = CONFIG.webPayLink + sep + 'client_reference_id=' + encodeURIComponent(uid);
  }

  function noAdsHtml() {
    if (noAds()) return '<div class="yad-noads-done"><i class="icn icn-check"></i> Ads removed. Thanks for supporting Yamio!</div>';
    if (isWeb) {
      if (!CONFIG.webPayLink || !signedIn()) return '';
      return '<button class="yad-noads" type="button" onclick="YumAds.buyOnWeb()">' +
        '<span><b>Remove ads</b><small>No more ads between games, on every device</small></span><span class="yad-price">$2.99</span></button>';
    }
    if (!IAP) return '';
    const price = noAdsPrice || '$2.99';
    return '<button class="yad-noads" type="button"' + (buying ? ' disabled' : '') + ' onclick="YumAds.buyNoAds()">' +
      '<span><b>Remove ads</b><small>No more ads between games</small></span><span class="yad-price">' + price + '</span></button>' +
      '<button class="yad-restore" type="button"' + (buying ? ' disabled' : '') + ' onclick="YumAds.restoreNoAds()">Restore purchase</button>';
  }

  function addNoAdsSection() {
    const ov = document.getElementById('skinStoreUpgradeOverlay');
    if (!ov) return;
    const html = noAdsHtml();
    let slot = ov.querySelector('.yad-noads-slot');
    if (!html) { if (slot) slot.remove(); return; }
    const after = ov.querySelector('.yad-store') || ov.querySelector('.ssu-credit') || ov.querySelector('.ssu-head');
    if (!after) return;
    if (!slot) {
      slot = document.createElement('div');
      slot.className = 'yad-noads-slot';
    }
    if (slot.previousElementSibling !== after) after.parentNode.insertBefore(slot, after.nextSibling);
    if (slot.innerHTML !== html) slot.innerHTML = html;
  }

  // ── Rewarded ─────────────────────────────────────────────────────────────
  async function watchForCredits() {
    if (!enabled || showing) return;
    if (!signedIn()) { toast('Sign in to earn credits'); return; }
    if (adsLeft() <= 0) { toast('No ads left today. Come back tomorrow'); return; }
    if (isWeb) {
      if (!webShowFn) { toast('Ad not ready yet. Try again in a minute'); askWebReward(); return; }
      const fn = webShowFn; webShowFn = null;
      try { fn(); } catch (e) {}
      return;
    }
    if (!rewardedLoaded) { toast('Ad not ready yet. Try again in a moment'); loadRewarded(); return; }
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
      if (/daily limit/i.test(msg)) { setAdsLeft(0); toast('No ads left today. Come back tomorrow'); }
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
      .yad-store { margin:14px 0 10px; }
      .yad-noads-slot { margin:14px 0 16px; }
      .yad-store + .yad-noads-slot { margin-top:0; }
      .yad-noads { display:flex; align-items:center; justify-content:space-between; gap:10px; width:100%;
        border:1px solid rgba(245,166,35,.45); background:rgba(245,166,35,.12); color:#fff; border-radius:14px;
        padding:11px 14px; font:inherit; text-align:left; cursor:pointer; }
      .yad-noads b { display:block; font-size:.92rem; font-weight:800; }
      .yad-noads small { display:block; font-size:.74rem; color:rgba(255,255,255,.65); margin-top:2px; }
      .yad-price { background:#f5a623; color:#1a1a2e; font-weight:800; border-radius:10px; padding:7px 12px; font-size:.9rem; }
      .yad-noads:disabled, .yad-restore:disabled { opacity:.6; }
      .yad-restore { display:block; margin:6px auto 0; background:none; border:0; color:rgba(255,255,255,.6);
        font:inherit; font-size:.76rem; text-decoration:underline; cursor:pointer; }
      .yad-noads-done { text-align:center; color:#7cf0a8; font-size:.82rem; font-weight:700; padding:6px 0; }
    `;
    document.head.appendChild(st);
  }

  function addStoreButton() {
    const ov = document.getElementById('skinStoreUpgradeOverlay');
    if (!ov) return;
    const wallet = ov.querySelector('.ssu-credit');
    if (!wallet || !signedIn()) return;
    let slot = ov.querySelector('.yad-store');
    // The store always shows the button; on the web we also ask Google for an
    // ad in the background so it is ready when the player taps.
    if (isWeb && !webShowFn && adsLeft() > 0 && ov.classList.contains('open')) askWebReward();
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
    addNoAdsSection();
    const go = document.getElementById('gameOverlay');
    if (go && go.classList.contains('open')) addGameOverButton();
  }

  // ── Interstitial pacing ──────────────────────────────────────────────────
  function countBotGame() {
    const bot = typeof botMode !== 'undefined' && botMode;
    const online = typeof mpMode !== 'undefined' && mpMode;
    if (!bot || online || window.__yumQuickMatch || noAds()) return;
    let n = (Number(localStorage.getItem(GAMES_KEY)) || 0) + 1;
    if (n >= CONFIG.interstitialEvery) { interDue = true; n = 0; }
    try { localStorage.setItem(GAMES_KEY, String(n)); } catch (e) {}
  }

  async function maybeInterstitial() {
    if (!interDue) return;
    interDue = false;
    if (noAds()) return;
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
      if (!ov) return;
      if (!ov.querySelector('.yad-store') && ov.querySelector('.ssu-credit')) addStoreButton();
      if (!ov.querySelector('.yad-noads-slot')) addNoAdsSection();
    }).observe(document.body, { childList: true, subtree: true });
  }

  window.YumAds = {
    enabled: enabled,
    watchForCredits: watchForCredits,
    buyNoAds: buyNoAds,
    buyOnWeb: buyOnWeb,
    restoreNoAds: restoreNoAds,
    noAds: noAds,
    _state: function () { return { web: isWeb, ready, rewardedLoaded, interLoaded, interDue, webReady: !!webShowFn, left: adsLeft() }; }
  };

  if (!enabled) return;
  function start() {
    injectStyles();
    watchGameOver();
    watchStore();
    setInterval(watchAccountFlag, 3000);
    if (/[?&]noads=1\b/.test(location.search)) {
      setTimeout(function () { toast(noAds() ? 'Ads removed. Thanks for supporting Yamio!' : 'Thanks! Ads will turn off in a few seconds'); }, 2500);
      try { history.replaceState(null, '', location.pathname); } catch (e) {}
    }
    if (isWeb) { setTimeout(initWeb, 1500); return; }
    initIap();
    // Ask right after the splash, and again whenever the app comes back to
    // the front if the tracking question is still unanswered.
    setTimeout(init, 1500);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && !ready) setTimeout(init, 800);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
