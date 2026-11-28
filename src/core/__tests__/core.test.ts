/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Track } from '../model';
import {
  batteryCsv,
  LogRecord,
  parseLog,
  recordsToTrip,
  serializeRecords,
  summarize,
} from '../recording';
import { countTiles, formatBytes, latToTileY, lonToTileX } from '../tiles';

describe('tiles', () => {
  it('computes slippy-map tile indices (known values)', () => {
    // Zoom 0 is a single tile.
    expect(lonToTileX(-82.5, 0)).toBe(0);
    expect(latToTileY(35.6, 0)).toBe(0);
    // Asheville, NC at z10 is tile x=277, y=403 (OSM tile convention).
    expect(lonToTileX(-82.55, 10)).toBe(277);
    expect(latToTileY(35.6, 10)).toBe(403);
  });

  it('clamps out-of-range coordinates', () => {
    expect(lonToTileX(180, 3)).toBe(7);
    expect(latToTileY(89.9, 3)).toBe(0);
    expect(latToTileY(-89.9, 3)).toBe(7);
  });

  it('counts tiles over a zoom range', () => {
    expect(countTiles([-180, -85, 180, 85], 0, 1)).toBe(1 + 4);
    const small = countTiles([-82.0, 35.9, -81.9, 36.0], 10, 15);
    expect(small).toBeGreaterThan(6);
    expect(small).toBeLessThan(400);
  });

  it('formats byte sizes', () => {
    expect(formatBytes(500)).toBe('500 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(5 * 1024 ** 2)).toBe('5.0 MB');
  });
});

describe('recording log', () => {
  const t0 = Date.UTC(2026, 9, 3, 14, 0, 0);
  const records: LogRecord[] = [
    { k: 'mark', t: t0, note: 'start balanced' },
    { k: 'batt', t: t0, level: 0.9 },
    { k: 'fix', t: t0 + 1000, lat: 35.95, lon: -81.93, alt: 1000, acc: 5, spd: 1.2 },
    { k: 'fix', t: t0 + 6000, lat: 35.951, lon: -81.931, alt: null, acc: 8, spd: 1.1 },
    { k: 'fix', t: t0 + 20 * 60 * 1000, lat: 35.96, lon: -81.94, acc: 50 },
    { k: 'batt', t: t0 + 2 * 3.6e6, level: 0.84 },
    { k: 'mark', t: t0 + 2 * 3.6e6, note: 'stop' },
  ];

  it('round-trips through JSONL and tolerates a torn final line', () => {
    const text = serializeRecords(records) + '{"k":"fix","t":12';
    const { records: back, corruptLines } = parseLog(text);
    expect(back).toEqual(records);
    expect(corruptLines).toBe(1);
  });

  it('summarizes battery drain, accuracy, and gaps', () => {
    const s = summarize(records);
    expect(s.fixCount).toBe(3);
    expect(s.durationHours).toBeCloseTo(2, 5);
    expect(s.batteryStartPct).toBeCloseTo(90);
    expect(s.batteryEndPct).toBeCloseTo(84);
    expect(s.drainPctPerHour).toBeCloseTo(3, 5);
    expect(s.medianAccuracyM).toBe(8);
    expect(s.gapCount).toBe(1);
    expect(s.longestGapSec).toBeCloseTo(20 * 60 - 6, 0);
    expect(s.chargingDetected).toBe(false);
  });

  it('flags charging and withholds drain for short recordings', () => {
    const s = summarize([
      { k: 'batt', t: 0, level: 0.5 },
      { k: 'batt', t: 60_000, level: 0.6 },
    ]);
    expect(s.chargingDetected).toBe(true);
    expect(s.drainPctPerHour).toBeNull();
  });

  it('converts fixes to a track, splitting on long gaps and filtering bad accuracy', () => {
    const trip = recordsToTrip(records, { name: 'Test', segmentGapSec: 600, maxAccuracyM: 30 });
    const trk = trip.features[0] as Track;
    expect(trk.segments).toHaveLength(1); // the 50 m fix is filtered out
    expect(trk.segments[0].points[0]).toEqual({
      position: [-81.93, 35.95, 1000],
      time: '2026-10-03T14:00:01.000Z',
    });
    const all = recordsToTrip(records, { segmentGapSec: 600 }).features[0] as Track;
    expect(all.segments).toHaveLength(2);
  });

  it('returns an empty trip when there are no fixes', () => {
    expect(recordsToTrip([]).features).toEqual([]);
  });

  it('writes a battery CSV', () => {
    expect(batteryCsv(records)).toBe(
      'time,battery_pct,low_power\n2026-10-03T14:00:00.000Z,90.0,0\n2026-10-03T16:00:00.000Z,84.0,0\n',
    );
  });
});
