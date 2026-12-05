// TradeAutoX service worker — cache the app shell, pass everything else through.
// v2 (Dec 5, 2026): styles.css is network-first so design changes show up
// immediately instead of being stuck behind the old cached copy.
const CACHE = 'tradeautox-shell-v2';
const SHELL = ['/styles.css', '/logo.png', '/icon-192.png', '/icon-512.png', '/manifest.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Only handle same-origin requests; never intercept uploads, API posts, or webhooks.
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request).then((res) => {
        // Cache a fresh copy of shell assets for next time.
        if (res.ok && SHELL.includes(url.pathname)) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return res;
      }).catch(() => cached);
      // styles.css: network first (design must never be stale), cache as
      // offline fallback. Other shell assets: cache first. Pages: network first.
      if (url.pathname === '/styles.css') return network.then((res) => res).catch(() => cached);
      return SHELL.includes(url.pathname) ? (cached || network) : network.then((res) => res).catch(() => cached);
    })
  );
});
