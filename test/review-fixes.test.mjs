// Regression tests for the 2026-12-20 review: missing/noisy elevation, KML spacing,
// short range replies, share-link limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PMTiles } from 'pmtiles';
import { PMTilesWriter, MemorySink, BlobSource, TileType, Compression } from '../app/js/pmtiles-writer.js';
import { extractPMTiles } from '../app/js/extract.js';
import { tilesInBbox, haversine } from '../app/js/geo.js';
import { toblerTime, toblerSeconds, smoothElevation, profile, naismithTime } from '../app/js/timing.js';
import { buildGraph, snapToGraph, route } from '../app/js/graph.js';
import { parseTripText } from '../app/js/formats.js';
import { normalizeGeoJSON } from '../app/js/geojson.js';
import { decodePolyline, encodePolyline, decodeRecipe, readShareSettings, recipeToGeoJSON } from '../app/js/share.js';

const M = 0.0001; // ~11 m of latitude

// A straight line north from [lon0, 36], one vertex every ~11 m, elevation from ele(i).
const line = (n, ele) => Array.from({ length: n }, (_, i) => {
  const z = ele(i);
  return z == null ? [-81.8, 36 + i * M] : [-81.8, 36 + i * M, z];
});
const flatSeconds = (coords) => {
  let s = 0;
  for (let i = 1; i < coords.length; i++) s += toblerSeconds(haversine(coords[i - 1], coords[i]), 0);
  return s;
};

test('missing elevation counts as flat, not as a drop to 0 m', () => {
  const c = line(30, (i) => (i >= 10 && i < 20 ? null : 800));
  const t = toblerTime(c);
  assert.ok(Math.abs(t - flatSeconds(c)) < 1, `${t} vs flat ${flatSeconds(c)}`);
  assert.ok(Math.abs(naismithTime(c, { langmuir: true }) - naismithTime(line(30, () => 800), { langmuir: true })) < 1);
});

test('gaps are interpolated along the line; ends take the nearest value', () => {
  const s = smoothElevation(line(5, (i) => (i === 0 ? null : i === 1 ? 100 : i === 4 ? 130 : null)), 0);
  assert.deepEqual(s.map((c) => c[2]), [100, 100, 110, 120, 130]);
  const none = line(3, () => null);
  assert.equal(smoothElevation(none), none);
});

test('DEM noise does not inflate Tobler time; real climbs are kept', () => {
  const noisy = line(200, (i) => 1000 + (i % 2 ? 2.5 : -2.5));
  const t = toblerTime(noisy);
  assert.ok(t < flatSeconds(noisy) * 1.03, `noisy ${t} vs flat ${flatSeconds(noisy)}`);
  // ~2.2 km at 10% grade: about 220 m of climb, smoothing should keep the time within a few %.
  const climb = line(200, (i) => 1000 + i * 1.11);
  let raw = 0;
  for (let i = 1; i < climb.length; i++) raw += toblerSeconds(haversine(climb[i - 1], climb[i]), climb[i][2] - climb[i - 1][2]);
  assert.ok(Math.abs(toblerTime(climb) - raw) / raw < 0.03);
});

test('profile treats null elevations as missing', () => {
  const p = profile([[0, 0, null], [0, M, 100], [0, 2 * M, 110]]);
  assert.equal(p.ele[0], null);
  assert.equal(p.min, 100);
});

test('routing cost does not see a missing elevation as a cliff', () => {
  const c = line(30, (i) => (i === 15 ? null : 800));
  const g = buildGraph([{ id: 'a', coords: c }]);
  const r = route(g, snapToGraph(g, c[0]), snapToGraph(g, c.at(-1)));
  assert.ok(Math.abs(r.seconds - flatSeconds(c)) < 2, `${r.seconds} vs ${flatSeconds(c)}`);
});

test('GeoJSON null elevation is dropped, not stored as 0', () => {
  const fc = normalizeGeoJSON({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[-81.8, 36, null], [-81.8, 36.001, 900]] } });
  const coords = fc.features[0].geometry.coordinates;
  assert.ok(!coords.some((c) => c[2] === 0));
});

test('KML with spaces after commas, and gx:coord with padding, keep real coordinates', () => {
  const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>
    <Placemark><name>A</name><LineString><coordinates>
      -78.31, 38.55, 300  -78.32, 38.56, 310
      -78.33 ,38.57
    </coordinates></LineString></Placemark>
    <Placemark><name>T</name><gx:Track><gx:coord>  -78.4 38.6 400</gx:coord><gx:coord>-78.41 38.61 </gx:coord></gx:Track></Placemark>
    <Placemark><name>Bad</name><Point><coordinates>200,95</coordinates></Point></Placemark>
  </Document></kml>`;
  const fc = parseTripText(kml);
  const all = fc.features.flatMap((f) => (f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates));
  assert.equal(fc.features.length, 2);
  for (const c of all) assert.ok(c[0] < -78 && c[1] > 38, JSON.stringify(c));
  assert.deepEqual(fc.features[0].geometry.coordinates[0], [-78.31, 38.55, 300]);
  assert.equal(fc.features[0].geometry.coordinates.length, 3);
});

test('a short range reply fails the save instead of storing truncated tiles', async () => {
  const sink0 = new MemorySink();
  const w0 = new PMTilesWriter(sink0);
  for (const { z, x, y } of tilesInBbox([-10, -10, 10, 10], 0, 6)) w0.addTile(z, x, y, new TextEncoder().encode(`tile ${z}/${x}/${y}`));
  await w0.finish({ tileType: TileType.Png, tileCompression: Compression.None, bounds: [-10, -10, 10, 10] });
  const inner = new BlobSource(new Blob([sink0.bytes()]), 'x');
  const { tileDataOffset } = await new PMTiles(inner).getHeader();
  const short = {
    getKey: () => 'short',
    async getBytes(offset, length, signal, etag) {
      const r = await inner.getBytes(offset, length, signal, etag);
      return offset >= tileDataOffset ? { ...r, data: r.data.slice(0, Math.max(0, r.data.byteLength - 3)) } : r;
    },
  };
  const w = new PMTilesWriter(new MemorySink());
  await assert.rejects(extractPMTiles(short, [0, 0, 5, 5], 0, 6, w), /bytes instead of/);
});

test('share links: positions off the globe are rejected', () => {
  assert.throws(() => decodePolyline(encodePolyline([[0, 0], [0, 100]])), /bad geometry/);
  assert.throws(() => decodePolyline(encodePolyline([[0, 0], [1, 1], [2, 2]]), 1e5, 2), /too many/);
});

test('share links: a decompression bomb is refused', async () => {
  const json = new TextEncoder().encode(JSON.stringify({ f: [], name: 'x'.repeat(6 * 1024 * 1024) }));
  const z = new Uint8Array(await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  const b64 = Buffer.from(z).toString('base64url');
  assert.ok(b64.length < 20000, `bomb link is small: ${b64.length}`);
  await assert.rejects(decodeRecipe(`1.${b64}`), /damaged/);
});

test('share links: too many features are refused', () => {
  const f = Array.from({ length: 5001 }, () => ['p', encodePolyline([[0, 0]])]);
  assert.throws(() => recipeToGeoJSON({ f }), /too many/);
});

test('share settings drop a region larger than any real trip but keep the rest', () => {
  const s = readShareSettings({ ssm: { region: [-180, -85, 180, 85], basemapZoom: 14, terrainZoom: 12, trails: true } });
  assert.equal(s.region, null);
  assert.equal(s.basemapZoom, 14);
  assert.deepEqual(readShareSettings({ ssm: { region: [-81.9, 36, -81.7, 36.2] } }).region, [-81.9, 36, -81.7, 36.2]);
});
