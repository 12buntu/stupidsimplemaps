// Trip sharing without a server.
//
// A shared trip carries only its "recipe": your lines, waypoints and areas, the saved region and
// which layers to save. Map tiles are not shared: whoever opens the link downloads the same area
// from the same public sources, exactly like a fresh import.
//
// Two forms, one meaning:
//   - Link:  <app url>#/s/1.<payload>   payload = base64url(deflate-raw(JSON recipe)).
//            The part after '#' is never sent to any server, so the trip stays between sender and
//            recipient. Lines are simplified to 2 m and stored as Google encoded polylines
//            (precision 5, ~1 m), about 120 characters per km of line.
//   - File:  plain GeoJSON with simplestyle properties (name, description, stroke, marker-color,
//            stroke-width), full detail, plus an optional "ssm" foreign member with the region and
//            layers. Opens in CalTopo, QGIS, geojson.io, and re-imports here with the same settings.
//
// Recipe JSON (version 1):
//   { name, region: [w, s, e, n], basemapZoom: 12-15 | null, terrainZoom: 10-13 | null, trails: bool,
//     f: [[kind, geometry, props?], ...] }
//   kind 'l' line (geometry: polyline string), 'p' point (polyline of one position),
//        'a' area (array of polyline strings, one per ring)
//   props: { name, description, color, width }, each left out when empty or default.

import { makeProjector } from './geo.js';

export const SHARE_ROUTE = '#/s/';
const VERSION = '1';
const SIMPLIFY_M = 2;
const PRECISION = 1e5;
const DEFAULT_COLOR = { line: '#e4572e', point: '#d9381e', area: '#e4572e' };
const DEFAULT_WIDTH = 3;
// Waypoint notes are cut to this many characters in links (files keep the whole text).
export const DESC_MAX = 140;
// Links longer than this may be cut off by some messaging and mail apps.
export const LONG_LINK = 8000;
// Limits for decoding a link from someone else: generous for any real trip (a week-long trip
// is ~10 KB of link and ~100 KB of JSON), small enough that a hostile or broken link can't
// exhaust memory or point the import at half the planet.
const MAX_PAYLOAD_CHARS = 1_000_000;
const MAX_INFLATED_BYTES = 4 * 1024 * 1024;
const MAX_FEATURES = 5000;
const MAX_POINTS = 500_000;
export const MAX_REGION_DEG = 2;

// ---- encoded polylines (https://developers.google.com/maps/documentation/utilities/polylinealgorithm)

export function encodePolyline(coords, precision = PRECISION) {
  let out = '';
  let pLat = 0;
  let pLon = 0;
  const num = (v) => {
    v = v < 0 ? ~(v << 1) : v << 1;
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    out += String.fromCharCode(v + 63);
  };
  for (const c of coords) {
    const lat = Math.round(c[1] * precision);
    const lon = Math.round(c[0] * precision);
    num(lat - pLat);
    num(lon - pLon);
    pLat = lat;
    pLon = lon;
  }
  return out;
}

/** Returns [lon, lat] positions. Throws on malformed strings, positions off the globe, or more than maxPoints. */
export function decodePolyline(str, precision = PRECISION, maxPoints = MAX_POINTS) {
  if (typeof str !== 'string') throw new Error('bad geometry');
  const out = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const num = () => {
    let shift = 0;
    let result = 0;
    let b;
    do {
      if (i >= str.length) throw new Error('bad geometry');
      b = str.charCodeAt(i++) - 63;
      if (b < 0 || b > 63) throw new Error('bad geometry');
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && shift < 35);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < str.length) {
    lat += num();
    lon += num();
    const p = [lon / precision, lat / precision];
    if (Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90) throw new Error('bad geometry');
    if (out.length >= maxPoints) throw new Error('too many points');
    out.push(p);
  }
  return out;
}

/** Douglas–Peucker with a tolerance in meters; keeps the ends. Ignores elevation. */
export function simplify(coords, tolM = SIMPLIFY_M) {
  if (coords.length < 3) return coords.slice();
  const { fwd } = makeProjector(coords[0][1]);
  const q = coords.map(fwd);
  const keep = new Uint8Array(coords.length);
  keep[0] = keep[coords.length - 1] = 1;
  const stack = [[0, coords.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [x1, y1] = q[a];
    const [x2, y2] = q[b];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    let max = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = q[i];
      let d;
      if (len2 === 0) d = Math.hypot(x - x1, y - y1);
      else {
        const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / len2));
        d = Math.hypot(x - x1 - t * dx, y - y1 - t * dy);
      }
      if (d > max) {
        max = d;
        at = i;
      }
    }
    if (max > tolM) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return coords.filter((_, i) => keep[i]);
}

// ---- recipe <-> trip ---------------------------------------------------------------------

const round5 = (v) => Math.round(v * PRECISION) / PRECISION;

/** Recipe from a saved trip's meta.json and its normalized features. */
export function tripToRecipe(meta, features) {
  const f = [];
  for (const ft of features) {
    const p = ft.properties || {};
    const props = {};
    if (p.name) props.name = p.name;
    if (p.description) props.description = p.description.length > DESC_MAX ? `${p.description.slice(0, DESC_MAX - 1)}…` : p.description;
    if (p.color && p.color.toLowerCase() !== DEFAULT_COLOR[p.kind]) props.color = p.color;
    if (p.kind !== 'point' && p.width && p.width !== DEFAULT_WIDTH) props.width = p.width;
    const extra = Object.keys(props).length ? [props] : [];
    const g = ft.geometry;
    if (p.kind === 'line' && g?.type === 'LineString') f.push(['l', encodePolyline(simplify(g.coordinates)), ...extra]);
    else if (p.kind === 'point' && g?.type === 'Point') f.push(['p', encodePolyline([g.coordinates]), ...extra]);
    else if (p.kind === 'area' && g?.type === 'Polygon') f.push(['a', g.coordinates.map((r) => encodePolyline(simplify(r))), ...extra]);
  }
  return {
    name: meta.name,
    region: meta.bbox.map(round5),
    basemapZoom: meta.basemap?.maxZoom ?? null,
    terrainZoom: meta.terrain?.maxZoom ?? null,
    trails: !!meta.trails,
    f,
  };
}

/** Settings a trip carries besides its features (the "ssm" member of a shared GeoJSON). */
function settingsOf(meta) {
  return {
    version: 1,
    region: meta.bbox.map(round5),
    basemapZoom: meta.basemap?.maxZoom ?? null,
    terrainZoom: meta.terrain?.maxZoom ?? null,
    trails: !!meta.trails,
  };
}

const styleProps = (kind, props = {}) => {
  const out = { name: props.name || '' };
  if (props.description) out.description = props.description;
  const color = props.color || DEFAULT_COLOR[kind];
  if (kind === 'point') out['marker-color'] = color;
  else {
    out.stroke = color;
    out['stroke-width'] = props.width || DEFAULT_WIDTH;
  }
  return out;
};

/** Plain GeoJSON (simplestyle properties + "ssm" settings) from a recipe. */
export function recipeToGeoJSON(r) {
  if (r.f.length > MAX_FEATURES) throw new Error('This trip link has too many features to open.');
  const features = [];
  let budget = MAX_POINTS;
  const decode = (str) => {
    const c = decodePolyline(str, PRECISION, budget);
    budget -= c.length;
    return c;
  };
  for (const item of r.f) {
    if (!Array.isArray(item)) throw new Error('bad feature');
    const [k, geom, props] = item;
    if (k === 'l') {
      const c = decode(geom);
      if (c.length >= 2) features.push({ type: 'Feature', properties: styleProps('line', props), geometry: { type: 'LineString', coordinates: c } });
    } else if (k === 'p') {
      const c = decode(geom);
      if (c.length === 1) features.push({ type: 'Feature', properties: styleProps('point', props), geometry: { type: 'Point', coordinates: c[0] } });
    } else if (k === 'a') {
      if (!Array.isArray(geom)) throw new Error('bad area');
      features.push({ type: 'Feature', properties: styleProps('area', props), geometry: { type: 'Polygon', coordinates: geom.map((s) => decode(s)) } });
    }
  }
  return {
    type: 'FeatureCollection',
    name: String(r.name || ''),
    ssm: { version: 1, region: r.region, basemapZoom: r.basemapZoom, terrainZoom: r.terrainZoom, trails: !!r.trails },
    features,
  };
}

/** Full-detail GeoJSON file of a saved trip (elevations kept). */
export function tripToGeoJSON(meta, features) {
  return {
    type: 'FeatureCollection',
    name: meta.name,
    ssm: settingsOf(meta),
    features: features.map((ft) => ({
      type: 'Feature',
      properties: styleProps(ft.properties.kind, ft.properties),
      geometry: ft.geometry,
    })),
  };
}

/**
 * The import settings carried by a GeoJSON's "ssm" member, checked and clamped,
 * or null when absent or unusable.
 */
export function readShareSettings(fc) {
  const s = fc?.ssm;
  if (!s || typeof s !== 'object') return null;
  const r = s.region;
  const ok = Array.isArray(r) && r.length === 4 && r.every(Number.isFinite) &&
    r[0] >= -180 && r[2] <= 180 && r[1] >= -85.06 && r[3] <= 85.06 && r[0] < r[2] && r[1] < r[3];
  if (!ok) return null;
  const zoom = (z, lo, hi) => (Number.isFinite(z) ? Math.min(hi, Math.max(lo, Math.round(z))) : null);
  // A region wider than any real trip is dropped (the import then starts from the features'
  // own extent) rather than pre-filling a huge download.
  const sane = r[2] - r[0] <= MAX_REGION_DEG && r[3] - r[1] <= MAX_REGION_DEG;
  return {
    region: sane ? r.map(Number) : null,
    basemapZoom: zoom(s.basemapZoom, 12, 15),
    terrainZoom: zoom(s.terrainZoom, 10, 13),
    trails: !!s.trails,
  };
}

// ---- payload <-> text --------------------------------------------------------------------

const toB64url = (u8) => {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64url = (s) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
};
const pipe = async (u8, stream) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(stream)).arrayBuffer());

/** Inflate, giving up as soon as the output passes maxBytes (a tiny link can inflate to gigabytes). */
async function inflateCapped(u8, maxBytes) {
  const reader = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      reader.cancel().catch(() => {});
      throw new Error('too big');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) out.set(c, at), (at += c.byteLength);
  return out;
}

export async function encodeRecipe(recipe) {
  const json = new TextEncoder().encode(JSON.stringify(recipe));
  return `${VERSION}.${toB64url(await pipe(json, new CompressionStream('deflate-raw')))}`;
}

export async function decodeRecipe(payload) {
  const m = /^(\d+)\.([A-Za-z0-9_-]+)$/.exec(payload || '');
  if (!m) throw new Error('This isn’t a trip link, or it was cut off.');
  if (m[1] !== VERSION) throw new Error('This trip link is from a newer version of the app. Reload the app and try again.');
  if (m[2].length > MAX_PAYLOAD_CHARS) throw new Error('This trip link is too big to open. Ask for the GeoJSON file instead.');
  let recipe;
  try {
    recipe = JSON.parse(new TextDecoder().decode(await inflateCapped(fromB64url(m[2]), MAX_INFLATED_BYTES)));
  } catch {
    throw new Error('This trip link is damaged or was cut off. Ask for the GeoJSON file instead.');
  }
  if (!recipe || !Array.isArray(recipe.f)) throw new Error('This trip link has no trip in it.');
  return recipe;
}

/** Full share link for a saved trip. `base` is the app's URL (no fragment). */
export async function shareLink(meta, features, base) {
  return `${base}${SHARE_ROUTE}${await encodeRecipe(tripToRecipe(meta, features))}`;
}

/** Finds a trip payload in pasted text: a whole link, a fragment, or the bare payload. */
export function findPayload(text) {
  const m = /#\/s\/(\d+\.[A-Za-z0-9_-]+)/.exec(text || '') || /^\s*(\d+\.[A-Za-z0-9_-]{8,})\s*$/.exec(text || '');
  return m ? m[1] : null;
}
