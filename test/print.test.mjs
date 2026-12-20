import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as K from '../app/js/plan-pdf.js';
import { haversine } from '../app/js/geo.js';

test('zoomForScale and metersPerInch agree', () => {
  const z = K.zoomForScale(24000, 36.2);
  assert.ok(Math.abs(K.metersPerInch(z, 36.2) - 24000 * 0.0254) < 1e-6);
  assert.ok(z > 13 && z < 14); // MapLibre zooms use 512 px tiles
});

test('fitScale rounds up to a nice scale that really fits', () => {
  const bbox = [-81.75, 36.15, -81.65, 36.22]; // ~9 x 8 km
  const L = K.layout('letter', true);
  const s = K.fitScale(bbox, L.frame.w, L.frame.h);
  assert.ok(K.NICE_SCALES.includes(s));
  const g = K.pageGrid(bbox, s, L.frame.w, L.frame.h);
  assert.equal(g.pages.length, 1);
  const i = K.NICE_SCALES.indexOf(s);
  assert.ok(K.pageGrid(bbox, K.NICE_SCALES[i - 1], L.frame.w, L.frame.h).pages.length > 1);
});

test('pageGrid tiles a large area with overlapping pages that cover it', () => {
  const bbox = [-81.8, 36.1, -81.6, 36.25];
  const L = K.layout('letter', false);
  const g = K.pageGrid(bbox, 24000, L.frame.w, L.frame.h);
  assert.ok(g.cols >= 2 && g.rows >= 2);
  assert.equal(g.pages.length, g.cols * g.rows);
  const lons = g.pages.map((p) => p.center[0]);
  assert.ok(Math.min(...lons) < -81.7 && Math.max(...lons) > -81.7);
  // Frame half-width in degrees at this zoom, left-most page must reach the west edge.
  const halfDeg = (L.frame.w * 96) / (512 * 2 ** g.zoom) * 360 / 2;
  assert.ok(Math.min(...lons) - halfDeg <= bbox[0] + 1e-9);
  assert.ok(Math.max(...lons) + halfDeg >= bbox[2] - 1e-9);
});

test('scaleBar picks a round length that fits', () => {
  const b = K.scaleBar(24000 * 0.0254, 2.6, 'imperial'); // 609.6 m per inch
  assert.equal(b.label, '0.5 mi');
  assert.ok(b.inches <= 2.6 && b.inches > 1);
  const m = K.scaleBar(24000 * 0.0254, 2.6, 'metric');
  assert.equal(m.label, '1 km');
  assert.equal(m.parts, 5);
});

test('marksAlong finds each pass of a waypoint, with distance and elevation', () => {
  // Out and back along a meridian, 2 km each way, climbing 200 m.
  const out = [];
  for (let i = 0; i <= 20; i++) out.push([-81.7, 36.2 + i * 0.0009, 1000 + i * 10]);
  const coords = [...out, ...out.slice(0, -1).reverse()];
  const mid = [-81.7005, 36.2 + 10 * 0.0009];
  const marks = K.marksAlong(coords, [mid, [-81.6, 36.2]]);
  assert.equal(marks.length, 2); // passes twice, the far point never
  assert.ok(marks.every((m) => m.p === 0));
  const seg = haversine(out[0], out[1]);
  assert.ok(Math.abs(marks[0].d - 10 * seg) < 1);
  assert.ok(Math.abs(marks[0].ele - 1100) < 0.5);
  assert.ok(marks[1].d > marks[0].d && marks[1].t > marks[0].t);
});

test('makePdf writes a well-formed file with a correct xref table', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const pdf = K.makePdf([{ w: 612, h: 792, jpeg, px: [10, 10] }, { w: 792, h: 612, jpeg, px: [10, 10] }], { title: 'Grandfather (loop)' });
  const text = new TextDecoder('latin1').decode(pdf);
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.match(text, /\/Count 2/);
  assert.match(text, /\/Title \(Grandfather \\\(loop\\\)\)/);
  const start = +text.match(/startxref\n(\d+)/)[1];
  assert.ok(text.slice(start).startsWith('xref'));
  const offsets = [...text.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => +m[1]);
  offsets.forEach((o, i) => assert.ok(text.slice(o).startsWith(`${i + 1} 0 obj`), `object ${i + 1}`));
});

test('marksAlong ignores a later pass that is much farther off (switchbacks)', () => {
  const a = [];
  for (let i = 0; i <= 20; i++) a.push([-81.7 + i * 0.0011, 36.2, 1000]); // 2 km east
  for (let i = 0; i <= 20; i++) a.push([-81.678, 36.2 + i * 0.0045]); // 10 km north: leaves
  const back = [];
  for (let i = 20; i >= 0; i--) back.push([-81.7 + i * 0.0011, 36.2009, 1000]); // returns 100 m north
  const coords = [...a, ...back];
  const marks = K.marksAlong(coords, [[-81.689, 36.2]]);
  assert.equal(marks.length, 1);
});

test('makePdfParts holds the same bytes as makePdf', async () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const pages = [{ w: 612, h: 792, jpeg, px: [10, 10] }];
  const whole = K.makePdf(pages, { title: 't' });
  const parts = new Uint8Array(await new Blob(K.makePdfParts(pages, { title: 't' })).arrayBuffer());
  assert.deepEqual(parts, whole);
});
