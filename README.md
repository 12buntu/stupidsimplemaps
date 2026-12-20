# Stupid Simple Maps

Offline hiking maps from a CalTopo map, for iPhone, Android and desktop browsers. No app store, no Xcode, no paid developer account: it's a static web app you install from the browser (Add to Home Screen on iPhone, Install app on Android and in desktop Chrome/Edge).

> Fresh start (December 2026). The earlier code lives on the [`archive`](../../tree/archive) branch.

## How it works

One static app, hosted on GitHub Pages. **Trips never touch this repo**: each trip is imported and stored on your device.

1. Design your route in CalTopo, then **Export › GeoJSON**.
2. In the app, tap **New trip** and pick the file. Adjust the margin and detail, check the size estimate.
3. Tap **Save trip for offline use**. The app downloads only your trip's region:
   - **Basemap** (roads, trails, water, names): vector tiles cut out of a hosted [PMTiles](https://docs.protomaps.com/pmtiles/) planet file with HTTP range requests, then written as a small local `.pmtiles` file.
   - **Trails**: a trail layer cut out of our hosted trail file for the region (see below), plus a routing network built from it.
   - **Terrain**: terrarium elevation tiles ([AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)) for hillshade, contour lines and elevations.
   - Paths and waypoints get elevations from the terrain, so profiles and time estimates work offline.
4. Open the trip. Everything works in airplane mode.

### Offline features

- Map with your CalTopo lines, waypoints and areas, plus hillshade and contours (ft or m).
- **Default trails underneath your lines**: OpenStreetMap footpaths and tracks with names, long-distance hiking routes (Appalachian Trail, Mountains-to-Sea Trail, …) highlighted, plus US Forest Service and National Park Service trails that OSM is missing (green and purple). Tap a trail for its name, source, profile and times.
- Live GPS position with accuracy circle; compass heading on phones (iOS asks for permission on tap; desktops have no compass and say so). GPS runs only while the app is on screen.
- Tap a line: distance, gain/loss, elevation profile (drag on it to see the spot on the map), time estimates.
- **Route** (⤳): tap a start and end, or "From my location", and the app finds the fastest way over your imported lines **and the default trails** (Tobler time, so it avoids needless climbs), and lists the trails it takes. Forest roads (tracks) count as trails; no road routing.
- **Stops**: once A and B are set, tap more points to route A → 1 → 2 → … → B. Each stop goes where it adds the least time; tap a numbered stop to remove it. Use stops to force one way when there are several, and to get distance, climb and time for each leg.
- **Pins**: long-press the map (right-click on a computer) to drop a named pin with an optional note (up to 140 characters); tap any waypoint to edit or delete it. Saved with the trip and included when you share it.
- Time estimates: **Tobler** hiking function with a personal pace factor, and **Naismith** (5 km/h + 1 h per 600 m ascent, configurable, optional Langmuir descent corrections).

### Sharing a trip

The share button (top bar of a trip) gives a **link that carries the trip itself**, with no server involved:

- `…/stupidsimplemaps/#/s/1.<payload>`: `payload` is base64url of deflate-raw of a small JSON "recipe": the trip's lines, waypoints and areas, its saved region, and which layers and detail it used. Waypoint notes are cut to 140 characters in links (the GeoJSON file keeps them whole). Lines are simplified to 2 m and stored as [encoded polylines](https://developers.google.com/maps/documentation/utilities/polylinealgorithm) (precision 5, ~1 m), roughly 120–140 characters of link per km of line. The format is documented at the top of `app/js/share.js`.
- The part after `#` is never sent to any server. Map tiles are not in the link: the recipient's app downloads the same region from the same sources, exactly like a fresh import.
- Opening a link shows the import screen with the sender's area and detail pre-set. In iOS Safari it also explains the handoff: Safari and the installed app keep separate trips, so **Copy trip link**, open the app, tap **Add shared trip** (reads the link from the clipboard, or paste it by hand).
- Also: **GeoJSON file** export (full detail, elevations kept, simplestyle properties) through the share sheet or a download. It carries the same settings in an `ssm` member, so importing it under **New trip** starts from the sender's area and detail too.

### Trip planner (desktop)

`…/stupidsimplemaps/plan/` is a planning page for a computer, linked from the trip list. It replaces the CalTopo step for routes along mapped trails:

- Click (or tap) the map to add points. New legs follow **Trails** (the trail layer, same fastest-path routing as the app, Tobler time), **Trails + roads** (adds the basemap's walkable roads, no motorways), or go **Straight** for off-trail stretches; Shift+click goes the other way for one point. Works on phones too: the tools sit on the map, a finger on a point drags it, and a selected point gets a Delete button. Also reachable from **New trip** in the app. A point more than 250 m from any trail, or trails that don't connect, also give a straight (dashed) leg.
- **Search box** on the map: a place name, coordinates (decimal degrees, degrees-minutes-seconds, degrees-decimal-minutes, UTM, MGRS, plus codes) or a map link (Google Maps, OpenStreetMap, Apple Maps, CalTopo, Bing, `geo:`). The result gets a pin with **Start route here**, **Add to <line>** and **Add waypoint**. Unlabelled number pairs are read latitude, longitude (the other order is listed second); N/S/E/W or lat/lon labels settle it. Coordinates and links are read in the page with no network call. Place names go to [Nominatim](https://nominatim.org) (OpenStreetMap, no key) on Enter only, at most one request a second, cached for 30 days in `localStorage`, within its [usage policy](https://operations.osmfoundation.org/policies/nominatim/). Set the repo variable `GEOCODER_URL` to another Nominatim-compatible `/search` endpoint, or to `off`, and redeploy to change or disable it for everyone. Short `maps.app.goo.gl` links can't be expanded from a browser page; open them and paste the full address.
- Drag points to move them, click a line to insert a point, right-click or Delete to remove one, Ctrl+Z / Ctrl+Shift+Z to undo and redo. Several lines (days) and named waypoints.
- Live distance, gain/loss, Tobler and Naismith times, and the elevation profile of the selected line.
- **Make share link** gives the same `#/s/1.…` link the app's share button makes; **Download GeoJSON** gives the same file, plus the planner's control points (`ssm.plan`) so the planner can reopen and keep editing it. Both carry the region margin and detail to save.
- **Open** a GeoJSON from CalTopo or elsewhere: with **Fit to trails** (default) each line becomes a few control points with trail-following legs wherever the routed path stays within 25 m of the line (and isn't over 15% longer), and simplified off-trail points elsewhere. **Exact shape** keeps every bend as off-trail points (simplified to 5 m). Files exported by the planner reopen with their own control points.
- Online only: map tiles stream from the same hosted sources the app saves trips from (basemap and trails PMTiles on R2, AWS terrain), and the trail network is read tile by tile from the hosted trail PMTiles. The planner is not in the service worker's offline cache, so it adds nothing to the phone app. The draft is kept in the browser's `localStorage`.

## Storage

- Each trip lives in the Origin Private File System under `trips/<trip-id>/` (`meta.json`, `trip.json`, `basemap.pmtiles`, `terrain.pmtiles`, `trails.pmtiles`, `network.json`). Per-trip settings use `localStorage` keys `ssm:trip:<trip-id>:*`.
- The app calls `navigator.storage.persist()` on launch and checks `navigator.storage.estimate()` before downloading.
- The service worker caches only the app shell, libraries, sprites and glyphs. Map tiles are never in the HTTP cache.
- On iOS/iPadOS, the browser and the installed Home Screen app have **separate** storage. Install first, then add trips inside the installed app. Android and desktop browsers share storage with the installed app, so trips saved in the browser show up there too.

## Data sources

Set in **Settings** (⚙︎). Defaults:

| Layer | Default | Notes |
|---|---|---|
| Basemap | `BASEMAP_URL` repo variable, baked in at deploy: our R2 `regions.json` | Regional Protomaps extracts in our own Cloudflare R2 bucket, refreshed monthly by `.github/workflows/basemap.yml` (see [basemap/README.md](basemap/README.md)). A trip uses the region that contains it. The Protomaps daily builds can't be used directly: they send no CORS headers. Settings can override with any CORS-enabled `.pmtiles` or `regions.json` URL. |
| Trails | `trails` URL of the basemap region in `regions.json` | Built monthly with the basemap (see [basemap/README.md](basemap/README.md)): OSM trails and hiking routes from Geofabrik extracts, plus USFS and NPS trails OSM lacks. Settings can override with any `.pmtiles` in the same schema. |
| Terrain | `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png` | Open data on AWS, CORS-enabled. A terrarium `.pmtiles` URL works too. |

Map data © OpenStreetMap contributors (via Protomaps and Geofabrik). Official trails: US Forest Service, National Park Service (public domain). Never point this at the public OSM tile servers.

## Development

```sh
npm install
npm test          # unit tests: geometry, trail graph routing, timing, PMTiles writer/extractor
npm run dev       # builds dist/ and serves it at http://localhost:8080 (with Range support)
```

No bundler: the app is native ES modules with an import map. `npm run build` copies `app/` to `dist/`, vendors the libraries (MapLibre GL JS, pmtiles, maplibre-contour), generates the Protomaps basemap style, downloads sprites and Latin glyphs, renders the icons, and stamps the service worker with a version and precache list.

```
app/
  index.html, sw.js, manifest.webmanifest, css/, icons/
  js/main.js          routing: trip list, new trip, trip map
  js/importer.js      GeoJSON import, area/detail picker, download into OPFS
  js/extract.js       copy a bbox out of a remote PMTiles (merged range requests) or XYZ tiles
  js/pmtiles-writer.js streaming PMTiles v3 writer (root + leaf directories)
  js/opfs.js, opfs-worker.js  per-trip storage; writes via a worker's sync access handle
  js/mapview.js       the trip screen: map, GPS, compass, profile, routing
  js/graph.js         trail network (crossings, near-miss line ends) + fastest path
  js/mvt.js, network.js  decode the trip's trail tiles into a routable network
  js/timing.js        Tobler, Naismith, gain/loss, formatting
  js/dem.js           elevation sampling from terrarium tiles
  plan/index.html, js/planner.js  desktop trip planner (online)
  js/plan-core.js     planner model: legs, undo history, export/import
  js/plan-search.js   planner search box: coordinate/link parsing, geocoder
scripts/build.mjs, scripts/serve.mjs
```

### Deploying

`.github/workflows/pages.yml` tests, builds and deploys `dist/` on every push to `main`. One-time setup: repo **Settings › Pages › Source: GitHub Actions**, and the R2 setup in [basemap/README.md](basemap/README.md).

### Platform handling

`app/js/platform.js` holds the few things that differ by device. Features are detected where an API exists (install prompt, Web Share, compass permission, display mode); the user agent is read only for install wording and for iOS's separate app storage. Pages never zoom on touch screens (pinch or double-tap); the map and profile keep their own gestures; desktop browser zoom (Ctrl/⌘ +/−) is left alone. Map buttons sit below iOS 26's top blur only in the installed iPhone app (`html.ios.standalone`).

### Testing on an iPhone

Open the Pages URL in Safari, **Share › Add to Home Screen**, open the installed app, add a trip, then turn on airplane mode and check: the app opens, the map and contours render, tapping lines shows profiles, routing works, GPS shows your position.

### Testing on Android

Open the Pages URL in Chrome, tap **Install** on the trip list (or menu › **Install app**), then repeat the airplane-mode checks above. Also check the compass in portrait and landscape, and the pin form with the keyboard open.

Sharing: send a trip link to yourself over Messages and mail, tap it (it opens in Safari), use **Copy trip link**, then **Add shared trip** in the installed app. Note how long a link each app passes through intact.

## Later

- GPX and KML import.
- Separate Home Screen icon per trip (one manifest scope per trip; storage is already namespaced per trip).
- Our own map designer instead of CalTopo.

## License

MPL-2.0, see [LICENSE](LICENSE).
