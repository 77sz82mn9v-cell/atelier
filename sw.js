// Atelier – Offline-Speicher für den App-Code (keine Inhalte: die liegen verschlüsselt übertragen im privaten Repo)
const V = 'atelier-v4';
const SHELL = ['./', 'index.html', 'app.css?v=4', 'app.js?v=4', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.hostname === 'api.github.com') return;
  const schrift = /fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (u.origin !== location.origin && !schrift) return;
  e.respondWith(caches.open(V).then(async c => {
    const alt = await c.match(e.request);
    const neu = fetch(e.request).then(r => { if (r.ok || r.type === 'opaque') c.put(e.request, r.clone()); return r; }).catch(() => alt);
    return schrift ? (alt || neu) : (alt ? (e.waitUntil(neu), alt) : neu);
  }));
});
