# Phase 0 device testing

The Phase 0 build is a deliberately plain test app. It answers four questions on a real phone before we build on top of them:

1. **Offline maps:** Can we download an area of USGS topo map and use it in airplane mode?
2. **Background GPS:** Does recording keep going with the screen locked, and what does it cost in battery per hour?
3. **Import:** Do real GPX/GeoJSON files from other apps import and display correctly?
4. **Navigation panel:** Do the elevation profile, position dot and time estimates make sense on a real route?

## Getting the app onto your phone

### Download the latest build

The newest successful build is always here (no sign-in needed; open these links on the phone itself):

- iPhone: https://github.com/12buntu/stupidsimplemaps/releases/download/test-latest/StupidSimpleMaps-unsigned.ipa
- Android: https://github.com/12buntu/stupidsimplemaps/releases/download/test-latest/StupidSimpleMaps.apk

The release page, with the commit each build came from: https://github.com/12buntu/stupidsimplemaps/releases/tag/test-latest

### Make a new build

1. On GitHub: **Actions → Build apps → Run workflow**, then choose `ios`, `android`, or `both`.
2. Wait for it to finish (about 10 min each). Successful builds replace the files at the links above.

### iPhone (free, no Mac), from Linux: SideStore via iloader

[SideStore](https://sidestore.io) signs and refreshes sideloaded apps **on the phone itself**, so after the one-time setup you don't need the computer to renew the 7-day signature. [iloader](https://github.com/nab138/iloader) (MIT) is the Linux-friendly installer for it.

1. Install `usbmuxd` from your distro's packages and make sure it's running (`systemctl status usbmuxd`).
2. Download iloader from its [GitHub releases](https://github.com/nab138/iloader/releases) (AppImage, .deb or .rpm). Only use that page or iloader.app.
3. Plug in the iPhone, unlock it and tap **Trust**. Open iloader, sign in with your Apple ID, and choose **Install SideStore**. iloader also places the pairing file SideStore needs.
4. On the iPhone: **Settings → General → VPN & Device Management**, trust your developer profile. Turn on **Developer Mode** when iOS asks (Settings → Privacy & Security), which needs a restart.
5. Open SideStore and complete its setup. It refreshes apps through a local on-device VPN app, which SideStore's setup will point you to.
6. Copy `StupidSimpleMaps-unsigned.ipa` to the phone (Files app, or any cloud drive) and open it in SideStore (**My Apps → +**).
7. **7-day limit:** refresh in SideStore before every trip. Refreshing needs an internet connection (to reach Apple's signing servers), so it can't be done in the backcountry. A trip longer than about 6 days is still a problem.

**Simpler alternative:** [Impactor](https://github.com/khcrysalis/impactor) (formerly PlumeImpactor, also on Flathub) signs and installs an `.ipa` directly from Linux over USB. There's nothing extra on the phone, but every 7-day refresh means plugging into the computer again.

Consider using a secondary Apple ID for sideloading, which is what these tools' authors recommend.

### Android

Copy the `.apk` to the phone and open it. You'll need to allow installs from that source the first time.

## Test 1: Offline map

1. On Wi-Fi, pan to an area you know, at roughly zoom 12–13, covering a few miles.
2. Tap **Download area**. The dialog shows the tile count and an estimated size. Confirm, and wait for "Download complete".
3. Tap **Areas** and note the tile count and size it reports.
4. **Force-quit the app**, turn on **airplane mode**, and reopen the app.
5. Pan and zoom around the downloaded area. Areas outside it should be blank, but inside it should look the same as before.

**Record:** whether it worked; the tile count and size; whether zooming past the downloaded maximum (z15) shows blurry over-zoomed tiles or blank ones.

## Test 2: Background GPS and battery

Run it the same way each time so the results are comparable:

- Charge to **at least 80%** and unplug. Close other apps. Use the same screen brightness every run.
- Turn on **airplane mode**, and leave location services on. GPS works without a signal.
- Choose a preset with the preset button (it shows "Balanced" by default), then tap **Record**. **Allow location "Always"** when asked; on iOS you may need to go to Settings → Stupid Simple Maps → Location → Always.
- **Lock the phone** and carry it for at least 2 hours: a walk, or just in your pocket while moving around. If you stand still the whole time, iOS delivers very few fixes.
- Unlock the phone, open the app, and tap **Stats**, then **Stop**.

**Record (from Stats):** fixes, duration, battery start → end, **drain %/h**, median accuracy, and the number of gaps over 2 minutes. Use **Export → Battery log (CSV)** and **Track (GPX)** to save the raw data. Send me both files and I'll analyse them.

**Baseline:** if you can, do the same 2-hour test with Gaia GPS or AllTrails recording on the same phone. Our target is to match or beat it (roadmap §6: ≤ 3–4 %/h for Balanced with the screen off).

**Watch for:** recording that stopped while the phone was locked (shown as a big gap or a final fix long before you tapped Stop), the blue location indicator missing on iOS, and the recording notification missing on Android.

## Test 3: Import

1. Export a few GPX files from apps you use (CalTopo, Gaia, Garmin Connect, AllTrails, Strava), plus a GeoJSON file if you have one.
2. Use **Import** to open each one. It should display routes (blue dashed), tracks (pink), and waypoints (orange). Tap a waypoint to see its name and notes.
3. Note any warnings or failures. **Send me the files that misbehave** (strip anything private), and they'll become test fixtures.

## Test 4: Navigation panel and time estimates

1. Import a route or track **with elevations** (most GPS-recorded tracks have them; for planned routes, CalTopo and Gaia exports usually do).
2. The panel at the bottom shows the path's name, distance left (or total, if you aren't on it), climb, and estimated time. Tap it to expand the elevation profile.
3. Drag along the profile. An orange marker follows on both the profile and the map, and the readout shows distance, climb/descent and estimated time from you (or from the start, if you're more than 200 m / 650 ft off the path).
4. Walk part of the route. The blue dot on the profile should track your position, and "left" should count down.
5. If the trip has several routes/tracks, tap another line on the map and choose **Navigate this**.
6. In **Settings** (from the panel, or More → Settings), switch between Naismith, Naismith + Langmuir and Tobler, and adjust pace factor and breaks. The estimates update immediately.

**Record:** after a hike, compare each model's estimate with your actual time (from the recording's Stats). That tells us which model and pace factor fit you, and is the data for a future "calibrate from my hikes" feature.

## Known limitations of this build

- The screen isn't zoomed to an imported trip automatically; pan to it yourself.
- The profile uses elevations from the file only. Files without them get no profile or time estimate until DEM elevation data arrives (Phase 4).
- No off-route alerts, no waypoint editing. Those come in Phases 2–3.
- USGS tiles cover the US only, and their servers can be slow.
- The `.ipa` contains the development menu library (`expo-dev-client`), but Release builds behave like a normal app.
