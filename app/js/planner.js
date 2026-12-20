// Trip planner (desktop, online): draw lines that follow the trail network, add waypoints,
// see the elevation profile and times, then hand the trip to the phone app as a share link
// or a GeoJSON file. Tiles stream from the same hosted sources the app saves trips from.
// Storage: the GeoJSON file (Ctrl+S) is the stable copy; the draft and preferences in this
// browser are a cache that can be lost. See plan-store.js, which does all of the storing.

import { PMTiles } from 'pmtiles';
import mlcontour from 'maplibre-contour';
import { maplibregl } from './maplibre-setup.js';
import { loadConfig, appSettings, TRAILS_ATTRIBUTION } from './sources.js';
import { isPMTilesUrl } from './extract.js';
import { buildStyle, contourOptions } from './style.js';
import { C, useDots } from './theme.js';
import { DemSampler } from './dem.js';
import { tilesInBbox, tileCount, bboxOf, densify, padBbox, cumulativeDistance } from './geo.js';
import { buildGraph } from './graph.js';
import { tileLines, joinPieces } from './mvt.js';
import { TRAILS_LAYER } from './network.js';
import { profile, toblerTime, naismithTime, formatDuration, formatDistance, formatElevation } from './timing.js';
import { drawProfile } from './chart.js';
import { personalDefaults } from './settings.js';
import { tagRoot, lockPageZoom } from './platform.js';
import { readTripFile, TRIP_FILE_ACCEPT } from './formats.js';
import { tripToRecipe, encodeRecipe, tripToGeoJSON, findPayload, decodeRecipe, recipeToGeoJSON, SHARE_ROUTE, LONG_LINK, DESC_MAX } from './share.js';
import * as P from './plan-core.js';
import { h, esc } from './ui.js';
import { openPrintDialog } from './plan-print.js';
import { parseQuery, geocode, recoverPlus, GEOCODER_ATTRIBUTION } from './plan-search.js';
import { cache, PlanFile, deviceTrips, canWriteFiles, fileNameFor } from './plan-store.js';

const PROTOMAPS_ATTRIBUTION =
  '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>';
const SNAP_PX = 14; // a click this close to a drawn trail lands on it
const DEM_ZOOM = 12; // ~30 m, the app's default terrain detail
const MAX_TRAIL_TILES = 400; // legs longer than ~25 km are drawn straight
const EMPTY = { type: 'FeatureCollection', features: [] };
const APP_URL = new URL('../', location.href).href.replace(/index\.html$/, '');

tagRoot();
lockPageZoom();

// ---- data sources ------------------------------------------------------------------------

async function loadRegions(url) {
  if (!url) return [];
  if (!/\.json(\?|#|$)/i.test(url)) return [{ id: 'custom', name: 'Basemap', bbox: null, url, trails: appSettings().trailsUrl || null }];
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Couldn't load the basemap region list (HTTP ${res.status}).`);
  const list = await res.json();
  const override = appSettings().trailsUrl;
  return list.map((r) => ({ ...r, trails: override || r.trails || null }));
}

/** Terrarium elevation from the terrain source, for profiles and trail-network costs. */
function terrainSampler(url) {
  const archive = isPMTilesUrl(url)
    ? new PMTiles(url)
    : {
      async getZxy(z, x, y) {
        const r = await fetch(url.replace('{z}', z).replace('{x}', x).replace('{y}', y));
        return r.ok ? { data: await r.arrayBuffer() } : null;
      },
    };
  return new DemSampler(archive, DEM_ZOOM);
}

// Roads the planner may follow (from the basemap's "roads" layer): no motorways; tracks and
// paths come from the trail layer already.
const ROAD_KINDS = new Set(['major_road', 'minor_road']);
const isWalkableRoad = (p) => ROAD_KINDS.has(p.kind) && p.kind_detail !== 'track';

/** Lines of one layer of a hosted PMTiles, read a tile at a time (at z14 or less), cached, with elevations. */
class LineTiles {
  constructor(url, layer, sampler, keep = () => true) {
    this.archive = new PMTiles(url);
    this.layer = layer;
    this.keep = keep;
    this.sampler = sampler;
    this.tiles = new Map();
    this.zoom = null;
  }
  async maxZoom() {
    this.zoom ??= Math.min(14, (await this.archive.getHeader()).maxZoom);
    return this.zoom;
  }
  tile(z, x, y) {
    const k = `${x}/${y}`;
    if (!this.tiles.has(k)) {
      this.tiles.set(k, this.archive.getZxy(z, x, y)
        .then(async (r) => {
          const pieces = r ? tileLines(new Uint8Array(r.data), this.layer, z, x, y).filter((p) => this.keep(p.props)) : [];
          // Elevations once per tile; the coordinates are shared by every network built from it.
          for (const p of pieces) for (const c of p.coords) if (c.length < 3) {
            const e = await this.sampler.elevation(c[0], c[1]);
            if (e != null) c[2] = e;
          }
          return pieces;
        })
        .catch((e) => {
          this.tiles.delete(k);
          throw e;
        }));
    }
    return this.tiles.get(k);
  }
  /** Lines in bbox, or null when the area is too big to load. */
  async linesIn(bbox, prefix) {
    const z = await this.maxZoom();
    // Count before listing: a stray far-away point would otherwise list millions of tiles.
    if (tileCount(bbox, z, z) > MAX_TRAIL_TILES) return null;
    const list = [...tilesInBbox(bbox, z, z)];
    const pieces = (await Promise.all(list.map(({ x, y }) => this.tile(z, x, y)))).flat();
    return joinPieces(pieces).map((p, i) => ({ id: `${prefix}${p.id ?? 'x'}-${i}`, coords: p.coords }));
  }
}

/** The network legs can follow: trails, plus walkable roads from the basemap when asked. */
class TrailSource {
  constructor(trailsUrl, basemapUrl, sampler) {
    this.trails = new LineTiles(trailsUrl, TRAILS_LAYER, sampler);
    this.roads = basemapUrl ? new LineTiles(basemapUrl, 'roads', sampler, isWalkableRoad) : null;
  }
  async linesIn(bbox, withRoads = false) {
    const [t, r] = await Promise.all([this.trails.linesIn(bbox, 't'), withRoads && this.roads ? this.roads.linesIn(bbox, 'r') : []]);
    return t && r ? [...t, ...r] : null;
  }
}

/**
 * Arrowhead pointing along the line (+x), as a signed distance field so MapLibre can color it
 * per line and give it a halo (alpha 0.75 at the edge, falling 1/8 per pixel outward).
 */
function arrowImage() {
  const S = 32;
  const tri = [[25, 16], [9, 6], [12, 16], [9, 26]]; // chevron-like arrowhead, notched at the back
  const data = new Uint8ClampedArray(S * S * 4);
  const segDist = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]);
  };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const p = [x + 0.5, y + 0.5];
    let d = Infinity;
    let inside = false;
    for (let i = 0, j = tri.length - 1; i < tri.length; j = i++) {
      const [a, b] = [tri[i], tri[j]];
      d = Math.min(d, segDist(p, a, b));
      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    const sd = inside ? -d : d;
    data[(y * S + x) * 4 + 3] = 255 * (0.75 - sd / 8);
  }
  return { width: S, height: S, data };
}

// ---- page --------------------------------------------------------------------------------

export async function openPlanner(root) {
  await loadConfig();
  const settings = appSettings();
  const prefs = { ...personalDefaults(), margin: 1.5, basemapZoom: 14, terrainZoom: 12, trails: true, ...cache.loadPrefs() };
  prefs.follow ??= prefs.snap === false ? 'off' : 'trails';
  const savePrefs = () => cache.savePrefs(prefs); // CACHE: preferences, cheap to lose

  // CACHE: the draft is autosaved to this browser after every edit, so a reload or a closed tab
  // keeps it. FILE: Ctrl+S writes the GeoJSON file, the copy that lasts.
  const d = cache.loadDraft();
  let plan = d || P.emptyPlan();
  const file = new PlanFile();
  await file.restore();
  let cacheOk = true;
  const history = new P.History();
  let mode = 'route';
  let sel = null; // {kind:'pt', i} on the active line | {kind:'wpt', id}

  root.innerHTML = '';
  const shell = h(`
    <div class="planner">
      <div id="planmap"></div>
      <aside class="plan-side">
        <header><a class="btn small back" href="${esc(APP_URL)}">‹ Main menu</a><h2>Trip planner</h2></header>
        <p class="save-state small side-save"></p>
        <p class="status hint hidden"></p>
        <label>Trip name <input name="tripName" type="text" maxlength="60" placeholder="Trip"></label>
        <div class="tools">
          <div class="seg" role="radiogroup" aria-label="Tapping the map adds">
            <label><input type="radio" name="mode" value="route" checked><span>Route points</span></label>
            <label><input type="radio" name="mode" value="waypoint"><span>Waypoints</span></label>
          </div>
          <div class="seg follow" role="radiogroup" aria-label="New legs follow" title="Shift+click goes the other way: straight, or following">
            <label><input type="radio" name="follow" value="trails"><span>Trails</span></label>
            <label><input type="radio" name="follow" value="roads"><span>Trails + roads</span></label>
            <label><input type="radio" name="follow" value="off"><span>Straight</span></label>
          </div>
          <div class="row">
            <button class="btn small" data-x="undo" title="Undo (Ctrl+Z)" aria-label="Undo">↶<span class="lbl"> Undo</span></button>
            <button class="btn small" data-x="redo" title="Redo (Ctrl+Shift+Z)" aria-label="Redo">↷<span class="lbl"> Redo</span></button>
            <button class="btn small" data-x="reverse" title="Reverse the selected line" aria-label="Reverse line">⇄<span class="lbl"> Reverse</span></button>
          </div>
        </div>

        <section>
          <h3>Lines</h3>
          <ul class="plan-list lines"></ul>
          <button class="btn small" data-x="newline">+ New line</button>
        </section>

        <section class="sum">
          <div class="stats"></div>
          <canvas class="profile"></canvas>
          <p class="muted small legs-note"></p>
        </section>

        <section>
          <h3>Waypoints</h3>
          <ul class="plan-list wpts"></ul>
          <p class="muted small wpts-empty">Switch to <b>Waypoints</b> and click the map to add one.</p>
        </section>

        <section class="slot" data-slot="export">
          <div class="box box-export">
            <h3>Save</h3>
            <div class="row">
              <button class="btn primary" data-x="save" title="Ctrl+S">Save GeoJSON</button>
              <button class="btn" data-x="saveas" title="Ctrl+Shift+S">Save as…</button>
            </div>
            <p class="muted small save-where"></p>

            <h3>Send to the app</h3>
            <div class="grid2">
              <label>Margin <output data-o="margin"></output>
                <input name="margin" type="range" min="0" max="10" step="0.5"></label>
              <label>Basemap detail
                <select name="basemapZoom"><option value="12">Low (z12)</option><option value="13">Medium (z13)</option><option value="14">High (z14)</option><option value="15">Full (z15)</option></select></label>
              <label>Terrain detail
                <select name="terrainZoom"><option value="10">Low (~120 m)</option><option value="11">Medium (~60 m)</option><option value="12">High (~30 m)</option><option value="13">Very high (~15 m)</option></select></label>
              <label class="check"><input name="trails" type="checkbox"> Trails for routing</label>
            </div>
            <div class="row">
              <button class="btn" data-x="link">Make share link</button>
              <button class="btn hidden" data-x="update-trip"></button>
            </div>
            <p class="muted small update-info hidden"></p>
            <div class="link-out hidden">
              <input name="link" type="text" readonly>
              <p class="muted small link-info"></p>
              <div class="row"><button class="btn small" data-x="copy">Copy link</button><a class="btn small" data-x="open">Save on this device ›</a></div>
            </div>
            <p class="muted small">Send the link to your phone (a message, email, AirDrop or Quick Share) and open it. The browser shows the trip: save it there or, on iPhone, tap <b>Copy trip link</b>, then <b>Add shared trip</b> in the installed app. The GeoJSON file works too, under <b>New trip</b>, and keeps full detail and elevations.</p>

            <h3>Print</h3>
            <button class="btn" data-x="print">PDF map…</button>
            <p class="muted small">Map pages at a true scale with a scale bar, and optionally elevation profiles with your waypoints.</p>
          </div>
        </section>

        <section class="slot" data-slot="import">
          <div class="box box-import">
            <h3>Import</h3>
            <div class="row">
              <button class="btn small" data-x="openfile" title="Ctrl+O">Open file…</button>
              <input class="file-in" type="file" accept="${TRIP_FILE_ACCEPT}" hidden>
              <button class="btn small" data-x="clear">Start over</button>
            </div>
            <div class="field small"><span>Lines from CalTopo and other apps</span>
              <div class="seg" role="radiogroup" aria-label="Import lines">
                <label><input type="radio" name="importMode" value="fit"><span>Fit to trails</span></label>
                <label><input type="radio" name="importMode" value="exact"><span>Exact shape</span></label>
              </div>
              <span class="muted">Fit to trails: a few points, legs follow the trails wherever your line does. Exact shape: off-trail points every few metres.</span>
            </div>
            <form class="paste"><input name="paste" type="text" placeholder="…or paste a trip link and press Enter" autocomplete="off"></form>
            <p class="error hidden open-error"></p>
            <h3>Trips on this device</h3>
            <ul class="plan-list device-trips"></ul>
            <p class="muted small device-note"></p>
          </div>
        </section>

        <details class="advanced">
          <summary>Units and pace</summary>
          <div class="seg" role="radiogroup" aria-label="Units">
            <label><input type="radio" name="units" value="imperial"><span>Miles / feet</span></label>
            <label><input type="radio" name="units" value="metric"><span>Km / meters</span></label>
          </div>
          <label>Tobler pace factor <output data-o="pace"></output>
            <input name="pace" type="range" min="0.5" max="1.5" step="0.05"></label>
        </details>

        <details class="advanced">
          <summary>How to edit</summary>
          <ul class="small help">
            <li>Click (tap) the map to add a point to the selected line. The leg to it follows mapped <b>Trails</b>, <b>Trails + roads</b>, or goes <b>Straight</b> (off-trail). Shift+click goes the other way for one point.</li>
            <li>Drag a point to move it. Click on a line to insert a point there.</li>
            <li>Right-click a point, or select it and press <b>Delete</b> (or the Delete button on the map), to remove it.</li>
            <li><b>Ctrl+Z</b> undo, <b>Ctrl+Shift+Z</b> redo, <b>W</b> waypoints, <b>R</b> route points, <b>Esc</b> deselect.</li>
            <li>Arrows show which way a line goes. Where it retraces itself (out-and-back, the stem of a lollipop), the two passes are drawn side by side, each on its right.</li>
            <li>The search box on the map finds a place by name (needs a connection), coordinates (decimal, degrees-minutes-seconds, UTM, MGRS, plus codes) or a Google Maps, OpenStreetMap, Apple Maps, CalTopo or Bing link. Plain number pairs are read latitude first; the other order is listed too.</li>
            <li><b>Ctrl+S</b> (<b>Cmd+S</b> on a Mac) saves the GeoJSON file, <b>Ctrl+Shift+S</b> saves it somewhere new, <b>Ctrl+O</b> opens a file.</li>
            <li>The GeoJSON file is your lasting copy. Your draft is also kept in this browser after every change, but browsers can clear that (clearing site data, private windows, low space, or Safari after a week away), so save a file for anything you want to keep.</li>
          </ul>
        </details>
      </aside>
    </div>`);
  root.append(shell);
  const $ = (s) => shell.querySelector(s);
  const form = {
    tripName: $('[name=tripName]'), margin: $('[name=margin]'), basemapZoom: $('[name=basemapZoom]'),
    terrainZoom: $('[name=terrainZoom]'), trails: $('[name=trails]'), pace: $('[name=pace]'),
  };
  shell.querySelector(`[name=follow][value=${['trails', 'roads', 'off'].includes(prefs.follow) ? prefs.follow : 'trails'}]`).checked = true;
  form.margin.value = prefs.margin;
  form.basemapZoom.value = String(prefs.basemapZoom);
  form.terrainZoom.value = String(prefs.terrainZoom);
  form.trails.checked = prefs.trails;
  form.pace.value = prefs.pace;
  shell.querySelector(`[name=importMode][value=${prefs.importMode === 'exact' ? 'exact' : 'fit'}]`).checked = true;
  shell.querySelectorAll('[name=importMode]').forEach((r) => (r.onchange = () => {
    prefs.importMode = r.value;
    savePrefs();
  }));
  shell.querySelector(`[name=units][value=${prefs.units}]`).checked = true;
  const status = (msg) => {
    $('.status').textContent = msg || '';
    $('.status').classList.toggle('hidden', !msg);
  };
  // True while an opened file is being fitted to trails. Editing is locked meanwhile: the fit
  // replaces the whole plan when it finishes, which would throw away edits made in between.
  let opening = false;
  const setOpening = (on) => {
    opening = on;
    shell.classList.toggle('busy', on);
  };

  // ---- sources and map ---------------------------------------------------------------------
  const sampler = terrainSampler(settings.terrainUrl);
  let regions = [];
  try {
    regions = await loadRegions(settings.basemapUrl);
  } catch (e) {
    status(`${e.message} The map shows terrain only and lines can't follow trails.`);
  }
  if (!regions.length && !$('.status').textContent) status('No basemap source is set (Settings in the app › Advanced), so the map shows terrain only and lines can’t follow trails.');
  const draftBox = planBbox();
  const centerOf = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  const inside = (b, c) => !b || (c[0] >= b[0] && c[0] <= b[2] && c[1] >= b[1] && c[1] <= b[3]);
  const region = (draftBox && regions.find((r) => inside(r.bbox, centerOf(draftBox)))) || regions[0] || null;
  const trails = region?.trails ? new TrailSource(region.trails, region.url, sampler) : null;
  if (region && !region.trails) status('This basemap has no trail layer, so lines are drawn straight between points.');

  let demSource = null;
  if (!isPMTilesUrl(settings.terrainUrl)) {
    demSource = new mlcontour.DemSource({ url: settings.terrainUrl, encoding: 'terrarium', maxzoom: 13, worker: true });
    demSource.setupMaplibre(maplibregl);
  }
  const contourUrl = () => demSource?.contourProtocolUrl(contourOptions(prefs.units)) ?? null;
  const style = await buildStyle({
    basemap: region ? { url: `pmtiles://${region.url}`, attribution: PROTOMAPS_ATTRIBUTION } : null,
    dem: isPMTilesUrl(settings.terrainUrl) ? { url: `pmtiles://${settings.terrainUrl}`, maxzoom: 15 } : { tiles: settings.terrainUrl, maxzoom: 15, attribution: settings.terrainAttribution },
    contours: contourUrl(),
    units: prefs.units,
    bounds: region?.bbox || undefined,
    trails: trails ? { url: `pmtiles://${region.trails}`, attribution: TRAILS_ATTRIBUTION } : null,
  });
  const start = draftBox || region?.bbox || [-81.9, 36.1, -81.6, 36.3];
  const map = new maplibregl.Map({
    container: $('#planmap'),
    style,
    bounds: start,
    fitBoundsOptions: { padding: 40, maxZoom: 14 },
    maxZoom: 18,
    attributionControl: { compact: true },
    doubleClickZoom: false,
    boxZoom: false, // Shift+click places an off-trail point instead
  });
  useDots(map);
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), 'top-right');
  const scale = new maplibregl.ScaleControl({ unit: prefs.units });
  map.addControl(scale, 'bottom-left');
  const zoomHint = h('<div class="zoom-hint">Zoom in to see trails, then tap to start a route</div>');
  $('#planmap').append(zoomHint);
  // On narrow screens the tools sit on the map (one element, moved), so they stay in reach.
  const mapTools = h('<div class="map-tools"></div>');
  $('#planmap').append(mapTools);
  const narrow = matchMedia('(max-width: 800px)');
  const placeTools = () => (narrow.matches ? mapTools.append($('.tools')) : form.tripName.closest('label').after($('.tools')));
  placeTools();
  narrow.addEventListener('change', placeTools);

  // Desktop: a bar above the search box with the way back and the Import / Export menus. The menus
  // hold the same panels the side panel shows on narrow screens (one element each, moved).
  const bar = h(`
    <div class="plan-bar">
      <a class="btn small back" href="${esc(APP_URL)}">‹ Main menu</a>
      <div class="menu" data-menu="import"><button class="btn small" aria-haspopup="true" aria-expanded="false">Import ▾</button><div class="menu-panel hidden"></div></div>
      <div class="menu" data-menu="export"><button class="btn small" aria-haspopup="true" aria-expanded="false">Export ▾</button><div class="menu-panel hidden"></div></div>
      <span class="save-state small"></span>
    </div>`);
  $('#planmap').append(bar);
  const menus = [...bar.querySelectorAll('.menu')];
  function closeMenus(except = null) {
    for (const m of menus) if (m !== except) {
      m.querySelector('.menu-panel').classList.add('hidden');
      m.querySelector('button').setAttribute('aria-expanded', 'false');
    }
  }
  function toggleMenu(m, open) {
    closeMenus(m);
    const panel = m.querySelector('.menu-panel');
    open ??= panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !open);
    m.querySelector('button').setAttribute('aria-expanded', String(open));
    if (open && m.dataset.menu === 'import') refreshDeviceTrips();
  }
  for (const m of menus) m.querySelector('button').onclick = () => toggleMenu(m);
  document.addEventListener('mousedown', (ev) => {
    if (!ev.target.closest('.plan-bar .menu') && !ev.target.closest('.maplibregl-popup')) closeMenus();
  });
  const placeMenus = () => {
    for (const k of ['import', 'export']) {
      const box = shell.querySelector(`.box-${k}`);
      if (narrow.matches) shell.querySelector(`.slot[data-slot=${k}]`).append(box);
      else bar.querySelector(`.menu[data-menu=${k}] .menu-panel`).append(box);
    }
    closeMenus();
  };
  placeMenus();
  narrow.addEventListener('change', placeMenus);
  const selBar = h('<div class="sel-bar hidden"><span></span><button class="btn small danger" data-x="del-sel">Delete</button><button class="btn small" data-x="desel">Done</button></div>');
  $('#planmap').append(selBar);
  const onZoom = () => zoomHint.classList.toggle('hidden', map.getZoom() >= 12 || plan.lines.some((l) => l.pts.length));
  map.on('zoomend', onZoom);
  onZoom();
  await new Promise((r) => map.once('load', r));
  window.__ssmPlanner = { map, get plan() { return plan; }, legs: () => legCache };

  map.addSource('plan-legs', { type: 'geojson', data: EMPTY });
  map.addSource('plan-pts', { type: 'geojson', data: EMPTY });
  map.addSource('plan-wpts', { type: 'geojson', data: EMPTY });
  map.addSource('plan-hover', { type: 'geojson', data: EMPTY });
  const add = (l) => map.addLayer(l);
  const lineLayout = { 'line-cap': 'round', 'line-join': 'round' };
  const straight = ['!=', ['get', 'kind'], 'trail'];
  // Where a line goes over ground it already covered (out-and-back, the stem of a key-shaped
  // route), each pass is drawn beside the other, on its right, like the two lanes of a road;
  // arrows along every line show which way it goes.
  const REP_OFF = 3.5;
  const rep = ['==', ['get', 'rep'], 1];
  const width = (normal, inactive) => ['case', rep, 3, ['get', 'active'], normal, inactive];
  add({ id: 'plan-legs-casing', type: 'line', source: 'plan-legs', layout: lineLayout, paint: { 'line-color': ['case', ['get', 'active'], C.forest, C.parchment], 'line-width': ['case', rep, 6.5, ['get', 'active'], 8, 6], 'line-offset': ['case', rep, REP_OFF, 0], 'line-opacity': 0.85 } });
  add({ id: 'plan-legs', type: 'line', source: 'plan-legs', filter: ['!', straight], layout: lineLayout, paint: { 'line-color': ['get', 'color'], 'line-width': width(4.5, 3.5), 'line-offset': ['case', rep, REP_OFF, 0] } });
  // Butt caps: round caps would fill the gaps between dashes.
  add({ id: 'plan-legs-straight', type: 'line', source: 'plan-legs', filter: straight, layout: { 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': width(4.5, 3.5), 'line-offset': ['case', rep, REP_OFF, 0], 'line-dasharray': [2, 1.5], 'line-opacity': ['case', ['==', ['get', 'kind'], 'pending'], 0.5, 1] } });
  map.addImage('plan-arrow', arrowImage(), { sdf: true });
  add({
    id: 'plan-arrows', type: 'symbol', source: 'plan-legs', minzoom: 11, filter: ['!=', ['get', 'kind'], 'pending'],
    layout: {
      'symbol-placement': 'line', 'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 11, 70, 16, 110],
      'icon-image': 'plan-arrow', 'icon-size': ['case', rep, 0.6, ['get', 'active'], 0.8, 0.65],
      'icon-offset': ['case', rep, ['literal', [0, REP_OFF / 0.6]], ['literal', [0, 0]]],
      'icon-rotation-alignment': 'map', 'icon-keep-upright': false, 'icon-allow-overlap': true, 'icon-ignore-placement': true,
    },
    paint: { 'icon-color': ['get', 'color'], 'icon-halo-color': ['case', ['get', 'active'], C.forest, C.parchment], 'icon-halo-width': 1.5 },
  });
  add({ id: 'plan-legs-hit', type: 'line', source: 'plan-legs', paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': 16 } });
  add({ id: 'plan-wpts', type: 'circle', source: 'plan-wpts', paint: { 'circle-radius': ['case', ['get', 'sel'], 9, 7], 'circle-color': '#d9381e', 'circle-stroke-color': ['case', ['get', 'sel'], C.gold, C.parchment], 'circle-stroke-width': ['case', ['get', 'sel'], 3.5, 2] } });
  add({
    id: 'plan-wpts-label', type: 'symbol', source: 'plan-wpts', filter: ['!=', ['get', 'name'], ''],
    layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Medium'], 'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true },
    paint: { 'text-color': C.forest, 'text-halo-color': C.parchment, 'text-halo-width': 1.5 },
  });
  add({
    id: 'plan-pts', type: 'circle', source: 'plan-pts',
    paint: {
      'circle-radius': ['match', ['get', 'role'], 'mid', 5, 8],
      'circle-color': ['match', ['get', 'role'], 'start', C.forest, 'end', C.ember, '#F4EFE2'],
      'circle-stroke-color': ['case', ['get', 'sel'], C.gold, ['match', ['get', 'role'], 'mid', C.forest, C.parchment]],
      'circle-stroke-width': ['case', ['get', 'sel'], 4, 2],
    },
  });
  add({ id: 'plan-hover', type: 'circle', source: 'plan-hover', paint: { 'circle-radius': 6, 'circle-color': C.forest, 'circle-stroke-color': C.parchment, 'circle-stroke-width': 2 } });

  // ---- legs: routed in the background, cached by key ----------------------------------------
  const legCache = new Map(); // key -> {coords, kind, reason?} once done
  const legJobs = new Map(); // key -> Promise
  let dragging = null;

  async function computeLeg(a, b) {
    let r = null;
    if (b.snap && trails) {
      const net = await trails.linesIn(P.legBbox(a.c, b.c), b.snap === 'r');
      r = net ? P.routeLeg(net, a.c, b.c) : { coords: densify([a.c, b.c], P.DENSIFY_M), kind: 'straight', reason: 'long' };
    } else r = { coords: densify([a.c.slice(), b.c.slice()], P.DENSIFY_M), kind: 'straight' };
    for (const c of r.coords) {
      const e = await sampler.elevation(c[0], c[1]);
      if (e != null) c[2] = e;
    }
    return r;
  }
  function ensureLegs() {
    if (dragging) return;
    for (const l of plan.lines)
      for (const leg of P.legsOf(l)) {
        if (legCache.has(leg.key) || legJobs.has(leg.key)) continue;
        const job = computeLeg(leg.a, leg.b)
          .catch((e) => {
            console.warn('leg', e);
            return { coords: densify([leg.a.c, leg.b.c], P.DENSIFY_M), kind: 'straight', reason: 'error' };
          })
          .then((r) => {
            legCache.set(leg.key, r);
            legJobs.delete(leg.key);
            scheduleRender();
            return r;
          });
        legJobs.set(leg.key, job);
      }
  }
  const legOf = (leg) => legCache.get(leg.key) || { coords: [leg.a.c, leg.b.c], kind: 'pending' };
  /** Full coordinates of a line, or null while a leg is still being routed. */
  function coordsOf(line) {
    const legs = P.legsOf(line);
    if (!legs.length || legs.some((g) => !legCache.has(g.key))) return null;
    return P.joinLegs(legs.map((g) => legCache.get(g.key).coords));
  }
  /** repeatedSegments() of a fully routed line (cached on its legs), or null while routing. */
  const repeatCache = new Map(); // line id -> {key, value}
  function repeatsOf(line) {
    const coords = coordsOf(line);
    if (!coords) return null;
    const key = P.legsOf(line).map((g) => g.key).join('|');
    const hit = repeatCache.get(line.id);
    if (hit?.key === key) return hit.value;
    const value = P.repeatedSegments(coords);
    repeatCache.set(line.id, { key, value });
    return value;
  }
  async function settled() {
    ensureLegs();
    while (legJobs.size) await Promise.all([...legJobs.values()]);
  }

  // ---- rendering -----------------------------------------------------------------------------
  let raf = 0;
  function scheduleRender() {
    if (!raf) raf = requestAnimationFrame(() => {
      raf = 0;
      renderMap();
      renderStats();
      renderLineStats();
    });
  }
  function renderMap() {
    onZoom();
    const legs = [];
    for (const l of plan.lines) {
      const gs = P.legsOf(l);
      const rs = gs.map(legOf);
      const seg = repeatsOf(l)?.seg;
      const parts = seg ? P.splitLegsByRepeat(rs.map((r) => r.coords), seg) : rs.map((r, leg) => ({ leg, rep: 0, coords: r.coords }));
      for (const { leg, rep, coords } of parts)
        legs.push({ type: 'Feature', properties: { line: l.id, i: gs[leg].i, color: l.color, kind: rs[leg].kind, rep, active: l.id === plan.active }, geometry: { type: 'LineString', coordinates: coords } });
    }
    map.getSource('plan-legs').setData({ type: 'FeatureCollection', features: legs });
    const al = P.activeLine(plan);
    const n = al?.pts.length ?? 0;
    map.getSource('plan-pts').setData({
      type: 'FeatureCollection',
      features: (al?.pts || []).map((p, i) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: p.c },
        properties: { i, role: i === 0 ? 'start' : i === n - 1 ? 'end' : 'mid', sel: sel?.kind === 'pt' && sel.i === i },
      })),
    });
    map.getSource('plan-wpts').setData({
      type: 'FeatureCollection',
      features: plan.points.map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: p.c }, properties: { id: p.id, name: p.name, sel: sel?.kind === 'wpt' && sel.id === p.id } })),
    });
    const selW = sel?.kind === 'wpt' && plan.points.find((p) => p.id === sel.id);
    const selOk = (sel?.kind === 'pt' && al?.pts[sel.i]) || selW;
    selBar.classList.toggle('hidden', !selOk);
    if (selOk) selBar.querySelector('span').textContent = selW ? (selW.name || 'Waypoint') : `Point ${sel.i + 1} of ${n}`;
    shell.querySelector('[data-x=undo]').disabled = !history.canUndo;
    shell.querySelector('[data-x=redo]').disabled = !history.canRedo;
    shell.querySelector('[data-x=reverse]').disabled = !al || al.pts.length < 2;
  }

  const units = () => prefs.units;
  function lineSummary(coords) {
    const p = profile(coords);
    return { p, tobler: toblerTime(coords, prefs.pace), naismith: naismithTime(coords, prefs) };
  }
  function renderStats() {
    const al = P.activeLine(plan);
    const statsEl = $('.sum .stats');
    const canvas = $('.sum canvas');
    const note = $('.legs-note');
    if (!al || al.pts.length < 2) {
      statsEl.innerHTML = '';
      canvas.classList.add('hidden');
      note.textContent = al ? 'Click the map to add points to this line.' : 'Click the map to start a route.';
      return;
    }
    const coords = coordsOf(al);
    if (!coords) {
      note.textContent = 'Routing…';
      return;
    }
    const s = lineSummary(coords);
    statsEl.innerHTML = `
      <div><b>${formatDistance(s.p.length, units())}</b><span>distance</span></div>
      <div><b>↑ ${formatElevation(s.p.gain, units())}</b><span>gain</span></div>
      <div><b>↓ ${formatElevation(s.p.loss, units())}</b><span>loss</span></div>
      <div><b>${formatDuration(s.tobler)}</b><span>Tobler ×${prefs.pace}</span></div>
      <div><b>${formatDuration(s.naismith)}</b><span>Naismith</span></div>
      <div><b>${formatElevation(s.p.min, units())}–${formatElevation(s.p.max, units())}</b><span>range</span></div>`;
    canvas.classList.remove('hidden');
    drawProfile(canvas, s.p, units(), (i) => {
      map.getSource('plan-hover').setData(i == null ? EMPTY : { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: coords[i] } });
    });
    const legs = P.legsOf(al).map((g) => legCache.get(g.key));
    const off = legs.filter((r) => r.kind === 'straight').length;
    const failed = legs.filter((r) => r.reason === 'nopath' || r.reason === 'far' || r.reason === 'long' || r.reason === 'error').length;
    const repeated = repeatsOf(al)?.length || 0;
    const loop = P.loopDirection(coords, { repeatedM: repeated });
    note.textContent = [
      loop ? `Loop, ${loop} (arrows show the way).` : '',
      repeated ? `${formatDistance(repeated / 2, units())} is walked twice, out and back (drawn as two side-by-side lines, one each way).` : '',
      off ? `${off} of ${legs.length} legs off-trail (dashed).` : '',
      failed ? `${failed} couldn’t follow trails (no trail near a point, trails don’t connect, or too long a leg) and go straight.` : '',
    ].filter(Boolean).join(' ');
  }
  function renderLineStats() {
    for (const li of shell.querySelectorAll('.lines li')) {
      const l = plan.lines.find((x) => x.id === li.dataset.id);
      const coords = l && l.pts.length >= 2 ? coordsOf(l) : null;
      li.querySelector('.meta').textContent = !l || l.pts.length < 2 ? `${l?.pts.length ?? 0} point${l?.pts.length === 1 ? '' : 's'}`
        : coords ? (({ p, tobler }) => `${formatDistance(p.length, units())} · ↑ ${formatElevation(p.gain, units())} · ${formatDuration(tobler)}`)(lineSummary(coords)) : 'routing…';
    }
  }
  function renderLists() {
    form.tripName.value = plan.name;
    $('.lines').innerHTML = plan.lines.map((l) => `
      <li data-id="${esc(l.id)}" class="${l.id === plan.active ? 'active' : ''}">
        <input type="color" value="${esc(l.color)}" aria-label="Color">
        <div class="grow"><input type="text" class="name" value="${esc(l.name)}" aria-label="Line name"><span class="meta muted small"></span></div>
        <button class="btn small" data-x="del-line" aria-label="Delete line" title="Delete line">✕</button>
      </li>`).join('');
    $('.wpts').innerHTML = plan.points.map((p) => `
      <li data-id="${esc(p.id)}" class="${sel?.kind === 'wpt' && sel.id === p.id ? 'active' : ''}">
        <span class="dot"></span>
        <div class="grow"><input type="text" class="name" value="${esc(p.name)}" placeholder="Name" aria-label="Waypoint name">
          <textarea class="desc" rows="1" maxlength="${DESC_MAX}" placeholder="Note (optional, ${DESC_MAX} characters)" aria-label="Waypoint note">${esc(p.description || '')}</textarea></div>
        <button class="btn small" data-x="del-wpt" aria-label="Delete waypoint" title="Delete waypoint">✕</button>
      </li>`).join('');
    $('.wpts-empty').classList.toggle('hidden', plan.points.length > 0);
  }
  function renderAll() {
    renderLists();
    renderMap();
    renderStats();
    renderLineStats();
    ensureLegs();
  }

  // ---- changes -------------------------------------------------------------------------------
  /** After every edit: CACHE the draft in this browser, and note that the FILE is now behind. */
  function save() {
    cacheOk = cache.saveDraft(plan);
    file.touch();
    $('.link-out').classList.add('hidden'); // a link made earlier no longer matches
    renderSaveState();
  }
  const hasContent = () => plan.lines.some((l) => l.pts.length) || plan.points.length > 0;
  const timeOf = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  /** Which storage holds the plan right now, in the bar (desktop) and the side panel (narrow). */
  function renderSaveState() {
    let txt = '';
    let warn = false;
    if (!cacheOk) {
      txt = 'This browser refused to cache the draft. Save a GeoJSON file now.';
      warn = true;
    } else if (file.dirty && hasContent()) {
      txt = file.name ? `Unsaved changes to ${file.name} · kept only in this browser’s cache` : 'Not saved to a file · kept only in this browser’s cache';
      warn = true;
    } else if (file.name && file.state.savedAt) {
      txt = `${canWriteFiles ? 'Saved to' : 'Downloaded'} ${file.name} · ${timeOf(file.state.savedAt)}`;
    } else if (file.name) txt = `Opened ${file.name}`;
    for (const el of shell.querySelectorAll('.save-state')) {
      el.textContent = txt;
      el.classList.toggle('warn', warn);
      el.title = warn ? 'The browser cache can be cleared without warning. Ctrl+S saves the GeoJSON file, your lasting copy.' : '';
    }
    const where = $('.save-where');
    if (where) where.textContent = canWriteFiles
      ? `Writes a GeoJSON file on your computer: the lasting copy, which opens here, in the app and in CalTopo. The first save asks where; after that Ctrl+S (Cmd+S) overwrites ${file.name ? file.name : 'that file'}. Your draft is also cached in this browser after every change, but that cache can be cleared.`
      : 'Downloads a GeoJSON file: the lasting copy, which opens here, in the app and in CalTopo. This browser can’t overwrite a file, so each save downloads a new copy. Your draft is also cached in this browser after every change, but that cache can be cleared.';
    const up = $('[data-x=update-trip]');
    up.classList.toggle('hidden', !plan.deviceTrip);
    if (plan.deviceTrip) up.textContent = `Update “${plan.deviceTripName || 'trip'}” on this device`;
  }
  /** Every edit goes through here: undo snapshot, change, save, redraw. */
  function commit(fn) {
    history.push(plan);
    fn();
    save();
    renderAll();
  }
  function restore(state) {
    if (!state) return;
    plan = state;
    sel = null;
    save();
    renderAll();
  }
  const undo = () => restore(history.undo(plan));
  const redo = () => restore(history.redo(plan));

  /** Where a click at screen point `pt` lands: on a nearby drawn trail when snapping. */
  const roadLayers = map.getStyle().layers.filter((l) => /^roads_(tunnels_|bridges_)?(minor|minor_service|major|link)$/.test(l.id)).map((l) => l.id);
  function snapPos(point, lngLat, snap) {
    if (!snap || !map.getLayer('trails-line')) return [lngLat.lng, lngLat.lat];
    const layers = ['trails-line', ...(snap === 'r' ? roadLayers : [])];
    const feats = map.queryRenderedFeatures([[point.x - SNAP_PX, point.y - SNAP_PX], [point.x + SNAP_PX, point.y + SNAP_PX]], { layers })
      .filter((f) => f.layer.id === 'trails-line' || isWalkableRoad(f.properties));
    let best = null;
    for (const f of feats) {
      const g = f.geometry;
      const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      for (const part of parts) {
        const px = part.map((c) => map.project(c));
        for (let k = 1; k < px.length; k++) {
          const a = px[k - 1];
          const b = px[k];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const L = dx * dx + dy * dy;
          const t = L ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / L)) : 0;
          const x = a.x + t * dx;
          const y = a.y + t * dy;
          const d = (x - point.x) ** 2 + (y - point.y) ** 2;
          if (d <= SNAP_PX * SNAP_PX && (!best || d < best.d)) best = { d, x, y };
        }
      }
    }
    if (!best) return [lngLat.lng, lngLat.lat];
    const ll = map.unproject([best.x, best.y]);
    return [ll.lng, ll.lat];
  }
  // How the leg into a new point goes: the Follow setting, or the other way with Shift.
  const snapOn = (ev) => {
    const v = followValue(prefs.follow);
    return ev?.shiftKey ? (v ? false : true) : v;
  };

  let lastTouch = 0; // fingers get a bigger target than the mouse
  function hitTest(point) {
    const r = Date.now() - lastTouch < 1000 ? 16 : 6;
    const box = [[point.x - r, point.y - r], [point.x + r, point.y + r]];
    const f = map.queryRenderedFeatures(box, { layers: ['plan-wpts', 'plan-pts', 'plan-legs-hit'] });
    const w = f.find((x) => x.layer.id === 'plan-wpts');
    if (w) return { kind: 'wpt', id: w.properties.id };
    const p = f.find((x) => x.layer.id === 'plan-pts');
    if (p) return { kind: 'pt', i: p.properties.i };
    const active = f.find((x) => x.layer.id === 'plan-legs-hit' && x.properties.line === plan.active);
    if (active) return { kind: 'leg', line: active.properties.line, i: active.properties.i };
    const other = f.find((x) => x.layer.id === 'plan-legs-hit');
    if (other) return { kind: 'leg', line: other.properties.line, i: other.properties.i };
    return null;
  }

  function addWaypoint(c, name = '') {
    const w = { id: P.newId('w'), name, c };
    commit(() => plan.points.push(w));
    sel = { kind: 'wpt', id: w.id };
    renderLists();
    renderMap();
    if (!narrow.matches) shell.querySelector(`.wpts li[data-id="${w.id}"] input.name`)?.focus();
  }
  function deleteSel() {
    if (sel?.kind === 'pt') {
      const al = P.activeLine(plan);
      const i = sel.i;
      sel = null;
      if (al && al.pts[i]) commit(() => al.pts.splice(i, 1));
    } else if (sel?.kind === 'wpt') {
      const id = sel.id;
      sel = null;
      commit(() => (plan.points = plan.points.filter((p) => p.id !== id)));
    }
  }

  // ---- map input -----------------------------------------------------------------------------
  map.on('click', (e) => {
    if (opening) return;
    const hit = hitTest(e.point);
    if (hit?.kind === 'wpt') {
      sel = { kind: 'wpt', id: hit.id };
      renderLists();
      renderMap();
      return;
    }
    if (hit?.kind === 'pt') {
      sel = { kind: 'pt', i: hit.i };
      renderMap();
      return;
    }
    if (hit?.kind === 'leg' && mode === 'route') {
      if (hit.line !== plan.active) {
        plan.active = hit.line;
        sel = null;
        save();
        renderAll();
        return;
      }
      // Insert a point into this leg; it keeps the leg's way of going (trail or straight).
      const al = P.activeLine(plan);
      const c = snapPos(e.point, e.lngLat, al.pts[hit.i].snap);
      commit(() => al.pts.splice(hit.i, 0, P.pt(c, al.pts[hit.i].snap)));
      sel = { kind: 'pt', i: hit.i };
      renderMap();
      return;
    }
    if (mode === 'waypoint') return addWaypoint(snapPos(e.point, e.lngLat, false).map((v) => Math.round(v * 1e6) / 1e6));
    const snap = snapOn(e.originalEvent);
    const c = snapPos(e.point, e.lngLat, snap);
    commit(() => {
      const al = P.activeLine(plan) || P.addLine(plan);
      al.pts.push(P.pt(c, snap));
      sel = { kind: 'pt', i: al.pts.length - 1 };
    });
  });

  map.on('mousedown', (e) => {
    if (opening || e.originalEvent.button !== 0) return;
    const hit = hitTest(e.point);
    if (!hit || hit.kind === 'leg') return;
    e.preventDefault(); // no map panning: this drag moves the point
    dragging = { ...hit, before: JSON.parse(JSON.stringify(plan)), start: e.point, moved: false, shift: e.originalEvent.shiftKey };
  });
  // Touch: a finger that starts on a point drags it; anywhere else it pans the map as usual.
  map.on('touchstart', (e) => {
    lastTouch = Date.now();
    if (opening || e.points.length !== 1) return;
    const hit = hitTest(e.point);
    if (!hit || hit.kind === 'leg') return;
    e.preventDefault();
    dragging = { ...hit, before: JSON.parse(JSON.stringify(plan)), start: e.point, moved: false, shift: false };
  });
  map.on('touchmove', (e) => {
    lastTouch = Date.now();
    if (dragging) moveDrag(e);
  });
  map.on('touchend', () => {
    lastTouch = Date.now();
    endDrag();
  });
  map.on('touchcancel', () => endDrag());
  map.on('mousemove', (e) => {
    if (!dragging) {
      if (Date.now() - lastTouch < 1000) return;
      const hit = hitTest(e.point);
      map.getCanvas().style.cursor = hit ? (hit.kind === 'leg' ? 'copy' : 'move') : 'crosshair';
      return;
    }
    moveDrag(e);
  });
  function moveDrag(e) {
    if (!dragging.moved && Math.hypot(e.point.x - dragging.start.x, e.point.y - dragging.start.y) < 3) return;
    dragging.moved = true;
    if (dragging.kind === 'pt') {
      const al = P.activeLine(plan);
      const p = al.pts[dragging.i];
      const ll = snapPos(e.point, e.lngLat, dragging.shift ? !p.snap : p.snap);
      al.pts[dragging.i] = P.pt(ll, p.snap);
    } else {
      const w = plan.points.find((x) => x.id === dragging.id);
      if (w) w.c = [e.lngLat.lng, e.lngLat.lat].map((v) => Math.round(v * 1e6) / 1e6);
    }
    renderMap();
  }
  const endDrag = () => {
    if (!dragging) return;
    const d = dragging;
    dragging = null;
    if (!d.moved) return;
    history.push(d.before);
    sel = d.kind === 'pt' ? { kind: 'pt', i: d.i } : { kind: 'wpt', id: d.id };
    save();
    renderAll();
  };
  map.on('mouseup', endDrag);
  window.addEventListener('mouseup', endDrag);
  map.on('contextmenu', (e) => {
    if (opening) return;
    const hit = hitTest(e.point);
    if (!hit || hit.kind === 'leg') return;
    e.preventDefault();
    sel = hit;
    deleteSel();
  });
  map.getCanvas().addEventListener('contextmenu', (ev) => ev.preventDefault());

  const typing = (el) => el && (el.tagName === 'INPUT' && !['radio', 'checkbox', 'range', 'color'].includes(el.type) || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
  const onKey = (ev) => {
    const mod = ev.ctrlKey || ev.metaKey;
    const k = ev.key.toLowerCase();
    // Ctrl+S / Cmd+S saves the GeoJSON file (also while typing); the browser's "Save page" never opens.
    if (mod && !ev.altKey && k === 's') {
      ev.preventDefault();
      if (!ev.repeat) saveFile({ as: ev.shiftKey });
      return;
    }
    if (mod && !ev.altKey && !ev.shiftKey && k === 'o') {
      ev.preventDefault();
      openFile();
      return;
    }
    if (opening || typing(document.activeElement)) return;
    if (mod && k === 'z') {
      ev.preventDefault();
      ev.shiftKey ? redo() : undo();
    } else if (mod && k === 'y') {
      ev.preventDefault();
      redo();
    } else if (!mod && (ev.key === 'Delete' || ev.key === 'Backspace') && sel) {
      ev.preventDefault();
      deleteSel();
    } else if (ev.key === 'Escape') {
      closeMenus();
      sel = null;
      renderLists();
      renderMap();
    } else if (!mod && (k === 'w' || k === 'r')) setMode(k === 'w' ? 'waypoint' : 'route');
  };
  window.addEventListener('keydown', onKey);

  function setMode(m) {
    mode = m;
    shell.querySelector(`[name=mode][value=${m}]`).checked = true;
  }

  // ---- place search ----------------------------------------------------------------------------
  // One box: coordinates and map links are read here (offline); anything else is a place name
  // sent to the geocoder on Enter only (its policy forbids search-as-you-type).
  const search = h(`
    <div class="plan-search" role="search">
      <form><input type="search" name="q" placeholder="Search a place, coordinates or map link" aria-label="Search a place, coordinates or map link" autocomplete="off" spellcheck="false" enterkeyhint="search"></form>
      <div class="search-out hidden"><p class="search-msg hidden"></p><ul class="search-results" role="listbox"></ul><p class="search-attr muted hidden"></p></div>
    </div>`);
  $('#planmap').append(search);
  const sInput = search.querySelector('input');
  const sOut = search.querySelector('.search-out');
  const sMsg = search.querySelector('.search-msg');
  const sList = search.querySelector('.search-results');
  const sAttr = search.querySelector('.search-attr');
  sAttr.innerHTML = GEOCODER_ATTRIBUTION;
  let hits = [];
  let hiIdx = -1;
  let searchSeq = 0;
  let pin = null;

  function showResults({ list = [], msg = '', attr = false } = {}) {
    hits = list;
    hiIdx = list.length ? 0 : -1;
    sMsg.textContent = msg;
    sMsg.classList.toggle('hidden', !msg);
    sAttr.classList.toggle('hidden', !attr || !list.length);
    sList.innerHTML = '';
    list.forEach((r, i) => {
      const li = h(`<li role="option"><button type="button"><span class="lbl"></span><span class="muted note"></span></button></li>`);
      li.querySelector('.lbl').textContent = r.label;
      li.querySelector('.note').textContent = r.note || '';
      li.querySelector('button').onclick = () => choose(i, true);
      sList.append(li);
    });
    sOut.classList.toggle('hidden', !msg && !list.length);
    markHi();
  }
  const markHi = () => [...sList.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === hiIdx)));
  function clearPin() {
    pin?.remove();
    pin = null;
  }
  function clearSearch() {
    searchSeq++;
    showResults();
    clearPin();
  }

  /** Show a result: move the map there and put a pin with what to do at that spot. */
  function choose(i, collapse = false) {
    const r = hits[i];
    if (!r) return;
    hiIdx = i;
    markHi();
    clearPin();
    if (sel) {
      sel = null;
      renderLists();
      renderMap();
    }
    if (collapse || narrow.matches) sOut.classList.add('hidden'); // small maps: tap the box to see the list again
    // Keep the pin and its card clear of the search box and its results.
    const top = search.offsetTop + search.offsetHeight + 150;
    if (r.bbox && (r.bbox[2] - r.bbox[0] > 0.002 || r.bbox[3] - r.bbox[1] > 0.002)) map.fitBounds([[r.bbox[0], r.bbox[1]], [r.bbox[2], r.bbox[3]]], { padding: { top, bottom: 40, left: 40, right: 40 }, maxZoom: 15, duration: 800 });
    else map.flyTo({ center: r.c, zoom: r.zoom ?? Math.max(map.getZoom(), 14), offset: [0, Math.max(0, top - map.getContainer().clientHeight / 2 + 40)], duration: 800 });
    const al = P.activeLine(plan);
    const card = h(`
      <div class="pin-card">
        <b class="pin-name"></b>
        <span class="muted pin-coords"></span>
        <p class="muted pin-warn hidden"></p>
        <div class="row">
          <button class="btn small" data-a="start">Start route here</button>
          ${al?.pts.length ? '<button class="btn small" data-a="extend"></button>' : ''}
          <button class="btn small" data-a="wpt">Add waypoint</button>
        </div>
      </div>`);
    card.querySelector('.pin-name').textContent = r.name || r.label;
    card.querySelector('.pin-coords').textContent = r.name ? `${r.c[1].toFixed(5)}, ${r.c[0].toFixed(5)}` : r.note || '';
    if (al?.pts.length) card.querySelector('[data-a=extend]').textContent = `Add to ${al.name || 'line'}`;
    // Primary action follows the click mode, like a click on the map would.
    card.querySelector(mode === 'waypoint' ? '[data-a=wpt]' : al?.pts.length ? '[data-a=extend]' : '[data-a=start]').classList.add('primary');
    if (region?.bbox && !inside(region.bbox, r.c)) {
      const w = card.querySelector('.pin-warn');
      w.textContent = 'Outside the basemap region: terrain only here, and lines can’t follow trails.';
      w.classList.remove('hidden');
    }
    const c = r.c.slice(0, 2);
    card.querySelector('[data-a=start]').onclick = () => {
      commit(() => {
        let line = P.activeLine(plan);
        if (!line || line.pts.length) line = P.addLine(plan);
        line.pts.push(P.pt(c, snapOn()));
        sel = { kind: 'pt', i: 0 };
      });
      clearSearch();
      sInput.value = '';
    };
    card.querySelector('[data-a=extend]')?.addEventListener('click', () => {
      commit(() => {
        const line = P.activeLine(plan);
        line.pts.push(P.pt(c, snapOn()));
        sel = { kind: 'pt', i: line.pts.length - 1 };
      });
      clearSearch();
      sInput.value = '';
    });
    card.querySelector('[data-a=wpt]').onclick = () => {
      clearSearch();
      sInput.value = '';
      addWaypoint(c, (r.name || '').slice(0, 60));
    };
    const popup = new maplibregl.Popup({ closeOnClick: false, focusAfterOpen: false, offset: 38, maxWidth: '300px', className: 'search-pop' }).setDOMContent(card);
    popup.on('close', () => {
      if (pin?.getPopup() === popup) clearPin();
    });
    pin = new maplibregl.Marker({ color: C.ember }).setLngLat(c).setPopup(popup).addTo(map);
    pin.togglePopup();
  }

  async function runSearch() {
    const seq = ++searchSeq;
    const ctr = map.getCenter();
    const r = parseQuery(sInput.value, { center: [ctr.lng, ctr.lat] });
    if (r.kind === 'empty') return clearSearch();
    if (r.kind === 'error') return showResults({ msg: r.message });
    if (r.kind === 'hits') {
      showResults({ list: r.hits, msg: r.hits.length > 1 ? 'Coordinates can be read two ways. The first is the usual order.' : '' });
      return choose(0, r.hits.length === 1);
    }
    const url = appSettings().geocoderUrl;
    if (!url) return showResults({ msg: 'Place-name search is turned off. Coordinates and map links still work.' });
    if (navigator.onLine === false) return showResults({ msg: 'Place-name search needs an internet connection. Coordinates and map links work offline.' });
    showResults({ msg: 'Searching…' });
    const b = map.getBounds();
    try {
      let list = await geocode(r.q, { url, viewbox: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], lang: navigator.language || '' });
      if (seq !== searchSeq) return;
      if (r.plus) list = list.length ? [{ ...recoverPlus(r.plus, list[0].c), note: `near ${list[0].name || r.q}` }] : [];
      if (!list.length) return showResults({ msg: `No places found for “${r.q}”.` });
      showResults({ list, attr: !r.plus });
      choose(0, list.length === 1);
    } catch (e) {
      if (seq !== searchSeq) return;
      showResults({ msg: e instanceof TypeError ? 'Place-name search needs an internet connection. Coordinates and map links work offline.' : e.message });
    }
  }
  let lastQuery = null;
  search.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    if (sInput.value === lastQuery && hits.length) return; // already showing these results
    lastQuery = sInput.value;
    runSearch();
  };
  sInput.addEventListener('keydown', (e) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length > 1) {
      e.preventDefault();
      choose((hiIdx + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      sInput.value = '';
      lastQuery = null;
      clearSearch();
      sInput.blur();
    }
  });
  // Results fold away while you work on the map, and come back when the box is focused.
  const fold = () => sOut.classList.add('hidden');
  map.on('mousedown', fold);
  map.on('touchstart', fold);
  const unfold = () => sOut.classList.toggle('hidden', !hits.length && sMsg.classList.contains('hidden'));
  sInput.addEventListener('focus', unfold);
  sInput.addEventListener('click', unfold);
  sInput.addEventListener('input', () => {
    if (!sInput.value.trim()) {
      lastQuery = null;
      clearSearch();
    }
  });

  // ---- side panel input ----------------------------------------------------------------------
  shell.querySelectorAll('[name=mode]').forEach((r) => (r.onchange = () => setMode(r.value)));
  $('[data-x=undo]').onclick = undo;
  selBar.querySelector('[data-x=del-sel]').onclick = deleteSel;
  selBar.querySelector('[data-x=desel]').onclick = () => {
    sel = null;
    renderLists();
    renderMap();
  };
  $('[data-x=redo]').onclick = redo;
  $('[data-x=reverse]').onclick = () => {
    const al = P.activeLine(plan);
    if (!al || al.pts.length < 2) return;
    // The way into each point moves with the leg: leg i+1 of the reversed line is leg n-1-i.
    commit(() => {
      const pts = al.pts;
      const n = pts.length;
      al.pts = pts.map((_, i) => ({ c: pts[n - 1 - i].c, snap: i === 0 ? pts[0].snap : pts[n - i].snap }));
    });
  };
  $('[data-x=newline]').onclick = () => {
    commit(() => P.addLine(plan));
    sel = null;
    setMode('route');
  };

  // Text fields: one undo step per edit, taken when the field gets focus.
  let before = null;
  shell.addEventListener('focusin', (ev) => {
    if (ev.target.matches('input.name, textarea.desc, [name=tripName], input[type=color]')) before = JSON.parse(JSON.stringify(plan));
  });
  const recordEdit = () => {
    if (before) history.push(before);
    before = JSON.parse(JSON.stringify(plan));
    save();
    renderMap();
  };
  form.tripName.oninput = () => (plan.name = form.tripName.value);
  form.tripName.onchange = recordEdit;
  for (const list of [$('.lines'), $('.wpts')]) {
    list.addEventListener('input', (ev) => {
      const li = ev.target.closest('li');
      if (!li) return;
      if (list.classList.contains('lines')) {
        const l = plan.lines.find((x) => x.id === li.dataset.id);
        if (ev.target.type === 'color') l.color = ev.target.value;
        else l.name = ev.target.value;
      } else {
        const w = plan.points.find((x) => x.id === li.dataset.id);
        if (ev.target.classList.contains('desc')) w.description = ev.target.value;
        else w.name = ev.target.value;
      }
      renderMap();
    });
    list.addEventListener('change', recordEdit);
    list.addEventListener('click', (ev) => {
      const li = ev.target.closest('li');
      if (!li) return;
      const id = li.dataset.id;
      const x = ev.target.closest('[data-x]')?.dataset.x;
      if (x === 'del-line') {
        commit(() => {
          plan.lines = plan.lines.filter((l) => l.id !== id);
          if (plan.active === id) plan.active = plan.lines.at(-1)?.id ?? null;
        });
        sel = null;
      } else if (x === 'del-wpt') {
        sel = null;
        commit(() => (plan.points = plan.points.filter((p) => p.id !== id)));
      } else if (list.classList.contains('lines') && plan.active !== id) {
        plan.active = id;
        sel = null;
        save();
        renderAll();
        li.querySelector('input.name')?.focus();
      } else if (list.classList.contains('wpts')) {
        sel = { kind: 'wpt', id };
        renderMap();
        const w = plan.points.find((p) => p.id === id);
        if (w && !['INPUT', 'TEXTAREA'].includes(ev.target.tagName)) map.easeTo({ center: w.c });
      }
    });
  }

  shell.querySelectorAll('[name=follow]').forEach((r) => (r.onchange = () => {
    prefs.follow = r.value;
    savePrefs();
  }));
  const exportPrefs = () => {
    prefs.margin = Number(form.margin.value);
    prefs.basemapZoom = Number(form.basemapZoom.value);
    prefs.terrainZoom = Number(form.terrainZoom.value);
    prefs.trails = form.trails.checked;
    $('[data-o=margin]').textContent = `${prefs.margin} km`;
    $('.link-out').classList.add('hidden');
    savePrefs();
  };
  for (const el of [form.margin, form.basemapZoom, form.terrainZoom, form.trails]) el.addEventListener('input', exportPrefs);
  $('[data-o=margin]').textContent = `${prefs.margin} km`;
  $('[data-o=pace]').textContent = `×${prefs.pace}`;
  form.pace.oninput = () => {
    prefs.pace = Number(form.pace.value);
    $('[data-o=pace]').textContent = `×${prefs.pace}`;
    savePrefs();
    scheduleRender();
  };
  shell.querySelectorAll('[name=units]').forEach((r) => (r.onchange = () => {
    prefs.units = r.value;
    savePrefs();
    scale.setUnit(prefs.units);
    if (demSource && map.getSource('contours')) {
      map.getSource('contours').setTiles([contourUrl()]);
      map.setLayoutProperty('contour-labels', 'text-field', ['concat', ['number-format', ['get', 'ele'], {}], prefs.units === 'imperial' ? "'" : ' m']);
    }
    scheduleRender();
  }));

  // ---- export --------------------------------------------------------------------------------
  async function exportable() {
    await settled();
    const features = P.planToFeatures(plan, coordsOf);
    if (!features.length) throw new Error('Add a line with at least two points, or a waypoint, first.');
    for (const f of features) if (f.properties.kind === 'point') {
      const e = await sampler.elevation(f.geometry.coordinates[0], f.geometry.coordinates[1]).catch(() => null);
      if (e != null) f.geometry.coordinates[2] = e;
    }
    const meta = {
      name: plan.name.trim() || 'Planned trip',
      bbox: P.planRegion(features, prefs.margin),
      basemap: { maxZoom: prefs.basemapZoom },
      terrain: { maxZoom: prefs.terrainZoom },
      trails: prefs.trails,
    };
    return { meta, features };
  }
  const exportError = (e) => {
    $('.link-out').classList.remove('hidden');
    $('[name=link]').value = '';
    $('.link-info').textContent = e.message;
    $('.link-out .row').classList.add('hidden');
  };
  $('[data-x=link]').onclick = async () => {
    try {
      const { meta, features } = await exportable();
      const link = `${APP_URL}${SHARE_ROUTE}${await encodeRecipe(tripToRecipe(meta, features))}`;
      $('.link-out').classList.remove('hidden');
      $('.link-out .row').classList.remove('hidden');
      $('[name=link]').value = link;
      $('[data-x=open]').href = link;
      $('.link-info').textContent = `${link.length.toLocaleString()} characters.${link.length > LONG_LINK ? ' Long links can get cut off by some messaging apps: send the GeoJSON file if it doesn’t open.' : ''}`;
    } catch (e) {
      exportError(e);
    }
  };
  $('[data-x=print]').onclick = async () => {
    const btn = $('[data-x=print]');
    btn.disabled = true;
    try {
      const features = await exportable().then((x) => x.features, () => []);
      openPrintDialog({ map, features, name: plan.name.trim() || 'Planned trip', prefs });
    } finally {
      btn.disabled = false;
    }
  };
  $('[data-x=copy]').onclick = async () => {
    const btn = $('[data-x=copy]');
    try {
      await navigator.clipboard.writeText($('[name=link]').value);
      btn.textContent = 'Copied';
    } catch {
      $('[name=link]').select();
      btn.textContent = 'Press Ctrl+C';
    }
    setTimeout(() => (btn.textContent = 'Copy link'), 2000);
  };
  /** The plan as a full GeoJSON file: lines with elevations, waypoints, area/detail and control points. */
  async function planFile() {
    const { meta, features } = await exportable();
    const fc = tripToGeoJSON(meta, features);
    fc.ssm.plan = P.planMember(plan);
    return { meta, features, fc };
  }
  let saving = false;
  /** FILE: write the GeoJSON (Ctrl+S). `as`: ask where, even when a file is already chosen. */
  async function saveFile({ as = false } = {}) {
    if (saving) return;
    closeMenus();
    if (!hasContent()) return status('Nothing to save yet: add a line or a waypoint first.');
    saving = true;
    status('Saving…');
    try {
      const { meta, fc } = await planFile();
      const r = await file.save(JSON.stringify(fc), file.name && !as ? file.name : fileNameFor(meta.name), { as });
      status('');
      if (r) renderSaveState();
    } catch (e) {
      status(`Couldn’t save the file: ${e.message}`);
    } finally {
      saving = false;
    }
  }
  $('[data-x=save]').onclick = () => saveFile();
  $('[data-x=saveas]').onclick = () => saveFile({ as: true });

  /** DEVICE (browser storage): replace a saved trip's lines and waypoints, keeping its map. */
  $('[data-x=update-trip]').onclick = async () => {
    const info = $('.update-info');
    const say = (msg) => {
      info.textContent = msg;
      info.classList.remove('hidden');
    };
    try {
      const { features } = await exportable();
      const { data } = await deviceTrips.read(plan.deviceTrip);
      // The planner has no areas: keep the trip's own.
      const areas = (data.features?.features || []).filter((f) => f.properties?.kind === 'area');
      const fc = { type: 'FeatureCollection', features: [...features, ...areas] };
      const name = plan.name.trim() || plan.deviceTripName;
      if (!(await deviceTrips.update(plan.deviceTrip, fc, P.planMember(plan), name)))
        return say('This plan reaches outside the map area saved with that trip. Use Make share link › Save on this device to save it as a new trip with a fresh download.');
      plan.deviceTripName = name;
      cache.saveDraft(plan);
      renderSaveState();
      say(`Updated in this browser’s trip storage (the app’s main menu) at ${timeOf(new Date().toISOString())}. That is browser storage too: keep the GeoJSON file as well.`);
    } catch (e) {
      say(`Couldn’t update the trip: ${e.message}`);
    }
  };

  // ---- open ----------------------------------------------------------------------------------
  const openError = (msg) => {
    $('.open-error').textContent = msg || '';
    $('.open-error').classList.toggle('hidden', !msg);
  };
  /**
   * Replace the plan with one read from GeoJSON. `from`: {handle, name} for a file (it becomes the
   * save target when the browser gave a handle), {trip: meta} for a trip on this device, or nothing
   * (a pasted link). The old plan stays one undo away.
   */
  async function openGeoJSON(fc, from = {}) {
    if (opening) return;
    const { plan: next, raw } = P.importGeoJSON(fc);
    if (!next.lines.length && !next.points.length) throw new Error('No lines or points found.');
    openError('');
    const b = bboxOf({ type: 'MultiPoint', coordinates: [...next.lines.flatMap((l) => l.pts.map((p) => p.c)), ...next.points.map((p) => p.c)] });
    if (b) map.fitBounds(b, { padding: 40, maxZoom: 15 });
    if (raw.size && prefs.importMode !== 'exact' && trails) {
      setOpening(true);
      try {
        let k = 0;
        for (const l of next.lines) {
          if (!raw.has(l.id)) continue;
          status(`Fitting “${l.name || 'line'}” to trails (${++k} of ${raw.size})…`);
          l.pts = await fitToTrails(raw.get(l.id));
        }
      } finally {
        setOpening(false);
        status('');
      }
    }
    sel = null;
    commit(() => {
      plan = next;
      if (from.trip) {
        plan.deviceTrip = from.trip.id;
        plan.deviceTripName = from.trip.name;
      }
    });
    if (from.name) file.attach(from.handle, from.name);
    else file.detach(true);
    cache.saveDraft(plan);
    renderSaveState();
  }
  /** Control points that follow trails where the line does, a chunk of up to ~8 km at a time. */
  async function fitToTrails(coords) {
    const d = cumulativeDistance(coords);
    const chunks = [];
    let from = 0;
    for (let i = 1; i < coords.length; i++)
      if (d[i] - d[from] >= 8000 || i === coords.length - 1) {
        chunks.push(coords.slice(from, i + 1));
        from = i;
      }
    const out = [];
    for (const chunk of chunks) {
      const snap = followValue(prefs.follow) || true;
      const net = await trails.linesIn(padBbox(bboxOf({ type: 'LineString', coordinates: chunk }), 0.3), snap === 'r');
      await new Promise((r) => setTimeout(r)); // let the status line paint
      const pts = net ? P.fitLine(chunk, buildGraph(net), { snap }) : P.importGeoJSON({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: chunk } }).plan.lines[0].pts;
      // Chunks share their end point: the next chunk's first leg starts where this one ended.
      out.push(...(out.length ? pts.slice(1) : pts));
    }
    return out;
  }
  async function openTripFile(f, handle = null) {
    closeMenus();
    try {
      // Only a GeoJSON can be saved back to the same file; GPX/KML open as a new, unsaved plan.
      const writable = /\.(geo)?json$/i.test(f.name);
      await openGeoJSON(await readTripFile(f), writable ? { handle, name: f.name } : {});
    } catch (e) {
      openError(`Couldn't open ${f.name}: ${e.message}`);
      if (narrow.matches) return;
      toggleMenu(bar.querySelector('.menu[data-menu=import]'), true);
    }
  }
  const fileIn = $('.file-in');
  fileIn.onchange = (ev) => {
    const f = ev.target.files[0];
    ev.target.value = '';
    if (f) openTripFile(f);
  };
  async function openFile() {
    const r = await PlanFile.pick(fileIn);
    if (r) openTripFile(r.file, r.handle);
  }
  $('[data-x=openfile]').onclick = openFile;

  // Trips the app saved on this device (browser storage), to edit here.
  async function refreshDeviceTrips() {
    const trips = await deviceTrips.list();
    $('.device-trips').innerHTML = trips.map((t) => `
      <li data-id="${esc(t.id)}">
        <div class="grow"><b>${esc(t.name)}</b><span class="meta muted small">${t.counts?.line ?? 0} lines · ${t.counts?.point ?? 0} waypoints</span></div>
        <button class="btn small" data-x="edit-trip">Edit</button>
      </li>`).join('');
    $('.device-note').textContent = trips.length
      ? 'Saved by the app in this browser’s storage. Edit opens a copy here; Export › Update puts your changes back, keeping the downloaded map.'
      : 'No trips saved in this browser yet. Trips saved in the app show up here (on iPhone, only those saved in Safari, not the Home Screen app).';
  }
  async function editDeviceTrip(id) {
    try {
      const { meta, data } = await deviceTrips.read(id);
      const feats = (data.features?.features || []).filter((f) => f.properties?.kind !== 'area');
      // Trip features use the app's own property names; give the importer CalTopo-style ones.
      const fc = {
        type: 'FeatureCollection', name: meta.name, ssm: data.plan ? { plan: data.plan } : undefined,
        features: feats.map((f) => ({ type: 'Feature', geometry: f.geometry, properties: { title: f.properties.name, description: f.properties.description, stroke: f.properties.color } })),
      };
      await openGeoJSON(fc, { trip: meta });
      closeMenus();
    } catch (e) {
      openError(`Couldn't open that trip: ${e.message}`);
    }
  }
  $('.device-trips').addEventListener('click', (ev) => {
    const li = ev.target.closest('li');
    if (li && ev.target.closest('[data-x=edit-trip]')) editDeviceTrip(li.dataset.id);
  });
  refreshDeviceTrips();
  $('form.paste').onsubmit = async (ev) => {
    ev.preventDefault();
    const payload = findPayload($('[name=paste]').value);
    if (!payload) return openError('That isn’t a trip link. It should contain “#/s/”.');
    try {
      await openGeoJSON(recipeToGeoJSON(await decodeRecipe(payload)));
      $('[name=paste]').value = '';
    } catch (e) {
      openError(e.message);
    }
  };
  $('[data-x=clear]').onclick = () => {
    const btn = $('[data-x=clear]');
    if (!btn.dataset.confirm) {
      btn.dataset.confirm = '1';
      btn.textContent = 'Click again to clear';
      btn.classList.add('danger');
      setTimeout(() => {
        delete btn.dataset.confirm;
        btn.classList.remove('danger');
        btn.textContent = 'Start over';
      }, 3000);
      return;
    }
    sel = null;
    commit(() => (plan = P.emptyPlan()));
    file.detach(false);
    renderSaveState();
  };

  // Back to the main menu. Nothing is lost (the draft stays cached), but warn once when the
  // changes aren't in a file yet, since the cache is the part that can vanish.
  for (const back of shell.querySelectorAll('.back')) back.addEventListener('click', (ev) => {
    if (!file.dirty || !hasContent() || back.dataset.confirm) return;
    ev.preventDefault();
    back.dataset.confirm = '1';
    back.textContent = 'Not saved to a file · click again to leave';
    back.classList.add('danger');
    setTimeout(() => {
      delete back.dataset.confirm;
      back.classList.remove('danger');
      back.textContent = '‹ Main menu';
    }, 4000);
  });

  function planBbox() {
    const pts = [...plan.lines.flatMap((l) => l.pts.map((p) => p.c)), ...plan.points.map((p) => p.c)];
    return pts.length ? bboxOf({ type: 'MultiPoint', coordinates: pts }) : null;
  }

  try {
    renderAll();
  } catch (e) {
    // A saved draft this version can't draw must not stop the page from loading on every visit.
    console.error('Dropping a saved draft that failed to load', e);
    cache.clearDraft();
    plan = P.emptyPlan();
    renderAll();
  }
  renderSaveState();
  // The app's main menu links here with #trip=<id> to edit one of its trips.
  const editId = /^#trip=(.+)$/.exec(location.hash)?.[1];
  if (editId) {
    window.history.replaceState(null, '', location.pathname + location.search);
    editDeviceTrip(decodeURIComponent(editId));
  }
  return () => {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('mouseup', endDrag);
    map.remove();
  };
}

/** Follow setting -> a point's snap value: false (straight), true (trails), 'r' (trails + roads). */
function followValue(f) {
  return f === 'off' ? false : f === 'roads' ? 'r' : true;
}
