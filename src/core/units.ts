/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export type UnitSystem = 'imperial' | 'metric';

export const M_PER_MI = 1609.344;
export const M_PER_FT = 0.3048;
export const KM_PER_MI = 1.609344;

/** Distance along a trail: miles/km with one decimal (two under 1 unit). */
export function formatDistance(m: number, units: UnitSystem): string {
  const v = units === 'imperial' ? m / M_PER_MI : m / 1000;
  const unit = units === 'imperial' ? 'mi' : 'km';
  return `${v.toFixed(v < 1 ? 2 : 1)} ${unit}`;
}

/** Elevation or elevation change: whole feet/meters. */
export function formatElevation(m: number, units: UnitSystem): string {
  const v = units === 'imperial' ? m / M_PER_FT : m;
  return `${Math.round(v).toLocaleString('en-US')} ${units === 'imperial' ? 'ft' : 'm'}`;
}

/** Speed shown to the user, from km/h. */
export function speedToDisplay(kmh: number, units: UnitSystem): number {
  return units === 'imperial' ? kmh / KM_PER_MI : kmh;
}
export function speedFromDisplay(v: number, units: UnitSystem): number {
  return units === 'imperial' ? v * KM_PER_MI : v;
}

/** Vertical rate shown to the user, from m/h. */
export function climbToDisplay(mPerH: number, units: UnitSystem): number {
  return units === 'imperial' ? mPerH / M_PER_FT : mPerH;
}
export function climbFromDisplay(v: number, units: UnitSystem): number {
  return units === 'imperial' ? v * M_PER_FT : v;
}
