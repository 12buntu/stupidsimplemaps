/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/// <reference types="node" />
import { readFileSync } from 'fs';
import { join } from 'path';

import { sequentialIds } from '../../core/id';
import { ImportError, Route, Track, TripData, Waypoint } from '../../core/model';
import { parseGeoJson, toGeoJson, writeGeoJson } from '../geojson';
import { parseGpx } from '../gpx';
import { detectFormat, exportTrip, importTripText } from '../index';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');

describe('parseGeoJson', () => {
  const { trip, warnings } = parseGeoJson(fixture('mixed.geojson'), sequentialIds());

  it('reads the collection name', () => {
    expect(trip.metadata).toEqual({ name: 'Mixed Export' });
  });

  it('maps Point to a waypoint, honoring simplestyle/title aliases', () => {
    const wpt = trip.features.find((f): f is Waypoint => f.kind === 'waypoint')!;
    expect(wpt).toEqual({
      id: 'id-1',
      kind: 'waypoint',
      position: [-81.9, 35.9, 1200],
      name: 'Water source',
      desc: 'Reliable in fall',
      sym: 'water',
    });
  });

  it('maps a timestamped LineString to a track (legacy coordTimes)', () => {
    const trk = trip.features.find((f): f is Track => f.kind === 'track' && f.name === 'Recorded')!;
    expect(trk.segments).toEqual([
      {
        points: [
          { position: [-81.9, 35.9], time: '2026-10-03T14:00:00Z' },
          { position: [-81.91, 35.91, 1210], time: '2026-10-03T14:05:00Z' },
        ],
      },
    ]);
  });

  it('maps kind=route LineString to a route and skips invalid coordinates', () => {
    const rte = trip.features.find((f): f is Route => f.kind === 'route')!;
    expect(rte.name).toBe('Plan');
    expect(rte.points).toHaveLength(2);
    expect(warnings).toContain('Feature "Plan": skipped 1 invalid point(s).');
  });

  it('maps MultiLineString to a multi-segment track', () => {
    const trk = trip.features.find(
      (f): f is Track => f.kind === 'track' && f.name === 'Two parts',
    )!;
    expect(trk.segments).toHaveLength(2);
  });

  it('warns about unsupported or empty features', () => {
    expect(warnings).toEqual(
      expect.arrayContaining([
        'Feature "Wilderness boundary": Polygon geometries are not supported yet; skipped.',
        'Feature #6 has no geometry; skipped.',
        'Feature #7: skipped 1 point(s) with invalid coordinates.',
      ]),
    );
    expect(trip.features).toHaveLength(4);
  });

  it('accepts a bare geometry', () => {
    const r = parseGeoJson({ type: 'Point', coordinates: [-80, 35] });
    expect(r.trip.features[0]).toMatchObject({ kind: 'waypoint', position: [-80, 35] });
  });

  it('rejects non-GeoJSON', () => {
    expect(() => parseGeoJson('{"foo": 1}')).toThrow(ImportError);
    expect(() => parseGeoJson('not json')).toThrow(ImportError);
  });
});

describe('toGeoJson / round trips', () => {
  it('round-trips trip -> GeoJSON -> trip for GeoJSON-representable fields', () => {
    const trip: TripData = {
      metadata: { name: 'RT', desc: 'round trip' },
      features: [
        { id: 'id-1', kind: 'waypoint', position: [-82, 36, 1000], name: 'W', sym: 'Flag' },
        {
          id: 'id-2',
          kind: 'route',
          name: 'R',
          points: [
            { position: [-82, 36], name: 'A' },
            { position: [-82.1, 36.1] },
          ],
        },
        {
          id: 'id-3',
          kind: 'track',
          name: 'T',
          segments: [
            { points: [{ position: [-82, 36, 1], time: '2026-01-01T00:00:00Z' }] },
            { points: [{ position: [-82.2, 36.2, 2] }] },
          ],
        },
      ],
    };
    const back = parseGeoJson(writeGeoJson(trip), sequentialIds()).trip;
    expect(back).toEqual(trip);
  });

  it('converts GPX to GeoJSON keeping coordinates, elevations and times', () => {
    const gpxTrip = parseGpx(fixture('garmin-style.gpx'), sequentialIds()).trip;
    const fc = toGeoJson(gpxTrip);
    const trackFeature = fc.features.find((f) => f.properties?.kind === 'track')!;
    expect(trackFeature.geometry?.type).toBe('MultiLineString');
    expect(trackFeature.properties?.coordinateProperties).toEqual({
      times: [
        ['2026-10-03T14:00:00Z', '2026-10-03T14:01:00Z'],
        ['2026-10-03T15:00:00Z', null],
      ],
    });
    const back = parseGeoJson(fc, sequentialIds()).trip;
    const t = back.features.find((f): f is Track => f.kind === 'track')!;
    expect(t.segments[0].points[1]).toEqual({
      position: [-81.931, 35.951, 1010.25],
      time: '2026-10-03T14:01:00Z',
    });
  });
});

describe('detectFormat / importTripText', () => {
  it('detects by extension, then by content', () => {
    expect(detectFormat('', 'trip.GPX')).toBe('gpx');
    expect(detectFormat('', 'trip.geojson')).toBe('geojson');
    expect(detectFormat('﻿  <?xml version="1.0"?><gpx/>')).toBe('gpx');
    expect(detectFormat('{"type":"Feature"}')).toBe('geojson');
    expect(detectFormat('hello')).toBeNull();
  });

  it('imports a GPX file with a byte-order mark', () => {
    const r = importTripText('﻿' + fixture('gpx10.gpx'));
    expect(r.format).toBe('gpx');
    expect(r.trip.metadata.name).toBe('Old Format Trip');
  });

  it('throws on unrecognized input', () => {
    expect(() => importTripText('hello')).toThrow(ImportError);
  });

  it('exports in either format', () => {
    const { trip } = importTripText(fixture('gpx10.gpx'));
    expect(exportTrip(trip, 'gpx')).toMatch(/^<\?xml/);
    expect(JSON.parse(exportTrip(trip, 'geojson')).type).toBe('FeatureCollection');
  });
});
