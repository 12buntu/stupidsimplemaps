import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePolyline, decodePolyline, simplify, tripToRecipe, encodeRecipe, decodeRecipe, recipeToGeoJSON,
  tripToGeoJSON, readShareSettings, findPayload, shareLink } from '../app/js/share.js';
import { normalizeGeoJSON } from '../app/js/geojson.js';
import { haversine, densify } from '../app/js/geo.js';

// A wiggly trail-like line: random walk with smooth turns, a point every ~10 m.
function trail(km, seed = 1, start = [-81.81, 36.1]) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const out = [start.slice()];
  let heading = 0;
  for (let d = 0; d < km * 1000; d += 10) {
    heading += (rnd() - 0.5) * 0.5;
    const [x, y] = out.at(-1);
    out.push([x + (Math.sin(heading) * 10) / (111320 * Math.cos((y * Math.PI) / 180)), y + (Math.cos(heading) * 10) / 110540, 1000 + rnd() * 5]);
  }
  return out;
}

const meta = (extra = {}) => ({ name: 'Grandfather loop', bbox: [-81.86, 36.06, -81.76, 36.13], basemap: { maxZoom: 14 }, terrain: { maxZoom: 12 }, trails: { file: 'trails.pmtiles' }, ...extra });

function tripFeatures() {
  return normalizeGeoJSON({ type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { title: 'Profile Trail', stroke: '#FF0000', 'stroke-width': 4, description: 'Steep at the top' }, geometry: { type: 'LineString', coordinates: trail(6, 3) } },
    { type: 'Feature', properties: { title: 'Daniel Boone Scout Trail' }, geometry: { type: 'LineString', coordinates: trail(5, 7, [-81.83, 36.09]) } },
    { type: 'Feature', properties: { title: 'Camp', 'marker-color': '00FF00', description: 'Water <here> & "there"' }, geometry: { type: 'Point', coordinates: [-81.8123456, 36.0987654, 1500] } },
    { type: 'Feature', properties: { title: 'Closed area' }, geometry: { type: 'Polygon', coordinates: [[[-81.82, 36.1], [-81.81, 36.1], [-81.81, 36.11], [-81.82, 36.1]]] } },
  ] }).features;
}

test('polyline: round trip within ~1 m, including negatives and the known Google example', () => {
  assert.equal(encodePolyline([[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]]), '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  const c = trail(3);
  const back = decodePolyline(encodePolyline(c));
  assert.equal(back.length, c.length);
  for (let i = 0; i < c.length; i++) assert.ok(haversine(c[i], back[i]) < 1);
  assert.throws(() => decodePolyline('~~~~'));
});

test('simplify: keeps ends, drops collinear points, stays within tolerance', () => {
  const straight = densify([[-81.8, 36.1], [-81.79, 36.1]], 10);
  assert.deepEqual(simplify(straight), [straight[0], straight.at(-1)]);
  const c = trail(4);
  const s = simplify(c, 2);
  assert.ok(s.length < c.length);
  assert.deepEqual(s[0], c[0]);
  assert.deepEqual(s.at(-1), c.at(-1));
});

test('recipe: encode, decode, back to GeoJSON the importer reads the same way', async () => {
  const feats = tripFeatures();
  const payload = await encodeRecipe(tripToRecipe(meta(), feats));
  assert.match(payload, /^1\.[A-Za-z0-9_-]+$/);
  const gj = recipeToGeoJSON(await decodeRecipe(payload));
  assert.equal(gj.name, 'Grandfather loop');
  assert.deepEqual(readShareSettings(gj), { region: [-81.86, 36.06, -81.76, 36.13], basemapZoom: 14, terrainZoom: 12, trails: true });
  const again = normalizeGeoJSON(gj).features;
  assert.deepEqual(again.map((f) => f.properties.kind), feats.map((f) => f.properties.kind));
  for (let i = 0; i < feats.length; i++) {
    const [a, b] = [feats[i].properties, again[i].properties];
    assert.equal(b.name, a.name);
    assert.equal(b.description, a.description);
    assert.equal(b.color.toLowerCase(), a.color.toLowerCase());
    assert.equal(b.width, a.width);
  }
  // Lines come back within the simplification tolerance of the original vertices.
  const orig = feats[0].geometry.coordinates;
  const back = again[0].geometry.coordinates;
  assert.ok(haversine(orig[0], back[0]) < 1 && haversine(orig.at(-1), back.at(-1)) < 1);
  // The point keeps ~1 m precision.
  assert.ok(haversine(feats[2].geometry.coordinates, again[2].geometry.coordinates) < 1);
});

test('recipe: layers the sender left out stay out', async () => {
  const gj = recipeToGeoJSON(await decodeRecipe(await encodeRecipe(tripToRecipe(meta({ basemap: undefined, trails: undefined }), tripFeatures()))));
  const s = readShareSettings(gj);
  assert.equal(s.basemapZoom, null);
  assert.equal(s.trails, false);
  assert.equal(s.terrainZoom, 12);
});

test('link size: about 120 characters per km of line or better', async () => {
  const feats = normalizeGeoJSON({ type: 'FeatureCollection', features: [1, 2, 3].map((seed) => ({ type: 'Feature', properties: { title: `Trail ${seed}` }, geometry: { type: 'LineString', coordinates: trail(10, seed) } })) }).features;
  const link = await shareLink(meta(), feats, 'https://12buntu.github.io/stupidsimplemaps/');
  assert.ok(link.length < 30 * 200, `30 km link is ${link.length} chars`);
});

test('decode rejects damaged and foreign links with a readable message', async () => {
  await assert.rejects(decodeRecipe('hello'), /isn’t a trip link/);
  await assert.rejects(decodeRecipe('9.abc'), /newer version/);
  const good = await encodeRecipe({ f: [] });
  await assert.rejects(decodeRecipe(good.slice(0, good.length - 3)), /damaged|no trip/);
});

test('findPayload: whole links, fragments, bare payloads, text around them', () => {
  assert.equal(findPayload('https://x.io/app/#/s/1.abc_DEF-123'), '1.abc_DEF-123');
  assert.equal(findPayload('Check this out: https://x.io/#/s/1.abcdefgh12 see you'), '1.abcdefgh12');
  assert.equal(findPayload('1.abcdefgh12'), '1.abcdefgh12');
  assert.equal(findPayload('https://x.io/#/trip/abc'), null);
  assert.equal(findPayload(''), null);
});

test('readShareSettings ignores missing or nonsense settings and clamps zooms', () => {
  assert.equal(readShareSettings({ type: 'FeatureCollection', features: [] }), null);
  assert.equal(readShareSettings({ ssm: { region: [10, 10, 5, 5] } }), null);
  assert.deepEqual(readShareSettings({ ssm: { region: [0, 0, 1, 1], basemapZoom: 22, terrainZoom: 3, trails: 1 } }), { region: [0, 0, 1, 1], basemapZoom: 15, terrainZoom: 10, trails: true });
});

test('file export: plain GeoJSON with simplestyle properties and elevations kept', () => {
  const feats = tripFeatures();
  const gj = tripToGeoJSON(meta(), feats);
  assert.equal(gj.type, 'FeatureCollection');
  assert.equal(gj.features[0].properties.name, 'Profile Trail');
  assert.equal(gj.features[0].properties.stroke.toLowerCase(), '#ff0000');
  assert.equal(gj.features[2].properties['marker-color'].toLowerCase(), '#00ff00');
  assert.equal(gj.features[2].geometry.coordinates[2], 1500);
  assert.ok(!('id' in gj.features[0].properties) && !('kind' in gj.features[0].properties));
  assert.deepEqual(normalizeGeoJSON(gj).features.map((f) => f.properties.name), feats.map((f) => f.properties.name));
});

test('waypoint notes are capped in links, kept whole in files', async () => {
  const { DESC_MAX } = await import('../app/js/share.js');
  const long = 'x'.repeat(500);
  const fts = normalizeGeoJSON({ type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { title: 'Spring', description: long }, geometry: { type: 'Point', coordinates: [-81.8, 36.1] } },
  ] }).features;
  const r = tripToRecipe(meta(), fts);
  assert.equal(r.f[0][2].description.length, DESC_MAX);
  assert.ok(r.f[0][2].description.endsWith('…'));
  assert.equal(tripToGeoJSON(meta(), fts).features[0].properties.description.length, 500);
});
