# Stupid Simple Maps

An offline-first trip guide for backpacking. Import, view, edit, and follow GPX and GeoJSON routes with waypoints and notes, on top of topographic maps you can download ahead of time. Designed around patchy or absent signal, limited battery, and use outdoors.

> **Status:** early development (Phase 0). Not yet usable as an app. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Planned features

- Import and export **GPX 1.0/1.1** and **GeoJSON**, losslessly where the formats allow (GPX `<extensions>` are preserved)
- Downloadable offline map regions: USGS topo for the MVP, then self-hosted OpenStreetMap + elevation tiles with contours, hillshade and trails
- Follow a route: distance done and remaining, next waypoint, off-route alerts, elevation profile
- Battery-conscious track recording
- Waypoints with notes and photos; freehand route drawing and editing
- Outdoor UI: high-contrast sunlight theme, red night mode, large touch targets

## Tech

Expo / React Native (TypeScript) · MapLibre Native · SQLite · Turf.js. Full rationale in the [roadmap](docs/ROADMAP.md#3-recommended-toolkit-assuming-d1--expo).

## Development

```bash
npm install
npm test               # Jest unit tests
npm run typecheck      # TypeScript
npm run license-check  # rejects GPL-family production dependencies
npx expo start         # dev server (needs a development build on device once native modules are added)
```

Layout:

```
src/core/      data model, ID generation (pure TypeScript, no React Native imports)
src/formats/   GPX and GeoJSON import/export, with tests and fixtures
docs/          roadmap and design notes
scripts/       repo tooling
```

## License

[Mozilla Public License 2.0](LICENSE). Map data, once added, carries its own attribution requirements (e.g. © OpenStreetMap contributors, ODbL).
