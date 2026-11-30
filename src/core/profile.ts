/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Elevation profiles.
 *
 * Raw elevations (especially GPS altitude in recorded tracks) are noisy, and
 * summing every small up-and-down badly overstates total climb. The profile is
 * therefore resampled at a fixed horizontal spacing and lightly smoothed before
 * computing ascent, descent and slopes.
 */

import { NavPath } from './geo';

export interface ProfileSample {
  /** Meters along the path. */
  d: number;
  /** Elevation in meters. */
  ele: number;
}

export interface Profile {
  samples: ProfileSample[];
  /** Fraction (0..1) of path vertices that had an elevation value. */
  coverage: number;
  minEle: number;
  maxEle: number;
  totalDist: number;
}

export interface ProfileOptions {
  /** Horizontal resampling interval in meters. */
  step?: number;
  /** Moving-average half-window, in samples (0 = no smoothing). */
  smoothHalfWindow?: number;
}

/**
 * Build a resampled, smoothed elevation profile. Returns null if fewer than
 * two vertices have elevation (no meaningful profile possible).
 */
export function buildProfile(path: NavPath, opts: ProfileOptions = {}): Profile | null {
  const step = opts.step ?? 25;
  const half = opts.smoothHalfWindow ?? 2;

  const known: ProfileSample[] = [];
  path.coords.forEach((c, i) => {
    if (c.length > 2 && Number.isFinite(c[2])) known.push({ d: path.cumDist[i], ele: c[2] as number });
  });
  if (known.length < 2 || path.totalDist <= 0) return null;

  // Linear interpolation of elevation at regular distances; flat extrapolation at the ends.
  // Sample every `step` meters, plus the exact end; skip a regular sample that
  // would land within 1% of a step of the end (avoids near-duplicate samples).
  const dists: number[] = [];
  for (let d = 0; d < path.totalDist - step * 0.01; d += step) dists.push(d);
  dists.push(path.totalDist);

  const raw: ProfileSample[] = [];
  let k = 0;
  for (const d of dists) {
    while (k < known.length - 2 && known[k + 1].d < d) k++;
    const a = known[k];
    const b = known[k + 1];
    let ele: number;
    if (d <= a.d) ele = a.ele;
    else if (d >= b.d) ele = b.ele;
    else ele = a.ele + ((d - a.d) / (b.d - a.d)) * (b.ele - a.ele);
    raw.push({ d, ele });
  }

  const samples = raw.map((s, i) => {
    if (half <= 0) return s;
    let sum = 0;
    let cnt = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(raw.length - 1, i + half); j++) {
      sum += raw[j].ele;
      cnt++;
    }
    return { d: s.d, ele: sum / cnt };
  });

  let minEle = Infinity;
  let maxEle = -Infinity;
  for (const s of samples) {
    if (s.ele < minEle) minEle = s.ele;
    if (s.ele > maxEle) maxEle = s.ele;
  }
  return {
    samples,
    coverage: known.length / path.coords.length,
    minEle,
    maxEle,
    totalDist: path.totalDist,
  };
}

/** Elevation at distance d (linear interpolation between samples). */
export function elevationAt(profile: Profile, d: number): number {
  const s = profile.samples;
  if (d <= s[0].d) return s[0].ele;
  const last = s[s.length - 1];
  if (d >= last.d) return last.ele;
  let lo = 0;
  let hi = s.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (s[mid].d <= d) lo = mid;
    else hi = mid;
  }
  const t = (d - s[lo].d) / (s[hi].d - s[lo].d);
  return s[lo].ele + t * (s[hi].ele - s[lo].ele);
}

/** One leg of travel between two distances, in walking order. */
export interface Leg {
  /** Horizontal distance in meters. */
  dist: number;
  /** Elevation change in meters (positive = up). */
  dEle: number;
}

/**
 * Split the stretch from `fromD` to `toD` into legs at sample boundaries.
 * If toD < fromD the stretch is walked backwards, so climbs become descents.
 */
export function legsBetween(profile: Profile, fromD: number, toD: number): Leg[] {
  const forward = toD >= fromD;
  const lo = Math.max(0, Math.min(fromD, toD));
  const hi = Math.min(profile.totalDist, Math.max(fromD, toD));
  if (hi <= lo) return [];
  const cuts = [lo, ...profile.samples.map((s) => s.d).filter((d) => d > lo && d < hi), hi];
  const legs: Leg[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const dist = cuts[i] - cuts[i - 1];
    if (dist <= 0) continue;
    const dEle = elevationAt(profile, cuts[i]) - elevationAt(profile, cuts[i - 1]);
    legs.push({ dist, dEle });
  }
  if (!forward) {
    legs.reverse();
    for (const l of legs) l.dEle = -l.dEle;
  }
  return legs;
}

export function climbStats(legs: Leg[]): { dist: number; ascent: number; descent: number } {
  let dist = 0;
  let ascent = 0;
  let descent = 0;
  for (const l of legs) {
    dist += l.dist;
    if (l.dEle > 0) ascent += l.dEle;
    else descent -= l.dEle;
  }
  return { dist, ascent, descent };
}
