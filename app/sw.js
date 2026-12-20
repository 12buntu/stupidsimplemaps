// Service worker: caches the app shell, libraries, sprites and glyphs so the app opens offline.
// Map tiles are NOT cached here: each trip's tiles live in OPFS as PMTiles files.
// The version and file list below are filled in by scripts/build.mjs.
const VERSION = 'dev'; /*VERSION*/
const PRECACHE = ['./']; /*PRECACHE*/
const CACHE = `ssm-shell-${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ssm-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || req.headers.has('range')) return;
  // The desktop trip planner (plan/) is online-only and not precached: let the network answer it.
  if (/\/plan(\/|$)/.test(url.pathname.slice(new URL(self.registration.scope).pathname.length - 1))) return;
  if (req.mode === 'navigate') {
    event.respondWith(caches.match('./index.html', { ignoreSearch: true }).then((r) => r || fetch(req)));
    return;
  }
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req).catch(() => {
        // Glyph ranges we didn't bundle: answer empty so labels still render.
        if (url.pathname.endsWith('.pbf')) return new Response(new Uint8Array(0), { headers: { 'Content-Type': 'application/x-protobuf' } });
        return Response.error();
      });
    }),
  );
});
