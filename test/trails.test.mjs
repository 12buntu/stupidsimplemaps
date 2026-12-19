import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipLine, decodeLines, tileLines, joinPieces } from '../app/js/mvt.js';
import { buildGraph, snapToGraph, route } from '../app/js/graph.js';
import { trailLabel } from '../app/js/network.js';

// ---- a tiny MVT encoder, just for these tests ------------------------------------------
const varint = (n, out) => {
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
};
const zz = (n) => (n << 1) ^ (n >> 31);
const field = (f, wire, out) => varint((f << 3) | wire, out);
const bytesField = (f, bytes, out) => {
  field(f, 2, out);
  varint(bytes.length, out);
  out.push(...bytes);
};
const str = (s) => [...new TextEncoder().encode(s)];
const packed = (f, nums, out) => {
  const b = [];
  for (const n of nums) varint(n, b);
  bytesField(f, b, out);
};
function lineGeom(pts) {
  const g = [];
  let x = 0;
  let y = 0;
  g.push((1 & 7) | (1 << 3), zz(pts[0][0] - x), zz(pts[0][1] - y));
  [x, y] = pts[0];
  g.push((2 & 7) | ((pts.length - 1) << 3));
  for (const p of pts.slice(1)) {
    g.push(zz(p[0] - x), zz(p[1] - y));
    [x, y] = p;
  }
  return g;
}
function encodeTile(layerName, feats) {
  const keys = [];
  const vals = [];
  const layer = [];
  field(15, 0, layer);
  varint(2, layer);
  bytesField(1, str(layerName), layer);
  for (const f of feats) {
    const fb = [];
    field(1, 0, fb);
    varint(f.id, fb);
    const tags = [];
    for (const [k, v] of Object.entries(f.props)) {
      if (!keys.includes(k)) keys.push(k);
      if (!vals.includes(v)) vals.push(v);
      tags.push(keys.indexOf(k), vals.indexOf(v));
    }
    packed(2, tags, fb);
    field(3, 0, fb);
    varint(2, fb);
    packed(4, lineGeom(f.pts), fb);
    bytesField(2, fb, layer);
  }
  for (const k of keys) bytesField(3, str(k), layer);
  for (const v of vals) {
    const vb = [];
    bytesField(1, str(String(v)), vb);
    bytesField(4, vb, layer);
  }
  field(5, 0, layer);
  varint(4096, layer);
  const tile = [];
  bytesField(3, layer, tile);
  return new Uint8Array(tile);
}

// ---- tests -----------------------------------------------------------------------------

test('decodeLines reads MoveTo/LineTo', () => {
  assert.deepEqual(decodeLines(lineGeom([[10, 10], [20, 10], [20, 30]])), [[[10, 10], [20, 10], [20, 30]]]);
});

test('clipLine keeps the part inside the tile, split where it leaves and comes back', () => {
  const e = 100;
  assert.deepEqual(clipLine([[-50, 50], [50, 50]], e), [[[0, 50], [50, 50]]]);
  const pieces = clipLine([[10, 10], [10, 150], [90, 150], [90, 10]], e);
  assert.equal(pieces.length, 2);
  assert.deepEqual(pieces[0], [[10, 10], [10, 100]]);
  assert.deepEqual(pieces[1], [[90, 100], [90, 10]]);
  assert.deepEqual(clipLine([[-10, -10], [-5, 120]], e), []);
});

test('a trail crossing two tiles comes back as one line', () => {
  // z14 tiles 4473/6428 and 4474/6428, a trail from the middle of one to the middle of the other,
  // with tippecanoe-style buffer overhang past the shared edge.
  const z = 14;
  const a = encodeTile('trails', [{ id: 7, props: { name: 'Boone Fork Trail', src: 'osm' }, pts: [[2048, 1000], [4096 + 80, 1100]] }]);
  const b = encodeTile('trails', [{ id: 7, props: { name: 'Boone Fork Trail', src: 'osm' }, pts: [[-80, 1000 + 100 * (2048 - 80) / 2128 | 0], [2048, 1100 + 100]] }]);
  const pa = tileLines(a, 'trails', z, 4473, 6428);
  const pb = tileLines(b, 'trails', z, 4474, 6428);
  assert.equal(pa.length, 1);
  assert.equal(pa[0].props.name, 'Boone Fork Trail');
  // Ends exactly on the tile edge, so neighbouring pieces can join.
  const edgeLon = ((4474 * 4096) / (4096 * 2 ** z)) * 360 - 180;
  assert.ok(Math.abs(pa[0].coords.at(-1)[0] - edgeLon) < 1e-6);
  // Same feature from both tiles. Make their shared-edge points identical, as tippecanoe's
  // shared global grid does, then join.
  pb[0].coords[0] = pa[0].coords.at(-1).slice();
  const joined = joinPieces([...pa, ...pb]);
  assert.equal(joined.length, 1);
  assert.equal(joined[0].coords.length, 3);
  // Different ids never join.
  assert.equal(joinPieces([{ ...pa[0], id: 1 }, { ...pb[0], id: 2 }]).length, 2);
});

test('routing uses default trails to connect lines you did not join', () => {
  const M = 0.001;
  // Two drawn lines that don't touch, and a default trail that links them.
  const lines = [
    { id: 'mine-1', coords: [[0, 0, 100], [0, 5 * M, 100]] },
    { id: 'mine-2', coords: [[3 * M, 0, 100], [3 * M, 5 * M, 100]] },
  ];
  const trail = { id: 't9-0', coords: [[0, 2 * M, 100], [3 * M, 2 * M, 100]] };
  const A = [0, 5 * M];
  const B = [3 * M, 5 * M];
  const g1 = buildGraph(lines);
  assert.equal(route(g1, snapToGraph(g1, A), snapToGraph(g1, B)), null);
  const g2 = buildGraph([...lines, trail]);
  const r = route(g2, snapToGraph(g2, A), snapToGraph(g2, B));
  assert.ok(r);
  assert.deepEqual(r.lines, ['mine-1', 't9-0', 'mine-2']);
  assert.ok(Math.abs(r.length - (3 + 3 + 3) * 111.2) < 15);
});

test('trail labels fall back to the route name, then the kind', () => {
  assert.equal(trailLabel({ name: 'Tanawha Trail', route: 'Mountains-to-Sea Trail' }), 'Tanawha Trail');
  assert.equal(trailLabel({ route: 'Appalachian Trail' }), 'Appalachian Trail');
  assert.equal(trailLabel({ kind: 'track' }), 'Track');
  assert.equal(trailLabel({}), 'Unnamed trail');
});

test('a drawn line traced along a mapped trail: one route, no zigzag, names once', async () => {
  const { trimNetwork, mergeOverlaps } = await import('../app/js/network.js');
  const { viaNames } = await import('../app/js/graph.js');
  const M = 0.001;
  // Mapped trail along y=0, and a drawn line along it 5 m off (wobbling), from x=0 to x=10M.
  const trail = { id: 't1-0', props: { name: 'Appalachian Trail' }, coords: Array.from({ length: 21 }, (_, i) => [i * 0.5 * M, 0, 100]) };
  const side = { id: 't2-0', props: { name: 'Side Trail' }, coords: [[5 * M, 0, 100], [5 * M, 3 * M, 100]] };
  const drawn = [{ id: 'day3', coords: Array.from({ length: 21 }, (_, i) => [i * 0.5 * M, (i % 2 ? 1 : -1) * 0.00004, 100]) }];
  const net = trimNetwork([trail, side], drawn);
  // The overlapping trail is gone; the side trail stays and still reaches the drawn line.
  assert.ok(!net.some((l) => l.id.startsWith('t1-0')));
  const s = net.filter((l) => l.id.startsWith('t2-0'));
  assert.equal(s.length, 1);
  assert.ok(Math.abs(s[0].coords[0][1]) < 0.0001);
  const names = new Map([['day3', 'Day 3'], ...net.map((l) => [l.id, l.props.name])]);
  const g = buildGraph([...drawn, ...net]);
  const r = route(g, snapToGraph(g, [0, 0]), snapToGraph(g, [5 * M, 3 * M]));
  assert.deepEqual(viaNames(r.legs, (l) => names.get(l)), ['Day 3', 'Side Trail']);
  // Two drawn lines on the same stretch: the longer one wins, the shorter keeps its own part.
  const merged = mergeOverlaps([
    { id: 'short', coords: [[0, 0.00003], [5 * M, 0.00003], [5 * M, -4 * M]] },
    { id: 'long', coords: [[0, 0], [10 * M, 0]] },
  ]);
  assert.deepEqual(merged.map((l) => l.base), ['long', 'short']);
  assert.ok(merged[1].coords.every((c) => c[1] <= 0.0001));
});

test('viaNames folds short flips between overlapping lines', async () => {
  const { viaNames } = await import('../app/js/graph.js');
  const legs = [];
  for (let i = 0; i < 20; i++) legs.push({ line: i % 2 ? 'a' : 'b', length: 40 }, { line: 'a', length: 30 });
  legs.push({ line: 'c', length: 900 });
  assert.deepEqual(viaNames(legs, (l) => ({ a: 'AT', b: 'Day 3', c: 'Andy Layne' })[l]), ['AT', 'Andy Layne']);
});

test('tobler time stays sane across a near-zero-length step with an elevation jump', async () => {
  const { toblerSeconds } = await import('../app/js/timing.js');
  assert.ok(toblerSeconds(0.05, 3) < 5);
});

test('a loop that starts and ends on itself still joins the trail it touches', () => {
  const M = 0.001;
  // Out-and-back drawn as a closed loop whose ends meet on top of a through trail.
  const through = { id: 'at', coords: [[-2 * M, 0, 100], [2 * M, 0, 100]] };
  const loop = { id: 'loop', coords: [[0, 0.00005, 100], [0, 3 * M, 100], [0.0001, 3 * M, 100], [0.0001, 0.00005, 100], [0, 0.00005, 100]] };
  const g = buildGraph([through, loop]);
  const r = route(g, snapToGraph(g, [-2 * M, 0]), snapToGraph(g, [0.00005, 3 * M]));
  assert.ok(r, 'loop reachable from the through trail');
});

test('stops: best insertion order and routing through them', async () => {
  const { routeVia, bestInsertion } = await import('../app/js/graph.js');
  const M = 0.001;
  const g = buildGraph([{ id: 'l', coords: Array.from({ length: 11 }, (_, i) => [i * M, 0, 100]) }]);
  const s = (x) => snapToGraph(g, [x * M, 0]);
  const pts = [s(0), s(10)];
  assert.equal(bestInsertion(g, pts, s(3)), 1);
  pts.splice(1, 0, s(3));
  assert.equal(bestInsertion(g, pts, s(7)), 2); // after stop 1, before B
  pts.splice(2, 0, s(7));
  const r = routeVia(g, pts);
  assert.equal(r.parts.length, 3);
  assert.ok(Math.abs(r.length - 10 * 111.2) < 20);
  assert.ok(Math.abs(r.parts[1].length - 4 * 111.2) < 10);
});
