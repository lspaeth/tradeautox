// TradeAutoX service worker — cache the app shell, pass everything else through.
// v7 (Dec 10, 2026): pages are never intercepted at all. Dynamic HTML
// carries a per-session CSRF token and is no-store; a service worker
// fetch() can still be answered by the HTTP cache, which is how a phone
// kept resubmitting a pre-security login form.
// v6 (Dec 8, 2026): dealer.css added (remaining dealer pages redesign
// to match the dashboard); styles.css, dashboard.css, admin.css, board.css
// and dealer.css are network-first so design changes show up immediately
// instead of being stuck behind an old cached copy.
const CACHE = 'tradeautox-shell-v7';
const SHELL = ['/styles.css', '/dashboard.css', '/admin.css', '/board.css', '/dealer.css', '/logo.png', '/icon-192.png', '/icon-512.png', '/manifest.json'];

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
  // Only handle same-origin shell assets; never intercept pages, uploads,
  // API posts, or webhooks.
  if (url.origin !== self.location.origin) return;
  if (!SHELL.includes(url.pathname)) return;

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
      // styles.css + dashboard.css + admin.css + board.css + dealer.css: network first (design must never be stale),
      // cache as offline fallback. Other shell assets: cache first. Pages: network first.
      if (url.pathname === '/styles.css' || url.pathname === '/dashboard.css' || url.pathname === '/admin.css' || url.pathname === '/board.css' || url.pathname === '/dealer.css') return network.then((res) => res).catch(() => cached);
      return cached || network;
    })
  );
});
