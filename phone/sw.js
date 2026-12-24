// Keeps the screens on the phone. Newest version when there is internet, saved copy when there is not.
const CACHE = 'data-assign-solo-26c43a2473';
const FILES = ['./', 'styles.css', 'solo.css', 'fonts/manrope.woff2', 'engine.js', 'solo.js', 'jobs.js', 'team.js', 'app.js', 'assets/icon.svg', 'assets/icon.png'];
const HOME = new URL('./', self.location).pathname;

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('data-assign-solo-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));

function newest(req) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('slow')), 5000);
    fetch(req, { cache: 'no-store' }).then((r) => { clearTimeout(t); if (r.ok) resolve(r); else reject(new Error(String(r.status))); }, (err) => { clearTimeout(t); reject(err); });
  });
}
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(HOME) || url.pathname.endsWith('/version.txt')) return;
  const key = e.request.mode === 'navigate' ? HOME : url.pathname;
  e.respondWith(newest(e.request)
    .then((r) => { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(key, copy))); return r; })
    .catch(() => caches.match(key).then((hit) => hit || new Response('No internet. Try again when you are online.', { status: 503, headers: { 'Content-Type': 'text/plain' } }))));
});
