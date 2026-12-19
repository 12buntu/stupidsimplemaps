// Where map data comes from when a trip is saved. All of it is fetched once, on-device,
// with HTTP range requests (PMTiles) or plain tile requests (XYZ), and stored in OPFS.

export const DEFAULTS = {
  // "auto" = the newest Protomaps daily planet build. Protomaps discourages hotlinking
  // these for apps: for regular use, copy a build to your own bucket (e.g. Cloudflare R2)
  // and paste its URL in Settings.
  basemapUrl: 'auto',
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

const BUILDS_JSON = 'https://build-metadata.protomaps.dev/builds.json';
const BUILDS_BASE = 'https://build.protomaps.com/';

/** Resolve "auto" to a concrete PMTiles URL. */
export async function resolveBasemapUrl(url = appSettings().basemapUrl) {
  if (url && url !== 'auto') return url;
  try {
    const res = await fetch(BUILDS_JSON, { cache: 'no-store' });
    const builds = await res.json();
    const keys = builds.map((b) => b.key).filter((k) => /^\d{8}\.pmtiles$/.test(k)).sort();
    if (keys.length) return BUILDS_BASE + keys[keys.length - 1];
  } catch {
    /* fall back to probing recent dates */
  }
  for (let d = 1; d <= 8; d++) {
    const day = new Date(Date.now() - d * 86400e3).toISOString().slice(0, 10).replaceAll('-', '');
    const candidate = `${BUILDS_BASE}${day}.pmtiles`;
    try {
      const r = await fetch(candidate, { headers: { range: 'bytes=0-6' } });
      if (r.status === 206 || r.ok) return candidate;
    } catch {
      /* try the previous day */
    }
  }
  throw new Error('Could not find a basemap build. Set a basemap URL in Settings.');
}
