/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Track-recording log format and analysis.
 *
 * The background location task appends one JSON object per line (JSONL) so a
 * crash or app kill loses at most the batch being written. Battery samples are
 * interleaved so a single file answers the Phase 0 question: "how much battery
 * does recording cost per hour, and are fixes being dropped?"
 */

import { Track, TripData } from './model';

export interface FixRecord {
  k: 'fix';
  /** Fix timestamp, ms since epoch. */
  t: number;
  lat: number;
  lon: number;
  /** Altitude in meters (GPS, not barometric), if available. */
  alt?: number | null;
  /** Horizontal accuracy radius in meters. */
  acc?: number | null;
  /** Speed in m/s. */
  spd?: number | null;
}

export interface BatteryRecord {
  k: 'batt';
  t: number;
  /** 0..1, or -1 if unknown (e.g. simulator). */
  level: number;
  lowPower?: boolean;
}

export interface MarkRecord {
  k: 'mark';
  t: number;
  /** e.g. "start", "stop", or a preset name. */
  note: string;
}

export type LogRecord = FixRecord | BatteryRecord | MarkRecord;

export function serializeRecords(records: LogRecord[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
}

/** Parse a JSONL log, skipping blank or corrupt lines (e.g. a torn final write). */
export function parseLog(text: string): { records: LogRecord[]; corruptLines: number } {
  const records: LogRecord[] = [];
  let corruptLines = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as LogRecord;
      if (r && (r.k === 'fix' || r.k === 'batt' || r.k === 'mark') && typeof r.t === 'number') {
        records.push(r);
      } else {
        corruptLines++;
      }
    } catch {
      corruptLines++;
    }
  }
  return { records, corruptLines };
}

export interface RecordingSummary {
  fixCount: number;
  startTime: number | null;
  endTime: number | null;
  durationHours: number;
  /** Battery percentage points at first/last valid sample (0–100). */
  batteryStartPct: number | null;
  batteryEndPct: number | null;
  /** Percentage points per hour, positive = draining. Null if not computable. */
  drainPctPerHour: number | null;
  medianAccuracyM: number | null;
  /** Gaps between consecutive fixes longer than `gapThresholdSec`. */
  gapCount: number;
  longestGapSec: number;
  /** True if the battery was charging at some point (drain figures are then unreliable). */
  chargingDetected: boolean;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function summarize(records: LogRecord[], gapThresholdSec = 120): RecordingSummary {
  const fixes = records.filter((r): r is FixRecord => r.k === 'fix').sort((a, b) => a.t - b.t);
  const batt = records
    .filter((r): r is BatteryRecord => r.k === 'batt' && r.level >= 0)
    .sort((a, b) => a.t - b.t);

  const times = records.map((r) => r.t);
  const startTime = times.length ? Math.min(...times) : null;
  const endTime = times.length ? Math.max(...times) : null;
  const durationHours = startTime !== null && endTime !== null ? (endTime - startTime) / 3.6e6 : 0;

  let gapCount = 0;
  let longestGapSec = 0;
  for (let i = 1; i < fixes.length; i++) {
    const gap = (fixes[i].t - fixes[i - 1].t) / 1000;
    if (gap > gapThresholdSec) gapCount++;
    if (gap > longestGapSec) longestGapSec = gap;
  }

  let chargingDetected = false;
  for (let i = 1; i < batt.length; i++) {
    if (batt[i].level > batt[i - 1].level + 0.005) chargingDetected = true;
  }

  const first = batt[0];
  const last = batt[batt.length - 1];
  let drainPctPerHour: number | null = null;
  if (first && last && last.t - first.t >= 10 * 60 * 1000) {
    drainPctPerHour = ((first.level - last.level) * 100) / ((last.t - first.t) / 3.6e6);
  }

  return {
    fixCount: fixes.length,
    startTime,
    endTime,
    durationHours,
    batteryStartPct: first ? first.level * 100 : null,
    batteryEndPct: last ? last.level * 100 : null,
    drainPctPerHour,
    medianAccuracyM: median(
      fixes.map((f) => f.acc).filter((a): a is number => typeof a === 'number' && a >= 0),
    ),
    gapCount,
    longestGapSec,
    chargingDetected,
  };
}

/**
 * Convert logged fixes into a trip with one track. A new segment starts after
 * any gap longer than `segmentGapSec` (e.g. the app was killed and restarted).
 */
export function recordsToTrip(
  records: LogRecord[],
  opts: { name?: string; id?: string; segmentGapSec?: number; maxAccuracyM?: number } = {},
): TripData {
  const segmentGapMs = (opts.segmentGapSec ?? 600) * 1000;
  const maxAcc = opts.maxAccuracyM ?? Infinity;
  const fixes = records
    .filter((r): r is FixRecord => r.k === 'fix')
    .filter((f) => f.acc === undefined || f.acc === null || f.acc <= maxAcc)
    .sort((a, b) => a.t - b.t);

  const track: Track = { id: opts.id ?? 'recording', kind: 'track', segments: [] };
  if (opts.name) track.name = opts.name;
  let prevT = -Infinity;
  for (const f of fixes) {
    if (f.t - prevT > segmentGapMs || !track.segments.length) track.segments.push({ points: [] });
    const seg = track.segments[track.segments.length - 1];
    seg.points.push({
      position: typeof f.alt === 'number' ? [f.lon, f.lat, f.alt] : [f.lon, f.lat],
      time: new Date(f.t).toISOString(),
    });
    prevT = f.t;
  }
  return {
    metadata: opts.name ? { name: opts.name } : {},
    features: track.segments.length ? [track] : [],
  };
}

/** CSV of battery samples, for plotting drain over time in a spreadsheet. */
export function batteryCsv(records: LogRecord[]): string {
  const rows = records
    .filter((r): r is BatteryRecord => r.k === 'batt')
    .sort((a, b) => a.t - b.t)
    .map((b) => `${new Date(b.t).toISOString()},${b.level >= 0 ? (b.level * 100).toFixed(1) : ''},${b.lowPower ? 1 : 0}`);
  return ['time,battery_pct,low_power', ...rows].join('\n') + '\n';
}
