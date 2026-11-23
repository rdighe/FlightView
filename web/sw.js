// FlightView offline support for the browser version (the iOS app bundles everything instead).
// Network-first for the page so updates arrive; cache-first for the shell's other files. The API and map tiles are
// handled by the page (flights are cached in localStorage, tiles in the 'fv-tiles' cache).
const VERSION = 'fv-v1';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon.svg', './icon-180.png', './icon-192.png', './icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('fv-v') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // tiles and the FlightView API on another origin: the page handles them
  if (url.pathname.includes('/api/')) return;
  const isPage = req.mode === 'navigate';
  e.respondWith(caches.open(VERSION).then(async c => {
    const hit = await c.match(req, { ignoreSearch: isPage });
    const net = fetch(req).then(r => { if (r && r.ok) c.put(isPage ? './index.html' : req, r.clone()); return r; });
    if (isPage) return net.catch(() => hit || c.match('./index.html'));
    return hit || net.catch(() => new Response('', { status: 504 }));
  }));
});
