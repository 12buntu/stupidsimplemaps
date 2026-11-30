/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as Location from 'expo-location';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

export interface LivePosition {
  lon: number;
  lat: number;
  accuracy: number | null;
  time: number;
}

/**
 * Foreground-only position updates for the navigation panel. Stops while the
 * app is in the background (background recording is a separate task), so an
 * open navigation view costs no GPS when the phone is locked.
 */
export function useLivePosition(enabled: boolean): LivePosition | null {
  const [pos, setPos] = useState<LivePosition | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;

    const start = async () => {
      if (sub || cancelled) return;
      const perm = await Location.getForegroundPermissionsAsync();
      const status =
        perm.status === 'granted'
          ? perm.status
          : (await Location.requestForegroundPermissionsAsync()).status;
      if (status !== 'granted' || cancelled) return;
      sub = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, distanceInterval: 5, timeInterval: 2000 },
        (l) =>
          setPos({
            lon: l.coords.longitude,
            lat: l.coords.latitude,
            accuracy: l.coords.accuracy,
            time: l.timestamp,
          }),
      );
      if (cancelled) {
        sub.remove();
        sub = null;
      }
    };
    const stop = () => {
      sub?.remove();
      sub = null;
    };

    start();
    const appSub = AppState.addEventListener('change', (s) => (s === 'active' ? start() : stop()));
    return () => {
      cancelled = true;
      appSub.remove();
      stop();
    };
  }, [enabled]);

  return enabled ? pos : null;
}
