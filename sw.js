// The Firebase deploy replaces this name with the commit id, so it never
// needs bumping by hand (see .github/workflows/deploy-firebase-hosting.yml).
const CACHE_NAME = 'yamio-pwa-v169';
const NAV_TIMEOUT_MS = 4000;

// Files that must be available offline so the PWA splash always resolves to a
// real page, even when the first launch network fetch fails or hangs. Anything
// referenced from index.html that isn't in this list is fetched on demand via
// the runtime cache.
const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './css/icons.css',
  './css/match-layout.css',
  './css/coach-layout.css',
  './css/reaction-layout.css',
  './css/leave-layout.css',
  './css/ranked-layout.css',
  './css/ranked-board.css',
  './css/menu-layout.css',
  './css/endgame-layout.css',
  './css/findmatch-layout.css',
  './css/sheet-layout.css',
  './css/firstroll-layout.css',
  './css/powerup-picker-layout.css',
  './css/scoresheet-layout.css',
  './css/lobby-layout.css',
  './css/profile-layout.css',
  './css/leaderboard-layout.css',
  './css/achievements-layout.css',
  './css/store-layout.css',
  './css/rewards-layout.css',
  './css/modepick-layout.css',
  './css/confirm-layout.css',
  './css/howto-layout.css',
  './css/yamworld-layout.css',
  './css/animated-skins.css',
  './css/friends-layout.css',
  './css/bonus-layout.css',
  './js/version.js',
  './privacy.html',
  './deleteaccount.html',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      // Best-effort precache: one bad asset must not block install, otherwise
      // the previous (possibly broken) SW keeps serving stuck navigations.
      Promise.all(PRECACHE_URLS.map(url =>
        cache.add(new Request(url, { cache: 'reload' })).catch(() => null)
      ))
    )
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try { url = new URL(request.url); } catch (e) { return; }

  // Critical: never intercept cross-origin traffic. Firebase Realtime DB,
  // Firebase Auth, App Check (reCAPTCHA), gstatic SDK scripts and Google Fonts
  // must reach the network directly. A previous version
  // of this SW cached every cross-origin GET, which corrupted short-lived
  // Firebase auth/poll URLs and made data fail to load on some Android
  // devices (browser shell visible, no data).
  if (url.origin !== self.location.origin) return;

  // Don't try to cache or intercept the service worker file itself.
  if (url.pathname.endsWith('/sw.js')) return;

  const isNavigation = request.mode === 'navigate';
  const isCodeAsset = /\.(js|css|html)$/i.test(url.pathname);

  if (isNavigation || isCodeAsset) {
    // Bypass the browser HTTP cache for code assets AND navigations. The page
    // shell (e.g. "/", which has no .html in its path) is a navigation, not a
    // code asset — without this it could be served stale after a deploy even
    // though every .js/.css came back fresh.
    event.respondWith(networkFirstWithTimeout(request, isCodeAsset || isNavigation));
    return;
  }

  event.respondWith(staleWhileRevalidate(request));
});

function networkFirstWithTimeout(request, bypassHttpCache) {
  // Race the network against a timeout. On slow Android mobile networks the
  // first navigation fetch can hang for tens of seconds; without a timeout
  // the PWA system splash never goes away (reported on S21 Ultra / Android 15).
  //
  // For code assets we re-issue the request with `cache: 'reload'` so the
  // network leg bypasses the browser HTTP cache. Otherwise a just-deployed
  // build keeps losing to a stale copy held by the HTTP cache, and the player
  // never sees the update without clearing browser data.
  // Build the cache-busting request from the URL string (not the Request
  // object) — a navigation request has mode 'navigate', which some browsers
  // refuse to reconstruct via `new Request(navReq, {...})`.
  const networkRequest = bypassHttpCache
    ? new Request(request.url, { cache: 'reload' })
    : request;
  return new Promise(resolve => {
    let settled = false;
    const finish = response => {
      if (settled) return;
      settled = true;
      resolve(response);
    };

    // A cached copy if we have one; the precached index.html for navigations;
    // otherwise null (no substitute available).
    const cachedOrIndex = () => caches.match(request).then(cached => {
      if (cached) return cached;
      if (request.mode === 'navigate') return caches.match('./index.html');
      return null;
    });

    const timer = setTimeout(() => {
      // Only pre-empt the still-pending network with a real cached response.
      // On a cache miss do NOT settle with an error — the fetch may still
      // succeed a moment later. Settling early here handed uncached code
      // assets (~50 runtime-cached JS files) a network-error response on slow
      // connections, so the app loaded only half its modules and broke.
      cachedOrIndex().then(res => { if (res) finish(res); });
    }, NAV_TIMEOUT_MS);

    fetch(networkRequest).then(response => {
      clearTimeout(timer);
      if (response && response.ok && response.type === 'basic') {
        const copy = response.clone();
        caches.open(CACHE_NAME)
          .then(cache => cache.put(request, copy))
          .catch(() => null);
      }
      finish(response);
    }).catch(() => {
      clearTimeout(timer);
      // Network genuinely failed — now a cached copy (or an error) is the best
      // we can do.
      cachedOrIndex().then(res => finish(res || Response.error()));
    });
  });
}

function staleWhileRevalidate(request) {
  return caches.open(CACHE_NAME).then(cache =>
    cache.match(request).then(cached => {
      const networkFetch = fetch(request).then(response => {
        if (response && response.ok && response.type === 'basic') {
          cache.put(request, response.clone()).catch(() => null);
        }
        return response;
      }).catch(() => null);
      return cached || networkFetch.then(res => res || Response.error());
    })
  );
}
