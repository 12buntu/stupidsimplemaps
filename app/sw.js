// Service worker: caches the app shell, libraries, sprites and glyphs so the app opens offline.
// Map tiles are NOT cached here: each trip's tiles live in OPFS as PMTiles files.
// The version and file list below are filled in by scripts/build.mjs.
const VERSION = 'dev'; /*VERSION*/
const PRECACHE = ['./']; /*PRECACHE*/
const CACHE = `ssm-shell-${VERSION}`;
const ONLINE_ONLY = /^(plan\/|js\/plan|css\/plan)/; // same as scripts/build.mjs

self.addEventListener('install', (event) => {
  // Fetch each file past every cache (browser and CDN: a ?v= query is a new CDN key) so a new
  // version never stores the old copy of a file. Stored under the plain URL.
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(PRECACHE.map(async (u) => {
        const url = new URL(u, location.href);
        url.searchParams.set('v', VERSION);
        const res = await fetch(url, { cache: 'reload' });
        if (!res.ok) throw new Error(`${u}: HTTP ${res.status}`);
        await c.put(u, res);
      }))),
  );
  // No skipWaiting() here: an open page lazy-loads modules (map, importer, share) and must keep
  // getting the versions it started with. The new version waits until every page has closed, or
  // until the page's "Update ready" button asks for it (message below) and then reloads.
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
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
  const scope = new URL(self.registration.scope).pathname;
  const rel = url.pathname.slice(scope.length);
  // The trip planner (plan/) is online-only: the network answers the page itself...
  if (/^plan(\/|$)/.test(rel)) return;
  if (req.mode === 'navigate') {
    event.respondWith(caches.match('./index.html', { ignoreSearch: true }).then((r) => r || fetch(req)));
    return;
  }
  event.respondWith((async () => {
    // ...and everything it loads, its own files and the shared modules alike, revalidated, so
    // its parts always match each other (never a new planner on old cached modules).
    const client = event.clientId ? await self.clients.get(event.clientId) : null;
    if (ONLINE_ONLY.test(rel) || (client && new URL(client.url).pathname.startsWith(`${scope}plan/`))) return fetch(req, { cache: 'no-cache' });
    const hit = await caches.match(req, { ignoreSearch: true });
    if (hit) return hit;
    return fetch(req).catch(() => {
      // Glyph ranges we didn't bundle: answer empty so labels still render.
      if (url.pathname.endsWith('.pbf')) return new Response(new Uint8Array(0), { headers: { 'Content-Type': 'application/x-protobuf' } });
      return Response.error();
    });
  })());
});
