const CACHE = 'anovex-v6'; // bump this whenever the frontend changes so phones drop the old copy
const SHELL = [
  '/', '/css/brand.css?v=6', '/css/style.css?v=6', '/js/brand.js?v=6', '/js/app.js?v=6', '/manifest.json',
  '/brand/logo.png', '/brand/logo-dark.png', '/brand/symbol.png', '/brand/symbol-dark.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

// Network-first for API calls, cache-first for the app shell
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(event.request).catch(() => new Response(JSON.stringify({ error: 'offline' }), { status: 503 })));
    return;
  }
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});
