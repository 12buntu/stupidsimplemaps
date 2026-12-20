import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuery, parseLatLon, parseUtm, parseMgrs, parsePlusCode, recoverPlus, parseLink, geocode, utmToLatLon, _resetGeocoder } from '../app/js/plan-search.js';

const BOONE = [-81.7, 36.2]; // [lon, lat]
const near = (c, [lon, lat], tol = 1e-4) => assert.ok(Math.abs(c[0] - lon) < tol && Math.abs(c[1] - lat) < tol, `${c} vs ${lon},${lat}`);
const first = (q, opts) => {
  const r = parseQuery(q, opts);
  assert.equal(r.kind, 'hits', `${q}: ${JSON.stringify(r)}`);
  return r.hits[0];
};

test('decimal degrees in the usual forms', () => {
  for (const q of ['36.2, -81.7', '36.2 -81.7', '36.2,-81.7', '36.2;-81.7', '36.2/-81.7', '(36.2, -81.7)', '36,2 -81,7', '36.2° -81.7°', '+36.2 −81.7'])
    near(first(q).c, BOONE);
});

test('lat/lon order: unmarked pairs read latitude first, and the other order is offered', () => {
  const r = parseQuery('36.2, -81.7');
  assert.equal(r.hits.length, 2);
  near(r.hits[0].c, BOONE);
  near(r.hits[1].c, [36.2, -81.7]);
  assert.match(r.hits[1].note, /longitude, latitude/);
  // First number can't be a latitude: read as lon, lat, one answer.
  const s = parseQuery('-121.5, 37.3');
  assert.equal(s.hits.length, 1);
  near(s.hits[0].c, [-121.5, 37.3]);
  assert.match(s.hits[0].note, /over 90/);
  // Labels and hemisphere letters settle it.
  assert.equal(parseQuery('lat 36.2 lon -81.7').hits.length, 1);
  near(first('lon -81.7, lat 36.2').c, BOONE);
  near(first('Longitude: -81.7 Latitude: 36.2').c, BOONE);
  const w = parseQuery('81.7W 36.2N');
  assert.equal(w.hits.length, 1);
  near(w.hits[0].c, BOONE);
});

test('degrees-minutes-seconds and degrees-decimal-minutes', () => {
  for (const q of [
    `36°12'0"N 81°42'0"W`, '36°12′00″N, 81°42′00″W', 'N36 12.000 W81 42.000', 'N 36° 12.000′ W 081° 42.000′', '36 12 0 N 81 42 0 W',
    '36d 12m 0s N 81d 42m 0s W', '36 12 0 -81 42 0', '36° 12\' -81° 42\'', `36°12'N 81°42'W`, '36.2N 81.7W', 'S-less: 36 12 N, 81 42 W'.slice(8),
  ]) near(first(q).c, BOONE);
  near(first(`33°52'7.68"S 151°12'33.48"E`).c, [151.2093, -33.8688]);
});

test('bad coordinates say why, and place names pass through', () => {
  assert.equal(parseQuery('91 200').kind, 'error');
  assert.equal(parseQuery('36.2').kind, 'error');
  assert.equal(parseQuery(`36°75'N 81°W`).kind, 'error');
  assert.equal(parseQuery('36.2N 81.7S').kind, 'error');
  assert.equal(parseLatLon('1 2 3').error != null, true);
  for (const q of ['Grandfather Mountain', '123 Main St, Boone NC', 'Linville Falls trailhead', 'Mt. Mitchell', 'US 421']) assert.deepEqual(parseQuery(q), { kind: 'name', q });
  assert.deepEqual(parseQuery('   '), { kind: 'empty' });
});

// Reference values from pyproj (EPSG:326xx/327xx) and the python "mgrs" package.
const REF = [
  { ll: [-81.7, 36.2], utm: [17, false, 437069.87, 4006358.79], mgrs: '17SMA3706906358' },
  { ll: [-78.4, 38.5], utm: [17, false, 726732.15, 4264497.12], mgrs: '17SQC2673264497' },
  { ll: [151.2093, -33.8688], utm: [56, true, 334368.63, 6250948.35], mgrs: '56HLH3436850948' },
  { ll: [-21.9, 64.1], utm: [27, false, 456137.55, 7108467.42], mgrs: '27WVM5613708467' },
  { ll: [3.0, 0.0001], utm: [31, false, 500000, 11.05], mgrs: '31NEA0000000011' },
];

test('UTM to lat/lon matches pyproj to a few centimetres', () => {
  for (const { ll, utm } of REF) {
    const [lat, lon] = utmToLatLon(...utm);
    near([lon, lat], ll, 1e-6);
  }
});

test('UTM text: band letters, hemisphere letters, units', () => {
  near(first('17S 437070 4006359').c, BOONE, 2e-5);
  near(first('17 S 437070mE 4006359mN').c, BOONE, 2e-5);
  near(first('17N 437070 4006359').c, BOONE, 2e-5); // N as hemisphere
  near(first('56H 334369 6250948').c, [151.2093, -33.8688], 2e-5);
  // "S" is band S if it fits there; southern hemisphere is offered second.
  const r = parseUtm('17S 437070 4006359');
  assert.equal(r.hits.length, 2);
  assert.ok(r.hits[1].c[1] < 0);
  assert.equal(parseUtm('99S 437070 4006359').kind, 'error');
});

test('MGRS at every precision, with or without spaces', () => {
  for (const { ll, mgrs } of REF) near(first(mgrs).c, ll, 2e-5);
  near(first('17S MA 37069 06358').c, BOONE, 2e-5);
  near(first('17smA 3706 0635').c, BOONE, 1e-3); // 10 m square, centre
  near(first('17SMA 370 063').c, BOONE, 1e-2);
  assert.equal(parseMgrs('17SMA 3706 063').kind, 'error'); // uneven digits
  assert.equal(parseMgrs('17SIA 370 063'), null); // no I in MGRS letters
});

test('plus codes: full, short near the map, short with a town', () => {
  near(first('849VCWC8+R9').c, [-122.08406, 37.42206], 1e-4); // Googleplex
  near(first('87C40000+').c, [-77.5, 38.5], 1e-6); // padded: the 1° cell's centre
  // Short code: recovered near the reference point.
  const h = recoverPlus('CWC8+R9', [-122.1, 37.4]);
  near(h.c, [-122.08406, 37.42206], 1e-4);
  near(first('CWC8+R9', { center: [-122.1, 37.4] }).c, [-122.08406, 37.42206], 1e-4);
  assert.deepEqual(parsePlusCode('CWC8+R9 Mountain View, CA'), { kind: 'name', q: 'Mountain View, CA', plus: 'CWC8+R9' });
  assert.equal(parseQuery('CWC8+R9').kind, 'error'); // no map centre, no town
});

test('Google Maps links: pin first, then query, then view; names go to search', () => {
  const place = 'https://www.google.com/maps/place/Grandfather+Mountain/@36.0996,-81.8323,14z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d36.0997!4d-81.8325!16s';
  const p = first(place);
  near(p.c, [-81.8325, 36.0997]);
  assert.equal(p.zoom, 14);
  near(first('https://maps.google.com/?q=36.2,-81.7').c, BOONE);
  near(first('https://www.google.com/maps?ll=36.2,-81.7&z=12').c, BOONE);
  near(first('https://www.google.com/maps/dir/?api=1&destination=36.2,-81.7').c, BOONE);
  near(first('https://www.google.com/maps/search/?api=1&query=36.2%2C-81.7').c, BOONE);
  near(first('https://www.google.com/maps/search/36.2,+-81.7/@36.2,-81.7,15z').c, BOONE);
  const v = first('https://www.google.com/maps/@36.2,-81.7,12z');
  near(v.c, BOONE);
  assert.equal(v.zoom, 12);
  near(first('google.com/maps/@36.2,-81.7,12z').c, BOONE);
  assert.deepEqual(parseQuery('https://www.google.com/maps/search/Linville+Falls'), { kind: 'name', q: 'Linville Falls' });
  assert.deepEqual(parseQuery('https://www.google.com/maps?q=Linville+Falls'), { kind: 'name', q: 'Linville Falls' });
  const short = parseQuery('https://maps.app.goo.gl/AbCdEf');
  assert.equal(short.kind, 'error');
  assert.match(short.message, /full address/);
});

test('OSM, Apple, CalTopo, Bing, geo: and generic links', () => {
  near(first('https://www.openstreetmap.org/?mlat=36.2&mlon=-81.7#map=15/36.3/-81.6').c, BOONE); // marker beats view
  const o = first('https://www.openstreetmap.org/#map=13/36.2/-81.7');
  near(o.c, BOONE);
  assert.equal(o.zoom, 13);
  near(first('https://www.openstreetmap.org/node/123#map=16/36.2/-81.7&layers=C').c, BOONE);
  assert.deepEqual(parseQuery('https://www.openstreetmap.org/search?query=Boone%20NC'), { kind: 'name', q: 'Boone NC' });
  near(first('https://maps.apple.com/?ll=36.2,-81.7&q=Dropped%20Pin').c, BOONE);
  near(first('https://maps.apple.com/place?coordinate=36.2,-81.7&name=Trailhead').c, BOONE);
  near(first('https://caltopo.com/map.html#ll=36.2,-81.7&z=14&b=mbt').c, BOONE);
  near(first('https://www.bing.com/maps?cp=36.2~-81.7&lvl=14').c, BOONE);
  near(first('geo:36.2,-81.7').c, BOONE);
  near(first('geo:36.2,-81.7,1100;u=35?z=14').c, BOONE);
  near(first('geo:0,0?q=36.2,-81.7(Trailhead)').c, BOONE);
  assert.deepEqual(parseQuery('geo:0,0?q=Boone+NC'), { kind: 'name', q: 'Boone NC' });
  near(first('https://example.com/view?lat=36.2&lng=-81.7').c, BOONE);
  assert.equal(parseLink('https://example.com/nothing').kind, 'error');
});

// ---- geocoder ---------------------------------------------------------------------------

function fakeStore() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) };
}
const NOMINATIM = [
  { lat: '36.0966', lon: '-81.8305', name: 'Grandfather Mountain', display_name: 'Grandfather Mountain, Avery County, North Carolina, United States', category: 'natural', type: 'peak', boundingbox: ['36.0866', '36.1066', '-81.8405', '-81.8205'] },
  { lat: 'x', lon: '0', name: 'bad row' },
];

test('geocode: one request, parameters, results, cache', async () => {
  _resetGeocoder();
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => NOMINATIM };
  };
  const store = fakeStore();
  const opts = { url: 'https://nominatim.example/search', viewbox: [-81.95, 36.05, -81.45, 36.35], lang: 'en', fetchFn, store, sleep: async () => {} };
  const hits = await geocode('Grandfather  Mountain', opts);
  assert.equal(calls.length, 1);
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('q'), 'Grandfather Mountain');
  assert.equal(u.searchParams.get('format'), 'jsonv2');
  assert.equal(u.searchParams.get('viewbox'), '-82,36,-81,37'); // widened to whole degrees
  assert.equal(u.searchParams.get('bounded'), null); // bias only, never a filter
  assert.equal(u.searchParams.get('accept-language'), 'en');
  assert.equal(calls[0].init.referrerPolicy, 'strict-origin-when-cross-origin');
  assert.equal(hits.length, 1); // bad row dropped
  assert.deepEqual(hits[0].c, [-81.8305, 36.0966]);
  assert.equal(hits[0].name, 'Grandfather Mountain');
  assert.equal(hits[0].note, 'peak');
  assert.deepEqual(hits[0].bbox, [-81.8405, 36.0866, -81.8205, 36.1066]);
  // Same query (any case/spacing), nearby view: no new request, in memory or from storage.
  await geocode('grandfather mountain', { ...opts, viewbox: [-81.9, 36.1, -81.5, 36.3] });
  assert.equal(calls.length, 1);
  _resetGeocoder();
  await geocode('Grandfather Mountain', opts);
  assert.equal(calls.length, 1, 'served from localStorage after a reload');
});

test('geocode: requests are spaced at least 1.1 s apart, and errors are readable', async () => {
  _resetGeocoder();
  let t = 1_000_000;
  const waits = [];
  const fetchFn = async () => ({ ok: true, status: 200, json: async () => [] });
  const opts = { url: 'https://nominatim.example/search', fetchFn, store: fakeStore(), now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } };
  await geocode('a', opts);
  t += 300;
  await geocode('b', opts);
  assert.deepEqual(waits, [800]);
  await assert.rejects(geocode('c', { ...opts, fetchFn: async () => ({ ok: false, status: 429 }) }), /busy/);
  await assert.rejects(geocode('d', { ...opts, fetchFn: async () => ({ ok: false, status: 500 }) }), /HTTP 500/);
  await assert.rejects(geocode('e', { ...opts, url: '' }), /turned off/);
});
