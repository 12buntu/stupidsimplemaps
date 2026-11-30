# Backcountry GPX/GeoJSON Navigator: Project Plan

*Working name: "Stupid Simple Maps" (placeholder). Draft v0.3, 2026-11-28.*

## 0. Decision log

| # | Decision | Status | Resolution |
|---|---|---|---|
| D1 | Framework | **Decided** | **Expo / React Native (TypeScript).** Without a Mac, Expo is the only option where you can iterate on an iPhone with live reload: build a dev client in the cloud once, after which JS changes reload over Wi-Fi. Flutter's hot reload on iOS needs `flutter run` from a Mac. Your Java/Android background covers the Kotlin native modules on Android. Your Flutter experience is a real but smaller advantage. |
| D2 | Map data | **Decided** | USGS public-domain topo raster for the MVP, then self-hosted PMTiles (OSM + 3DEP) in Phase 4. No commercial API keys, since keys can't be shipped in a FOSS repo. |
| D3 | Region | **Decided** | US only, with a region-agnostic data model |
| D4 | Route creation | **Decided** | Freehand editing (Phase 3). Snap-to-trail dropped from scope. |
| D5 | Backend | **Decided** | None for the MVP (files only). If sync is added later, it must be self-hostable, to fit FOSS. |
| D6 | Audience | **Decided** | Personal/friends via TestFlight first, then a **FOSS public release** if it works well |
| D7 | FOSS licence | **Decided** | **MPL-2.0.** No GPL dependencies; licence check in CI. |
| D8 | iOS signing / $99 fee | **Decided (for now)** | No paid membership for now. Use a free Apple ID and sideload (see the workflow in D1); an institutional developer team is an option if one becomes available. Revisit at public release. |

**Hardware:** development happens on Linux without a Mac. The plan does not depend on Mac access; occasional Mac access helps with Instruments battery profiling and debugging native code.

---

## 1. Goals and design rules

**Main use:** a trip guide for multi-day backpacking. You load or draw a route at home with internet, then follow it for days with no signal and limited power.

**Rules every feature must follow:**

| Rule | What it means in practice |
|---|---|
| **Works fully offline** | Every core feature works in airplane mode: map, location, follow-route, waypoints, editing, recording, elevation. The network is only for downloading regions and, later, syncing. There is no login wall and no network call before the app starts. |
| **Battery is a feature** | GPS sampling is adaptive. Nothing renders while the screen is off. Map frame rate is capped. There are no background network retries in the backcountry. A battery-saver mode is one tap away. Battery cost per hour is measured and tracked like a test result. |
| **Built for outdoor use** | High-contrast theme that stays readable in sunlight. Large touch targets for gloves or wet hands. One-handed use. Haptic cues instead of requiring you to look at the screen. Red night mode. Lock-screen or glanceable status. |
| **Your data stays usable** | GPX 1.1 and GeoJSON (RFC 7946) import and export without loss wherever the formats allow it. The original file is kept alongside the parsed copy, so nothing is destroyed. |
| **Location stays private** | Tracks stay on the device unless you export or sync them. No analytics on location data. |

---

## 2. Decisions I need from you

Each decision below lists the options, their tradeoffs, and my provisional recommendation. The roadmap in §5 assumes the recommendations; changing a decision changes the plan.

### D1. App framework (most important decision)

| Option | Pros | Cons |
|---|---|---|
| **A. React Native + Expo (TypeScript)** with MapLibre RN | One codebase for iOS and Android. The map still renders natively through MapLibre, so it uses about the same battery as a native app. The JS geo ecosystem is large (turf, togeojson). EAS cloud builds can produce iOS builds **without a Mac**. You can push over-the-air fixes. Native Swift/Kotlin modules can be added where needed. | The MapLibre RN wrapper lags behind native MapLibre features. Background GPS through `expo-location` is adequate but less tunable than raw CoreLocation, so a small native module may be needed (planned for). One more abstraction layer to debug. Expo Go can't run MapLibre, so you need a development build. |
| **B. Native Swift/SwiftUI** (Android later in Kotlin) | Best iOS experience and battery control: full CoreLocation, `CLBackgroundActivitySession`, barometer, Live Activities, Watch. First-class MapLibre Native iOS. Fewest layers. | **Requires a Mac with Xcode.** Android means a second app written from scratch. Fewer ready-made geo libraries (Turf-Swift and CoreGPX exist). |
| **C. Flutter (Dart)** | One codebase with good UI performance. `flutter_map` is mature for raster tiles. | The vector-map plugins (MapLibre for Flutter) have historically lagged and been unstable. The good offline-tile caching plugin (FMTC) is GPL or commercially licensed. Background location again goes through plugins. Dart is useful almost nowhere else. |
| **D. Kotlin Multiplatform** (shared logic, native UI or Compose MP) | Shares GPX parsing, geometry, DB, and nav logic, with native UI on each platform. Arguably the best long-term architecture. | Most complex to set up and the steepest learning curve. MapLibre bindings for Compose Multiplatform are young. Too much complexity for a solo first app. |

**Recommendation:**
- **A (Expo)** if you have no Mac, or want Android within about a year, or your background is Python/web rather than mobile. **This is my default.**
- **B (Swift)** if you have a Mac, really are iOS-only for the foreseeable future, and battery or Watch integration matters most to you.
- Not C or D for this project.

Whichever you choose, the Phase 0 spike (§5) tests the two riskiest pieces, background GPS reliability and offline map packs, on a real phone before we commit.

> **Workflow without a Mac:**
> 1. Write code on Linux or in a cloud session. Jest unit tests run anywhere, and most of the important logic (parsers, nav engine) lives in pure TypeScript.
> 2. Build an iOS **development client** in the cloud (EAS Build, or a free GitHub Actions macOS runner since the repo will be public) and install it on your iPhone. You only rebuild when native dependencies change.
> 3. Run `npx expo start` on your PC. The dev client on the iPhone loads the JS bundle over Wi-Fi and live-reloads on every save.
> 4. Installing builds on the iPhone without paying $99 (D8):
>    - **Option 1: an institutional team.** Apple ended its free student program (the iOS Developer University Program) in May 2024. Fee waivers now go only to institutions as legal entities, for free apps. Being added to an existing waived institutional team gives TestFlight and App Store access at no cost. Caveat: the institution owns the account and the App Store listing. Apple can transfer apps between accounts, and the MPL code stays yours regardless.
>    - **Option 2: free Apple ID plus sideloading.** CI builds an unsigned `.ipa`. **SideStore** (installed once from Linux with **iloader**) or **Impactor** signs it with your free Apple ID and installs it; AltStore is the Windows/macOS equivalent. Limits: **builds expire after 7 days** unless refreshed, at most 3 sideloaded apps, 10 new app IDs per week, and some capabilities are unavailable (iCloud/CloudKit, push, possibly App Groups, which may block widgets and Live Activities). Background GPS, MapLibre, and files all work. **Refresh the app right before every trip; a trip longer than 7 days risks the app refusing to launch mid-trip.** Friends would each need to sideload with their own Apple ID.
>    - **Option 3: pay $99 at public release.** That is the point where TestFlight and the App Store become necessary anyway.
>    - Meanwhile, the Android build costs nothing to install, so it can be the everyday dev/test target.
> 5. With occasional Mac access: Xcode Instruments battery profiling, the iOS simulator's GPX playback, and debugging native-module crashes.
>
> Android is easier: an emulator or a phone over USB from any OS, and you already know the Android toolchain.

### D2. Where map data comes from (topo basemap, contours, trails)

| Option | Pros | Cons |
|---|---|---|
| **A. Self-hosted OSM vector tiles + DEM-derived contours/hillshade (PMTiles on object storage)** | No per-user fees. **You control offline/bulk-download rights.** One `.pmtiles` file per layer on Cloudflare R2 or S3, with no tile server to run. Trail tagging (`sac_scale`, `trail_visibility`, `route=hiking`) can be styled exactly as you want. | Up-front pipeline work (Planetiler, GDAL, tippecanoe). Storage of roughly tens to hundreds of GB for wide coverage. You design the map style. OSM's ODbL licence requires attribution, and share-alike applies to derived databases. |
| **B. Commercial tile API (MapTiler Outdoor, Thunderforest Outdoors, Mapbox)** | Polished topo maps immediately. Little pipeline work. | Per-request or per-user cost. **Most terms restrict bulk offline caching or charge extra for it**, which is the core feature here, so confirm in writing. Vendor lock-in. An API key ships in the app. |
| **C. Free community/government raster (USGS Topo, OpenTopoMap)** | USGS is public domain and good for the US. OpenTopoMap looks great. | **OpenTopoMap and OSM's own tile servers forbid bulk downloads**, so they can't be used for offline packs. USGS is US-only, and raster tiles are large to store offline (no restyling, poor over-zoom). |

**Recommendation:** Prototype with **B or USGS (C)** in Phases 0–1 so the map stays out of your way, and move to **A** in Phase 4. Option A is the only one where offline downloads are cheap and clearly allowed at scale. If this stays a personal app, USGS plus OSM vector tiles from a free provider that allows offline use may be enough indefinitely.

### D3. Geographic scope

| Option | Pros | Cons |
|---|---|---|
| **US only** | Public-domain USGS topo and 3DEP elevation. USFS, NPS, and BLM trail datasets. Smaller data pipeline. | Excludes trips abroad. |
| **Global** | Works anywhere. | Must rely on OSM plus Copernicus GLO-30 DEM (free, with attribution). Much more storage. Trail data quality varies a lot by region. |

**Recommendation:** Design the data model and pipeline for any region, and **build the US first**. The extra cost of supporting global later is small as long as it is designed for from the start.

### D4. Route creation and editing

| Option | Pros | Cons |
|---|---|---|
| **A. Freehand: tap to place vertices, drag to edit** | Fully offline and simple. Precise control. | Tedious for long routes. Doesn't follow trails automatically. |
| **B. Snap-to-trail via an online routing service** (BRouter, GraphHopper, Valhalla hosted) | Fast, trail-aware planning at home. | Needs a network connection; a hosted engine costs money or is rate-limited. |
| **C. On-device offline routing** | Can replan in the field. | Large engineering effort: routing graph per region plus an embedded engine. Probably months of work. |

**Recommendation:** **A in Phase 3, B as an optional add-on in Phase 4, and C deferred indefinitely.** Most route planning happens at home, often in CalTopo or Gaia, so importing GPX already covers much of this need.

### D5. Backend and sync

| Option | Pros | Cons |
|---|---|---|
| **A. None: files only** (Files app, share sheet, iCloud Drive folder) | No backend, no cost, nothing to maintain. Private by default. | No automatic sync across devices. No sharing with a hiking partner except by sending a file. |
| **B. CloudKit** | Free, private, and almost no setup on iOS. | iOS only; Android would need a different solution later. |
| **C. Supabase (Postgres + PostGIS + Auth + Storage)** with a local-first sync layer (e.g. PowerSync) | Cross-platform. Spatial queries. Enables shared trips. | Accounts, privacy policy, ongoing cost, and handling sync conflicts. |

**Recommendation:** **A for the MVP.** Store the data locally in a way that sync can be added later (UUIDs and `updated_at` on every row, soft deletes). Then choose B or C based on D6.

### D6. Distribution target

| Option | Consequences |
|---|---|
| **Personal / friends via TestFlight** | Lightest licensing burden. No privacy policy or App Review polish needed (TestFlight builds still need light review for external testers). |
| **Public, free App Store** | Needs a privacy policy, a background-location justification for App Review, map attribution, and tile hosting that scales. |
| **Public, paid or subscription** | All of the above plus payments, support load, and commercial tile licensing. |

**Recommendation:** Build for **TestFlight**, but keep licensing clean (attribution, no scraped tiles) so a public release stays possible.

### D7. Open-source licence (open)

Your goal is FOSS **and** the App Store. Two constraints follow from that:
- **GPL vs App Store.** The App Store's usage terms add restrictions that conflict with GPLv2/v3; this is why VLC was pulled in 2011. As the sole copyright holder you can publish your own GPL code there. You cannot do so with **third-party GPL dependencies**, or with GPL contributions from other people unless you collect a CLA (contributor licence agreement).
- **F-Droid**, the natural Android FOSS channel, rejects proprietary dependencies, including Google Play Services. `expo-location`'s Android implementation uses Play Services' fused location provider (confirmed in Phase 0), so an F-Droid build flavour would need a plain `android.location.LocationManager` module. That is about a day of Kotlin/Java work for you.

| Licence | Pros | Cons |
|---|---|---|
| **Apache-2.0** | Permissive, explicit patent grant, compatible with the App Store and every dependency we'd use | Anyone can ship a closed-source fork |
| **MPL-2.0** | File-level copyleft (changes to *your* files must stay open), generally considered App Store-compatible | Slightly more friction for contributors; less familiar |
| **GPL-3.0** | Strongest copyleft | App Store conflict as above; rules out a CLA-free contributor model if you want to stay on iOS |

**Recommendation:** **MPL-2.0** if you care that improvements stay open, otherwise **Apache-2.0**. Either way, **avoid GPL dependencies from day one** so the choice stays open. Make the repo public early: no secrets are needed with USGS and self-hosted tiles, and public repos get free GitHub Actions macOS runners.

### Smaller decisions (defaults chosen; tell me if you disagree)

| # | Decision | Default | Why |
|---|---|---|---|
| S1 | Preserve unknown GPX `<extensions>` (Garmin, etc.) | Yes, carried through and re-emitted on export | Lossless round-trip with other apps |
| S2 | Photos on waypoints | Phase 3, stored as files with downscaled copies | Storage and battery are fine; adds UI scope |
| S3 | Coordinate formats | Decimal degrees, DMS, UTM, MGRS | UTM and MGRS are what search-and-rescue uses |
| S4 | Units | Imperial and metric toggle | — |
| S5 | Elevation source for profiles | DEM (downloaded with region) over GPS altitude; barometer for live ascent | GPS altitude error is often more than 10–20 m |
| S6 | Off-route alert threshold | 40 m cross-track, only after 3 consecutive bad fixes; adjustable | Avoids false alarms from GPS jitter under tree cover or in canyons |
| S7 | Track recording presets | "Precise" ~1 s / 5 m, "Balanced" ~5 s / 15 m, "Saver" ~30 s / 50 m | Trades battery against track fidelity |

---

## 3. Recommended toolkit (assuming D1 = Expo)

### Client

| Concern | Choice | Notes / alternative |
|---|---|---|
| Framework | **Expo (React Native, TypeScript), dev builds, New Architecture** | Pin the current stable SDK when the project starts |
| Map rendering | **MapLibre Native via `@maplibre/maplibre-react-native`** | Open source (BSD), no per-user fees, vector and raster, native hillshade layer (`raster-dem`), offline packs. Mapbox SDK is the paid alternative. |
| Offline tiles | MapLibre `OfflineManager` region packs; also local `mbtiles://` / `pmtiles://` sources where the native version supports them | Confirm PMTiles support in the wrapped native version during Phase 0 |
| Location | **`expo-location` + `expo-task-manager`** (background), with a custom **Expo Module (Swift/Kotlin)** as fallback | Commercial option: `react-native-background-geolocation`, which has motion-aware duty cycling; its Android release builds need a paid licence |
| Local database | **`expo-sqlite` + Drizzle ORM**, with SQLite **R\*Tree** for bounding-box queries | `op-sqlite` if performance demands it. SpatiaLite is not needed. |
| Geometry | **Turf.js** (`@turf/*` modular packages) | Distance, nearest point on line, along-route distance, bounding boxes, simplification |
| GPX / GeoJSON I/O | **Own GPX 1.0/1.1 parser and writer on `fast-xml-parser`** (MIT) + own GeoJSON mapper (`src/formats/`) | Chosen over `@tmcw/togeojson` because React Native has no DOMParser and we need lossless `<extensions>` round-trips. KML import can come later. |
| State | Zustand | Small; persistent data lives in SQLite, not in the state store |
| Files | `expo-file-system`, `expo-document-picker`, `expo-sharing`, plus a config plugin registering `.gpx` / `.geojson` file types so files can be opened in the app from Files or Mail | — |
| Sensors | `expo-sensors` (barometer, magnetometer for compass) | — |
| Crash reporting | **Opt-in** Sentry (stores events offline and uploads them later), left out of an F-Droid build | Strip coordinates from crash payloads; opt-in fits FOSS expectations |

### Data pipeline and hosting (batch jobs, no always-on server)

| Concern | Choice |
|---|---|
| OSM → vector tiles | **Planetiler** (Java, outputs PMTiles directly), or start from **Protomaps** basemap builds |
| GeoJSON → vector tiles | **tippecanoe** (trail overlays, USFS/NPS layers) |
| Elevation | **USGS 3DEP** (US) / **Copernicus GLO-30** (global); **GDAL** for hillshade, `gdal_contour` for contour lines; Terrarium-encoded DEM tiles for on-device elevation lookup |
| Tile container | **PMTiles** (single file, served via HTTP range requests) |
| Hosting | **Cloudflare R2** (no egress fees) + the Protomaps Worker to serve `z/x/y` tiles to MapLibre offline packs |
| Trail data | OSM (`highway=path|footway|track`, `route=hiking` relations), USFS National Forest System Trails, NPS trails (public domain) |
| Optional online routing (D4-B) | Self-hosted **BRouter** (built for hiking profiles) or a hosted GraphHopper/Valhalla API |
| Future sync (D5) | CloudKit (iOS only) or **Supabase + PostGIS + PowerSync** |

### Tooling and testing

| Concern | Choice |
|---|---|
| Unit tests | **Jest** (parsers, geometry, nav engine: most of the logic that matters) |
| Component tests | React Native Testing Library |
| End-to-end | **Maestro** (YAML flows, works on iOS simulator and Android emulator) |
| Location simulation | Xcode simulator GPX playback; Android emulator route playback; an in-app "replay a GPX as fake GPS" debug mode |
| Battery profiling | Xcode Instruments (Energy Log), MetricKit; Android Battery Historian / Power Profiler |
| CI / builds | GitHub Actions (lint, typecheck, Jest) + **EAS Build / EAS Submit → TestFlight**. EAS's free tier has limited monthly builds; fallback is `expo prebuild` + `xcodebuild` on a free macOS runner (public repo), so there's no lock-in |
| Basemap (MVP) | USGS The National Map **USGSTopo** raster tiles (public domain, US-only). Cache only modest regions; for public release, rehost them or move to Phase 4 tiles rather than have every user bulk-download from USGS servers |

---

## 4. Architecture

```
┌──────────────────────────── App (on device) ────────────────────────────┐
│  UI (screens: Map · Trips · Waypoint/Note editor · Downloads · Settings)│
│        │                                                                │
│  ┌─────▼──────┐  ┌──────────────┐  ┌───────────────┐  ┌──────────────┐  │
│  │ Map layer  │  │ Nav engine   │  │ Import/Export │  │ Region mgr   │  │
│  │ (MapLibre) │  │ (pure TS)    │  │ GPX⇄GeoJSON   │  │ offline packs│  │
│  └─────┬──────┘  └──────┬───────┘  └──────┬────────┘  └──────┬───────┘  │
│        │         ┌──────▼───────┐         │                  │          │
│        │         │ Location svc │ ◄── background task / native module   │
│        │         └──────┬───────┘         │                  │          │
│  ┌─────▼────────────────▼─────────────────▼──────────────────▼───────┐  │
│  │ SQLite: trips · features (GeoJSON geometry + props) · R*Tree index│  │
│  │         tracks · regions · raw source files · settings            │  │
│  └───────────────────────────────────────────────────────────────────┘  │
└───────────────────────────────────────┬─────────────────────────────────┘
                                        │ only when online
                         ┌──────────────▼──────────────┐
                         │ Cloudflare R2: PMTiles      │
                         │ basemap · contours · DEM ·  │
                         │ trails  (built by pipeline) │
                         └─────────────────────────────┘
```

**Data model (core):**
- `Trip`: a named collection; the unit of import, export, and download
- `Feature`: `id (uuid)`, `trip_id`, `kind ∈ {waypoint, route, track}`, `geometry` (GeoJSON; elevation as 3rd coordinate), `props` (name, desc, cmt, sym/icon, color, per-point times, raw GPX extensions), `created_at`, `updated_at`, `deleted_at`
- `TrackPoint` stream for active recording: appended in batches, not one write per GPS fix
- `Region`: bounds, zoom range, layer list, byte size, download status
- `SourceFile`: original imported bytes, kept for lossless re-export and debugging

**Nav engine (pure functions, fully unit-tested):**
- Snap the position to the route using a **windowed nearest-segment search** near the last matched index, which is O(window) per fix instead of O(n).
- Compute along-route distance, distance remaining, and ascent/descent remaining from the DEM profile.
- Off-route detection uses cross-track distance with hysteresis (S6). It also detects direction of travel and handles loops or routes that overlap themselves (index window plus heading check).
- Report next waypoint distance and bearing, plus ETA using a pace model (Naismith/Tobler with a per-user calibration factor).
- Drop fixes worse than about 30 m horizontal accuracy, and optionally smooth the rest.

---

## 5. Roadmap

Estimates assume **one person working part-time (about 10 h/week) with my help writing code**. Treat them as rough; Phases 0 and 4 carry the most uncertainty.

### Phase 0: Setup and risk spikes (1–2 weeks)
- Create a public GitHub repo (MPL-2.0).
- Scaffold the Expo app (TypeScript, dev client, MapLibre). Build an unsigned iOS dev client on a GitHub Actions macOS runner, sideload it with SideStore or Impactor, and confirm live reload from your PC.
- Do a 7-day expiry dry run: note when the sideloaded build expires and confirm the refresh works.
- ~~Check whether `expo-location` on Android depends on Play Services~~ **Confirmed: it does** (`play-services-location`). The F-Droid build will need a `LocationManager`-based module (D7). MapLibre's own location engine already defaults to an F-Droid-compatible one.
- Phase 0 test app and device test protocol: see [PHASE0_TESTING.md](PHASE0_TESTING.md).
- Spike 1: blank app plus MapLibre map, download an offline region, open it in airplane mode on a **real iPhone**.
- Spike 2: background GPS recording for 2 hours with the screen locked. Measure the battery drop and whether any fixes are missing.
- Spike 3: import one messy real-world GPX export each from Gaia, CalTopo, Garmin, and Strava.
- **Done when:** both spikes work on a device, the battery numbers are recorded, and the framework choice is confirmed or reversed.

### Phase 1: Offline viewer MVP (3–5 weeks)
- Import GPX and GeoJSON (document picker, share sheet, "Open in").
- Trips list. Render tracks, routes, and waypoints with icons; tap for name and notes.
- Live location dot with accuracy circle and heading; follow / north-up / course-up modes.
- Download an offline region (draw a box or "around this trip" plus a buffer) with a size estimate before download. Manage and delete regions.
- Export GPX and GeoJSON. Round-trip tests.
- Settings: units, coordinate format, theme (sunlight, dark, red night).
- **Done when:** you can import a trip at home, download it, and view it with your position in airplane mode.

### Phase 2: Navigation and recording (4–6 weeks)
- **Done early (Nov 2026):** collapsible navigation panel with an elevation profile (resampled + smoothed), live position snapped to the path (windowed search for out-and-backs), scrub-to-select with distance/climb/time to any point, and time models (Naismith, Naismith + Langmuir, Tobler) with pace factor and breaks in Settings. Navigation moved to Expo Router.
- Follow-route mode: distance done and remaining, next waypoint, off-route haptic alert, elevation profile with a "you are here" marker.
- Track recording with the S7 presets, pause/resume, and an auto-save on crash or app kill.
- Battery-saver behaviour: lower frame rate, stop rendering when backgrounded, coarser GPS when stationary.
- iOS Live Activity / lock-screen readout of distance to next waypoint (may need a native module).
- In-app GPS replay debug mode.
- **Done when:** a recorded half-day field test matches a reference device within acceptable error and meets the battery target (§6).

### Phase 3: Creation and editing (3–5 weeks)
- Drop and edit waypoints: name, notes, icon, photos, coordinates entered by hand (all formats).
- Draw a route freehand (D4-A); drag, insert, and delete vertices; undo/redo.
- Split, join, reverse, and trim tracks; simplify (Douglas–Peucker) with a preview.
- Convert a recorded track into a route.
- **Done when:** you can plan a full trip in the app without any other tool, and it exports cleanly to Gaia or CalTopo.

### Phase 4: Topo and trail data (4–8 weeks, most uncertain)
- Build the pipeline: Planetiler basemap (US), contours plus hillshade from 3DEP, OSM and USFS trail overlay → PMTiles on R2.
- Outdoor map style: contour intervals by zoom, trail difficulty and visibility styling, water sources, campsites, peaks, passes.
- DEM tiles included in region downloads, giving offline elevation profiles for routes drawn by hand.
- Optional: online snap-to-trail route planning (D4-B).
- **Done when:** offline regions use your own tiles, include contours, hillshade, and trails, and cost $0 per user to serve beyond storage.

### Phase 5: Hardening and beta (3–4 weeks)
- Full Maestro E2E suite; GPX corpus regression tests.
- Accessibility (Dynamic Type, VoiceOver labels, contrast).
- Storage limits, low-disk handling, corrupt-file handling.
- Multi-day field test (see §6), then a TestFlight beta with 3–5 hikers.
- **Done when:** no data-loss bugs in the beta and battery targets met on a 2+ day trip.

### Phase 6: Android parity and FOSS release (3–5 weeks)
- Foreground-service location notification (Android 14+ requires a declared service type), handling OEM battery-killer settings, file intents.
- Test on at least one Samsung and one Pixel device.
- F-Droid flavour: `LocationManager` module, no Play Services, no Sentry; reproducible build metadata.
- Public release: CONTRIBUTING.md, licence headers, attribution screen, privacy policy, App Store listing with the background-location justification, and tile hosting sized for public traffic (R2).

### Phase 7: Optional extensions
- Sync and sharing (D5-B or C), Apple Watch companion, widgets.
- Offline sunrise and sunset times, magnetic declination, compass bearing-to-point.
- Hazard and water-source notes shared between users; trip checklists.

**Total to a solid personal-use iOS MVP (Phases 0–3):** about 3–4.5 months part-time. **With your own topo pipeline and a beta (through Phase 5):** about 6–8 months.

---

## 6. Testing and field validation

| Layer | What | How |
|---|---|---|
| Parsers | GPX 1.0/1.1, GeoJSON, malformed files, huge files (100k+ points), extensions round-trip | Jest, using a fixture corpus of real exports from Gaia, CalTopo, Garmin, Strava, AllTrails |
| Nav engine | Snapping, loops and out-and-back routes, off-route hysteresis, GPS jitter, missing timestamps | Jest with synthetic and recorded noisy tracks |
| UI flows | Import → download → follow → export | Maestro on simulator and emulator |
| Location | Movement in the simulator | Xcode / Android GPX playback; in-app replay mode |
| Offline | Behaviour with no network | Every E2E flow also runs in airplane mode; region-download interruption and resume |
| Battery | Battery % per hour across states | Instruments Energy Log; scripted 2 h tests on the same phone, same brightness, airplane mode + GPS |
| Field | Real-world accuracy and endurance | Day hike, then overnight, then a 3+ day trip, carrying a reference device (watch or a second app) |

**Provisional battery targets** (to be calibrated against a commercial app on the same phone in Phase 0):
- Recording, screen off, Balanced preset: **≤ 3–4 %/h**
- Following, screen on 25 % of the time: **≤ 8 %/h**
- Idle with app open in background, not recording: **≈ 0 %/h** (no GPS)

---

## 7. Battery and offline rules for the code

1. Stop location updates whenever you're neither recording nor following, and never leave GPS running "just in case."
2. Use a distance filter in addition to the time interval. When stationary (speed ≈ 0 for N minutes), drop to a coarse accuracy setting.
3. Write recorded fixes to SQLite in batches (for example every 30 s, or when the app is backgrounded), not one write per fix.
4. Don't render or animate the map while the app is backgrounded or the screen is off. Cap the frame rate at 30 fps, lower in saver mode.
5. Make no network requests unless the user starts them or Wi-Fi is available. No retry loops while offline.
6. Precompute route profiles and indexes once on import, not on every GPS fix.
7. A dark or OLED-black theme saves real power on OLED iPhones, so make it the default at night.
8. Never depend on a network call for anything shown on launch.

---

## 8. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| Background GPS gets killed (iOS edge cases, Android OEM battery killers) | Medium | Phase 0 spike; native module fallback; auto-save; in-app guide to OEM battery settings on Android |
| MapLibre RN wrapper missing a needed feature (PMTiles, offline API detail) | Medium | Check in Phase 0; use `mbtiles` or OfflineManager instead; contribute or patch upstream; fall back to native Swift for the map view |
| Tile licensing violation (bulk-downloading forbidden tiles) | High if careless | Only use sources whose terms explicitly allow offline use; move to own PMTiles in Phase 4 |
| Topo pipeline scope creep | High | Limit to US, one style, and fixed zoom ranges; Protomaps builds as a shortcut |
| GPX format variance breaks import | Medium | Fixture corpus from day one; tolerant parser that keeps the original file |
| Battery worse than commercial apps | Medium | Measure from Phase 0; treat any regression as a bug |
| No Mac → slow iOS iteration | Medium | Dev client plus live reload (rebuild only on native changes); most logic tested in Jest on any OS; occasional Mac access for native debugging; batch native-module work into fewer builds |
| Native-module crash on iOS that can only be debugged in Xcode | Medium | Keep native modules small and thin; reproduce on Android first where possible; batch native debugging into occasional Mac sessions |

---

## 9. Licensing and compliance checklist

- [ ] OSM attribution ("© OpenStreetMap contributors") visible on the map; ODbL share-alike understood for derived databases
- [ ] Copernicus DEM / USGS attribution as required
- [ ] No bulk caching of tiles from the OSM Foundation or OpenTopoMap tile servers
- [ ] Commercial tile terms checked for offline use **before** building on them
- [ ] iOS: `NSLocationAlwaysAndWhenInUseUsageDescription`, `UIBackgroundModes: location`, and a clear in-app reason for background location (App Review checks this)
- [ ] Android: `ACCESS_BACKGROUND_LOCATION` flow and a foreground service declared with type `location`
- [ ] Privacy policy (needed for public release; good practice anyway)
- [ ] No GPL-licensed third-party dependencies (App Store conflict, see D7); run a licence check (e.g. `license-checker`) in CI
- [ ] Project licence chosen (D7); CLA or DCO policy decided before accepting outside contributions
- [ ] No API keys or secrets in the public repo
