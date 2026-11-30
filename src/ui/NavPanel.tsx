/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collapsible navigation panel: summary of what's left on the active path,
 * and (expanded) an elevation profile you can scrub to get distance, climb
 * and estimated walking time to any point.
 */

import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { NavPath, Snap } from '../core/geo';
import { climbStats, elevationAt, legsBetween, Profile } from '../core/profile';
import { estimateSeconds, formatDuration, MODEL_INFO } from '../core/timeEstimate';
import { formatDistance, formatElevation } from '../core/units';
import { Settings } from '../settings/store';
import { ElevationProfile } from './ElevationProfile';

/** Within this distance of the path, estimates start from your position. */
export const ON_ROUTE_M = 200;

interface Props {
  name: string;
  path: NavPath;
  profile: Profile | null;
  snap: Snap | null;
  settings: Settings;
  expanded: boolean;
  onToggle: () => void;
  selectedD: number | null;
  onSelect: (d: number | null) => void;
  onOpenSettings: () => void;
}

export function NavPanel(p: Props) {
  const { units } = p.settings;
  const onRoute = p.snap !== null && p.snap.crossTrack <= ON_ROUTE_M;
  const originD = onRoute ? p.snap!.along : 0;
  const originLabel = onRoute ? 'From you' : 'From start';

  const summary = useMemo(() => {
    const to = p.path.totalDist;
    if (!p.profile) {
      return { dist: to - originD, ascent: null, descent: null, time: null };
    }
    const legs = legsBetween(p.profile, originD, to);
    const c = climbStats(legs);
    return { ...c, time: estimateSeconds(legs, p.settings.time) };
  }, [p.profile, p.path, originD, p.settings.time]);

  const selection = useMemo(() => {
    if (p.selectedD === null) return null;
    const dist = Math.abs(p.selectedD - originD);
    if (!p.profile) return { dist, ascent: null, descent: null, time: null, ele: null };
    const legs = legsBetween(p.profile, originD, p.selectedD);
    const c = climbStats(legs);
    return {
      ...c,
      time: estimateSeconds(legs, p.settings.time),
      ele: elevationAt(p.profile, p.selectedD),
    };
  }, [p.selectedD, p.profile, originD, p.settings.time]);

  const left = onRoute ? 'left' : 'total';
  const headerParts = [
    `${formatDistance(summary.dist, units)} ${left}`,
    summary.ascent !== null ? `↑${formatElevation(summary.ascent, units)}` : null,
    summary.time !== null ? `~${formatDuration(summary.time)}` : null,
  ].filter(Boolean);

  return (
    <View style={styles.panel}>
      <Pressable onPress={p.onToggle} style={styles.header} accessibilityRole="button">
        <View style={{ flex: 1 }}>
          <Text style={styles.title} numberOfLines={1}>
            {p.name}
          </Text>
          <Text style={styles.summary} numberOfLines={1}>
            {headerParts.join(' · ')}
          </Text>
          {p.snap && !onRoute && (
            <Text style={styles.warn}>Off route by {formatDistance(p.snap.crossTrack, units)}</Text>
          )}
        </View>
        <Text style={styles.chevron}>{p.expanded ? '▾' : '▴'}</Text>
      </Pressable>

      {p.expanded && (
        <View style={styles.body}>
          {p.profile ? (
            <>
              <ElevationProfile
                profile={p.profile}
                units={units}
                currentD={onRoute ? p.snap!.along : null}
                selectedD={p.selectedD}
                onSelect={p.onSelect}
              />
              {p.profile.coverage < 0.9 && (
                <Text style={styles.note}>
                  Elevation missing for {Math.round((1 - p.profile.coverage) * 100)}% of points
                  (interpolated).
                </Text>
              )}
            </>
          ) : (
            <Text style={styles.note}>
              No elevation data in this file, so there is no profile or time estimate. Re-export it
              with elevations (e.g. from CalTopo or Gaia), or use a recorded track.
            </Text>
          )}

          {selection ? (
            <View style={styles.readout}>
              <Text style={styles.readoutMain}>
                {originLabel}: {formatDistance(selection.dist, units)}
                {selection.time !== null ? ` · ~${formatDuration(selection.time)}` : ''}
              </Text>
              {selection.ascent !== null && (
                <Text style={styles.readoutSub}>
                  ↑{formatElevation(selection.ascent, units)} ↓
                  {formatElevation(selection.descent!, units)} · point at{' '}
                  {formatElevation(selection.ele!, units)}
                </Text>
              )}
            </View>
          ) : (
            p.profile && <Text style={styles.hint}>Drag along the profile to pick a point.</Text>
          )}

          <View style={styles.row}>
            <Text style={styles.model} numberOfLines={1}>
              {MODEL_INFO[p.settings.time.model].name}
              {p.settings.time.paceFactor !== 1 ? ` ×${p.settings.time.paceFactor}` : ''}
            </Text>
            {p.selectedD !== null && (
              <Pressable onPress={() => p.onSelect(null)} style={styles.smallBtn}>
                <Text style={styles.smallBtnText}>Clear</Text>
              </Pressable>
            )}
            <Pressable onPress={p.onOpenSettings} style={styles.smallBtn}>
              <Text style={styles.smallBtnText}>Settings</Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { backgroundColor: '#1b1b1b', borderTopLeftRadius: 14, borderTopRightRadius: 14 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10, minHeight: 56 },
  title: { color: '#fff', fontSize: 16, fontWeight: '700' },
  summary: { color: '#e0e0e0', fontSize: 15, marginTop: 2 },
  warn: { color: '#ffb74d', fontSize: 14, marginTop: 2, fontWeight: '600' },
  chevron: { color: '#fff', fontSize: 22, paddingLeft: 12 },
  body: { paddingHorizontal: 10, paddingBottom: 8, gap: 6 },
  note: { color: '#bdbdbd', fontSize: 13 },
  hint: { color: '#9e9e9e', fontSize: 14, textAlign: 'center' },
  readout: { backgroundColor: '#2a2a2a', borderRadius: 10, padding: 10 },
  readoutMain: { color: '#ffcc80', fontSize: 17, fontWeight: '700' },
  readoutSub: { color: '#e0e0e0', fontSize: 14, marginTop: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  model: { color: '#9e9e9e', fontSize: 13, flex: 1 },
  smallBtn: { backgroundColor: '#333', borderRadius: 8, paddingHorizontal: 14, minHeight: 40, justifyContent: 'center' },
  smallBtnText: { color: '#fff', fontSize: 15, fontWeight: '600' },
});
