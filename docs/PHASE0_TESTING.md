# Phase 0 device testing

The Phase 0 build is a deliberately plain test app. It answers three questions on a real phone before we build on top of them:

1. **Offline maps:** Can we download an area of USGS topo map and use it in airplane mode?
2. **Background GPS:** Does recording keep going with the screen locked, and what does it cost in battery per hour?
3. **Import:** Do real GPX/GeoJSON files from other apps import and display correctly?

## Getting the app onto your phone

### Build it

1. On GitHub: **Actions → Build apps → Run workflow**, then choose `ios`, `android`, or `both`.
2. Wait for it to finish. Expect roughly 20–40 min for iOS and about 15 min for Android.
3. Open the finished run and download the artifact (`ios-unsigned-ipa` or `android-apk`). It arrives as a .zip; unzip it to get the `.ipa` / `.apk`.

> iOS builds use macOS runners, which count 10× against the free Actions minutes on a private repo (about 200 macOS minutes a month). Only build iOS when there's something new to test.

### iPhone (free, no Mac): AltStore

1. On your Windows PC, install **iTunes** and **iCloud** from Apple's website (not the Microsoft Store versions, which AltServer can't use), then install **AltServer** from altstore.io.
2. Connect the iPhone by USB and trust the computer. Run AltServer and use its tray icon to **Install AltStore** onto the phone, signing in with your Apple ID.
3. On the iPhone: **Settings → General → VPN & Device Management**, trust your Apple ID's developer profile. Turn on **Developer Mode** if iOS asks (Settings → Privacy & Security).
4. Copy `StupidSimpleMaps-unsigned.ipa` to the phone (Files app, iCloud Drive, or AirDrop) and open it in AltStore (**My Apps → +**).
5. **7-day limit:** AltStore re-signs apps in the background when the phone and the PC running AltServer are on the same Wi-Fi. Check the expiry date in AltStore before any trip and refresh manually if needed.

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

## Known limitations of this build

- The screen isn't zoomed to an imported trip automatically; pan to it yourself.
- No route following, no elevation profile, no waypoint editing. Those come in Phases 1–3.
- USGS tiles cover the US only, and their servers can be slow.
- The `.ipa` contains the development menu library (`expo-dev-client`), but Release builds behave like a normal app.
