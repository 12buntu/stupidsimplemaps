import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../app/js/plan-core.js';
import { tripToRecipe, recipeToGeoJSON, encodeRecipe, decodeRecipe, tripToGeoJSON, readShareSettings } from '../app/js/share.js';
import { normalizeGeoJSON } from '../app/js/geojson.js';
import { haversine } from '../app/js/geo.js';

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

test('planFromGeoJSON turns plain lines into off-trail control points', () => {
  const fc = { type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { title: 'CalTopo line', stroke: '#FF0000' }, geometry: { type: 'LineString', coordinates: line(at(0, 0), at(1000, 0), 100) } },
    { type: 'Feature', properties: { title: 'Lake' }, geometry: { type: 'Point', coordinates: at(10, 10) } },
  ] };
  const plan = P.planFromGeoJSON(fc);
  assert.equal(plan.lines.length, 1);
  const pts = plan.lines[0].pts;
  assert.ok(pts.length >= 20 && pts.length <= 30, `${pts.length} points`);
  assert.ok(pts.every((p) => !p.snap));
  assert.equal(plan.lines[0].color, '#FF0000');
  assert.equal(plan.points[0].name, 'Lake');
});
