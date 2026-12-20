// "New trip" screen: import a CalTopo GeoJSON, pick the area and detail, save everything on-device.

import { maplibregl } from './maplibre-setup.js';
import { C, useDots } from './theme.js';
import { normalizeGeoJSON, summarize } from './geojson.js';
import { readTripFile, TRIP_FILE_EXT } from './formats.js';
import { bboxOf, padBbox, tileCount } from './geo.js';
import { appSettings, resolveRegion, TRAILS_ATTRIBUTION } from './sources.js';
import { buildStyle } from './style.js';
import { extractPMTiles, extractXYZ, isPMTilesUrl } from './extract.js';
import { PMTilesWriter, BlobSource, TileType, Compression } from './pmtiles-writer.js';
import { openSink, writeJSON, getFile, deleteTrip, saveLock } from './opfs.js';
import { DemSampler } from './dem.js';
import { readNetwork } from './network.js';
import { PMTiles } from 'pmtiles';
import { separateAppStorage, isStandalone } from './platform.js';
import { h, esc, formatBytes } from './ui.js';
import { openSettings } from './settings.js';
import { readShareSettings } from './share.js';

const PROTOMAPS_ATTRIBUTION =
  '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>';

// Rough average tile sizes, only for the estimate shown before saving.
const VECTOR_BYTES = (z) => (z <= 10 ? 45e3 : z <= 13 ? 30e3 : z === 14 ? 25e3 : 18e3);
const TERRAIN_BYTES = 75e3;
const TERRAIN_MIN_ZOOM = 6;
const TRAILS_BYTES = 4e3;
const TRAILS_MIN_ZOOM = 8;

/**
 * @param shared  optional { geojson, link } from a share link: skips the file step and starts
 *                from the sender's area and detail.
 */
export async function openImporter(root, shared = null) {
  document.title = shared ? 'Shared trip' : 'New trip';
  root.innerHTML = '';
  const page = h(`
    <div class="page">
      <header><a class="btn round" href="#/" aria-label="Back">‹</a><h2>${shared ? 'Shared trip' : 'New trip'}</h2>
        <button class="btn round" data-x="settings" aria-label="Settings">⚙︎</button></header>
      ${shared && separateAppStorage && !isStandalone() ? `
      <div class="hint handoff">
        <p><b>To keep this trip in the installed app</b> (on iPhone and iPad the browser and the Home Screen app keep separate trips):</p>
        <ol>
          <li><button class="btn primary" data-x="copy">Copy trip link</button></li>
          <li>Open the app. Not installed yet? Tap <b>Share</b> › <b>Add to Home Screen</b> first; it opens to an empty trip list, that’s expected.</li>
          <li>In the app, tap <b>Add shared trip</b>.</li>
        </ol>
        <p class="muted small">Or just save it below, here in the browser. It works offline too, but the browser may clear it if you don’t open it for a few weeks.</p>
      </div>` : ''}
      <section class="step1${shared ? ' hidden' : ''}">
        <label class="file-drop">
          <input type="file">
          <b>Choose a GeoJSON, GPX or KML file</b>
          <span>In CalTopo: Export › GeoJSON. Lines become routable trails; markers become waypoints.</span>
        </label>
        <a class="plan-link" href="plan/"><b>Or plan a route on the map</b><span>Tap points and the line follows trails, with elevation profile and times. Then save it here or send it to your phone.</span></a>
        <p class="error hidden"></p>
      </section>
      <section class="step2 hidden">
        <label>Trip name <input name="name" type="text" maxlength="60"></label>
        <p class="muted summary"></p>
        <div class="preview-map" id="preview"></div>
        <div class="grid2">
          <label>Margin around the trip <output data-o="pad"></output>
            <input name="pad" type="range" min="0" max="10" step="0.5" value="1.5"></label>
          <label>Basemap detail
            <select name="maxzoom">
              <option value="12">Low (z12)</option><option value="13">Medium (z13)</option>
              <option value="14" selected>High (z14)</option><option value="15">Full (z15)</option>
            </select></label>
          <label>Terrain detail (hillshade, contours, elevation)
            <select name="demzoom">
              <option value="10">Low (~120 m)</option><option value="11">Medium (~60 m)</option>
              <option value="12" selected>High (~30 m)</option><option value="13">Very high (~15 m)</option>
            </select></label>
          <div class="checks">
            <label class="check"><input name="useBasemap" type="checkbox" checked> Basemap (roads, trails, names)</label>
            <label class="check"><input name="useTerrain" type="checkbox" checked> Terrain</label>
            <label class="check"><input name="useTrails" type="checkbox" checked> Trails (OpenStreetMap, Forest Service, Park Service) for the map and routing</label>
          </div>
        </div>
        <p class="estimate"></p>
        <p class="error hidden"></p>
        <div class="row end"><button class="btn primary" data-x="save">Save trip for offline use</button></div>
      </section>
      <section class="step3 hidden">
        <h3>Saving…</h3>
        <p class="phase"></p>
        <progress max="1" value="0"></progress>
        <p class="muted">Keep the app open until this finishes.</p>
        <div class="row end"><button class="btn" data-x="cancel">Cancel</button></div>
      </section>
    </div>`);
  root.append(page);
  const $ = (s) => page.querySelector(s);
  page.querySelector('[data-x=settings]').onclick = () => openSettings({ onSave: () => location.reload() });

  let fc = null;
  let baseBbox = null;
  let map = null;
  let basemapUrl = null;
  let trailsUrl = null;
  const settings = appSettings();

  const bbox = () => padBbox(baseBbox, Number($('[name=pad]').value));

  function estimate() {
    const b = bbox();
    const maxZ = Number($('[name=maxzoom]').value);
    const demZ = Number($('[name=demzoom]').value);
    let bytes = 0;
    if ($('[name=useBasemap]').checked) for (let z = 0; z <= maxZ; z++) bytes += tileCount(b, z, z) * VECTOR_BYTES(z);
    if ($('[name=useTerrain]').checked) bytes += tileCount(b, TERRAIN_MIN_ZOOM, demZ) * TERRAIN_BYTES;
    if ($('[name=useTrails]').checked && trailsUrl) bytes += tileCount(b, TRAILS_MIN_ZOOM, 14) * TRAILS_BYTES;
    return bytes;
  }

  function refresh() {
    $('[data-o=pad]').textContent = `${$('[name=pad]').value} km`;
    $('.estimate').textContent = `Estimated download: about ${formatBytes(estimate())}.`;
    if (map?.getSource('bbox')) map.getSource('bbox').setData(bboxPolygon(bbox()));
  }
  page.querySelectorAll('.step2 input, .step2 select').forEach((el) => el.addEventListener('input', refresh));

  // A GeoJSON from a file or a share link. Its "ssm" member, when present, carries the sender's
  // area, detail and layers; they become the starting choices.
  async function load(raw, fallbackName) {
    fc = normalizeGeoJSON(raw);
    if (!fc.features.length) throw new Error('No points, lines or areas found.');
    const preset = readShareSettings(raw);
    baseBbox = bboxOf(fc);
    if (preset) {
      const r = preset.region;
      if (r) {
        baseBbox = [Math.min(r[0], baseBbox[0]), Math.min(r[1], baseBbox[1]), Math.max(r[2], baseBbox[2]), Math.max(r[3], baseBbox[3])];
        $('[name=pad]').value = '0';
      }
      if (preset.basemapZoom) $('[name=maxzoom]').value = String(preset.basemapZoom);
      else $('[name=useBasemap]').checked = false;
      if (preset.terrainZoom) $('[name=demzoom]').value = String(preset.terrainZoom);
      else $('[name=useTerrain]').checked = false;
      $('[name=useTrails]').checked = preset.trails;
    }
    $('.step1').classList.add('hidden');
    $('.step2').classList.remove('hidden');
    $('[name=name]').value = (typeof raw.name === 'string' && raw.name.trim()) || fallbackName;
    const s = summarize(fc);
    $('.summary').textContent = `${s.line} line${s.line === 1 ? '' : 's'}, ${s.point} waypoint${s.point === 1 ? '' : 's'}${s.area ? `, ${s.area} area${s.area === 1 ? '' : 's'}` : ''}.${preset ? ' Area and detail start as the sender saved them.' : ''}`;
    refresh();
    await showPreview();
  }

  $('input[type=file]').onchange = async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    const err = $('.step1 .error');
    let raw;
    try {
      raw = await readTripFile(file);
      await load(raw, file.name.replace(TRIP_FILE_EXT, '').replace(/[_-]+/g, ' '));
      err.classList.add('hidden');
    } catch (e) {
      err.textContent = `Couldn't read that file: ${e.message}`;
      err.classList.remove('hidden');
    }
  };

  if (shared) {
    const copy = $('[data-x=copy]');
    if (copy) copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(shared.link);
        copy.textContent = 'Copied ✓ Now open the app';
      } catch {
        copy.textContent = 'Couldn’t copy: copy the address bar instead';
      }
    };
    load(shared.geojson, 'Shared trip').catch((e) => {
      $('.step1').classList.remove('hidden');
      $('.step2').classList.add('hidden');
      const err = $('.step1 .error');
      err.textContent = `Couldn't open the shared trip: ${e.message}`;
      err.classList.remove('hidden');
    });
  }

  async function showPreview() {
    try {
      ({ url: basemapUrl, trails: trailsUrl } = await resolveRegion(settings.basemapUrl, bbox()));
    } catch (e) {
      showError(e.message);
      $('[name=useBasemap]').checked = false;
      $('[name=useBasemap]').disabled = true;
    }
    if (!trailsUrl) {
      $('[name=useTrails]').checked = false;
      $('[name=useTrails]').disabled = true;
      $('[name=useTrails]').parentElement.title = 'No trail layer for this area';
    }
    refresh();
    const terrain = settings.terrainUrl;
    const style = await buildStyle({
      basemap: basemapUrl ? { url: `pmtiles://${basemapUrl}`, attribution: PROTOMAPS_ATTRIBUTION } : null,
      dem: isPMTilesUrl(terrain) ? { url: `pmtiles://${terrain}`, maxzoom: 15 } : { tiles: terrain, maxzoom: 15, attribution: settings.terrainAttribution },
      contours: null,
      units: 'metric',
    });
    map = new maplibregl.Map({ container: $('#preview'), style, bounds: bbox(), fitBoundsOptions: { padding: 16 }, attributionControl: { compact: true } });
    useDots(map);
    map.on('load', () => {
      map.addSource('bbox', { type: 'geojson', data: bboxPolygon(bbox()) });
      map.addSource('trip', { type: 'geojson', data: fc });
      map.addLayer({ id: 'bbox', type: 'line', source: 'bbox', paint: { 'line-color': C.ember, 'line-width': 2, 'line-dasharray': [3, 2] } });
      map.addLayer({ id: 'lines', type: 'line', source: 'trip', filter: ['==', ['get', 'kind'], 'line'], paint: { 'line-color': ['get', 'color'], 'line-width': 3 } });
      map.addLayer({ id: 'pts', type: 'circle', source: 'trip', filter: ['==', ['get', 'kind'], 'point'], paint: { 'circle-radius': 5, 'circle-color': ['get', 'color'], 'circle-stroke-color': C.parchment, 'circle-stroke-width': 1.5 } });
    });
    map.on('error', (e) => console.warn('preview map:', e.error?.message || e));
  }

  function showError(msg) {
    const el = $('.step2 .error');
    el.textContent = msg;
    el.classList.toggle('hidden', !msg);
  }

  $('[data-x=save]').onclick = async () => {
    showError('');
    const name = $('[name=name]').value.trim() || 'Trip';
    // Resolved again here (not only in the preview): the margin may have changed, and a quick tap
    // can come before the preview has looked the region up.
    let useBasemap = $('[name=useBasemap]').checked;
    let useTrails = $('[name=useTrails]').checked;
    if (useBasemap || useTrails) {
      try {
        ({ url: basemapUrl, trails: trailsUrl } = await resolveRegion(settings.basemapUrl, bbox()));
        useBasemap &&= !!basemapUrl;
        useTrails &&= !!trailsUrl;
      } catch (e) {
        return showError(`${e.message} Untick Basemap and Trails to save terrain only.`);
      }
    }
    const useTerrain = $('[name=useTerrain]').checked;
    const est = estimate();
    try {
      await navigator.storage.persist?.();
      const { quota, usage = 0 } = (await navigator.storage.estimate?.()) || {};
      if (quota && est > (quota - usage) * 0.9)
        return showError(`Not enough space: needs about ${formatBytes(est)}, ${formatBytes(quota - usage)} free. Use less margin or detail.`);
    } catch {
      /* estimate is best-effort */
    }
    await save({ name, useBasemap, useTerrain, useTrails, maxZoom: Number($('[name=maxzoom]').value), demZoom: Number($('[name=demzoom]').value) });
  };

  async function save(opts) {
    const id = `${opts.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'trip'}-${Date.now().toString(36)}`;
    // Held for the whole save, so the launch sweep never deletes a save that is still running.
    if (navigator.locks) return navigator.locks.request(saveLock(id), () => saveTrip(id, opts));
    return saveTrip(id, opts);
  }

  async function saveTrip(id, { name, useBasemap, useTerrain, useTrails, maxZoom, demZoom }) {
    const b = bbox();
    const ctrl = new AbortController();
    const sinks = [];
    $('.step2').classList.add('hidden');
    $('.step3').classList.remove('hidden');
    const phase = $('.phase');
    const bar = $('progress');
    const progress = (label) => (p) => {
      phase.textContent = p.phase === 'index' ? `${label}: finding tiles…` : `${label}: ${p.tiles ?? p.done} ${p.tiles != null ? 'tiles' : `of ${p.total} tiles`}${p.tiles != null ? ` (${formatBytes(p.done)} of ${formatBytes(p.total)})` : ''}`;
      bar.value = p.total ? p.done / p.total : 0;
    };
    $('[data-x=cancel]').onclick = () => ctrl.abort();

    const meta = { id, name, createdAt: new Date().toISOString(), bbox: b, version: 1 };
    try {
      if (useBasemap) {
        const sink = await openSink(id, 'basemap.pmtiles');
        sinks.push(sink);
        const w = new PMTilesWriter(sink);
        const info = await extractPMTiles(basemapUrl, b, 0, maxZoom, w, { signal: ctrl.signal, onProgress: progress('Basemap') }).catch((e) => {
          if (e instanceof TypeError && !ctrl.signal.aborted)
            throw new Error(`couldn't read the basemap at ${new URL(basemapUrl).host}. Check you're online and that the server allows CORS range requests.`);
          throw e;
        });
        phase.textContent = 'Basemap: writing index…';
        const size = await w.finish({ tileType: info.tileType, tileCompression: info.tileCompression, bounds: b, metadata: { attribution: PROTOMAPS_ATTRIBUTION, source: basemapUrl } });
        meta.basemap = { file: 'basemap.pmtiles', minZoom: info.minZoom, maxZoom: info.maxZoom, bytes: size, source: basemapUrl, attribution: PROTOMAPS_ATTRIBUTION };
      }
      let dem = null;
      if (useTerrain) {
        const src = settings.terrainUrl;
        const sink = await openSink(id, 'terrain.pmtiles');
        sinks.push(sink);
        const w = new PMTilesWriter(sink);
        const opts = { signal: ctrl.signal, onProgress: progress('Terrain') };
        const info = isPMTilesUrl(src)
          ? await extractPMTiles(src, b, TERRAIN_MIN_ZOOM, demZoom, w, opts)
          : await extractXYZ(src, b, TERRAIN_MIN_ZOOM, demZoom, w, opts);
        phase.textContent = 'Terrain: writing index…';
        const size = await w.finish({ tileType: info.tileType ?? TileType.Png, tileCompression: info.tileCompression ?? Compression.None, bounds: b, metadata: { attribution: settings.terrainAttribution, source: src } });
        meta.terrain = { file: 'terrain.pmtiles', minZoom: info.minZoom, maxZoom: info.maxZoom, bytes: size, source: src, attribution: settings.terrainAttribution };

        phase.textContent = 'Adding elevations to paths and waypoints…';
        dem = new DemSampler(new PMTiles(new BlobSource(await getFile(id, 'terrain.pmtiles'), `${id}/terrain-import`)), info.maxZoom);
        for (const f of fc.features) {
          if (f.properties.kind === 'line') await dem.annotate(f.geometry.coordinates);
          else if (f.properties.kind === 'point') await dem.annotate([f.geometry.coordinates]);
        }
      }
      if (useTrails) {
        const sink = await openSink(id, 'trails.pmtiles');
        sinks.push(sink);
        const w = new PMTilesWriter(sink);
        const info = await extractPMTiles(trailsUrl, b, TRAILS_MIN_ZOOM, 14, w, { signal: ctrl.signal, onProgress: progress('Trails') });
        phase.textContent = 'Trails: writing index…';
        const size = await w.finish({ tileType: info.tileType, tileCompression: info.tileCompression, bounds: b, metadata: { attribution: TRAILS_ATTRIBUTION, source: trailsUrl } });
        phase.textContent = 'Trails: building the routing network…';
        const archive = new PMTiles(new BlobSource(await getFile(id, 'trails.pmtiles'), `${id}/trails-import`));
        const network = await readNetwork(archive, b, info.maxZoom, { signal: ctrl.signal });
        if (dem) {
          phase.textContent = 'Trails: adding elevations…';
          for (const l of network) await dem.annotate(l.coords);
        }
        await writeJSON(id, 'network.json', { lines: network });
        meta.trails = { file: 'trails.pmtiles', network: 'network.json', minZoom: info.minZoom, maxZoom: info.maxZoom, bytes: size, lines: network.length, source: trailsUrl, attribution: TRAILS_ATTRIBUTION };
      }
      phase.textContent = 'Saving trip…';
      await writeJSON(id, 'trip.json', { features: fc });
      meta.counts = summarize(fc);
      meta.bytes = (meta.basemap?.bytes || 0) + (meta.terrain?.bytes || 0) + (meta.trails?.bytes || 0);
      await writeJSON(id, 'meta.json', meta); // written last: its presence marks a complete trip
      location.hash = `#/trip/${id}`;
    } catch (e) {
      await Promise.all(sinks.map((s) => s.abort()));
      await deleteTrip(id).catch((err) => console.warn('Could not remove the unfinished trip; it is removed at next launch.', err));
      $('.step3').classList.add('hidden');
      $('.step2').classList.remove('hidden');
      showError(ctrl.signal.aborted ? 'Cancelled.' : `Saving failed: ${e.message}`);
      console.error(e);
    }
  }

  return () => map?.remove();
}

function bboxPolygon(b) {
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]] },
  };
}

export { esc };
