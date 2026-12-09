// Offline cache for the app shell. Map data lives in IndexedDB, not here.
const CACHE = 'wayfinder-outdoors-v2';
const SHELL = [
  './', './index.html', './app.js', './manifest.webmanifest',
  './src/index.js', './src/linkParser.js', './src/overpass.js', './src/geocode.js', './src/storage.js',
  './src/render.js', './src/scoring.js', './src/generator.js', './src/graph.js', './src/routing.js',
  './src/geo.js', './src/worker.js', './src/tracking.js', './src/hints.js', './src/demoTown.js',
  './src/config.js', './src/platform.js', './privacy.html',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))));
self.addEventListener('activate', (e) =>
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))),
);
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return; // OSM APIs go straight to the network
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit ?? fetch(e.request)));
});
