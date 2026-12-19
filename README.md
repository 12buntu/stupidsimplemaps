# Stupid Simple Maps

Turn a CalTopo map into an offline hiking app for iPhone. Each trip becomes its own installable PWA, with no Xcode or paid Apple developer account.

> Fresh start (December 2026). The earlier code lives on the [`archive`](../../tree/archive) branch.

## Plan

**Builder (online)**
- Import GeoJSON exported from CalTopo (GPX/KML later).
- Choose what to bundle: region bounds, zoom range, terrain, layers.
- Export a static trip PWA.

**Trip PWA (offline)**
- Map with imported routes, waypoints and live GPS position.
- Elevation profile along any path.
- Time estimates between two points (Tobler / Naismith, configurable pace).
- Rerouting over the imported trail network only (shortest path on a small graph).

## Stack

- [MapLibre GL JS](https://maplibre.org/) for rendering.
- Vector [PMTiles](https://docs.protomaps.com/pmtiles/) base map plus raster elevation PMTiles (profile, hillshade), stored in OPFS.
- Service worker caches the app shell, sprites and glyphs.

## Hosting

Fully static. Starts on GitHub Pages with one path per trip (`/trip-name/`), each with its own manifest scope. All storage is namespaced per trip, so moving to per-trip subdomains later is only a deploy change.

## Rules of the road

- iOS: `"display": "standalone"`, `navigator.storage.persist()` on launch, `storage.estimate()` before downloads, compass permission on a user tap, GPS only while on screen.
- Never scrape public OSM tile servers.
- Few dependencies.
- Test offline in airplane mode on a real iPhone.

## License

MPL-2.0, see [LICENSE](LICENSE).
