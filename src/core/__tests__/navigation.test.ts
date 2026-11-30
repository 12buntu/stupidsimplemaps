/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { buildPath, haversine, pathFromFeature, positionAt, snapToPath } from '../geo';
import { Position, Track } from '../model';
import { buildProfile, climbStats, elevationAt, Leg, legsBetween } from '../profile';
import {
  DEFAULT_TIME_SETTINGS,
  estimateSeconds,
  formatDuration,
  rawMovingSeconds,
  TimeSettings,
  toblerSpeedKmh,
} from '../timeEstimate';
import { formatDistance, formatElevation, speedFromDisplay, speedToDisplay } from '../units';

/** Meters per degree of latitude (approx., for building test paths). */
const M_PER_DEG = 111_195;

/** Straight north-going path from (lon 0, lat 0), with given elevations every `step` m. */
function northPath(elevations: (number | undefined)[], step: number): Position[] {
  return elevations.map((e, i) => {
    const lat = (i * step) / M_PER_DEG;
    return e === undefined ? [0, lat] : [0, lat, e];
  });
}

describe('geo', () => {
  it('computes haversine distances', () => {
    expect(haversine([0, 0], [0, 1])).toBeCloseTo(111_195, -1);
    expect(haversine([-82.5, 35.6], [-82.5, 35.6])).toBe(0);
  });

  it('builds cumulative distances and joins track segments', () => {
    const trk: Track = {
      id: 't',
      kind: 'track',
      segments: [
        { points: [{ position: [0, 0] }, { position: [0, 0.001] }] },
        { points: [{ position: [0, 0.002] }] },
      ],
    };
    const p = pathFromFeature(trk);
    expect(p.coords).toHaveLength(3);
    expect(p.totalDist).toBeCloseTo(222.4, 0);
  });

  it('snaps a position onto the nearest segment', () => {
    const path = buildPath(northPath([0, 0, 0], 1000));
    // 100 m east of the 500 m mark.
    const s = snapToPath(path, [100 / M_PER_DEG, 500 / M_PER_DEG])!;
    expect(s.segment).toBe(0);
    expect(s.along).toBeCloseTo(500, 0);
    expect(s.crossTrack).toBeCloseTo(100, 0);
  });

  it('uses the hint to stay on the right leg of an out-and-back', () => {
    // Out 1 km north, then back south along a line 20 m to the east.
    const east = 20 / M_PER_DEG;
    const coords: Position[] = [
      [0, 0],
      [0, 1000 / M_PER_DEG],
      [east, 1000 / M_PER_DEG],
      [east, 0],
    ];
    const path = buildPath(coords);
    const p: Position = [east * 0.6, 500 / M_PER_DEG]; // slightly closer to the return leg
    expect(snapToPath(path, p)!.segment).toBe(2);
    // Walking outbound (hint on segment 0) with a tiny window keeps us on the outbound leg.
    expect(snapToPath(path, p, { hint: 0, window: 0 })!.segment).toBe(0);
  });

  it('falls back to a full search when the windowed match is far away', () => {
    const path = buildPath(northPath([0, 0, 0, 0, 0, 0], 1000));
    const s = snapToPath(path, [0, 4500 / M_PER_DEG], { hint: 0, window: 0, maxWindowCrossTrack: 50 })!;
    expect(s.along).toBeCloseTo(4500, 0);
  });

  it('interpolates positions along the path', () => {
    const path = buildPath(northPath([0, 0], 1000));
    expect(positionAt(path, 250)[1] * M_PER_DEG).toBeCloseTo(250, 0);
    expect(positionAt(path, -5)).toEqual(path.coords[0]);
    expect(positionAt(path, 1e9)).toEqual(path.coords[1]);
  });
});

describe('profile', () => {
  it('returns null without elevation data', () => {
    expect(buildProfile(buildPath(northPath([undefined, undefined], 100)))).toBeNull();
  });

  it('resamples and interpolates missing elevations', () => {
    const path = buildPath(northPath([100, undefined, 300], 100));
    const prof = buildProfile(path, { step: 50, smoothHalfWindow: 0 })!;
    expect(prof.coverage).toBeCloseTo(2 / 3);
    expect(prof.samples.map((s) => Math.round(s.ele))).toEqual([100, 150, 200, 250, 300]);
    expect(elevationAt(prof, 125)).toBeCloseTo(225, 0);
  });

  it('smoothing reduces noise-driven climb', () => {
    const noisy = Array.from({ length: 81 }, (_, i) => 1000 + (i % 2 ? 4 : -4));
    const path = buildPath(northPath(noisy, 25));
    const rough = buildProfile(path, { step: 25, smoothHalfWindow: 0 })!;
    const smooth = buildProfile(path, { step: 25, smoothHalfWindow: 2 })!;
    const climbRough = climbStats(legsBetween(rough, 0, path.totalDist)).ascent;
    const climbSmooth = climbStats(legsBetween(smooth, 0, path.totalDist)).ascent;
    expect(climbRough).toBeGreaterThan(300);
    expect(climbSmooth).toBeLessThan(climbRough / 4);
  });

  it('reverses climbs when walking backwards', () => {
    const path = buildPath(northPath([0, 100, 100, 50], 1000));
    const prof = buildProfile(path, { step: 100, smoothHalfWindow: 0 })!;
    const fwd = climbStats(legsBetween(prof, 0, 3000));
    expect(fwd.ascent).toBeCloseTo(100);
    expect(fwd.descent).toBeCloseTo(50, 3);
    const back = climbStats(legsBetween(prof, 3000, 0));
    expect(back.ascent).toBeCloseTo(50);
    expect(back.descent).toBeCloseTo(100);
    expect(back.dist).toBeCloseTo(3000, 0);
  });
});

describe('time estimates', () => {
  const s = (over: Partial<TimeSettings>): TimeSettings => ({ ...DEFAULT_TIME_SETTINGS, ...over });
  const flat: Leg[] = [{ dist: 5000, dEle: 0 }];

  it("Naismith: 5 km flat = 1 h; +600 m ascent = 2 h; descents ignored", () => {
    expect(rawMovingSeconds(flat, s({}))).toBeCloseTo(3600);
    expect(rawMovingSeconds([{ dist: 5000, dEle: 600 }], s({}))).toBeCloseTo(7200);
    expect(rawMovingSeconds([{ dist: 5000, dEle: -600 }], s({}))).toBeCloseTo(3600);
  });

  it('Langmuir: gentle descents save time, steep descents cost time', () => {
    // 300 m down over 2000 m: ~8.5°, gentle → −10 min.
    const gentle: Leg[] = [{ dist: 2000, dEle: -300 }];
    expect(rawMovingSeconds(gentle, s({ model: 'langmuir' }))).toBeCloseTo((2 / 5) * 3600 - 600);
    // 300 m down over 1000 m: ~16.7°, steep → +10 min.
    const steep: Leg[] = [{ dist: 1000, dEle: -300 }];
    expect(rawMovingSeconds(steep, s({ model: 'langmuir' }))).toBeCloseTo((1 / 5) * 3600 + 600);
    // Under 5°: no correction.
    const slight: Leg[] = [{ dist: 5000, dEle: -100 }];
    expect(rawMovingSeconds(slight, s({ model: 'langmuir' }))).toBeCloseTo(3600);
  });

  it("Tobler: ~5.04 km/h on the flat, 6 km/h at −5%, off-trail ×0.6", () => {
    expect(toblerSpeedKmh(0)).toBeCloseTo(5.036, 2);
    expect(toblerSpeedKmh(-0.05)).toBeCloseTo(6, 5);
    expect(toblerSpeedKmh(0, true)).toBeCloseTo(5.036 * 0.6, 2);
    expect(rawMovingSeconds(flat, s({ model: 'tobler' }))).toBeCloseTo((5 / 5.0364) * 3600, -1);
    // Steep uphill is much slower than flat.
    expect(toblerSpeedKmh(0.3)).toBeLessThan(2);
  });

  it('applies pace factor and breaks', () => {
    expect(estimateSeconds(flat, s({ paceFactor: 1.5 }))).toBeCloseTo(5400);
    expect(estimateSeconds(flat, s({ breakMinutesPerHour: 10 }))).toBeCloseTo(4200);
  });

  it('formats durations', () => {
    expect(formatDuration(45 * 60)).toBe('45 min');
    expect(formatDuration(3600)).toBe('1 h');
    expect(formatDuration(3600 + 25 * 60)).toBe('1 h 25 min');
    expect(formatDuration(NaN)).toBe('–');
  });
});

describe('units', () => {
  it('formats distances and elevations', () => {
    expect(formatDistance(1609.344 * 3.25, 'imperial')).toBe('3.3 mi');
    expect(formatDistance(500, 'metric')).toBe('0.50 km');
    expect(formatElevation(1000, 'imperial')).toBe('3,281 ft');
    expect(formatElevation(1000, 'metric')).toBe('1,000 m');
  });

  it('converts speeds both ways', () => {
    expect(speedToDisplay(speedFromDisplay(3, 'imperial'), 'imperial')).toBeCloseTo(3);
    expect(speedToDisplay(5, 'imperial')).toBeCloseTo(3.107, 3);
  });
});
