/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/// <reference types="node" />
import { readFileSync } from 'fs';
import { join } from 'path';

import { sequentialIds } from '../../core/id';
import { ImportError, Route, Track, TripData, Waypoint } from '../../core/model';
import { parseGpx, writeGpx } from '../gpx';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');

describe('parseGpx: GPX 1.1 (Garmin-style)', () => {
  const { trip, warnings } = parseGpx(fixture('garmin-style.gpx'), sequentialIds());

  it('reads metadata', () => {
    expect(trip.metadata).toEqual({
      name: 'Linville Gorge Loop',
      time: '2026-10-03T12:00:00Z',
      links: [{ href: 'https://example.com/trip', text: 'Trip page' }],
    });
  });

  it('reads waypoints with CDATA, symbol and extra fields; skips invalid ones', () => {
    const wpts = trip.features.filter((f): f is Waypoint => f.kind === 'waypoint');
    expect(wpts).toHaveLength(1);
    expect(wpts[0]).toEqual({
      id: 'id-1',
      kind: 'waypoint',
      position: [-81.9273, 35.9497, 1050.5],
      time: '2026-10-03T13:00:00Z',
      name: 'Camp 1',
      desc: 'Flat site <near> creek & spring',
      sym: 'Campground',
      extra: { sat: '9', hdop: '1.2' },
    });
    expect(warnings).toContain('Skipped 1 waypoint(s) with invalid coordinates.');
  });

  it('reads track segments, dropping invalid points and empty segments', () => {
    const trk = trip.features.find((f): f is Track => f.kind === 'track')!;
    expect(trk.name).toBe('Day 1');
    expect(trk.type).toBe('hiking');
    expect(trk.segments).toHaveLength(2);
    expect(trk.segments[0].points.map((p) => p.position)).toEqual([
      [-81.93, 35.95, 1000],
      [-81.931, 35.951, 1010.25],
    ]);
    expect(trk.segments[1].points[1]).toEqual({ position: [-81.941, 35.961] });
    expect(warnings).toContain('Track "Day 1": skipped 1 invalid point(s).');
  });

  it('preserves extension XML and the namespaces it needs', () => {
    const trk = trip.features.find((f): f is Track => f.kind === 'track')!;
    expect(trk.segments[0].points[0].extensionsXml).toBe(
      '<gpxtpx:TrackPointExtension><gpxtpx:hr>121</gpxtpx:hr></gpxtpx:TrackPointExtension>',
    );
    expect(trip.namespaces).toEqual({
      gpxtpx: 'http://www.garmin.com/xmlschemas/TrackPointExtension/v1',
    });
  });
});

describe('parseGpx: GPX 1.0', () => {
  const { trip, warnings } = parseGpx(fixture('gpx10.gpx'), sequentialIds());

  it('reads root-level metadata and <url>/<urlname> as a link', () => {
    expect(trip.metadata).toEqual({
      name: 'Old Format Trip',
      desc: 'A GPX 1.0 file',
      time: '2020-06-01T00:00:00Z',
      links: [{ href: 'https://example.com/old', text: 'Old page' }],
    });
    expect(warnings).toEqual([]);
  });

  it('reads routes with named points and route number', () => {
    const rte = trip.features.find((f): f is Route => f.kind === 'route')!;
    expect(rte.name).toBe('Planned');
    expect(rte.number).toBe(3);
    expect(rte.points).toEqual([
      { position: [-82.1, 36.1], name: 'Start' },
      { position: [-82.2, 36.2, 1500], name: 'Summit' },
    ]);
  });
});

describe('parseGpx: errors', () => {
  it('rejects non-GPX XML', () => {
    expect(() => parseGpx('<kml><Document/></kml>')).toThrow(ImportError);
  });

  it('rejects malformed XML', () => {
    expect(() => parseGpx('<gpx><wpt lat="1" lon="2"></gpx>')).toThrow(ImportError);
  });
});

describe('writeGpx', () => {
  it('round-trips GPX 1.1 without loss of modeled fields', () => {
    const first = parseGpx(fixture('garmin-style.gpx'), sequentialIds()).trip;
    const xml = writeGpx(first);
    const second = parseGpx(xml, sequentialIds()).trip;
    expect(second).toEqual(first);
  });

  it('round-trips GPX 1.0 input as GPX 1.1', () => {
    const first = parseGpx(fixture('gpx10.gpx'), sequentialIds()).trip;
    const xml = writeGpx(first);
    expect(xml).toContain('version="1.1"');
    expect(parseGpx(xml, sequentialIds()).trip).toEqual(first);
  });

  it('declares preserved namespaces on the root element', () => {
    const { trip } = parseGpx(fixture('garmin-style.gpx'));
    expect(writeGpx(trip)).toMatch(
      /<gpx [^>]*xmlns:gpxtpx="http:\/\/www\.garmin\.com\/xmlschemas\/TrackPointExtension\/v1"/,
    );
  });

  it('orders wpt before rte before trk regardless of feature order', () => {
    const trip: TripData = {
      metadata: {},
      features: [
        { id: 't', kind: 'track', segments: [{ points: [{ position: [1, 2] }] }] },
        { id: 'r', kind: 'route', points: [{ position: [3, 4] }] },
        { id: 'w', kind: 'waypoint', position: [5, 6] },
      ],
    };
    const xml = writeGpx(trip);
    const iw = xml.indexOf('<wpt');
    const ir = xml.indexOf('<rte>');
    const it = xml.indexOf('<trk>');
    expect(iw).toBeGreaterThan(-1);
    expect(iw).toBeLessThan(ir);
    expect(ir).toBeLessThan(it);
  });

  it('escapes special characters and strips invalid XML control characters', () => {
    const trip: TripData = {
      metadata: { name: 'Tom & Jerry\'s "<trip>"' },
      features: [{ id: 'w', kind: 'waypoint', position: [-82, 36], name: 'Bad\u0001char' }],
    };
    const xml = writeGpx(trip);
    expect(xml).toContain('<name>Tom &amp; Jerry&apos;s &quot;&lt;trip&gt;&quot;</name>');
    const back = parseGpx(xml).trip;
    expect(back.metadata.name).toBe('Tom & Jerry\'s "<trip>"');
    expect((back.features[0] as Waypoint).name).toBe('Badchar');
  });

  it('writes bounds covering all features', () => {
    const { trip } = parseGpx(fixture('gpx10.gpx'));
    expect(writeGpx(trip)).toContain(
      '<bounds minlat="36.1" minlon="-82.2" maxlat="36.2" maxlon="-82.1"/>',
    );
  });
});

describe('performance', () => {
  it('parses a 100k-point track', () => {
    const pts: string[] = [];
    for (let i = 0; i < 100_000; i++) {
      pts.push(
        `<trkpt lat="${35 + i * 1e-5}" lon="${-82 + i * 1e-5}"><ele>${1000 + (i % 50)}</ele><time>2026-10-03T14:00:00Z</time></trkpt>`,
      );
    }
    const xml = `<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${pts.join('')}</trkseg></trk></gpx>`;
    const start = Date.now();
    const { trip } = parseGpx(xml);
    const elapsed = Date.now() - start;
    expect((trip.features[0] as Track).segments[0].points).toHaveLength(100_000);
    // Generous bound for CI machines; on-device budget is tracked separately.
    expect(elapsed).toBeLessThan(15_000);
  });
});
