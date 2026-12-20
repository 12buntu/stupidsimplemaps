import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { parseTripText, readTripFile, parseXML, TRIP_FILE_EXT } from '../app/js/formats.js';
import { normalizeGeoJSON, summarize } from '../app/js/geojson.js';
import { importGeoJSON } from '../app/js/plan-core.js';

const GPX = `<?xml version="1.0" encoding="UTF-8"?>
<!-- exported -->
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxx="http://www.garmin.com/xmlschemas/GpxExtensions/v3">
  <metadata><name>Grandfather &amp; Profile</name></metadata>
  <wpt lat="36.10" lon="-81.81"><ele>1800.5</ele><name>Calloway Peak</name><desc><![CDATA[Top <b>summit</b>]]></desc></wpt>
  <wpt lat='36.11' lon='-81.80'><name>Spring</name></wpt>
  <rte><name>Plan</name><rtept lat="36.0" lon="-81.0"/><rtept lat="36.01" lon="-81.01"/></rte>
  <trk><name>Day 1</name>
    <extensions><gpxx:TrackExtension><gpxx:DisplayColor>Blue</gpxx:DisplayColor></gpxx:TrackExtension></extensions>
    <trkseg><trkpt lat="36.1" lon="-81.8"><ele>1000</ele><time>2026-01-01T00:00:00Z</time></trkpt><trkpt lat="36.101" lon="-81.801"><ele>1010</ele></trkpt></trkseg>
    <trkseg><trkpt lat="36.2" lon="-81.8"/><trkpt lat="36.201" lon="-81.801"/></trkseg>
  </trk>
</gpx>`;

const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
<Document><name>Shenandoah</name>
  <Style id="red"><LineStyle><color>ff0000ff</color><width>3</width></LineStyle></Style>
  <StyleMap id="m"><Pair><key>normal</key><styleUrl>#red</styleUrl></Pair><Pair><key>highlight</key><styleUrl>#x</styleUrl></Pair></StyleMap>
  <Folder><name>Lines</name>
    <Placemark><name>Old Rag loop</name><styleUrl>#m</styleUrl>
      <LineString><coordinates>-78.31,38.55,0 -78.30,38.56,0
        -78.29,38.57,0</coordinates></LineString></Placemark>
    <Placemark><name>Camp</name><description>Flat &lt;br&gt;spot</description><Point><coordinates>-78.3,38.5,500</coordinates></Point></Placemark>
    <Placemark><name>Both</name><MultiGeometry><Point><coordinates>-78.2,38.4</coordinates></Point>
      <Polygon><outerBoundaryIs><LinearRing><coordinates>0,0 1,0 1,1 0,0</coordinates></LinearRing></outerBoundaryIs></Polygon></MultiGeometry></Placemark>
    <Placemark><name>Recorded</name><gx:Track><when>a</when><when>b</when><gx:coord>-78.1 38.1 400</gx:coord><gx:coord>-78.11 38.11 410</gx:coord></gx:Track></Placemark>
  </Folder>
</Document></kml>`;

test('GPX: waypoints, routes, tracks with segments, names, colours, elevations', () => {
  const fc = parseTripText(GPX);
  assert.equal(fc.name, 'Grandfather & Profile');
  const [w1, w2, rte, trk] = fc.features;
  assert.deepEqual(w1.geometry.coordinates, [-81.81, 36.1, 1800.5]);
  assert.equal(w1.properties.title, 'Calloway Peak');
  assert.equal(w1.properties.description, 'Top <b>summit</b>');
  assert.deepEqual(w2.geometry.coordinates, [-81.8, 36.11]);
  assert.equal(rte.geometry.type, 'LineString');
  assert.equal(trk.geometry.type, 'MultiLineString');
  assert.equal(trk.properties.stroke, '#0000ff');
  assert.deepEqual(trk.geometry.coordinates[0][1], [-81.801, 36.101, 1010]);
  assert.deepEqual(summarize(normalizeGeoJSON(fc)), { line: 3, point: 2, area: 0 });
  const { plan } = importGeoJSON(fc);
  assert.equal(plan.name, 'Grandfather & Profile');
  assert.equal(plan.points.length, 2);
  assert.equal(plan.lines.length, 3);
});

test('KML: styles via StyleMap, MultiGeometry, polygons, gx:Track, HTML descriptions', () => {
  const fc = parseTripText(KML);
  assert.equal(fc.name, 'Shenandoah');
  const byName = (n) => fc.features.filter((f) => f.properties.title === n);
  const loop = byName('Old Rag loop')[0];
  assert.equal(loop.properties.stroke, '#ff0000');
  assert.equal(loop.geometry.coordinates.length, 3);
  assert.deepEqual(loop.geometry.coordinates[0], [-78.31, 38.55]);
  const camp = byName('Camp')[0];
  assert.deepEqual(camp.geometry.coordinates, [-78.3, 38.5, 500]);
  assert.equal(camp.properties.description, 'Flat \nspot');
  assert.deepEqual(byName('Both').map((f) => f.geometry.type), ['Point', 'Polygon']);
  assert.deepEqual(byName('Recorded')[0].geometry.coordinates[1], [-78.11, 38.11, 410]);
  assert.deepEqual(summarize(normalizeGeoJSON(fc)), { line: 2, point: 2, area: 1 });
});

const file = (name, data) => ({ name, arrayBuffer: async () => (typeof data === 'string' ? strToU8(data) : data).buffer });

test('readTripFile: sniffs content, reads KMZ, still reads GeoJSON', async () => {
  assert.equal((await readTripFile(file('trip.gpx', GPX))).features.length, 4);
  assert.equal((await readTripFile(file('wrongly-named.json', KML))).name, 'Shenandoah');
  const kmz = zipSync({ 'files/icon.png': new Uint8Array(3), 'doc.kml': strToU8(KML) });
  assert.equal((await readTripFile(file('trip.kmz', kmz))).features.length, 5);
  const gj = { type: 'FeatureCollection', features: [] };
  assert.deepEqual(await readTripFile(file('a.geojson', '\uFEFF' + JSON.stringify(gj))), gj);
  await assert.rejects(readTripFile(file('x.txt', 'hello')), /Not a GeoJSON, GPX or KML/);
  await assert.rejects(readTripFile(file('x.xml', '<svg></svg>')), /Unsupported XML/);
  await assert.rejects(readTripFile(file('x.kmz', zipSync({ 'a.txt': strToU8('x') }))), /No KML/);
  assert.equal('My Trip.kmz'.replace(TRIP_FILE_EXT, ''), 'My Trip');
});

test('XML reader: entities, attributes with > in quotes, DOCTYPE, prefixes', () => {
  const r = parseXML('<!DOCTYPE x [<!ENTITY a "b">]><a:root x="1 > 0" y=\'&#65;&#x42;\'><b>&lt;t&gt;</b><c/></a:root>');
  assert.equal(r.name, 'root');
  assert.deepEqual(r.attrs, { x: '1 > 0', y: 'AB' });
  assert.equal(r.children[0].text, '<t>');
  assert.equal(r.children[1].name, 'c');
});

test('oversized files and KMZ contents are refused before parsing', async () => {
  const { readTripFile, MAX_TRIP_FILE } = await import('../app/js/formats.js');
  const { zipSync } = await import('fflate');
  await assert.rejects(readTripFile({ name: 'big.gpx', size: MAX_TRIP_FILE + 1, arrayBuffer: () => assert.fail('read') }), /too big/);
  const zip = zipSync({ 'doc.kml': new Uint8Array(MAX_TRIP_FILE + 1) });
  await assert.rejects(readTripFile(new File([zip], 'bomb.kmz')), /too big/);
});
