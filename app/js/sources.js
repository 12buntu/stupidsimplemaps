// Where map data comes from when a trip is saved. All of it is fetched once, on-device,
// with HTTP range requests (PMTiles) or plain tile requests (XYZ), and stored in OPFS.

export const DEFAULTS = {
  // A PMTiles basemap (Protomaps schema) on a host that allows CORS range requests, e.g. a
  // Protomaps build or regional extract copied to your own bucket. The Protomaps daily builds
  // themselves don't send CORS headers, so a browser can't read them directly.
  basemapUrl: '',
  // AWS Open Data "Terrain Tiles" (Mapzen terrarium encoding), CORS-enabled, max zoom 15.
  terrainUrl: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
  terrainAttribution: '<a href="https://registry.opendata.aws/terrain-tiles/">Terrain Tiles</a> (Mapzen, AWS)',
};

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

/** The configured basemap PMTiles URL. Throws when none is set. */
export async function resolveBasemapUrl(url = appSettings().basemapUrl) {
  if (url) return url;
  throw new Error('No basemap source is set, so only terrain will be saved. Add a basemap PMTiles URL in Settings (⚙︎).');
}
