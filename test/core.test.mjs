import { test } from 'node:test';
import assert from 'node:assert/strict';
import { haversine, densify, bboxOf, padBbox, tileCount, lonLatToTile } from '../app/js/geo.js';
import { buildGraph, snapToGraph, route } from '../app/js/graph.js';
import { toblerKmh, profile, toblerTime, naismithTime, formatDuration } from '../app/js/timing.js';

// About 111.2 m per 0.001 deg of latitude.
const M = 0.001;

test('haversine: one degree of latitude ~111 km', () => {
  assert.ok(Math.abs(haversine([0, 0], [0, 1]) - 111195) < 10);
});

test('densify keeps ends and caps segment length', () => {
  const d = densify([[0, 0, 100], [0, 0.01, 200]], 50);
  assert.deepEqual(d[0], [0, 0, 100]);
  assert.deepEqual(d.at(-1), [0, 0.01, 200]);
  for (let i = 1; i < d.length; i++) assert.ok(haversine(d[i - 1], d[i]) <= 50.01);
  assert.ok(Math.abs(d[Math.floor(d.length / 2)][2] - 150) < 5);
});

test('bbox, pad and tile math', () => {
  const b = bboxOf({ type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [-122, 37] } },
    { type: 'Feature', geometry: { type: 'LineString', coordinates: [[-121.9, 37.1], [-121.8, 36.9]] } },
  ] });
  assert.deepEqual(b, [-122, 36.9, -121.8, 37.1]);
  const p = padBbox(b, 1);
  assert.ok(p[0] < b[0] && p[3] > b[3]);
  assert.deepEqual(lonLatToTile(0, 0, 1), [1, 1]);
  assert.equal(tileCount([-1, -1, 1, 1], 0, 1), 1 + 4);
});

test('tobler: 5 km/h on flat, max on slight downhill', () => {
  assert.ok(Math.abs(toblerKmh(0) - 5.04) < 0.01);
  assert.ok(toblerKmh(-0.05) > toblerKmh(0));
  assert.ok(toblerKmh(0.3) < 2.2);
});

test('profile gain/loss with hysteresis', () => {
  const c = [[0, 0, 100], [0, M, 101], [0, 2 * M, 99], [0, 3 * M, 150], [0, 4 * M, 120]];
  const p = profile(c);
  assert.equal(p.gain, 50);
  assert.equal(p.loss, 30);
  assert.equal(p.min, 99);
  assert.equal(p.max, 150);
});

test('naismith: 5 km flat = 1 h; +600 m = +1 h', () => {
  const flat = [[0, 0, 0], [0, 5000 / 111195, 0]];
  assert.ok(Math.abs(naismithTime(flat) - 3600) < 5);
  const climb = [[0, 0, 0], [0, 5000 / 111195, 600]];
  assert.ok(Math.abs(naismithTime(climb) - 7200) < 5);
  assert.ok(Math.abs(toblerTime(flat) - 3600 * 5 / 5.04) < 10);
  assert.ok(toblerTime(flat, 0.5) > toblerTime(flat) * 1.99);
  assert.equal(formatDuration(3900), '1 h 05 min');
});

// Network: a plus sign of two crossing lines (no shared vertex at the crossing),
// plus a spur whose end stops 8 m short of the horizontal line.
function plusNetwork() {
  return [
    { id: 'h', coords: [[-2 * M, 0], [2 * M, 0]] },
    { id: 'v', coords: [[0, -2 * M], [0, 2 * M]] },
    { id: 'spur', coords: [[M, -M], [M, -0.00007]] },
  ];
}

test('graph: crossing lines connect and routing goes through the crossing', () => {
  const g = buildGraph(plusNetwork());
  const A = snapToGraph(g, [-2 * M, 0.00001]);
  const B = snapToGraph(g, [0, 2 * M]);
  const r = route(g, A, B);
  assert.ok(r, 'connected');
  const expected = haversine([-2 * M, 0], [0, 0]) + haversine([0, 0], [0, 2 * M]);
  assert.ok(Math.abs(r.length - expected) < 2, `${r.length} vs ${expected}`);
});

test('graph: line end near another line snaps into the network', () => {
  const g = buildGraph(plusNetwork());
  const A = snapToGraph(g, [M, -M]);
  const B = snapToGraph(g, [0, 2 * M]);
  const r = route(g, A, B);
  assert.ok(r, 'spur reaches network');
  assert.ok(r.length < 111 * 1 + 111 + 111 * 2 + 20);
});

test('graph: disconnected lines give no route', () => {
  const g = buildGraph([
    { id: 'a', coords: [[0, 0], [0, M]] },
    { id: 'b', coords: [[M, 0], [M, M]] },
  ]);
  assert.equal(route(g, snapToGraph(g, [0, 0]), snapToGraph(g, [M, M])), null);
});

test('graph: same-edge route and fastest beats shortest over a big climb', () => {
  const g1 = buildGraph([{ id: 'a', coords: [[0, 0], [0, 10 * M]] }]);
  const r1 = route(g1, snapToGraph(g1, [0, 2 * M]), snapToGraph(g1, [0, 5 * M]));
  assert.ok(Math.abs(r1.length - 3 * 111.195) < 1);

  // Two ways from S to T: straight over a 300 m hill, or a 40% longer flat detour.
  const S = [0, 0, 0], T = [0, 10 * M, 0];
  const g = buildGraph([
    { id: 'hill', coords: [S, [0, 5 * M, 300], T] },
    { id: 'flat', coords: [S, [2.5 * M, 5 * M, 0], T] },
  ]);
  const r = route(g, snapToGraph(g, S), snapToGraph(g, T));
  assert.ok(r.coords.some((c) => c[0] > M), 'takes the flat detour');
});

test('snapToGraph with the grid index finds the same edge as scanning every edge', () => {
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const lines = Array.from({ length: 60 }, (_, i) => {
    let p = [-81.8 + rnd() * 0.1, 36.1 + rnd() * 0.1];
    return { id: i, coords: Array.from({ length: 8 }, () => (p = [p[0] + (rnd() - 0.5) * 0.004, p[1] + (rnd() - 0.5) * 0.004])) };
  });
  const g = buildGraph(lines);
  const plain = { ...g, egrid: undefined };
  for (let k = 0; k < 300; k++) {
    // mostly inside the network, some far outside it
    const p = k % 10 ? [-81.8 + rnd() * 0.1, 36.1 + rnd() * 0.1] : [-82.5 + rnd() * 2, 35.5 + rnd() * 2];
    const a = snapToGraph(g, p);
    const b = snapToGraph(plain, p);
    assert.equal(a.edge, b.edge);
    assert.ok(Math.abs(a.dist - b.dist) < 1e-9);
  }
});

test('route between unconnected pieces returns null without searching', () => {
  const g = buildGraph([
    { id: 'a', coords: [[-81.7, 36.2], [-81.69, 36.2]] },
    { id: 'b', coords: [[-81.6, 36.2], [-81.59, 36.2]] },
  ]);
  assert.notEqual(g.comp[g.edges[0].u], g.comp[g.edges[g.edges.length - 1].u]);
  assert.equal(route(g, snapToGraph(g, [-81.695, 36.2]), snapToGraph(g, [-81.595, 36.2])), null);
});
