// MapLibre style: Protomaps basemap layers + hillshade + contours. Trip layers are added by the map view.

import { C, DOTS_IMAGE } from './theme.js';

const BASE = new URL('../', import.meta.url).href; // app root
let layersPromise;

function basemapLayers() {
  layersPromise ||= fetch(`${BASE}vendor/basemap-layers.json`).then((r) => r.json());
  return layersPromise;
}

const CONTOUR_THRESHOLDS = {
  // zoom: [minor, major] interval, in display units
  imperial: { 10: [200, 1000], 11: [200, 1000], 12: [100, 500], 13: [80, 400], 14: [40, 200], 15: [20, 100] },
  metric: { 10: [100, 500], 11: [50, 250], 12: [50, 250], 13: [20, 100], 14: [20, 100], 15: [10, 50] },
};

export function contourOptions(units) {
  return {
    multiplier: units === 'imperial' ? 3.28084 : 1,
    thresholds: CONTOUR_THRESHOLDS[units === 'imperial' ? 'imperial' : 'metric'],
    elevationKey: 'ele',
    levelKey: 'level',
    contourLayer: 'contours',
    overzoom: 1,
  };
}

/**
 * @param {object} o
 *   basemap:  {url, attribution} | null   (pmtiles:// URL)
 *   dem:      {url | tiles, maxzoom, attribution} | null  (terrarium raster-dem)
 *   contours: tile URL template from maplibre-contour | null
 *   units:    'imperial' | 'metric'
 *   bounds:   [w, s, e, n] of the saved area (keeps contour requests inside it)
 *   trails:   {url, attribution} | null  (pmtiles:// URL of the trip's trail layer)
 */
export async function buildStyle({ basemap, dem, contours, units, bounds, trails }) {
  const style = {
    version: 8,
    glyphs: `${BASE}vendor/fonts/{fontstack}/{range}.pbf`,
    sprite: `${BASE}vendor/sprites/light`,
    sources: {},
    layers: [],
  };
  if (basemap) {
    style.sources.protomaps = { type: 'vector', url: basemap.url, attribution: basemap.attribution };
    style.layers = (await basemapLayers()).map((l) => ({ ...l }));
    restylePaths(style.layers, !!trails);
    // Dots wherever there is no saved basemap tile (outside the trip's area, or not drawn yet).
    const bg = style.layers.find((l) => l.type === 'background');
    if (bg) bg.paint = { 'background-pattern': DOTS_IMAGE };
  } else {
    style.layers = [{ id: 'background', type: 'background', paint: { 'background-pattern': DOTS_IMAGE } }];
  }
  if (bounds) {
    // The saved area: plain parchment under terrain-only trips, and a dashed edge on top.
    style.sources['saved-area'] = { type: 'geojson', data: bboxPolygon(bounds) };
    if (!basemap) style.layers.push({ id: 'saved-area-fill', type: 'fill', source: 'saved-area', paint: { 'fill-color': C.parchment } });
  }

  const overlay = [];
  if (dem) {
    style.sources.dem = {
      type: 'raster-dem',
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: dem.maxzoom,
      attribution: dem.attribution,
      ...(dem.url ? { url: dem.url } : { tiles: [dem.tiles] }),
    };
    overlay.push({
      id: 'hillshade',
      type: 'hillshade',
      source: 'dem',
      paint: {
        'hillshade-exaggeration': 0.4,
        'hillshade-shadow-color': C.forest,
        'hillshade-highlight-color': '#FFF8E8',
        'hillshade-accent-color': C.bark,
      },
    });
  }
  if (contours) {
    style.sources.contours = { type: 'vector', tiles: [contours], maxzoom: 15, ...(bounds ? { bounds } : {}) };
    overlay.push(
      {
        id: 'contour-lines',
        type: 'line',
        source: 'contours',
        'source-layer': 'contours',
        paint: {
          'line-color': 'rgba(86, 59, 41, 0.45)',
          'line-width': ['match', ['get', 'level'], 1, 1.1, 0.5],
        },
      },
      {
        id: 'contour-labels',
        type: 'symbol',
        source: 'contours',
        'source-layer': 'contours',
        filter: ['>', ['get', 'level'], 0],
        layout: {
          'symbol-placement': 'line',
          'text-size': 10,
          'text-field': ['concat', ['number-format', ['get', 'ele'], {}], units === 'imperial' ? "'" : ' m'],
          'text-font': ['Noto Sans Regular'],
        },
        paint: { 'text-color': C.bark, 'text-halo-color': 'rgba(230, 220, 195, 0.85)', 'text-halo-width': 1.2 },
      },
    );
  }
  // Terrain goes above land/water fills but under roads, paths and labels.
  const idx = style.layers.findIndex((l) => /^(roads|boundaries|buildings|transit|pois|places|address|water_label)/.test(l.id) || l.type === 'symbol');
  style.layers.splice(idx < 0 ? style.layers.length : idx, 0, ...overlay);
  if (trails) {
    style.sources.trails = { type: 'vector', url: trails.url, attribution: trails.attribution };
    const [lines, labels] = trailLayers();
    // Trail lines above roads, under the basemap's labels; trail names on top.
    const firstLabel = style.layers.findIndex((l) => l.type === 'symbol');
    style.layers.splice(firstLabel < 0 ? style.layers.length : firstLabel, 0, ...lines);
    style.layers.push(...labels);
  }
  if (bounds && !basemap && overlay.length) {
    // Terrain-only trips: saved terrain tiles reach past the box, and their semi-transparent hillshade over the
    // dots looked like a faded veil. Cover everything outside the box with plain dots, under trip lines and labels.
    style.sources['outside-saved'] = { type: 'geojson', data: outsidePolygon(bounds) };
    const at = style.layers.indexOf(overlay[overlay.length - 1]) + 1;
    style.layers.splice(at, 0, { id: 'outside-saved', type: 'fill', source: 'outside-saved', paint: { 'fill-pattern': DOTS_IMAGE } });
  }
  if (bounds) {
    const firstLabel = style.layers.findIndex((l) => l.type === 'symbol');
    const aboveMask = style.layers.findIndex((l) => l.id === 'outside-saved') + 1; // 0 when there is no mask
    style.layers.splice(Math.max(aboveMask, firstLabel < 0 ? style.layers.length : firstLabel), 0, {
      id: 'saved-area-edge', type: 'line', source: 'saved-area',
      paint: { 'line-color': C.bark, 'line-width': 1.5, 'line-dasharray': [3, 2] },
    });
  }
  return style;
}

// ---- trails ------------------------------------------------------------------------------

const TRAIL_BROWN = C.bark;
const CASING = 'rgba(230, 220, 195, 0.8)'; // parchment

// The whole world with the saved box cut out (hole wound opposite to the outer ring).
function outsidePolygon([w, s, e, n]) {
  const outer = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];
  const hole = [[w, s], [w, n], [e, n], [e, s], [w, s]];
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [outer, hole] } };
}

function bboxPolygon([w, s, e, n]) {
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } };
}
const W = (a, b) => ['interpolate', ['linear'], ['zoom'], 11, a, 16, b];

// The Protomaps light flavor draws footpaths in near-white (#ebebeb), which disappears on a
// light background. Make them bark dashed lines, like a topo map, and label them from z14.
// With the trip's own trail layer the basemap paths are hidden (the trail layer has the same
// OSM paths plus names, routes and official trails).
function restylePaths(layers, hide) {
  for (const l of layers) {
    if (/^roads_(tunnels_|bridges_)?other$/.test(l.id)) {
      if (hide) l.layout = { ...l.layout, visibility: 'none' };
      l.paint = { 'line-color': TRAIL_BROWN, 'line-dasharray': [2.5, 1.5], 'line-width': W(0.6, 2.2) };
      l.minzoom = Math.min(l.minzoom ?? 12, 12);
    } else if (/^roads_(tunnels_|bridges_)?other_casing$/.test(l.id)) {
      l.layout = { ...l.layout, visibility: 'none' };
    } else if (l.id === 'roads_labels_minor') {
      l.minzoom = 14;
      if (hide) l.filter = ['in', 'kind', 'minor_road', 'other'];
      else l.paint = { ...l.paint, 'text-color': ['match', ['get', 'kind'], 'path', C.bark, l.paint['text-color']] };
    }
  }
}

function trailLayers() {
  const src = { source: 'trails', 'source-layer': 'trails' };
  const isRoute = ['has', 'route'];
  const national = ['match', ['get', 'rnet'], ['nwn', 'iwn'], true, false];
  const color = ['match', ['get', 'src'], ['usfs', 'nps'], C.forest, TRAIL_BROWN];
  const lines = [
    {
      id: 'trails-route-halo', type: 'line', ...src, filter: isRoute,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['case', national, C.ember, C.gold],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 8, ['case', national, 0.65, 0.8], 13, ['case', national, 0.4, 0.55]],
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.5, 12, 4, 16, 9],
      },
    },
    {
      id: 'trails-casing', type: 'line', ...src, minzoom: 12,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': CASING, 'line-width': W(1.8, 4.5) },
    },
    {
      id: 'trails-line', type: 'line', ...src,
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': color,
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['match', ['get', 'kind'], 'track', 1, 0.8], 16, ['match', ['get', 'kind'], 'track', 3, 2.4]],
        // Track: long dashes. Park Service: dash-dot, so it differs from Forest Service without a new color.
        'line-dasharray': ['case', ['==', ['get', 'kind'], 'track'], ['literal', [4, 1.5]], ['==', ['get', 'src'], 'nps'], ['literal', [3, 1, 0.6, 1]], ['literal', [2, 1.2]]],
      },
    },
  ];
  const labels = [
    {
      id: 'trails-route-label', type: 'symbol', ...src, filter: isRoute, maxzoom: 13,
      layout: {
        'symbol-placement': 'line', 'symbol-spacing': 400, 'text-field': ['get', 'route'],
        'text-font': ['Noto Sans Medium'], 'text-size': 11, 'text-optional': true,
      },
      paint: { 'text-color': ['case', national, C.emberText, C.goldText], 'text-halo-color': C.parchment, 'text-halo-width': 1.5 },
    },
    {
      id: 'trails-label', type: 'symbol', ...src, minzoom: 13,
      filter: ['any', ['has', 'name'], isRoute],
      layout: {
        'symbol-placement': 'line', 'symbol-spacing': 300,
        'text-field': ['coalesce', ['get', 'name'], ['get', 'route']],
        'text-font': ['Noto Sans Italic'], 'text-size': ['interpolate', ['linear'], ['zoom'], 13, 10, 16, 12.5],
      },
      paint: { 'text-color': C.bark, 'text-halo-color': 'rgba(230, 220, 195, 0.9)', 'text-halo-width': 1.5 },
    },
  ];
  return [lines, labels];
}
