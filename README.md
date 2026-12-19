# Stupid Simple Maps

Offline hiking maps for iPhone, from a CalTopo map. No Xcode, no App Store, no paid Apple developer account: it's a static web app you add to your Home Screen.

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
- Live GPS position with accuracy circle; compass heading (iOS asks for permission on tap). GPS runs only while the app is on screen.
- Tap a line: distance, gain/loss, elevation profile (drag on it to see the spot on the map), time estimates.
- **Route** (⤳): tap a start and end, or "From my location", and the app finds the fastest way over your imported lines **and the default trails** (Tobler time, so it avoids needless climbs), and lists the trails it takes. Forest roads (tracks) count as trails; no road routing.
- Time estimates: **Tobler** hiking function with a personal pace factor, and **Naismith** (5 km/h + 1 h per 600 m ascent, configurable, optional Langmuir descent corrections).

## Storage

- Each trip lives in the Origin Private File System under `trips/<trip-id>/` (`meta.json`, `trip.json`, `basemap.pmtiles`, `terrain.pmtiles`, `trails.pmtiles`, `network.json`). Per-trip settings use `localStorage` keys `ssm:trip:<trip-id>:*`.
- The app calls `navigator.storage.persist()` on launch and checks `navigator.storage.estimate()` before downloading.
- The service worker caches only the app shell, libraries, sprites and glyphs. Map tiles are never in the HTTP cache.
- On iOS, Safari and the installed Home Screen app have **separate** storage. Install first, then add trips inside the installed app.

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
scripts/build.mjs, scripts/serve.mjs
```

### Deploying

`.github/workflows/pages.yml` tests, builds and deploys `dist/` on every push to `main`. One-time setup: repo **Settings › Pages › Source: GitHub Actions**, and the R2 setup in [basemap/README.md](basemap/README.md).

### Testing on an iPhone

Open the Pages URL in Safari, **Share › Add to Home Screen**, open the installed app, add a trip, then turn on airplane mode and check: the app opens, the map and contours render, tapping lines shows profiles, routing works, GPS shows your position.

## Later

- GPX and KML import.
- Separate Home Screen icon per trip (one manifest scope per trip; storage is already namespaced per trip).
- Our own map designer instead of CalTopo.

## License

MPL-2.0, see [LICENSE](LICENSE).
