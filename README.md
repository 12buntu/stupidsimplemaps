# Stupid Simple Maps

**Offline hiking maps you install from the browser.** Plan a route (or bring one from CalTopo, a GPX or a KML file), save the area to your phone, and use it with no signal: map, trails, live GPS, elevation profiles, time estimates and rerouting along known trails.

No app store, no account, no server holding your trips. It is a static web app that works on iPhone, Android and desktop browsers.

**Open the app:** https://12buntu.github.io/stupidsimplemaps/

> The hosted instance currently carries map data for North Carolina and Virginia (Boone, the Blue Ridge, Shenandoah). Elsewhere it saves terrain and your own lines only. To cover another area, [host your own instance](#host-your-own-instance), or send me a message to request a region.

## Features

- **Works in airplane mode.** Each trip saves only its own area: basemap, trails and terrain.
- **Your lines on a topo map.** Routes, waypoints and areas, with hillshade and contour lines (feet or metres).
- **Trails underneath.** OpenStreetMap footpaths and forest roads, long-distance routes highlighted, plus US Forest Service and National Park Service trails that OpenStreetMap is missing.
- **Live position.** GPS with an accuracy circle, and a compass heading on phones. GPS runs only while the app is on screen.
- **Elevation profile and times** for any line or trail: distance, climb and descent, and time estimates (Tobler or Naismith, with your own pace).
- **Rerouting offline.** Pick a start and end, or start from your location, and get the fastest way over your lines and the known trails, with optional stops along the way. It does not route on roads.
- **Pins and notes.** Long-press the map to drop a named pin with a short note.
- **Pacing timer** that suggests a personal pace from your actual moving time.
- **Trip planner** for a computer: click to build a route that follows trails, search places and coordinates, print a PDF map at a true scale.
- **Share a trip** as a link or a GeoJSON file.

## How to use it

### 1. Make a trip

Pick one of these:

- **Plan it in the app.** Open the planner from the trip list (best on a computer). Click the map to add points; the route follows trails (or trails and roads, or goes straight for off-trail stretches). Add more lines for more days, and named waypoints.
- **Bring a file.** Tap **New trip** and choose a GeoJSON, GPX, KML or KMZ file. From CalTopo, use **Export › GeoJSON**.

### 2. Save it for offline use

On the **New trip** screen, check the area and level of detail, look at the size estimate, then tap **Save trip for offline use**.

### 3. Install the app

| Device | How |
|---|---|
| iPhone, iPad | Open the link in Safari, tap **Share › Add to Home Screen** |
| Android | Open the link in Chrome, tap **Install** on the trip list (or menu › **Install app**) |
| Computer | In Chrome or Edge, use the install button in the address bar |

**On iPhone and iPad, install first, then save trips inside the installed app.** iOS keeps Safari and Home Screen apps in separate storage, so trips saved in Safari do not show up in the installed app. Android and desktop browsers share storage with the installed app.

Before a trip, open it once with the phone in airplane mode to check that everything shows.

### 4. Share a trip (optional)

The share button gives a link that carries the trip itself (lines, waypoints, the saved area and settings). The recipient's app downloads the map for that area, just as if they had imported the file. You can also export a GeoJSON file with full detail.

On iPhone, a shared link opens in Safari. Tap **Copy trip link**, open the installed app, and tap **Add shared trip**.

## Privacy and data

- **Your trips stay on your device.** They are stored in your browser's private storage for this site. There is no account, no analytics and no server-side trip storage.
- **Share links** keep the trip in the part of the URL after `#`, which browsers do not send to any server. Anyone with the link can open the trip, so share it like you would the file.
- **Network requests** happen only while you are online and saving or planning: map tiles from the instance's basemap host and from [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/), and, in the planner, place-name searches to [Nominatim](https://nominatim.org) when you press Enter. Coordinates and map links are read in the page with no network call.
- **Location** is used on the device to show your position and is never sent anywhere.
- **Clearing the site's data**, or deleting the Home Screen app on iPhone, deletes saved trips. Export anything you want to keep.

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, via [Protomaps](https://protomaps.com) and [Geofabrik](https://download.geofabrik.de/). Official trails from the US Forest Service and National Park Service (public domain). Terrain from AWS Terrain Tiles.

## Host your own instance

You can run your own copy on GitHub Pages, for example to cover a different region. You need a GitHub account, and a Cloudflare account for the map data.

### What it costs

| Part | Needed? | Cost |
|---|---|---|
| GitHub Pages and Actions | Yes | Free for a public repository |
| Cloudflare R2 bucket for basemap and trails | Optional, but without it there is no basemap or trail layer | Free tier covers 10 GB of storage a month, 10 million reads, and free egress. Beyond that, see [R2 pricing](https://developers.cloudflare.com/r2/pricing/) |
| Terrain (AWS open data) | Used automatically | Free, no setup |
| Custom domain | Optional | Whatever your registrar charges |

A region the size of North Carolina plus Virginia is about 1.8 GB, so one or a few US states fit in the free tier. The workflow keeps the previous month's file while the new one is in use, so leave room for about twice your regions' size.

### Step 1: The app on GitHub Pages (required)

1. **Fork** this repository.
2. In your fork, open the **Actions** tab and enable workflows.
3. **Settings › Pages › Source:** choose **GitHub Actions**.
4. Run **Actions › Deploy to GitHub Pages › Run workflow** (it also runs on every push to `main`).

Your instance is at `https://<your-user>.github.io/<repo-name>/`.

At this point the app works with terrain (hillshade, contours, elevations) and your own lines. Routing follows only your own lines. If you stop here, disable the **Refresh basemap extracts** workflow so its monthly run does not fail.

### Step 2: Basemap and trails on Cloudflare R2 (optional)

The app reads the basemap and trail layer from [PMTiles](https://docs.protomaps.com/pmtiles/) files that it downloads in pieces. Public Protomaps builds can't be read from a browser (no CORS), so the workflow copies your regions into your own bucket.

1. **Choose your regions.** Edit [`basemap/regions.json`](basemap/regions.json): an `id`, a `name`, a `bbox` of `[west, south, east, north]`, a `maxzoom` (15 is the default) and, for trails, an `osm` list of [Geofabrik](https://download.geofabrik.de/) extract paths. Include neighbouring states so trails on a state line are complete. A trip uses the first region that contains its whole area.
2. **Create the bucket.** In the Cloudflare dashboard: **R2 › Create bucket**.
3. **Make it public.** Bucket **Settings › Public access**: enable the `r2.dev` URL, or connect a custom domain.
4. **Allow your site to read it.** Bucket **Settings › CORS policy**, with your own Pages origin:
   ```json
   [{"AllowedOrigins":["https://<your-user>.github.io","http://localhost:8080"],
     "AllowedMethods":["GET","HEAD"],
     "AllowedHeaders":["range","if-match"],
     "ExposeHeaders":["etag","content-length","content-range"],
     "MaxAgeSeconds":3000}]
   ```
5. **Create an API token.** **R2 › Manage API tokens**, with *Object Read & Write* on that bucket.
6. **Add these to your fork** under **Settings › Secrets and variables › Actions**:

   | Name | Kind | Value |
   |---|---|---|
   | `R2_ACCOUNT_ID` | Secret | Your Cloudflare account ID |
   | `R2_ACCESS_KEY_ID` | Secret | From the API token |
   | `R2_SECRET_ACCESS_KEY` | Secret | From the API token |
   | `R2_BUCKET` | Variable | The bucket name |
   | `R2_PUBLIC_URL` | Variable | The public URL from step 3, such as `https://pub-xxxx.r2.dev`, with no trailing slash. Not the S3 API endpoint. |
   | `BASEMAP_URL` | Variable | `<R2_PUBLIC_URL>/regions.json` |

7. **Build the data.** Run **Actions › Refresh basemap extracts › Run workflow**.
8. **Redeploy the app** (run the Pages workflow again, or push) so it picks up `BASEMAP_URL`.

### The monthly map refresh

**Refresh basemap extracts** runs on the 2nd of each month. It cuts your regions out of the newest Protomaps build, rebuilds the trail layers from OpenStreetMap (Geofabrik) and the Forest Service and Park Service, uploads them, and removes older files. Run it by hand any time; the *trails_only* and *staging* options are described in [basemap/README.md](basemap/README.md).

### Optional settings

- `GEOCODER_URL` (repository variable): the planner's place search uses the public Nominatim service by default, within its [usage policy](https://operations.osmfoundation.org/policies/nominatim/). Set this to another Nominatim-compatible `/search` endpoint, or to `off`, and redeploy.
- Each user can also point their own app at other sources in **Settings** (⚙︎): any CORS-enabled `.pmtiles` or `regions.json` URL.

Never point the app at the public OpenStreetMap tile servers; their policy does not allow bulk downloads.

## Development

```sh
npm install
npm test        # unit tests
npm run dev     # build to dist/ and serve at http://localhost:8080
```

Requires Node 22 or newer. There is no bundler: the app is plain ES modules. Local testing against an R2 bucket needs `http://localhost:8080` in the bucket's CORS policy (included above).

Earlier code from before the December 2026 rewrite is on the [`archive`](../../tree/archive) branch.

## License

[Mozilla Public License 2.0](LICENSE).
