// MapLibre style: Protomaps basemap layers + hillshade + contours. Trip layers are added by the map view.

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
  } else {
    style.layers = [{ id: 'background', type: 'background', paint: { 'background-color': '#f3efe6' } }];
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
        'hillshade-shadow-color': '#4a3f2c',
        'hillshade-highlight-color': '#ffffff',
        'hillshade-accent-color': '#6b5a3a',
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
          'line-color': 'rgba(140, 95, 45, 0.55)',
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
        paint: { 'text-color': '#7a5526', 'text-halo-color': 'rgba(255,255,255,0.8)', 'text-halo-width': 1.2 },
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
  return style;
}

// ---- trails ------------------------------------------------------------------------------

const TRAIL_BROWN = '#9a4a1c';
const W = (a, b) => ['interpolate', ['linear'], ['zoom'], 11, a, 16, b];

// The Protomaps light flavor draws footpaths in near-white (#ebebeb), which disappears on a
// light background. Make them brown dashed lines, like a topo map, and label them from z14.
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
      else l.paint = { ...l.paint, 'text-color': ['match', ['get', 'kind'], 'path', '#6b3a17', l.paint['text-color']] };
    }
  }
}

function trailLayers() {
  const src = { source: 'trails', 'source-layer': 'trails' };
  const isRoute = ['has', 'route'];
  const national = ['match', ['get', 'rnet'], ['nwn', 'iwn'], true, false];
  const color = ['match', ['get', 'src'], 'usfs', '#2e6b30', 'nps', '#5b3a8c', ['match', ['get', 'kind'], 'track', '#7a5a3a', TRAIL_BROWN]];
  const lines = [
    {
      id: 'trails-route-halo', type: 'line', ...src, filter: isRoute,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['case', national, '#d81b60', '#ef6c00'],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 8, 0.6, 13, 0.35],
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.5, 12, 4, 16, 9],
      },
    },
    {
      id: 'trails-casing', type: 'line', ...src, minzoom: 12,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': 'rgba(255,255,255,0.7)', 'line-width': W(1.8, 4.5) },
    },
    {
      id: 'trails-line', type: 'line', ...src,
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': color,
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['match', ['get', 'kind'], 'track', 1, 0.8], 16, ['match', ['get', 'kind'], 'track', 3, 2.4]],
        'line-dasharray': ['match', ['get', 'kind'], 'track', ['literal', [4, 1.5]], ['literal', [2, 1.2]]],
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
      paint: { 'text-color': ['case', national, '#ad1457', '#b84d00'], 'text-halo-color': '#fff', 'text-halo-width': 1.5 },
    },
    {
      id: 'trails-label', type: 'symbol', ...src, minzoom: 13,
      filter: ['any', ['has', 'name'], isRoute],
      layout: {
        'symbol-placement': 'line', 'symbol-spacing': 300,
        'text-field': ['coalesce', ['get', 'name'], ['get', 'route']],
        'text-font': ['Noto Sans Italic'], 'text-size': ['interpolate', ['linear'], ['zoom'], 13, 10, 16, 12.5],
      },
      paint: { 'text-color': '#5a2e0e', 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.5 },
    },
  ];
  return [lines, labels];
}
