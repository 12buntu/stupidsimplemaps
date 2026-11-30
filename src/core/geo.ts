/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Path geometry for navigation: distances along a route or track, and
 * snapping a GPS position onto the path.
 */

import { Position, Route, Track } from './model';

export const EARTH_RADIUS_M = 6_371_008.8;
const DEG = Math.PI / 180;

/** Great-circle distance in meters between two [lon, lat] positions. */
export function haversine(a: Position, b: Position): number {
  const dLat = (b[1] - a[1]) * DEG;
  const dLon = (b[0] - a[0]) * DEG;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * DEG) * Math.cos(b[1] * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** A followable path: ordered positions with cumulative horizontal distance. */
export interface NavPath {
  coords: Position[];
  /** cumDist[i] = meters from the start to coords[i]. */
  cumDist: number[];
  totalDist: number;
}

export function buildPath(coords: Position[]): NavPath {
  const cumDist = new Array<number>(coords.length);
  let d = 0;
  for (let i = 0; i < coords.length; i++) {
    if (i > 0) d += haversine(coords[i - 1], coords[i]);
    cumDist[i] = d;
  }
  return { coords, cumDist, totalDist: d };
}

/** Route points, or track segments joined end to end. */
export function pathFromFeature(f: Route | Track): NavPath {
  const coords =
    f.kind === 'route'
      ? f.points.map((p) => p.position)
      : f.segments.flatMap((s) => s.points.map((p) => p.position));
  return buildPath(coords);
}

export interface Snap {
  /** Index of the segment start (segment i runs from coords[i] to coords[i+1]). */
  segment: number;
  /** Fraction along the segment, 0..1. */
  t: number;
  /** Meters from the path start to the snapped point. */
  along: number;
  /** Meters from the position to the snapped point (off-route distance). */
  crossTrack: number;
}

/**
 * Project `p` onto segment a→b using a local equirectangular approximation,
 * which is accurate to well under 1% for segments shorter than a few km.
 */
function projectOnSegment(p: Position, a: Position, b: Position): { t: number; dist: number } {
  const cosLat = Math.cos(p[1] * DEG);
  const ax = (a[0] - p[0]) * cosLat;
  const ay = a[1] - p[1];
  const bx = (b[0] - p[0]) * cosLat;
  const by = b[1] - p[1];
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx;
  const y = ay + t * dy;
  return { t, dist: Math.sqrt(x * x + y * y) * DEG * EARTH_RADIUS_M };
}

function searchRange(path: NavPath, p: Position, from: number, to: number): Snap | null {
  let best: Snap | null = null;
  for (let i = from; i < to; i++) {
    const { t, dist } = projectOnSegment(p, path.coords[i], path.coords[i + 1]);
    if (!best || dist < best.crossTrack) {
      const segLen = path.cumDist[i + 1] - path.cumDist[i];
      best = { segment: i, t, along: path.cumDist[i] + t * segLen, crossTrack: dist };
    }
  }
  return best;
}

export interface SnapOptions {
  /** Segment index of the previous snap, to prefer continuity on loops and out-and-backs. */
  hint?: number;
  /** Segments searched either side of the hint. */
  window?: number;
  /** If the windowed match is farther than this, fall back to a full search. */
  maxWindowCrossTrack?: number;
}

/**
 * Snap a position onto the path. With a hint, nearby segments are searched
 * first so that where a route doubles back on itself the snap stays on the
 * leg you are actually walking.
 */
export function snapToPath(path: NavPath, p: Position, opts: SnapOptions = {}): Snap | null {
  const n = path.coords.length;
  if (n === 0) return null;
  if (n === 1) {
    return { segment: 0, t: 0, along: 0, crossTrack: haversine(p, path.coords[0]) };
  }
  const lastSeg = n - 1;
  if (opts.hint !== undefined) {
    const w = opts.window ?? 50;
    const from = Math.max(0, opts.hint - w);
    const to = Math.min(lastSeg, opts.hint + w + 1);
    const local = searchRange(path, p, from, to);
    if (local && local.crossTrack <= (opts.maxWindowCrossTrack ?? 75)) return local;
  }
  return searchRange(path, p, 0, lastSeg);
}

/** Position at a given distance along the path (clamped to the ends). */
export function positionAt(path: NavPath, along: number): Position {
  const { coords, cumDist } = path;
  if (!coords.length) return [0, 0];
  if (along <= 0) return coords[0];
  if (along >= path.totalDist) return coords[coords.length - 1];
  let lo = 0;
  let hi = cumDist.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cumDist[mid] <= along) lo = mid;
    else hi = mid;
  }
  const segLen = cumDist[hi] - cumDist[lo];
  const t = segLen > 0 ? (along - cumDist[lo]) / segLen : 0;
  const a = coords[lo];
  const b = coords[hi];
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
}
