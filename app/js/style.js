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
 */
export async function buildStyle({ basemap, dem, contours, units, bounds }) {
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
  return style;
}
