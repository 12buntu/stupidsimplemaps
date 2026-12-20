// The default trail network of a trip: trail lines decoded from the trip's own trails.pmtiles
// (saved at trip creation), joined across tile borders, for routing and for tapping a trail.
// Pure module apart from the archive it reads; used by the importer and the tests.

import { tilesInBbox } from './geo.js';
import { tileLines, joinPieces } from './mvt.js';

export const TRAILS_LAYER = 'trails';

/**
 * @param archive  pmtiles.PMTiles over the trails file
 * @param bbox     [w, s, e, n] of the trip
 * @param zoom     zoom to read (the archive's max zoom: full detail)
 * @returns {Promise<Array<{id:string, props:object, coords:number[][]}>>}
 */
export async function readNetwork(archive, bbox, zoom, { signal } = {}) {
  const pieces = [];
  for (const { x, y } of tilesInBbox(bbox, zoom, zoom)) {
    signal?.throwIfAborted();
    const r = await archive.getZxy(zoom, x, y);
    if (r) pieces.push(...tileLines(new Uint8Array(r.data), TRAILS_LAYER, zoom, x, y));
  }
  return joinPieces(pieces).map((p, i) => ({
    id: `t${p.id ?? 'x'}-${i}`,
    props: tidyProps(p.props),
    coords: p.coords,
  }));
}

const KEEP = ['name', 'kind', 'src', 'route', 'rnet', 'ref', 'sac', 'class'];
function tidyProps(p) {
  const out = {};
  for (const k of KEEP) if (p[k] != null && p[k] !== '') out[k] = p[k];
  return out;
}

/** Human label for a default trail. */
export function trailLabel(props) {
  if (props.name) return props.name;
  if (props.route) return props.route;
  const kinds = { track: 'Track', bridleway: 'Bridleway', steps: 'Steps', cycleway: 'Bike path', footway: 'Footpath', road: 'Road' };
  return kinds[props.kind] || 'Unnamed trail';
}

export const SOURCE_LABEL = { osm: 'OpenStreetMap', usfs: 'US Forest Service', nps: 'National Park Service' };

/**
 * Your drawn lines win where they overlap a default trail. A CalTopo line traced along a trail
 * is never exactly on it, so routing over both zigzags between them. Drop the parts of default
 * trails that run within `matchM` of a drawn line and keep the rest, each kept piece joined to
 * the drawn line at the point where the trail leaves or meets it (so side trails and crossings
 * still connect). Pure: returns new lines, same ids (pieces get "~n" suffixes).
 * @param network [{id, props, coords}]   default trails
 * @param drawn   [{coords}]              your lines
 */
export function trimNetwork(network, drawn, { matchM = 20, minM = 60, stepM = 8 } = {}) {
  drawn = drawn.filter((l) => l.coords?.length >= 2);
  if (!drawn.length || !network.length) return network;
  const lat0 = drawn[0].coords[0][1];
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110540;
  const cell = Math.max(matchM, 25);
  const grid = new Map();
  const key = (cx, cy) => cx + ',' + cy;
  const segs = [];
  for (const l of drawn)
    for (let i = 0; i + 1 < l.coords.length; i++) {
      const a = l.coords[i];
      const b = l.coords[i + 1];
      const s = { ax: a[0] * kx, ay: a[1] * ky, bx: b[0] * kx, by: b[1] * ky, a, b };
      const si = segs.push(s) - 1;
      for (let cx = Math.floor(Math.min(s.ax, s.bx) / cell); cx <= Math.floor(Math.max(s.ax, s.bx) / cell); cx++)
        for (let cy = Math.floor(Math.min(s.ay, s.by) / cell); cy <= Math.floor(Math.max(s.ay, s.by) / cell); cy++) {
          const k = key(cx, cy);
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push(si);
        }
    }
  // Nearest point on a drawn line within matchM: [lon, lat, ele?] or null.
  const near = (c) => {
    const px = c[0] * kx;
    const py = c[1] * ky;
    const cx0 = Math.floor(px / cell);
    const cy0 = Math.floor(py / cell);
    let best = null;
    for (let cx = cx0 - 1; cx <= cx0 + 1; cx++)
      for (let cy = cy0 - 1; cy <= cy0 + 1; cy++)
        for (const si of grid.get(key(cx, cy)) || []) {
          const s = segs[si];
          const dx = s.bx - s.ax;
          const dy = s.by - s.ay;
          const L = dx * dx + dy * dy;
          const t = L ? Math.max(0, Math.min(1, ((px - s.ax) * dx + (py - s.ay) * dy) / L)) : 0;
          const d2 = (px - s.ax - t * dx) ** 2 + (py - s.ay - t * dy) ** 2;
          if (d2 <= matchM * matchM && (!best || d2 < best.d2)) best = { d2, s, t };
        }
    if (!best) return null;
    const { a, b } = best.s;
    const t = best.t;
    const p = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
    if (a[2] != null && b[2] != null) p.push(a[2] + t * (b[2] - a[2]));
    return p;
  };
  const dist = (p, q) => Math.hypot((p[0] - q[0]) * kx, (p[1] - q[1]) * ky);

  const out = [];
  for (const l of network) {
    // Sample the trail every stepM, remembering which samples are original vertices.
    const pts = [];
    const orig = [];
    const c = l.coords;
    pts.push(c[0]);
    orig.push(true);
    for (let i = 1; i < c.length; i++) {
      const n = Math.max(1, Math.floor(dist(c[i - 1], c[i]) / stepM));
      for (let k = 1; k <= n; k++) {
        const t = k / n;
        const p = c[i - 1].map((v, j) => (c[i][j] == null ? v : v + t * (c[i][j] - v)));
        pts.push(k === n ? c[i] : p);
        orig.push(k === n);
      }
    }
    const nr = pts.map(near);
    if (nr.every((x) => !x)) {
      out.push(l);
      continue;
    }
    let piece = 0;
    for (let i = 0; i < pts.length; ) {
      if (nr[i]) {
        i++;
        continue;
      }
      let j = i;
      while (j < pts.length && !nr[j]) j++;
      const part = [];
      for (let k = i; k < j; k++) if (orig[k] || k === i || k === j - 1) part.push(pts[k]);
      if (i > 0) part.unshift(nr[i - 1]);
      if (j < pts.length) part.push(nr[j]);
      let len = 0;
      for (let k = 1; k < part.length; k++) len += dist(part[k - 1], part[k]);
      // A short stretch between two touches of the drawn line is just the two wobbling apart.
      const between = i > 0 && j < pts.length;
      if (part.length >= 2 && len > 1 && (!between || len >= minM)) out.push({ ...l, id: `${l.id}~${piece++}`, coords: part });
      i = j;
    }
  }
  return out;
}

/**
 * The same for your own lines among themselves (e.g. "Day 3" drawn along a line you also
 * drew as "Appalachian Trail"): longer lines win, shorter ones keep only what they add.
 * Pieces keep `base`, the id of the line they came from.
 */
export function mergeOverlaps(lines, opts) {
  const len = (c) => c.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - c[i - 1][0], (p[1] - c[i - 1][1]) * 1.2) : 0), 0);
  const sorted = lines.filter((l) => l.coords?.length >= 2).map((l) => ({ ...l, base: l.id, len: len(l.coords) }));
  sorted.sort((a, b) => b.len - a.len);
  const kept = [];
  for (const l of sorted) kept.push(...(kept.length ? trimNetwork([l], kept, opts) : [l]));
  return kept;
}
