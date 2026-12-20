// Trip planner model: lines made of control points, named waypoints, undo history, and the
// conversion to and from the app's trip features. Pure module (no DOM), used by the planner
// page and the tests.
//
// A line is a list of control points. The leg into point i (from point i-1) either follows the
// trail network (pts[i].snap = true) or is drawn straight (off-trail). Legs are computed
// separately (routeLeg) and cached by their key, so moving one point only re-routes its two legs.

import { buildGraph, snapToGraph, route } from './graph.js';
import { bboxOf, densify, haversine, padBbox, cumulativeDistance, projectOnSegment, makeProjector } from './geo.js';
import { simplify } from './share.js';

export const LINE_COLORS = ['#e4572e', '#7b3fa0', '#1b8a5a', '#b8860b', '#c2185b', '#00838f'];
export const DENSIFY_M = 25;
// A control point further than this from any trail can't start or end a trail leg.
export const MAX_SNAP_M = 250;

let seq = 0;
export const newId = (prefix) => `${prefix}${Date.now().toString(36)}${(seq++).toString(36)}`;

export function emptyPlan() {
  return { name: '', lines: [], points: [], active: null };
}

const isLonLat = (c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90;

/**
 * A plan read back from storage, with anything malformed dropped: lines keep only well-formed
 * control points, waypoints need a position. Returns null when it isn't a plan at all.
 */
export function sanitizePlan(d) {
  if (!d || typeof d !== 'object' || !Array.isArray(d.lines) || !Array.isArray(d.points)) return null;
  const str = (v) => (typeof v === 'string' ? v : '');
  const lines = d.lines
    .filter((l) => l && typeof l === 'object' && Array.isArray(l.pts))
    .map((l, i) => ({
      ...l,
      id: str(l.id) || newId('l'),
      name: str(l.name),
      color: /^#[0-9a-f]{3,8}$/i.test(l.color) ? l.color : LINE_COLORS[i % LINE_COLORS.length],
      pts: l.pts.filter((p) => p && isLonLat(p.c)).map((p) => ({ ...p, c: p.c.slice(0, 2), snap: snapValue(p.snap) })),
    }));
  const points = d.points
    .filter((p) => p && isLonLat(p.c))
    .map((p) => ({ ...p, id: str(p.id) || newId('w'), name: str(p.name), description: str(p.description), c: p.c.slice(0, 2) }));
  const active = lines.some((l) => l.id === d.active) ? d.active : (lines[0]?.id ?? null);
  return { ...emptyPlan(), name: str(d.name), lines, points, active };
}

export function addLine(plan, name) {
  const n = plan.lines.length;
  const line = { id: newId('l'), name: name || (n ? `Line ${n + 1}` : 'Route'), color: LINE_COLORS[n % LINE_COLORS.length], pts: [] };
  plan.lines.push(line);
  plan.active = line.id;
  return line;
}

export const activeLine = (plan) => plan.lines.find((l) => l.id === plan.active) || null;

const r6 = (v) => Math.round(v * 1e6) / 1e6;
/** snap: false = straight leg into this point, true = follow trails, 'r' = follow trails and roads. */
export const snapValue = (v) => (v === 'r' || v === 2 ? 'r' : !!v);
export const pt = (lonLat, snap) => ({ c: [r6(lonLat[0]), r6(lonLat[1])], snap: snapValue(snap) });

/** Cache key of the leg a -> b (control points). */
export function legKey(a, b) {
  return `${a.c[0]},${a.c[1]}>${b.c[0]},${b.c[1]}${b.snap === 'r' ? 'r' : b.snap ? 's' : ''}`;
}

/** Legs of a line: [{a, b, key}], one per consecutive pair of control points. */
export function legsOf(line) {
  const out = [];
  for (let i = 1; i < line.pts.length; i++) out.push({ i, a: line.pts[i - 1], b: line.pts[i], key: legKey(line.pts[i - 1], line.pts[i]) });
  return out;
}

/** Area to load trails from when routing a -> b: their bbox, grown so detours fit. */
export function legBbox(a, b) {
  const span = haversine(a, b) / 1000;
  const w = Math.min(a[0], b[0]);
  const e = Math.max(a[0], b[0]);
  const s = Math.min(a[1], b[1]);
  const n = Math.max(a[1], b[1]);
  return padBbox([w, s, e, n], Math.max(1, span * 0.35));
}

/**
 * Route one leg over trail lines.
 * @param net  [{id, coords}] trail lines with [lon, lat, ele?] (only the ones near the leg)
 * @returns {coords, kind: 'trail'|'straight', reason?: 'far'|'nopath'}
 *   Off-trail ends are joined to the trail with a straight piece. Coordinates are densified
 *   to DENSIFY_M; elevations are added by the caller.
 */
export function routeLeg(net, a, b, { maxSnapM = MAX_SNAP_M } = {}) {
  const straight = (reason) => ({ coords: densify([a.slice(0, 2), b.slice(0, 2)], DENSIFY_M), kind: 'straight', ...(reason ? { reason } : {}) });
  const g = buildGraph(net);
  const A = snapToGraph(g, a);
  const B = snapToGraph(g, b);
  if (!A || !B || A.dist > maxSnapM || B.dist > maxSnapM) return straight('far');
  const r = route(g, A, B);
  if (!r) return straight('nopath');
  const coords = r.coords.map((c) => c.slice(0, 2));
  if (A.dist > 1) coords.unshift(a.slice(0, 2));
  if (B.dist > 1) coords.push(b.slice(0, 2));
  return { coords: densify(coords, DENSIFY_M), kind: 'trail' };
}

/** Whole line from its legs' coordinates (each leg's first point repeats the previous leg's last). */
export function joinLegs(legCoords) {
  const out = [];
  for (const c of legCoords) out.push(...(out.length ? c.slice(1) : c));
  return out;
}

/**
 * Where a line goes over ground it already covered (out-and-backs, the stem of a key/lollipop).
 * A vertex is "repeated" when it lies within `tolM` of a part of the line at least `gapM` away
 * along it; runs shorter than `minM` (trail crossings) are dropped and gaps shorter than `minM`
 * between runs are filled.
 * @param coords [lon, lat] of the whole line, densified (segments of DENSIFY_M or less)
 * @returns {seg: Uint8Array (1 per repeated segment, coords.length - 1 long), length: m repeated}
 */
export function repeatedSegments(coords, { tolM = 12, gapM = 60, minM = 60 } = {}) {
  const n = coords.length;
  const seg = new Uint8Array(Math.max(0, n - 1));
  if (n < 3) return { seg, length: 0 };
  const proj = makeProjector(coords[0][1]);
  const P = coords.map(proj.fwd);
  const d = cumulativeDistance(coords);
  // Segments bucketed in a grid, so each vertex only checks its neighbourhood.
  const cell = 30;
  const grid = new Map();
  const key = (x, y) => `${x},${y}`;
  for (let j = 0; j < n - 1; j++) {
    const [a, b] = [P[j], P[j + 1]];
    const x0 = Math.floor((Math.min(a[0], b[0]) - tolM) / cell), x1 = Math.floor((Math.max(a[0], b[0]) + tolM) / cell);
    const y0 = Math.floor((Math.min(a[1], b[1]) - tolM) / cell), y1 = Math.floor((Math.max(a[1], b[1]) + tolM) / cell);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = key(x, y);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(j);
    }
  }
  const rep = new Uint8Array(n);
  const tol2 = tolM * tolM;
  for (let i = 0; i < n; i++) {
    const list = grid.get(key(Math.floor(P[i][0] / cell), Math.floor(P[i][1] / cell)));
    if (!list) continue;
    for (const j of list) {
      if (d[j + 1] > d[i] - gapM && d[j] < d[i] + gapM) continue; // the line right here
      if (projectOnSegment(P[i], P[j], P[j + 1]).d2 <= tol2) {
        rep[i] = 1;
        break;
      }
    }
  }
  for (let k = 0; k < n - 1; k++) seg[k] = rep[k] & rep[k + 1];
  // Runs of equal flags as [start, end) segment ranges, then smooth: fill short gaps, drop short runs.
  const runs = () => {
    const out = [];
    for (let k = 0; k < n - 1;) {
      let e = k;
      while (e < n - 1 && seg[e] === seg[k]) e++;
      out.push({ v: seg[k], s: k, e, len: d[e] - d[k] });
      k = e;
    }
    return out;
  };
  for (const r of runs()) if (!r.v && r.s > 0 && r.e < n - 1 && r.len < minM) seg.fill(1, r.s, r.e);
  let length = 0;
  for (const r of runs()) {
    if (r.v && r.len < minM) seg.fill(0, r.s, r.e);
    else if (r.v) length += r.len;
  }
  return { seg, length };
}

/**
 * Direction of a loop (a line that ends within `closeM` of its start): 'clockwise' or
 * 'counterclockwise' by the signed area it encloses; null for lines that aren't loops.
 * Retraced parts (the stem of a key-shaped route) enclose nothing, so they don't count.
 * @param repeatedM length of the line that repeats itself (repeatedSegments().length); the rest
 *   must be at least 300 m and enclose a real area to count as a loop.
 */
export function loopDirection(coords, { closeM = 150, repeatedM = repeatedSegments(coords).length } = {}) {
  if (coords.length < 4 || haversine(coords[0], coords.at(-1)) > closeM) return null;
  const U = cumulativeDistance(coords).at(-1) - repeatedM;
  if (U < 300) return null;
  const proj = makeProjector(coords[0][1]);
  const P = coords.map(proj.fwd);
  let a = 0;
  for (let i = 0; i < P.length; i++) {
    const p = P[i];
    const q = P[(i + 1) % P.length];
    a += (p[0] - P[0][0]) * (q[1] - P[0][1]) - (q[0] - P[0][0]) * (p[1] - P[0][1]);
  }
  if (Math.abs(a / 2) < 0.01 * U * U) return null; // a thin sliver: an out-and-back, not a loop
  return a < 0 ? 'clockwise' : 'counterclockwise';
}

/**
 * Split each leg's coordinates where the line starts or stops repeating itself.
 * @param legCoords coordinates of each leg (joined as joinLegs() does)
 * @param seg       repeatedSegments(joinLegs(legCoords)).seg
 * @returns [{leg (index), rep (0|1), coords}]
 */
export function splitLegsByRepeat(legCoords, seg) {
  const out = [];
  let base = 0; // index of the leg's first coordinate in the joined line
  legCoords.forEach((c, leg) => {
    let s = 0;
    for (let k = 1; k <= c.length - 1; k++) {
      const v = seg[base + k - 1] ?? 0;
      const next = k < c.length - 1 ? seg[base + k] ?? 0 : -1;
      if (next !== v) {
        out.push({ leg, rep: v, coords: c.slice(s, k + 1) });
        s = k;
      }
    }
    if (c.length === 1) out.push({ leg, rep: 0, coords: c });
    base += c.length - 1;
  });
  return out;
}

/**
 * Trip features (the shape geojson.js normalizes to) from a plan.
 * @param coordsOf (line) => full coordinates of the line, or null when not ready
 */
export function planToFeatures(plan, coordsOf) {
  const out = [];
  let n = 0;
  for (const l of plan.lines) {
    const coords = l.pts.length >= 2 ? coordsOf(l) : null;
    if (!coords || coords.length < 2) continue;
    out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: { id: `f${++n}`, kind: 'line', name: l.name, description: '', color: l.color, width: 3 } });
  }
  for (const p of plan.points)
    out.push({ type: 'Feature', geometry: { type: 'Point', coordinates: p.c.slice() }, properties: { id: `f${++n}`, kind: 'point', name: p.name, description: p.description || '', color: '#d9381e', width: 3 } });
  return out;
}

/** The "ssm.plan" member saved in exported GeoJSON, so the planner can reopen it with its control points. */
export function planMember(plan) {
  return {
    lines: plan.lines.filter((l) => l.pts.length).map((l) => ({ name: l.name, color: l.color, pts: l.pts.map((p) => [p.c[0], p.c[1], p.snap === 'r' ? 2 : p.snap ? 1 : 0]) })),
  };
}

/** Trip region for export: everything in the plan plus `marginKm`. */
export function planRegion(features, marginKm) {
  const b = bboxOf({ type: 'FeatureCollection', features });
  return b ? padBbox(b, marginKm) : null;
}

/**
 * A plan from any GeoJSON: an export of this planner (control points kept), a CalTopo export,
 * or a shared trip. Lines without control points become off-trail lines through their vertices,
 * simplified to within `exactTolM` of the original (Douglas-Peucker).
 * Returns {plan, raw}: raw maps those lines' ids to their original coordinates, for fitLine().
 */
export function importGeoJSON(fc, { exactTolM = 5 } = {}) {
  const plan = emptyPlan();
  const raw = new Map();
  plan.name = typeof fc?.name === 'string' ? fc.name : '';
  const saved = fc?.ssm?.plan;
  if (saved && Array.isArray(saved.lines)) {
    for (const l of saved.lines) {
      if (!Array.isArray(l.pts)) continue;
      const line = addLine(plan, String(l.name || ''));
      if (typeof l.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(l.color)) line.color = l.color;
      line.pts = l.pts.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])).map((p) => pt(p, p[2]));
    }
  }
  const feats = fc?.type === 'FeatureCollection' ? fc.features || [] : fc?.type === 'Feature' ? [fc] : [];
  const lineGeoms = [];
  const walk = (g, props) => {
    if (!g) return;
    if (g.type === 'LineString') lineGeoms.push({ coords: g.coordinates, props });
    else if (g.type === 'MultiLineString') g.coordinates.forEach((c) => lineGeoms.push({ coords: c, props }));
    else if (g.type === 'Point') plan.points.push({ id: newId('w'), name: String(props.title ?? props.name ?? '').trim(), description: String(props.description ?? '').trim(), c: [r6(g.coordinates[0]), r6(g.coordinates[1])] });
    else if (g.type === 'GeometryCollection') g.geometries.forEach((x) => walk(x, props));
  };
  for (const f of feats) walk(f.geometry, f.properties || {});
  if (!plan.lines.length) {
    for (const { coords, props } of lineGeoms) {
      const c2 = (coords || []).filter((c) => Number.isFinite(c?.[0]) && Number.isFinite(c?.[1])).map((c) => [Number(c[0]), Number(c[1])]);
      if (c2.length < 2) continue;
      const line = addLine(plan, String(props.title ?? props.name ?? '').trim());
      const color = props.stroke ?? props['marker-color'];
      if (typeof color === 'string' && /^#?[0-9a-f]{6}$/i.test(color)) line.color = color.startsWith('#') ? color : `#${color}`;
      line.pts = simplify(c2, exactTolM).map((c) => pt(c, false));
      raw.set(line.id, c2);
    }
  }
  plan.active = plan.lines[0]?.id ?? null;
  return { plan, raw };
}

export const planFromGeoJSON = (fc, opts) => importGeoJSON(fc, opts).plan;

/**
 * Control points for an existing line (e.g. drawn in CalTopo) that reproduce it with as few
 * points as possible: wherever the line runs along the trail network, one trail-following leg
 * per stretch the router reproduces within `tolM`; elsewhere off-trail points simplified to
 * `exactTolM`. Greedy: from each point, the furthest point (up to `maxStepM` ahead) whose
 * routed path stays within `tolM` of the line and isn't much longer than it.
 * @param coords [lon, lat] of the original line
 * @param g      buildGraph() of the trails around it
 * @returns [{c, snap}] control points
 */
export function fitLine(coords, g, { tolM = 25, exactTolM = 5, maxStepM = 5000, snap = true } = {}) {
  const s = densify(coords.map((c) => [c[0], c[1]]), DENSIFY_M);
  const n = s.length;
  const d = cumulativeDistance(s);
  const P = s.map(g.proj.fwd);
  const snaps = new Array(n);
  const snapAt = (i) => (snaps[i] === undefined ? (snaps[i] = snapToGraph(g, s[i])) : snaps[i]);
  const near = (i) => !!snapAt(i) && snapAt(i).dist <= tolM;
  const fits = (i, j) => {
    if (!near(j)) return false;
    const r = route(g, snapAt(i), snapAt(j));
    if (!r || r.length > (d[j] - d[i]) * 1.15 + 2 * tolM) return false;
    const R = r.coords.map(g.proj.fwd);
    for (let k = i; k <= j; k++) {
      let ok = false;
      for (let m = 1; m < R.length && !ok; m++) ok = projectOnSegment(P[k], R[m - 1], R[m]).d2 <= tolM * tolM;
      if (!ok && R.length === 1) ok = (P[k][0] - R[0][0]) ** 2 + (P[k][1] - R[0][1]) ** 2 <= tolM * tolM;
      if (!ok) return false;
    }
    return true;
  };
  const indexAt = (dist) => {
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (d[m] < dist) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const out = [pt(s[0], false)];
  let offFrom = null; // start index of the current off-trail stretch
  const flushOff = (end) => {
    if (offFrom == null) return;
    for (const c of simplify(s.slice(offFrom, end + 1), exactTolM).slice(1)) out.push(pt(c, false));
    offFrom = null;
  };
  let i = 0;
  while (i < n - 1) {
    let best = -1;
    if (near(i)) {
      let bad = -1;
      for (let L = 100; ; L *= 2) {
        const j = indexAt(d[i] + Math.min(L, maxStepM));
        if (j <= i) break;
        if (fits(i, j)) {
          best = j;
          if (j === n - 1 || L >= maxStepM) break;
        } else {
          bad = j;
          break;
        }
      }
      if (best < 0 && bad > i + 1) {
        // Shorter than 100 m: still worth a trail leg if it fits (e.g. the last bit of a line).
        for (let j = bad - 1; j > i + 1 && best < 0; j = Math.floor((i + j) / 2)) if (fits(i, j)) best = j;
      } else if (best >= 0 && bad > best + 1) {
        let lo = best;
        let hi = bad;
        while (hi - lo > 1) {
          const m = (lo + hi) >> 1;
          if (fits(i, m)) lo = m;
          else hi = m;
        }
        best = lo;
      }
    }
    if (best > i) {
      flushOff(i);
      out[out.length - 1] = pt(snapAt(i).coord, out[out.length - 1].snap); // start the leg on the trail
      out.push(pt(snapAt(best).coord, snap));
      i = best;
    } else {
      if (offFrom == null) offFrom = i;
      i++;
    }
  }
  flushOff(n - 1);
  return out;
}

/** Snapshot-based undo/redo. States are stored as JSON strings. */
export class History {
  constructor(limit = 200) {
    this.limit = limit;
    this.past = [];
    this.future = [];
  }
  /** Record `state` as it was before a change. */
  push(state) {
    const s = JSON.stringify(state);
    if (this.past.at(-1) === s) return;
    this.past.push(s);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  undo(current) {
    if (!this.past.length) return null;
    this.future.push(JSON.stringify(current));
    return JSON.parse(this.past.pop());
  }
  redo(current) {
    if (!this.future.length) return null;
    this.past.push(JSON.stringify(current));
    return JSON.parse(this.future.pop());
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
}
