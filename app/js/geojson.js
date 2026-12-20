// Normalize an imported GeoJSON (CalTopo export or any FeatureCollection) into
// the trip's feature set: lines, points and areas with simple, predictable properties.

import { densify } from './geo.js';

const DENSIFY_M = 25;

function color(c, fallback) {
  if (typeof c !== 'string' || !c.trim()) return fallback;
  c = c.trim();
  if (/^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(c)) return `#${c}`;
  return c;
}

const lonLat = (c) => [Number(c[0]), Number(c[1])];

/**
 * Returns {type:'FeatureCollection', features} with properties
 *   {id, kind: 'line'|'point'|'area', name, description, color, width}
 * Line coordinates are densified (for smooth profiles) and stripped to [lon, lat];
 * elevations are filled in later from the DEM. Original elevations are kept in `srcEle`
 * coordinates when present, as a fallback.
 */
export function normalizeGeoJSON(input) {
  let fc = input;
  if (typeof fc === 'string') fc = JSON.parse(fc);
  if (fc.type === 'Feature') fc = { type: 'FeatureCollection', features: [fc] };
  else if (fc.type !== 'FeatureCollection') fc = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: fc }] };

  const out = [];
  let n = 0;
  const push = (kind, geometry, p) => {
    out.push({
      type: 'Feature',
      geometry,
      properties: {
        id: `f${++n}`,
        kind,
        name: String(p.title ?? p.name ?? p.Name ?? '').trim(),
        description: String(p.description ?? p.desc ?? '').trim(),
        color: color(kind === 'point' ? p['marker-color'] ?? p.stroke : p.stroke ?? p['marker-color'], kind === 'point' ? '#d9381e' : '#e4572e'),
        width: Number(p['stroke-width']) || 3,
      },
    });
  };
  const keepEle = (coords) => coords.map((c) => (c.length > 2 && c[2] !== null && c[2] !== '' && Number.isFinite(Number(c[2])) ? [Number(c[0]), Number(c[1]), Number(c[2])] : lonLat(c)));

  const walk = (geom, props) => {
    if (!geom) return;
    switch (geom.type) {
      case 'Point':
        push('point', { type: 'Point', coordinates: keepEle([geom.coordinates])[0] }, props);
        break;
      case 'MultiPoint':
        geom.coordinates.forEach((c) => walk({ type: 'Point', coordinates: c }, props));
        break;
      case 'LineString':
        if (geom.coordinates.length >= 2)
          push('line', { type: 'LineString', coordinates: densify(keepEle(geom.coordinates), DENSIFY_M) }, props);
        break;
      case 'MultiLineString':
        geom.coordinates.forEach((c) => walk({ type: 'LineString', coordinates: c }, props));
        break;
      case 'Polygon':
        push('area', { type: 'Polygon', coordinates: geom.coordinates.map((r) => r.map(lonLat)) }, props);
        break;
      case 'MultiPolygon':
        geom.coordinates.forEach((c) => walk({ type: 'Polygon', coordinates: c }, props));
        break;
      case 'GeometryCollection':
        geom.geometries.forEach((g) => walk(g, props));
        break;
    }
  };
  for (const f of fc.features || []) walk(f.geometry, f.properties || {});
  return { type: 'FeatureCollection', features: out };
}

export function summarize(fc) {
  const s = { line: 0, point: 0, area: 0 };
  for (const f of fc.features) s[f.properties.kind]++;
  return s;
}
