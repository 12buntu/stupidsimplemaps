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

/**
 * Elevation profile of a line with [lon, lat, ele] coordinates.
 * Gain/loss use a hysteresis threshold so DEM noise doesn't inflate the totals.
 */
export function profile(coords, { thresholdM = 3 } = {}) {
  const dist = [0];
  const ele = [coords[0]?.[2] ?? null];
  for (let i = 1; i < coords.length; i++) {
    dist.push(dist[i - 1] + haversine(coords[i - 1], coords[i]));
    ele.push(coords[i][2] ?? null);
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
  let s = 0;
  for (let i = 1; i < coords.length; i++) {
    const len = haversine(coords[i - 1], coords[i]);
    s += toblerSeconds(len, (coords[i][2] ?? 0) - (coords[i - 1][2] ?? 0));
  }
  return s / paceFactor;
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
    for (let i = 1; i < coords.length; i++) {
      const dh = (coords[i][2] ?? 0) - (coords[i - 1][2] ?? 0);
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
