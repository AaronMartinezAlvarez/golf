// Service worker: caches the app shell so the app opens offline.
// Bump CACHE when any file changes; users get an "update ready" prompt.
const CACHE = 'golf-tracker-v2.0.1';
const ASSETS = [
  './', './index.html', './manifest.webmanifest', './css/app.css',
  './js/app.js', './js/db.js', './js/model.js', './js/geom.js', './js/analytics.js', './js/ui.js',
  './js/mapview.js', './js/imageproc.js', './js/backup.js', './js/holemap.js', './js/geo.js', './js/charts.js',
  './js/views/play.js', './js/views/courses.js', './js/views/analysis.js', './js/views/settings.js', './js/views/shotedit.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  // cache:'reload' bypasses the browser HTTP cache so an update never mixes old and new files
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });

// Cache-first for our own files; everything else goes to the network.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit ||
    fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match('./index.html'))));
});
