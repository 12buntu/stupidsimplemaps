/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hiking time estimates.
 *
 * Models:
 * - Naismith's rule (1892): time = distance / flat speed + ascent / climb rate.
 *   Classic parameters: 5 km/h and 600 m/h (UK metric form); the original is
 *   3 mi/h plus 1 h per 2,000 ft. Descents are ignored.
 * - Naismith with Langmuir's corrections: for descents on slopes of 5–12°,
 *   subtract 10 min per 300 m of descent; on slopes steeper than 12°, add
 *   10 min per 300 m of descent.
 * - Tobler's hiking function (1993): speed = 6·exp(−3.5·|slope + 0.05|) km/h,
 *   where slope = rise/run. Fastest (6 km/h) on a gentle 5% downhill, about
 *   5.0 km/h on the flat. Tobler suggested ×0.6 for off-trail travel.
 *
 * All models are then scaled by a personal pace factor (e.g. 1.2 with a heavy
 * pack) and optionally padded with rest breaks.
 */

import { Leg } from './profile';

export type TimeModel = 'naismith' | 'langmuir' | 'tobler';

export interface TimeSettings {
  model: TimeModel;
  /** Naismith/Langmuir flat walking speed, km/h. */
  flatSpeedKmh: number;
  /** Naismith/Langmuir vertical climb rate, meters of ascent per hour. */
  climbMetersPerHour: number;
  /** Tobler: apply the 0.6 off-trail speed factor. */
  toblerOffTrail: boolean;
  /** Multiplier on moving time: >1 is slower (heavy pack, rough trail), <1 faster. */
  paceFactor: number;
  /** Rest minutes added per hour of moving time. */
  breakMinutesPerHour: number;
}

export const DEFAULT_TIME_SETTINGS: TimeSettings = {
  model: 'naismith',
  flatSpeedKmh: 5,
  climbMetersPerHour: 600,
  toblerOffTrail: false,
  paceFactor: 1,
  breakMinutesPerHour: 0,
};

export const MODEL_INFO: Record<TimeModel, { name: string; summary: string }> = {
  naismith: {
    name: "Naismith's rule",
    summary: 'Flat-ground speed plus extra time per meter climbed. Simple and widely used.',
  },
  langmuir: {
    name: 'Naismith + Langmuir',
    summary: 'Naismith, plus time saved on gentle descents and lost on steep ones.',
  },
  tobler: {
    name: "Tobler's hiking function",
    summary: 'Speed varies continuously with slope. Faster on gentle downhills, slower on steep ones.',
  },
};

/** Slopes beyond ±100% (45°) are treated as noise and clamped. */
const MAX_SLOPE = 1;

export function toblerSpeedKmh(slope: number, offTrail = false): number {
  const s = Math.max(-MAX_SLOPE, Math.min(MAX_SLOPE, slope));
  return 6 * Math.exp(-3.5 * Math.abs(s + 0.05)) * (offTrail ? 0.6 : 1);
}

/** Moving time in seconds for the given legs, before pace factor and breaks. */
export function rawMovingSeconds(legs: Leg[], s: TimeSettings): number {
  if (s.model === 'tobler') {
    let sec = 0;
    for (const l of legs) {
      if (l.dist <= 0) continue;
      const v = toblerSpeedKmh(l.dEle / l.dist, s.toblerOffTrail); // km/h
      sec += (l.dist / 1000 / v) * 3600;
    }
    return sec;
  }

  let dist = 0;
  let ascent = 0;
  let langmuir = 0; // seconds
  for (const l of legs) {
    dist += l.dist;
    if (l.dEle > 0) {
      ascent += l.dEle;
    } else if (s.model === 'langmuir' && l.dEle < 0 && l.dist > 0) {
      const deg = (Math.atan(-l.dEle / l.dist) * 180) / Math.PI;
      const per300m = (-l.dEle / 300) * 600; // 10 min = 600 s per 300 m
      if (deg >= 5 && deg <= 12) langmuir -= per300m;
      else if (deg > 12) langmuir += per300m;
    }
  }
  const flat = (dist / 1000 / s.flatSpeedKmh) * 3600;
  const climb = (ascent / s.climbMetersPerHour) * 3600;
  // Langmuir's downhill bonus can't make the walk faster than zero time.
  return Math.max(0, flat + climb + langmuir);
}

/** Total estimated time in seconds including pace factor and breaks. */
export function estimateSeconds(legs: Leg[], s: TimeSettings): number {
  const moving = rawMovingSeconds(legs, s) * s.paceFactor;
  return moving * (1 + s.breakMinutesPerHour / 60);
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '–';
  const totalMin = Math.round(seconds / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
