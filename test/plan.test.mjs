import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../app/js/plan-core.js';
import { tripToRecipe, recipeToGeoJSON, encodeRecipe, decodeRecipe, tripToGeoJSON, readShareSettings } from '../app/js/share.js';
import { normalizeGeoJSON } from '../app/js/geojson.js';
import { haversine, densify } from '../app/js/geo.js';
import { buildGraph } from '../app/js/graph.js';

// A small trail network: an east-west trail with a north spur, ~1 km each, near Boone.
const O = [-81.7, 36.2];
const east = (m) => m / (111320 * Math.cos((36.2 * Math.PI) / 180));
const north = (m) => m / 110540;
const at = (dx, dy) => [O[0] + east(dx), O[1] + north(dy)];
const line = (from, to, n = 20) => Array.from({ length: n + 1 }, (_, i) => [from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n]);
const NET = [
  { id: 'ew', coords: line(at(0, 0), at(1000, 0)) },
  { id: 'spur', coords: line(at(500, 0), at(500, 1000)) },
];

test('routeLeg follows trails between points near them', () => {
  const a = at(0, 20); // 20 m off the west end
  const b = at(510, 1000);
  const r = P.routeLeg(NET, a, b);
  assert.equal(r.kind, 'trail');
  assert.deepEqual(r.coords[0], a);
  assert.deepEqual(r.coords.at(-1), b);
  let len = 0;
  for (let i = 1; i < r.coords.length; i++) len += haversine(r.coords[i - 1], r.coords[i]);
  // 20 m connector + 500 m east + 1000 m north + ~10 m connector
  assert.ok(Math.abs(len - 1530) < 15, `length ${len}`);
  // densified: no gap longer than 25 m
  for (let i = 1; i < r.coords.length; i++) assert.ok(haversine(r.coords[i - 1], r.coords[i]) <= P.DENSIFY_M + 0.01);
});

test('routeLeg goes straight when a point is far from any trail or trails do not connect', () => {
  const far = P.routeLeg(NET, at(0, 0), at(0, 2000));
  assert.equal(far.kind, 'straight');
  assert.equal(far.reason, 'far');
  const island = [...NET, { id: 'island', coords: line(at(3000, 0), at(4000, 0)) }];
  const np = P.routeLeg(island, at(0, 0), at(3500, 0));
  assert.equal(np.kind, 'straight');
  assert.equal(np.reason, 'nopath');
  assert.equal(P.routeLeg([], at(0, 0), at(100, 0)).reason, 'far');
});

test('legs, keys and joining', () => {
  const plan = P.emptyPlan();
  const l = P.addLine(plan);
  assert.equal(plan.active, l.id);
  l.pts.push(P.pt(at(0, 0), true), P.pt(at(500, 0), true), P.pt(at(500, 500), false));
  const legs = P.legsOf(l);
  assert.equal(legs.length, 2);
  assert.notEqual(legs[0].key, legs[1].key);
  // Changing how a leg goes changes its key, moving an unrelated point does not.
  const k1 = legs[1].key;
  l.pts[2] = P.pt(l.pts[2].c, true);
  assert.notEqual(P.legsOf(l)[1].key, k1);
  assert.equal(P.legsOf(l)[0].key, legs[0].key);
  assert.deepEqual(P.joinLegs([[[0, 0], [1, 1]], [[1, 1], [2, 2]]]), [[0, 0], [1, 1], [2, 2]]);
});

test('history undo/redo', () => {
  const h = new P.History();
  let s = { n: 1 };
  h.push(s);
  s = { n: 2 };
  h.push(s);
  s = { n: 3 };
  assert.ok(h.canUndo);
  s = h.undo(s);
  assert.equal(s.n, 2);
  s = h.undo(s);
  assert.equal(s.n, 1);
  assert.equal(h.undo(s), null);
  s = h.redo(s);
  assert.equal(s.n, 2);
  h.push(s); // a new change drops the redo stack
  assert.ok(!h.canRedo);
});

test('export: features -> share recipe and GeoJSON the app imports; planner reopens its own file', async () => {
  const plan = P.emptyPlan();
  plan.name = 'Spur hike';
  const l = P.addLine(plan, 'Day 1');
  l.pts.push(P.pt(at(0, 0), true), P.pt(at(500, 1000), true), P.pt(at(600, 1100), false));
  plan.points.push({ id: 'w1', name: 'Camp', c: at(500, 1000) });
  const coords = P.joinLegs(P.legsOf(l).map((g) => P.routeLeg(NET, g.a.c, g.b.c).coords.map((c) => [...c, 1000])));
  const features = P.planToFeatures(plan, () => coords);
  assert.equal(features.length, 2);
  const region = P.planRegion(features, 1.5);
  assert.ok(region[0] < O[0] && region[2] > at(600, 0)[0]);
  const meta = { name: plan.name, bbox: region, basemap: { maxZoom: 14 }, terrain: { maxZoom: 12 }, trails: true };

  // Link round trip, then the importer's normalizer.
  const back = recipeToGeoJSON(await decodeRecipe(await encodeRecipe(tripToRecipe(meta, features))));
  const norm = normalizeGeoJSON(back);
  assert.equal(norm.features.filter((f) => f.properties.kind === 'line').length, 1);
  assert.equal(norm.features.find((f) => f.properties.kind === 'point').properties.name, 'Camp');
  assert.equal(readShareSettings(back).basemapZoom, 14);

  // File round trip keeps control points.
  const fc = tripToGeoJSON(meta, features);
  fc.ssm.plan = P.planMember(plan);
  const again = P.planFromGeoJSON(JSON.parse(JSON.stringify(fc)));
  assert.equal(again.name, 'Spur hike');
  assert.equal(again.lines.length, 1);
  assert.deepEqual(again.lines[0].pts.map((p) => p.snap), [true, true, false]);
  assert.equal(again.lines[0].name, 'Day 1');
  assert.equal(again.points[0].name, 'Camp');
  assert.ok(readShareSettings(fc));
});

test('importGeoJSON turns plain lines into simplified off-trail control points', () => {
  const zig = line(at(0, 0), at(1000, 0), 100).map((c, i) => (i % 25 === 12 ? [c[0], c[1] + north(40)] : c));
  const fc = { type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { title: 'CalTopo line', stroke: '#FF0000' }, geometry: { type: 'LineString', coordinates: zig } },
    { type: 'Feature', properties: { title: 'Lake' }, geometry: { type: 'Point', coordinates: at(10, 10) } },
    { type: 'Feature', properties: { title: 'Folder', class: 'Folder' }, geometry: null },
  ] };
  const { plan, raw } = P.importGeoJSON(fc);
  assert.equal(plan.lines.length, 1);
  const pts = plan.lines[0].pts;
  // straight runs collapse, the four 40 m spikes stay (3 points each) plus the ends
  assert.ok(pts.length >= 10 && pts.length <= 16, `${pts.length} points`);
  assert.ok(pts.every((p) => !p.snap));
  assert.equal(plan.lines[0].color, '#FF0000');
  assert.equal(plan.points[0].name, 'Lake');
  assert.equal(raw.get(plan.lines[0].id).length, zig.length);
});

// A drawn line that follows the trails with GPS-like wobble.
const wobble = (coords, m = 6) => coords.map((c, i) => [c[0] + east(Math.sin(i * 1.7) * m), c[1] + north(Math.cos(i * 1.3) * m)]);

test('fitLine: a line along the trails becomes a few trail legs', () => {
  const g = buildGraph(NET);
  const drawn = wobble([...line(at(20, 0), at(500, 0), 50), ...line(at(500, 0), at(500, 950), 90).slice(1)]);
  const pts = P.fitLine(drawn, g);
  assert.ok(pts.length <= 4, `${pts.length} points`);
  assert.ok(pts.slice(1).every((p) => p.snap));
  assert.ok(haversine(pts[0].c, at(20, 0)) < 15);
  assert.ok(haversine(pts.at(-1).c, at(500, 950)) < 15);
});

test('fitLine: an off-trail stretch stays straight, trail parts still snap', () => {
  const g = buildGraph(NET);
  // along the east-west trail, then 600 m north through the woods from its east end, then back
  const out = line(at(1000, 0), at(1000, 600), 60).slice(1);
  const drawn = [...line(at(0, 0), at(1000, 0), 100), ...out, ...out.slice().reverse().slice(1)];
  const pts = P.fitLine(drawn, g);
  assert.ok(pts[1].snap, 'trail part snaps');
  const off = pts.filter((p) => !p.snap);
  assert.ok(off.some((p) => haversine(p.c, at(1000, 600)) < 10), 'keeps the far off-trail point');
  assert.ok(pts.length <= 8, `${pts.length} points`);
});

test('roads: snap value survives keys, files and reversing', () => {
  const plan = P.emptyPlan();
  const l = P.addLine(plan);
  l.pts.push(P.pt(at(0, 0), true), P.pt(at(500, 0), 'r'), P.pt(at(900, 0), false));
  const keys = P.legsOf(l).map((g) => g.key);
  assert.ok(keys[0].endsWith('r'));
  assert.notEqual(P.legKey(l.pts[0], P.pt(at(500, 0), true)), keys[0]);
  const back = P.importGeoJSON({ type: 'FeatureCollection', features: [], ssm: { plan: P.planMember(plan) } }).plan;
  assert.deepEqual(back.lines[0].pts.map((p) => p.snap), [true, 'r', false]);
  const g = buildGraph(NET);
  const fitted = P.fitLine(line(at(0, 0), at(1000, 0), 40), g, { snap: 'r' });
  assert.ok(fitted.slice(1).every((p) => p.snap === 'r'));
});

// ---- overlap and direction ----
const path = (...pts) => P.joinLegs(pts.slice(1).map((p, i) => densify([pts[i], p], P.DENSIFY_M)));

test('repeatedSegments finds both passes of an out-and-back', () => {
  const c = path(at(0, 0), at(1000, 0), at(0, 5)); // back 5 m to the side, as a routed trail may
  const { seg, length } = P.repeatedSegments(c);
  // Each pass is ~1000 m; only the ~60 m around the turnaround isn't flagged.
  assert.ok(length > 1800 && length < 2000, `length ${length}`);
  assert.equal(seg[0], 1);
  assert.equal(seg.at(-1), 1);
  assert.equal(P.loopDirection(c), null);
});

test('repeatedSegments: key-shaped route flags only the stem; loop direction', () => {
  // Stem 500 m north, a 400 m square loop clockwise (seen from above), then back down the stem.
  const k = path(at(0, 0), at(0, 500), at(200, 500), at(200, 900), at(-200, 900), at(-200, 500), at(0, 500), at(0, 0));
  const { length } = P.repeatedSegments(k);
  assert.ok(length > 900 && length < 1050, `stem length ${length}`);
  assert.equal(P.loopDirection(k), 'counterclockwise'); // E, N, W, S
  assert.equal(P.loopDirection(k.slice().reverse()), 'clockwise');
});

test('repeatedSegments ignores a plain crossing', () => {
  const c = path(at(0, 0), at(1000, 0), at(1000, 300), at(500, 300), at(500, -300));
  assert.equal(P.repeatedSegments(c).length, 0);
});

test('splitLegsByRepeat keeps every coordinate and splits at run edges', () => {
  const legs = [densify([at(0, 0), at(1000, 0)], P.DENSIFY_M), densify([at(1000, 0), at(1000, 600)], P.DENSIFY_M), densify([at(1000, 600), at(1000, 0), at(0, 0)], P.DENSIFY_M)];
  const { seg } = P.repeatedSegments(P.joinLegs(legs));
  const parts = P.splitLegsByRepeat(legs, seg);
  for (let i = 0; i < legs.length; i++) {
    const mine = parts.filter((p) => p.leg === i);
    assert.equal(mine.reduce((n, p) => n + p.coords.length - 1, 0), legs[i].length - 1);
    assert.deepEqual(mine[0].coords[0], legs[i][0]);
    assert.deepEqual(mine.at(-1).coords.at(-1), legs[i].at(-1));
  }
  assert.ok(parts.some((p) => p.rep === 1) && parts.some((p) => p.rep === 0));
});

test('sanitizePlan drops malformed parts of a saved draft instead of failing', () => {
  assert.equal(P.sanitizePlan(null), null);
  assert.equal(P.sanitizePlan({ lines: 'x', points: [] }), null);
  const good = { id: 'l1', name: 'Route', color: '#e4572e', pts: [{ c: [-81.7, 36.2], snap: true }, { c: [-81.71, 36.21], snap: 'r' }] };
  const p = P.sanitizePlan({
    name: 7,
    active: 'gone',
    lines: [good, { id: 'l2' }, null, { id: 'l3', color: 'red', pts: [{ c: ['a', 1] }, { c: [200, 0] }, { c: [-81, 36], snap: 0 }, 5] }],
    points: [{ id: 'w1', name: 'Peak', c: [-81.7, 36.2] }, { id: 'w2' }, { c: [1, 95] }],
  });
  assert.equal(p.name, '');
  assert.deepEqual(p.lines.map((l) => l.id), ['l1', 'l3']);
  assert.deepEqual(p.lines[0].pts, good.pts);
  assert.deepEqual(p.lines[1].pts, [{ c: [-81, 36], snap: false }]);
  assert.match(p.lines[1].color, /^#/);
  assert.deepEqual(p.points.map((w) => w.id), ['w1']);
  assert.equal(p.active, 'l1');
});
