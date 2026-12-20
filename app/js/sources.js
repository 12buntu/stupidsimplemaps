// Where map data comes from when a trip is saved. All of it is fetched once, on-device,
// with HTTP range requests (PMTiles) or plain tile requests (XYZ), and stored in OPFS.

export const DEFAULTS = {
  // A PMTiles basemap (Protomaps schema) on a host that allows CORS range requests, or a
  // regions.json index of such extracts. Filled from config.json at deploy time (BASEMAP_URL).
  // The Protomaps daily builds themselves don't send CORS headers, so browsers can't read them.
  basemapUrl: '',
  // AWS Open Data "Terrain Tiles" (Mapzen terrarium encoding), CORS-enabled, max zoom 15.
  terrainUrl: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
  terrainAttribution: '<a href="https://registry.opendata.aws/terrain-tiles/">Terrain Tiles</a> (Mapzen, AWS)',
  // Trail layer (PMTiles, layer "trails", built by basemap/trails.py). Empty = the one listed
  // with the basemap region in regions.json, if any.
  trailsUrl: '',
  // Place-name search in the planner: a Nominatim-compatible /search endpoint. config.json can
  // set it to "" to turn place search off for everyone without an app update.
  geocoderUrl: 'https://nominatim.openstreetmap.org/search',
};

export const TRAILS_ATTRIBUTION =
  'Trails © <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>, US Forest Service, National Park Service';

const SETTINGS_KEY = 'ssm:settings';

export function appSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveAppSettings(s) {
  const out = {};
  for (const k of Object.keys(s)) if (s[k] !== DEFAULTS[k]) out[k] = s[k];
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(out));
}

/** Load deploy-time defaults (dist/config.json). Call once before reading settings. */
export async function loadConfig() {
  try {
    const cfg = await (await fetch(new URL('../config.json', import.meta.url))).json();
    if (cfg.basemapUrl) DEFAULTS.basemapUrl = cfg.basemapUrl;
    if (typeof cfg.geocoderUrl === 'string') DEFAULTS.geocoderUrl = cfg.geocoderUrl;
  } catch {
    /* no config: keep built-in defaults */
  }
}

const contains = (outer, inner) =>
  outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];

/**
 * Resolve the basemap setting for a trip's bbox to {url, trails}: PMTiles URLs of the basemap
 * and of the trail layer (or null). The setting is either a .pmtiles URL, or a regions.json
 * index ([{id, name, bbox, url, trails?}], written by .github/workflows/basemap.yml): then the
 * first region that contains the whole bbox is used. The trailsUrl setting overrides the trails.
 */
export async function resolveRegion(url = appSettings().basemapUrl, bbox = null) {
  const trailsOverride = appSettings().trailsUrl || null;
  if (!url) throw new Error('No basemap source is set, so only terrain will be saved. Add a basemap URL in Settings (⚙︎).');
  if (!/\.json(\?|#|$)/i.test(url)) return { url, trails: trailsOverride };
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Couldn't load the basemap region list (HTTP ${res.status}).`);
  const regions = await res.json();
  const hit = bbox ? regions.find((r) => contains(r.bbox, bbox)) : regions[0];
  if (!hit)
    throw new Error(`This trip is outside the saved basemap regions (${regions.map((r) => r.name || r.id).join(', ')}). Only terrain will be saved; add a region to basemap/regions.json to cover it.`);
  return { url: hit.url, trails: trailsOverride || hit.trails || null };
}

export async function resolveBasemapUrl(url, bbox) {
  return (await resolveRegion(url, bbox)).url;
}
