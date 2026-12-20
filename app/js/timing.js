// Hiking time and elevation-profile math. Pure module.

import { haversine } from './geo.js';

/**
 * Tobler's hiking function: walking speed in km/h for a slope dh/dx.
 *   v = 6 * exp(-3.5 * |slope + 0.05|)
 * Peaks at 6 km/h on a 5% downhill, about 5 km/h on the flat.
 */
export function toblerKmh(slope) {
  return 6 * Math.exp(-3.5 * Math.abs(slope + 0.05));
}

/** Seconds to cover a segment of length `lenM` with elevation change `dhM`, at pace factor 1. */
export function toblerSeconds(lenM, dhM) {
  if (lenM <= 0) return 0;
  // Clamp to ±100% grade: two nearly identical points with slightly different elevations
  // (where lines join, or DEM noise) would otherwise make a near-infinite slope and time.
  const slope = Math.max(-1, Math.min(1, dhM / lenM));
  return (lenM / 1000 / toblerKmh(slope)) * 3600;
}

/** Elevation change from a to b, or 0 when either end has no elevation (never "0 m above sea level"). */
export function dz(a, b) {
  return Number.isFinite(a?.[2]) && Number.isFinite(b?.[2]) ? b[2] - a[2] : 0;
}

/**
 * Copy of coords with elevations cleaned up for time estimates:
 *  - gaps (vertices with no elevation, e.g. outside the saved terrain) are filled by linear
 *    interpolation along the line, and ends take the nearest known value, so they count as flat;
 *  - DEM noise is smoothed with a weighted moving average over +-halfWindowM metres along the line.
 * Tobler time grows faster than linearly with slope, so raw noisy slopes on short segments
 * would make every estimate too long. Returns coords unchanged when nothing has an elevation.
 */
export function smoothElevation(coords, halfWindowM = 30) {
  const n = coords.length;
  const known = [];
  for (let i = 0; i < n; i++) if (Number.isFinite(coords[i][2])) known.push(i);
  if (!known.length) return coords;
  const d = new Float64Array(n);
  for (let i = 1; i < n; i++) d[i] = d[i - 1] + haversine(coords[i - 1], coords[i]);
  const z = new Float64Array(n);
  let k = -1; // index into `known` of the last known vertex at or before i
  for (let i = 0; i < n; i++) {
    while (k + 1 < known.length && known[k + 1] <= i) k++;
    const a = k >= 0 ? known[k] : -1;
    const b = k + 1 < known.length ? known[k + 1] : -1;
    if (a === i || b < 0) z[i] = coords[a][2];
    else if (a < 0) z[i] = coords[b][2];
    else {
      const span = d[b] - d[a];
      z[i] = coords[a][2] + (coords[b][2] - coords[a][2]) * (span > 0 ? (d[i] - d[a]) / span : 0);
    }
  }
  // Triangular weights (1 at the vertex, 0 at +-halfWindowM): unlike a plain average it also
  // cancels vertex-to-vertex zigzag noise.
  const out = new Array(n);
  let lo = 0;
  for (let i = 0; i < n; i++) {
    while (d[lo] <= d[i] - halfWindowM) lo++;
    let sw = 0;
    let sz = 0;
    for (let j = lo; j < n && d[j] < d[i] + halfWindowM; j++) {
      const w = halfWindowM > 0 ? 1 - Math.abs(d[j] - d[i]) / halfWindowM : 1;
      sw += w;
      sz += w * z[j];
    }
    out[i] = [coords[i][0], coords[i][1], Math.round((sw > 0 ? sz / sw : z[i]) * 10) / 10];
  }
  return out;
}

/** Cumulative Tobler seconds (pace factor 1) at each vertex, from smoothed elevations. */
export function toblerCumulative(coords) {
  const c = smoothElevation(coords);
  const t = [0];
  for (let i = 1; i < c.length; i++) t.push(t[i - 1] + toblerSeconds(haversine(c[i - 1], c[i]), dz(c[i - 1], c[i])));
  return t;
}

/**
 * Elevation profile of a line with [lon, lat, ele] coordinates.
 * Gain/loss use a hysteresis threshold so DEM noise doesn't inflate the totals.
 */
export function profile(coords, { thresholdM = 3 } = {}) {
  const dist = [0];
  const eleOf = (c) => (Number.isFinite(c?.[2]) ? c[2] : null);
  const ele = [eleOf(coords[0])];
  for (let i = 1; i < coords.length; i++) {
    dist.push(dist[i - 1] + haversine(coords[i - 1], coords[i]));
    ele.push(eleOf(coords[i]));
  }
  let gain = 0;
  let loss = 0;
  let ref = null;
  let min = Infinity;
  let max = -Infinity;
  for (const e of ele) {
    if (e == null) continue;
    if (e < min) min = e;
    if (e > max) max = e;
    if (ref == null) ref = e;
    else if (e - ref >= thresholdM) (gain += e - ref), (ref = e);
    else if (ref - e >= thresholdM) (loss += ref - e), (ref = e);
  }
  const hasEle = isFinite(min);
  return {
    dist,
    ele,
    length: dist[dist.length - 1] || 0,
    gain,
    loss,
    min: hasEle ? min : null,
    max: hasEle ? max : null,
    hasEle,
  };
}

/** Tobler time in seconds along coords, divided by a personal pace factor (1 = Tobler, 0.8 = 20% slower). */
export function toblerTime(coords, paceFactor = 1) {
  if (coords.length < 2) return 0;
  return toblerCumulative(coords).at(-1) / paceFactor;
}

/**
 * Naismith's rule: 1 h per `flatKmh` km, plus 1 h per `climbMPerH` m of ascent.
 * Optional Langmuir descent corrections: on 5-12 deg descents subtract 10 min per 300 m,
 * on descents steeper than 12 deg add 10 min per 300 m.
 */
export function naismithTime(coords, { flatKmh = 5, climbMPerH = 600, langmuir = false } = {}) {
  const p = profile(coords);
  let s = (p.length / 1000 / flatKmh) * 3600 + (p.gain / climbMPerH) * 3600;
  if (langmuir && p.hasEle) {
    let gentle = 0;
    let steep = 0;
    const c = smoothElevation(coords);
    for (let i = 1; i < c.length; i++) {
      const dh = dz(c[i - 1], c[i]);
      const len = p.dist[i] - p.dist[i - 1];
      if (dh >= 0 || len <= 0) continue;
      const deg = (Math.atan2(-dh, len) * 180) / Math.PI;
      if (deg > 12) steep += -dh;
      else if (deg >= 5) gentle += -dh;
    }
    s += ((steep - gentle) / 300) * 600;
  }
  return Math.max(0, s);
}

/** "2 h 05 min" style duration. */
export function formatDuration(seconds) {
  if (!isFinite(seconds)) return '–';
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export function formatDistance(m, units) {
  if (units === 'imperial') {
    const mi = m / 1609.344;
    return mi < 0.1 ? `${Math.round(m * 3.28084)} ft` : `${mi.toFixed(mi < 10 ? 2 : 1)} mi`;
  }
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`;
}

export function formatElevation(m, units) {
  if (m == null) return '–';
  return units === 'imperial' ? `${Math.round(m * 3.28084).toLocaleString()} ft` : `${Math.round(m).toLocaleString()} m`;
}

/**
 * Pacing timer state is only timestamps, so it keeps counting while the app is in the background
 * or closed: {startedAt, pausedMs, pausedAt?, endedAt?}. Returns moving time in ms (pauses excluded).
 */
export function timerElapsed(t, now = Date.now()) {
  if (!t?.startedAt) return 0;
  const end = t.endedAt ?? t.pausedAt ?? now;
  return Math.max(0, end - t.startedAt - (t.pausedMs || 0));
}

/** Pace factor that makes Tobler's time (at factor 1) match the timed one, rounded and clamped like the settings slider. */
export function suggestPace(toblerSecondsAt1, actualSeconds) {
  if (!(toblerSecondsAt1 > 0) || !(actualSeconds > 0)) return null;
  const f = toblerSecondsAt1 / actualSeconds;
  return Math.min(1.5, Math.max(0.5, Math.round(f * 20) / 20));
}

/** "1:02:05" clock for the running timer. */
export function formatClock(ms) {
  const s = Math.floor(ms / 1000);
  const mm = String(Math.floor(s / 60) % 60).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${Math.floor(s / 3600)}:${mm}:${ss}`;
}
