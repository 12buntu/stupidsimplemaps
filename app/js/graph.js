// Trail network graph built from the imported lines, with shortest-path routing.
// Pure module: no DOM, used by the app and the tests.

import {
  haversine,
  lerpCoord,
  makeProjector,
  projectOnSegment,
  segmentIntersection,
} from './geo.js';
import { toblerSeconds, dz, smoothElevation } from './timing.js';

const CELL_M = 200;

/**
 * Build a routable graph.
 * @param {Array<{id:any, coords:number[][]}>} lines coordinates as [lon, lat, ele?]
 * @param {{endpointSnapM?:number, vertexMergeM?:number}} opts
 *   endpointSnapM: a line end this close to another line joins it (CalTopo lines
 *     are often drawn ending "near" a junction rather than exactly on it).
 *   vertexMergeM: interior vertices of different lines this close are the same node.
 */
export function buildGraph(lines, opts = {}) {
  const endpointSnapM = opts.endpointSnapM ?? 15;
  const vertexMergeM = opts.vertexMergeM ?? 1;
  lines = lines.filter((l) => l.coords && l.coords.length >= 2);
  if (!lines.length) return emptyGraph();
  // Smoothed, gap-filled elevations: missing ones must not count as 0 m, and DEM noise
  // must not make every climb look steeper than it is.
  lines = lines.map((l) => ({ ...l, coords: smoothElevation(l.coords) }));

  let latSum = 0;
  let latN = 0;
  for (const l of lines) for (const c of l.coords) (latSum += c[1]), latN++;
  const proj = makeProjector(latSum / latN);
  const P = lines.map((l) => l.coords.map(proj.fwd));

  // Spatial index of segments.
  const grid = new Map();
  const key = (cx, cy) => cx + ',' + cy;
  P.forEach((pts, li) => {
    for (let si = 0; si < pts.length - 1; si++) {
      const a = pts[si];
      const b = pts[si + 1];
      const x0 = Math.floor(Math.min(a[0], b[0]) / CELL_M);
      const x1 = Math.floor(Math.max(a[0], b[0]) / CELL_M);
      const y0 = Math.floor(Math.min(a[1], b[1]) / CELL_M);
      const y1 = Math.floor(Math.max(a[1], b[1]) / CELL_M);
      for (let cx = x0; cx <= x1; cx++)
        for (let cy = y0; cy <= y1; cy++) {
          const k = key(cx, cy);
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push([li, si]);
        }
    }
  });

  // Split points per line: Map line -> array of {si, t}.
  const splits = lines.map(() => []);
  const addSplit = (li, si, t) => {
    const n = P[li].length - 1;
    if (t <= 1e-9) splits[li].push({ si, t: 0 });
    else if (t >= 1 - 1e-9) splits[li].push({ si: Math.min(si + 1, n), t: 0 });
    else splits[li].push({ si, t });
  };

  // 1. Crossings between segments.
  const seen = new Set();
  for (const cell of grid.values()) {
    for (let i = 0; i < cell.length; i++)
      for (let j = i + 1; j < cell.length; j++) {
        const [la, sa] = cell[i];
        const [lb, sb] = cell[j];
        if (la === lb && Math.abs(sa - sb) <= 1) continue;
        const pk = la < lb || (la === lb && sa < sb) ? `${la}:${sa}|${lb}:${sb}` : `${lb}:${sb}|${la}:${sa}`;
        if (seen.has(pk)) continue;
        seen.add(pk);
        const hit = segmentIntersection(P[la][sa], P[la][sa + 1], P[lb][sb], P[lb][sb + 1]);
        if (hit) {
          addSplit(la, sa, hit.t);
          addSplit(lb, sb, hit.u);
        }
      }
  }

  // 2. Line ends that stop short of (or overshoot onto) another line. An end joins the nearest
  // point of *every* line within reach, not just the nearest line: a loop or out-and-back ends
  // on itself, and joining only that would leave it cut off from the lines around it.
  const nearSegments = (p, maxD, skip) => {
    const cx = Math.floor(p[0] / CELL_M);
    const cy = Math.floor(p[1] / CELL_M);
    const best = new Map(); // line -> {li, si, t, d2}
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const cell = grid.get(key(cx + dx, cy + dy));
        if (!cell) continue;
        for (const [li, si] of cell) {
          if (skip(li, si)) continue;
          const r = projectOnSegment(p, P[li][si], P[li][si + 1]);
          const b = best.get(li);
          if (r.d2 <= maxD * maxD && (!b || r.d2 < b.d2)) best.set(li, { li, si, t: r.t, d2: r.d2 });
        }
      }
    return [...best.values()];
  };
  const extraEdges = []; // [lineA, vertexA, lineB, {si,t}] connectors for snapped ends
  P.forEach((pts, li) => {
    for (const end of [0, pts.length - 1]) {
      const p = pts[end];
      for (const best of nearSegments(p, endpointSnapM, (l2, s2) =>
        l2 === li && (end === 0 ? s2 <= 1 : s2 >= pts.length - 3),
      )) {
        addSplit(best.li, best.si, best.t);
        extraEdges.push({ li, vi: end, to: { li: best.li, si: best.si, t: best.t } });
      }
    }
  });

  // 3. Expand each line's vertex list with its split points.
  const expanded = lines.map((l, li) => {
    const bySeg = new Map();
    for (const s of splits[li]) {
      if (s.t === 0) continue; // falls on an existing vertex
      if (!bySeg.has(s.si)) bySeg.set(s.si, []);
      bySeg.get(s.si).push(s.t);
    }
    const out = [];
    const c = l.coords;
    for (let i = 0; i < c.length; i++) {
      out.push({ c: c[i], key: `${li}:${i}:0` });
      const ts = bySeg.get(i);
      if (ts && i < c.length - 1) {
        [...new Set(ts)].sort((a, b) => a - b).forEach((t) => {
          out.push({ c: lerpCoord(c[i], c[i + 1], t), key: `${li}:${i}:${t}` });
        });
      }
    }
    return out;
  });

  // 4. Nodes: identical/near-identical positions on different lines merge.
  const nodes = [];
  const nodeGrid = new Map();
  const mergeCell = Math.max(vertexMergeM, 0.01);
  const nodeAt = (coord, li) => {
    const p = proj.fwd(coord);
    const cx = Math.floor(p[0] / mergeCell);
    const cy = Math.floor(p[1] / mergeCell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const arr = nodeGrid.get(key(cx + dx, cy + dy));
        if (!arr) continue;
        for (const id of arr) {
          const n = nodes[id];
          if (n.line === li && !n.shared) continue;
          const q = n.p;
          if ((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 <= vertexMergeM * vertexMergeM) {
            if (n.line !== li) n.shared = true;
            return id;
          }
        }
      }
    const id = nodes.length;
    nodes.push({ c: coord, p, line: li, shared: false });
    const k = key(cx, cy);
    if (!nodeGrid.has(k)) nodeGrid.set(k, []);
    nodeGrid.get(k).push(id);
    return id;
  };

  const edges = [];
  const adj = [];
  const addEdge = (u, v, line) => {
    if (u === v) return;
    const len = haversine(nodes[u].c, nodes[v].c);
    const id = edges.length;
    edges.push({ u, v, len, line });
    (adj[u] ||= []).push(id);
    (adj[v] ||= []).push(id);
  };

  const vertexNode = new Map(); // `${li}:${i}:${t}` -> node id
  expanded.forEach((verts, li) => {
    let prev = -1;
    for (const vx of verts) {
      const id = nodeAt(vx.c, li);
      vertexNode.set(vx.key, id);
      if (prev >= 0) addEdge(prev, id, lines[li].id);
      prev = id;
    }
  });
  // Connect snapped line ends to the split point they snapped to.
  for (const e of extraEdges) {
    const a = vertexNode.get(`${e.li}:${e.vi}:0`);
    const tk = e.to.t <= 1e-9 ? `${e.to.li}:${e.to.si}:0` : e.to.t >= 1 - 1e-9 ? `${e.to.li}:${e.to.si + 1}:0` : `${e.to.li}:${e.to.si}:${e.to.t}`;
    const b = vertexNode.get(tk);
    if (a !== undefined && b !== undefined) addEdge(a, b, null);
  }

  for (let i = 0; i < nodes.length; i++) adj[i] ||= [];
  return withIndex({ nodes: nodes.map((n) => ({ c: n.c })), edges, adj, proj });
}

function emptyGraph() {
  return { nodes: [], edges: [], adj: [], proj: makeProjector(0) };
}

/**
 * Adds what makes queries fast on a big network: `comp`, each node's connected component (so a
 * route between unconnected pieces fails at once instead of searching everything reachable),
 * and `egrid`, the edges by grid cell, for snapping without scanning every edge.
 */
function withIndex(g) {
  const comp = new Int32Array(g.nodes.length).fill(-1);
  for (let s = 0, c = 0; s < g.nodes.length; s++) {
    if (comp[s] >= 0) continue;
    const stack = [s];
    comp[s] = c;
    while (stack.length) {
      const n = stack.pop();
      for (const ei of g.adj[n]) {
        const e = g.edges[ei];
        const m = e.u === n ? e.v : e.u;
        if (comp[m] < 0) (comp[m] = c), stack.push(m);
      }
    }
    c++;
  }
  const xy = g.nodes.map((n) => g.proj.fwd(n.c));
  const egrid = new Map();
  const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  g.edges.forEach((e, i) => {
    const a = xy[e.u];
    const b = xy[e.v];
    const x0 = Math.floor(Math.min(a[0], b[0]) / CELL_M);
    const x1 = Math.floor(Math.max(a[0], b[0]) / CELL_M);
    const y0 = Math.floor(Math.min(a[1], b[1]) / CELL_M);
    const y1 = Math.floor(Math.max(a[1], b[1]) / CELL_M);
    box.x0 = Math.min(box.x0, x0), box.x1 = Math.max(box.x1, x1), box.y0 = Math.min(box.y0, y0), box.y1 = Math.max(box.y1, y1);
    for (let cx = x0; cx <= x1; cx++)
      for (let cy = y0; cy <= y1; cy++) {
        const k = cx + ',' + cy;
        if (!egrid.has(k)) egrid.set(k, []);
        egrid.get(k).push(i);
      }
  });
  return { ...g, comp, xy, egrid, ebox: box };
}

const SNAP_RINGS = 64; // grid rings searched before falling back to scanning every edge

/** Nearest point on the network to [lon, lat]. Returns {edge, t, coord, dist} or null. */
export function snapToGraph(g, lonLat) {
  if (!g.edges.length) return null;
  const p = g.proj.fwd(lonLat);
  let best = null;
  const xy = g.xy || g.nodes.map((n) => g.proj.fwd(n.c));
  const consider = (i) => {
    const e = g.edges[i];
    const r = projectOnSegment(p, xy[e.u], xy[e.v]);
    if (!best || r.d2 < best.d2 || (r.d2 === best.d2 && i < best.edge)) best = { edge: i, t: r.t, d2: r.d2 };
  };
  // Grid rings outwards from the point's cell. Edges in ring k+1 or further are at least k cells
  // away, so stop once the best so far is closer than that.
  let done = false;
  if (g.egrid) {
    const cx = Math.floor(p[0] / CELL_M);
    const cy = Math.floor(p[1] / CELL_M);
    const { x0, x1, y0, y1 } = g.ebox;
    const maxR = Math.max(cx - x0, x1 - cx, cy - y0, y1 - cy);
    const seen = new Set();
    for (let r = 0; r <= Math.min(maxR, SNAP_RINGS); r++) {
      for (let dx = -r; dx <= r; dx++)
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          for (const i of g.egrid.get(cx + dx + ',' + (cy + dy)) || [])
            if (!seen.has(i)) seen.add(i), consider(i);
        }
      if (r === maxR || (best && Math.sqrt(best.d2) <= r * CELL_M)) {
        done = !!best;
        break;
      }
    }
  }
  if (!done) for (let i = 0; i < g.edges.length; i++) consider(i);
  const e = g.edges[best.edge];
  const coord = lerpCoord(g.nodes[e.u].c, g.nodes[e.v].c, best.t);
  return { edge: best.edge, t: best.t, coord, dist: Math.sqrt(best.d2) };
}

// Cost of walking from coordinate a to b (seconds, Tobler, direction-aware).
function cost(a, b, len) {
  return toblerSeconds(len, dz(a, b));
}

/**
 * Fastest path (Tobler hiking time) between two snapped points.
 * Returns {coords, length, seconds} or null if they are not connected.
 */
export function route(g, A, B) {
  const N = g.nodes.length;
  const dist = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const prevEdge = new Int32Array(N).fill(-1);
  const heap = new MinHeap();

  const eA = g.edges[A.edge];
  const eB = g.edges[B.edge];
  if (g.comp && g.comp[eA.u] !== g.comp[eB.u]) return null; // not connected: no search needed
  const cu = g.nodes[eA.u].c;
  const cv = g.nodes[eA.v].c;
  const seed = (n, c) => {
    if (c < dist[n]) {
      dist[n] = c;
      prev[n] = -2; // reached directly from A
      heap.push(n, c);
    }
  };
  seed(eA.u, cost(A.coord, cu, A.t * eA.len));
  seed(eA.v, cost(A.coord, cv, (1 - A.t) * eA.len));

  const targets = new Set([eB.u, eB.v]);
  let found = 0;
  while (heap.size) {
    const [n, d] = heap.pop();
    if (d > dist[n]) continue;
    if (targets.has(n) && ++found === 2) break;
    for (const ei of g.adj[n]) {
      const e = g.edges[ei];
      const m = e.u === n ? e.v : e.u;
      const nd = d + cost(g.nodes[n].c, g.nodes[m].c, e.len);
      if (nd < dist[m]) {
        dist[m] = nd;
        prev[m] = n;
        prevEdge[m] = ei;
        heap.push(m, nd);
      }
    }
  }

  const bu = g.nodes[eB.u].c;
  const bv = g.nodes[eB.v].c;
  let best = { s: Infinity, via: -1 };
  const viaU = dist[eB.u] + cost(bu, B.coord, B.t * eB.len);
  const viaV = dist[eB.v] + cost(bv, B.coord, (1 - B.t) * eB.len);
  if (viaU < best.s) best = { s: viaU, via: eB.u };
  if (viaV < best.s) best = { s: viaV, via: eB.v };
  if (A.edge === B.edge) {
    const direct = cost(A.coord, B.coord, Math.abs(A.t - B.t) * eA.len);
    if (direct <= best.s) best = { s: direct, via: -2 };
  }
  if (!isFinite(best.s)) return null;

  const coords = [A.coord];
  const segLines = []; // line id of each segment coords[k-1] -> coords[k]
  if (best.via >= 0) {
    const chain = [];
    for (let n = best.via; n >= 0; n = prev[n]) chain.push(n);
    chain.reverse().forEach((n, i) => {
      coords.push(g.nodes[n].c);
      segLines.push(i === 0 ? eA.line : g.edges[prevEdge[n]].line);
    });
  }
  coords.push(B.coord);
  segLines.push(best.via >= 0 ? eB.line : eA.line);
  let length = 0;
  // Legs: consecutive segments on the same line, with their length (connectors, line null,
  // count towards the leg before them).
  const legs = [];
  for (let i = 1; i < coords.length; i++) {
    const d = haversine(coords[i - 1], coords[i]);
    length += d;
    const l = segLines[i - 1] ?? legs.at(-1)?.line ?? null;
    if (legs.length && legs.at(-1).line === l) legs.at(-1).length += d;
    else legs.push({ line: l, length: d });
  }
  const lines = legs.map((x) => x.line).filter((l) => l != null);
  return { coords, length, seconds: best.s, lines, legs };
}

/**
 * Route through stops in order: points = [A, stop1, ..., B], each a snapToGraph() result.
 * Returns {coords, length, seconds, legs, parts:[{coords, length, seconds}]}, or
 * {failed: i} when points[i] -> points[i+1] don't connect.
 */
export function routeVia(g, points) {
  const out = { coords: [], length: 0, seconds: 0, legs: [], parts: [] };
  for (let i = 0; i + 1 < points.length; i++) {
    const r = route(g, points[i], points[i + 1]);
    if (!r) return { failed: i };
    out.coords.push(...(i ? r.coords.slice(1) : r.coords));
    out.length += r.length;
    out.seconds += r.seconds;
    out.legs.push(...r.legs);
    out.parts.push({ coords: r.coords, length: r.length, seconds: r.seconds });
  }
  return out;
}

/**
 * Where a new stop P fits best among points = [A, ..., B]: the index to insert it at
 * (1..points.length-1) that adds the least walking time. Unconnected legs cost Infinity.
 */
export function bestInsertion(g, points, P) {
  const secs = (a, b) => route(g, a, b)?.seconds ?? Infinity;
  let best = { i: points.length - 1, cost: Infinity };
  for (let i = 1; i < points.length; i++) {
    const cost = secs(points[i - 1], P) + secs(P, points[i]) - secs(points[i - 1], points[i]);
    if (cost < best.cost || (!isFinite(best.cost) && !isFinite(cost) && i === points.length - 1)) best = { i, cost };
  }
  return best.i;
}

/**
 * Readable "via" list from route legs: names of the trails taken, in order. Where two lines
 * overlap (a drawn line traced along a mapped trail, or two drawn days sharing a stretch) the
 * route flips between them every few metres; stretches shorter than minM are folded into
 * their neighbours so the list names each trail once per real use.
 * @param legs [{line, length}]  from route()
 * @param name (lineId) => string
 */
export function viaNames(legs, name, minM = 200) {
  let runs = [];
  for (const { line, length } of legs) {
    const n = line == null ? null : name(line);
    if (n == null) continue;
    if (runs.length && runs.at(-1).n === n) runs.at(-1).len += length;
    else runs.push({ n, len: length });
  }
  for (;;) {
    let k = -1;
    for (let i = 0; i < runs.length; i++) if (runs[i].len < minM && (k < 0 || runs[i].len < runs[k].len)) k = i;
    if (k < 0 || runs.length <= 1) break;
    const r = runs[k];
    const prevR = runs[k - 1];
    const nextR = runs[k + 1];
    // Give its length to the longer neighbour, then merge equal neighbours.
    const to = !prevR ? nextR : !nextR ? prevR : prevR.len >= nextR.len ? prevR : nextR;
    to.len += r.len;
    runs.splice(k, 1);
    const merged = [];
    for (const x of runs) {
      if (merged.length && merged.at(-1).n === x.n) merged.at(-1).len += x.len;
      else merged.push(x);
    }
    runs = merged;
  }
  return runs.map((r) => r.n);
}

class MinHeap {
  constructor() {
    this.k = [];
    this.v = [];
  }
  get size() {
    return this.k.length;
  }
  push(key, val) {
    const k = this.k;
    const v = this.v;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (v[p] <= v[i]) break;
      [k[p], k[i]] = [k[i], k[p]];
      [v[p], v[i]] = [v[i], v[p]];
      i = p;
    }
  }
  pop() {
    const k = this.k;
    const v = this.v;
    const top = [k[0], v[0]];
    const lk = k.pop();
    const lv = v.pop();
    if (k.length) {
      k[0] = lk;
      v[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < k.length && v[l] < v[m]) m = l;
        if (r < k.length && v[r] < v[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]];
        [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    return top;
  }
}
