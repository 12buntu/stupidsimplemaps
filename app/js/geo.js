// Small geodesy helpers. Pure functions, no DOM: shared by the app and the tests.

export const EARTH_RADIUS_M = 6371008.8;
const RAD = Math.PI / 180;

/** Great-circle distance in meters between [lon, lat] pairs. */
export function haversine(a, b) {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Linear interpolation between two coordinates (2D or 3D). */
export function lerpCoord(a, b, t) {
  const out = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  if (a.length > 2 && b.length > 2) out.push(a[2] + (b[2] - a[2]) * t);
  return out;
}

/** Insert vertices so no segment is longer than maxSegM meters. */
export function densify(coords, maxSegM) {
  if (coords.length < 2) return coords.map((c) => c.slice());
  const out = [coords[0].slice()];
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const d = haversine(a, b);
    const n = Math.ceil(d / maxSegM);
    for (let k = 1; k < n; k++) out.push(lerpCoord(a, b, k / n));
    out.push(b.slice());
  }
  return out;
}

/** Cumulative distance (m) along a line, same length as coords. */
export function cumulativeDistance(coords) {
  const out = new Array(coords.length);
  let d = 0;
  for (let i = 0; i < coords.length; i++) {
    if (i > 0) d += haversine(coords[i - 1], coords[i]);
    out[i] = d;
  }
  return out;
}

/** [minLon, minLat, maxLon, maxLat] of every coordinate in a GeoJSON object. */
export function bboxOf(geojson) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = (c) => {
    if (typeof c[0] === 'number') {
      if (c[0] < b[0]) b[0] = c[0];
      if (c[1] < b[1]) b[1] = c[1];
      if (c[0] > b[2]) b[2] = c[0];
      if (c[1] > b[3]) b[3] = c[1];
    } else c.forEach(visit);
  };
  const walk = (g) => {
    if (!g) return;
    if (g.type === 'FeatureCollection') g.features.forEach(walk);
    else if (g.type === 'Feature') walk(g.geometry);
    else if (g.type === 'GeometryCollection') g.geometries.forEach(walk);
    else if (g.coordinates) visit(g.coordinates);
  };
  walk(geojson);
  return b[0] === Infinity ? null : b;
}

/** Grow a bbox by `km` kilometers on every side. */
export function padBbox(b, km) {
  const dLat = (km * 1000) / (EARTH_RADIUS_M * RAD);
  const midLat = (b[1] + b[3]) / 2;
  const dLon = dLat / Math.max(0.01, Math.cos(midLat * RAD));
  return [
    Math.max(-180, b[0] - dLon),
    Math.max(-85.05, b[1] - dLat),
    Math.min(180, b[2] + dLon),
    Math.min(85.05, b[3] + dLat),
  ];
}

/** Web-Mercator tile containing [lon, lat] at zoom z. */
export function lonLatToTile(lon, lat, z) {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latR = Math.max(-85.0511, Math.min(85.0511, lat)) * RAD;
  const y = Math.floor(((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n);
  return [Math.min(n - 1, Math.max(0, x)), Math.min(n - 1, Math.max(0, y))];
}

/** Fractional tile coordinates (for sampling inside a tile). */
export function lonLatToTileFrac(lon, lat, z) {
  const n = 2 ** z;
  const latR = lat * RAD;
  return [
    ((lon + 180) / 360) * n,
    ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n,
  ];
}

/** Tile x/y ranges covering bbox at zoom z: {z, minX, maxX, minY, maxY}. */
export function tileRange(b, z) {
  const [minX, minY] = lonLatToTile(b[0], b[3], z);
  const [maxX, maxY] = lonLatToTile(b[2], b[1], z);
  return { z, minX, maxX, minY, maxY };
}

/** Number of tiles covering bbox for each zoom in [minZ, maxZ]. */
export function tileCount(b, minZ, maxZ) {
  let n = 0;
  for (let z = minZ; z <= maxZ; z++) {
    const r = tileRange(b, z);
    n += (r.maxX - r.minX + 1) * (r.maxY - r.minY + 1);
  }
  return n;
}

/** Iterate {z, x, y} over bbox for zooms [minZ, maxZ]. */
export function* tilesInBbox(b, minZ, maxZ) {
  for (let z = minZ; z <= maxZ; z++) {
    const r = tileRange(b, z);
    for (let x = r.minX; x <= r.maxX; x++)
      for (let y = r.minY; y <= r.maxY; y++) yield { z, x, y };
  }
}

/**
 * Local equirectangular projection around a reference latitude, in meters.
 * Accurate to well under a percent over the few-km spans we use it for.
 */
export function makeProjector(refLat) {
  const kx = EARTH_RADIUS_M * RAD * Math.cos(refLat * RAD);
  const ky = EARTH_RADIUS_M * RAD;
  return {
    fwd: (c) => [c[0] * kx, c[1] * ky],
    inv: (p) => [p[0] / kx, p[1] / ky],
  };
}

/** Closest point on segment ab to p, all in projected meters. Returns {t, d2}. */
export function projectOnSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const x = a[0] + t * dx - p[0];
  const y = a[1] + t * dy - p[1];
  return { t, d2: x * x + y * y };
}

/** Proper intersection of segments ab and cd (projected). Returns {t, u} or null. */
export function segmentIntersection(a, b, c, d) {
  const r0 = b[0] - a[0];
  const r1 = b[1] - a[1];
  const s0 = d[0] - c[0];
  const s1 = d[1] - c[1];
  const den = r0 * s1 - r1 * s0;
  if (Math.abs(den) < 1e-12) return null;
  const qp0 = c[0] - a[0];
  const qp1 = c[1] - a[1];
  const t = (qp0 * s1 - qp1 * s0) / den;
  const u = (qp0 * r1 - qp1 * r0) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u };
}

/** Circle polygon (GeoJSON ring) of radius m around [lon, lat]. */
export function circleRing(center, radiusM, steps = 48) {
  const proj = makeProjector(center[1]);
  const c = proj.fwd(center);
  const ring = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    ring.push(proj.inv([c[0] + radiusM * Math.cos(a), c[1] + radiusM * Math.sin(a)]));
  }
  return ring;
}
