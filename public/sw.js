const CACHE = 'anovex-v18'; // bump this whenever the frontend changes so phones drop the old copy
const SHELL = [
  '/', '/css/brand.css?v=18', '/css/style.css?v=18', '/js/brand.js?v=18', '/js/icons.js?v=18', '/js/app.js?v=18',
  '/js/loans.js?v=18', '/js/plan.js?v=18', '/js/reports.js?v=18', '/js/import.js?v=18', '/js/reminders.js?v=18', '/js/subscription.js?v=18', '/js/access.js?v=18', '/manifest.json',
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

// Loan reminders sent by the server
self.addEventListener('push', (event) => {
  const m = event.data ? event.data.json() : {};
  event.waitUntil(self.registration.showNotification(m.title || 'Anovex Finance', {
    body: m.body || '', icon: '/icons/icon-192.png', tag: 'loan-reminder', data: { view: m.view }
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { view } = event.notification.data || {};
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then((open) => {
    if (!open.length) return self.clients.openWindow(`/?view=${view || 'loans'}`);
    open[0].postMessage({ view });
    return open[0].focus();
  }));
});
