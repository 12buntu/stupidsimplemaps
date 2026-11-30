/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * App settings, persisted as JSON in the documents directory. Tiny external
 * store so any component can subscribe with useSettings().
 */

import { File, Paths } from 'expo-file-system';
import { useSyncExternalStore } from 'react';

import { DEFAULT_TIME_SETTINGS, TimeSettings } from '../core/timeEstimate';
import { UnitSystem } from '../core/units';

export interface Settings {
  units: UnitSystem;
  time: TimeSettings;
}

export const DEFAULT_SETTINGS: Settings = {
  units: 'imperial',
  time: DEFAULT_TIME_SETTINGS,
};

const FILE_NAME = 'settings.json';

function load(): Settings {
  try {
    const f = new File(Paths.document, FILE_NAME);
    if (!f.exists) return DEFAULT_SETTINGS;
    const saved = JSON.parse(f.textSync()) as Partial<Settings>;
    // Merge so settings added in later versions get their defaults.
    return {
      ...DEFAULT_SETTINGS,
      ...saved,
      time: { ...DEFAULT_TIME_SETTINGS, ...(saved.time ?? {}) },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

let current: Settings | null = null;
const listeners = new Set<() => void>();

function get(): Settings {
  if (!current) current = load();
  return current;
}

export function updateSettings(patch: Partial<Settings> | ((s: Settings) => Settings)): void {
  const next = typeof patch === 'function' ? patch(get()) : { ...get(), ...patch };
  current = next;
  try {
    const f = new File(Paths.document, FILE_NAME);
    if (!f.exists) f.create();
    f.write(JSON.stringify(next));
  } catch {
    // Keep the in-memory value even if saving fails.
  }
  listeners.forEach((l) => l());
}

export function updateTimeSettings(patch: Partial<TimeSettings>): void {
  updateSettings((s) => ({ ...s, time: { ...s.time, ...patch } }));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, get, get);
}
