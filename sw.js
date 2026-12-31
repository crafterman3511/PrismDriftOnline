// Lets the game open without internet. The page itself saves and updates the copy (see "offline copy" in index.html); this only hands it out.
const KEEP = 'prism-drift';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const q = e.request, u = new URL(q.url);
  if (q.method !== 'GET' || u.origin !== location.origin || q.cache === 'no-store') return;
  const page = q.mode === 'navigate' && (u.pathname === '/' || u.pathname === '/index.html');
  if (!page && !u.pathname.startsWith('/m/') && !/^\/(icon-\d+\.png|apple-touch-icon\.png|manifest\.webmanifest)$/.test(u.pathname)) return;
  e.respondWith((async () => {
    try { const hit = await (await caches.open(KEEP)).match(page ? '/' : u.pathname); if (hit) return hit; } catch { }
    return fetch(q);
  })());
});
