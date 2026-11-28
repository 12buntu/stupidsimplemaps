/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Background track recording (Phase 0 spike).
 *
 * This module must be imported from index.ts before the app registers, so the
 * task is defined when the OS relaunches the app in the background to deliver
 * location updates.
 */

import * as Battery from 'expo-battery';
import { File, Paths } from 'expo-file-system';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';

import { LogRecord, parseLog, serializeRecords } from '../core/recording';

export const RECORDING_TASK = 'ssm-track-recording';

export type PresetName = 'precise' | 'balanced' | 'saver';

/** Sampling presets (roadmap S7). iOS ignores timeInterval; distanceInterval applies on both. */
export const PRESETS: Record<PresetName, { label: string; options: Location.LocationTaskOptions }> = {
  precise: {
    label: 'Precise (~1 s / 5 m)',
    options: {
      accuracy: Location.Accuracy.BestForNavigation,
      timeInterval: 1000,
      distanceInterval: 5,
    },
  },
  balanced: {
    label: 'Balanced (~5 s / 15 m)',
    options: { accuracy: Location.Accuracy.High, timeInterval: 5000, distanceInterval: 15 },
  },
  saver: {
    label: 'Saver (~30 s / 50 m)',
    options: { accuracy: Location.Accuracy.Balanced, timeInterval: 30000, distanceInterval: 50 },
  },
};

/** Battery is sampled at most this often, to keep the log small. */
const BATTERY_SAMPLE_MS = 5 * 60 * 1000;
let lastBatterySample = 0;

export function logFile(): File {
  return new File(Paths.document, 'recording.jsonl');
}

function append(records: LogRecord[]) {
  if (!records.length) return;
  const file = logFile();
  if (!file.exists) file.create();
  file.write(serializeRecords(records), { append: true });
}

async function batteryRecord(now: number): Promise<LogRecord | null> {
  try {
    const [level, lowPower] = await Promise.all([
      Battery.getBatteryLevelAsync(),
      Battery.isLowPowerModeEnabledAsync(),
    ]);
    return { k: 'batt', t: now, level, lowPower };
  } catch {
    return null;
  }
}

TaskManager.defineTask<{ locations: Location.LocationObject[] }>(
  RECORDING_TASK,
  async ({ data, error }) => {
    if (error || !data) return;
    const records: LogRecord[] = data.locations.map((l) => ({
      k: 'fix',
      t: l.timestamp,
      lat: l.coords.latitude,
      lon: l.coords.longitude,
      alt: l.coords.altitude,
      acc: l.coords.accuracy,
      spd: l.coords.speed,
    }));
    const now = Date.now();
    if (now - lastBatterySample >= BATTERY_SAMPLE_MS) {
      const b = await batteryRecord(now);
      if (b) records.push(b);
      lastBatterySample = now;
    }
    append(records);
  },
);

export type PermissionResult = 'granted' | 'foreground-only' | 'denied';

export async function requestPermissions(): Promise<PermissionResult> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') return 'denied';
  const bg = await Location.requestBackgroundPermissionsAsync();
  return bg.status === 'granted' ? 'granted' : 'foreground-only';
}

export async function isRecording(): Promise<boolean> {
  try {
    return await Location.hasStartedLocationUpdatesAsync(RECORDING_TASK);
  } catch {
    return false;
  }
}

export async function startRecording(preset: PresetName): Promise<void> {
  const now = Date.now();
  const b = await batteryRecord(now);
  lastBatterySample = now;
  append([{ k: 'mark', t: now, note: `start ${preset}` }, ...(b ? [b] : [])]);
  await Location.startLocationUpdatesAsync(RECORDING_TASK, {
    ...PRESETS[preset].options,
    activityType: Location.ActivityType.Fitness,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: 'Recording track',
      notificationBody: 'Stupid Simple Maps is recording your route.',
      killServiceOnDestroy: false,
    },
  });
}

export async function stopRecording(): Promise<void> {
  if (await isRecording()) await Location.stopLocationUpdatesAsync(RECORDING_TASK);
  const now = Date.now();
  const b = await batteryRecord(now);
  append([...(b ? [b] : []), { k: 'mark', t: now, note: 'stop' }]);
}

export async function readLog(): Promise<LogRecord[]> {
  const file = logFile();
  if (!file.exists) return [];
  return parseLog(await file.text()).records;
}

export function clearLog(): void {
  const file = logFile();
  if (file.exists) file.delete();
}
