// Trip planner model: lines made of control points, named waypoints, undo history, and the
// conversion to and from the app's trip features. Pure module (no DOM), used by the planner
// page and the tests.
//
// A line is a list of control points. The leg into point i (from point i-1) either follows the
// trail network (pts[i].snap = true) or is drawn straight (off-trail). Legs are computed
// separately (routeLeg) and cached by their key, so moving one point only re-routes its two legs.

import { buildGraph, snapToGraph, route } from './graph.js';
import { bboxOf, densify, haversine, padBbox } from './geo.js';

export const LINE_COLORS = ['#e4572e', '#7b3fa0', '#1b8a5a', '#b8860b', '#c2185b', '#00838f'];
export const DENSIFY_M = 25;
// A control point further than this from any trail can't start or end a trail leg.
export const MAX_SNAP_M = 250;

let seq = 0;
export const newId = (prefix) => `${prefix}${Date.now().toString(36)}${(seq++).toString(36)}`;

export function emptyPlan() {
  return { name: '', lines: [], points: [], active: null };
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
export const pt = (lonLat, snap) => ({ c: [r6(lonLat[0]), r6(lonLat[1])], snap: !!snap });

/** Cache key of the leg a -> b (control points). */
export function legKey(a, b) {
  return `${a.c[0]},${a.c[1]}>${b.c[0]},${b.c[1]}${b.snap ? 's' : ''}`;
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
    lines: plan.lines.filter((l) => l.pts.length).map((l) => ({ name: l.name, color: l.color, pts: l.pts.map((p) => [p.c[0], p.c[1], p.snap ? 1 : 0]) })),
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
 * thinned to about one point per `thinM`.
 */
export function planFromGeoJSON(fc, { thinM = 40 } = {}) {
  const plan = emptyPlan();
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
      if (!coords || coords.length < 2) continue;
      const line = addLine(plan, String(props.title ?? props.name ?? '').trim());
      const color = props.stroke ?? props['marker-color'];
      if (typeof color === 'string' && /^#?[0-9a-f]{6}$/i.test(color)) line.color = color.startsWith('#') ? color : `#${color}`;
      let last = null;
      coords.forEach((c, i) => {
        if (i === 0 || i === coords.length - 1 || haversine(last, c) >= thinM) {
          line.pts.push(pt(c, false));
          last = c;
        }
      });
    }
  }
  plan.active = plan.lines[0]?.id ?? null;
  return plan;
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
