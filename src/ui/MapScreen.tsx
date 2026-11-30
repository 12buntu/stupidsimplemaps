/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Phase 0 spike screen: topo map, imported trip overlay, offline region
 * download, and background recording with battery statistics.
 * Deliberately plain; real UI comes in Phase 1.
 */

import {
  Camera,
  GeoJSONSource,
  Layer,
  Map,
  type MapRef,
  NativeUserLocation,
  OfflineManager,
} from '@maplibre/maplibre-react-native';
import { File, Paths } from 'expo-file-system';
import { useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { pathFromFeature, positionAt, Snap, snapToPath } from '../core/geo';
import { Route, Track, TripData } from '../core/model';
import { buildProfile } from '../core/profile';
import { batteryCsv, LogRecord, recordsToTrip, summarize } from '../core/recording';
import { Bounds, countTiles, estimateRasterBytes, formatBytes } from '../core/tiles';
import { importTripText, toGeoJson, writeGpx } from '../formats';
import { ensureStyleFile, USGS_MAX_ZOOM } from '../map/style';
import { useLivePosition } from '../nav/useLivePosition';
import { useSettings } from '../settings/store';
import { NavPanel } from './NavPanel';
import {
  clearLog,
  isRecording,
  PRESETS,
  PresetName,
  readLog,
  requestPermissions,
  startRecording,
  stopRecording,
} from '../recording/recorder';

const MAX_DOWNLOAD_TILES = 12_000;
const TRIP_FILE = 'current-trip.json';
const PRESET_ORDER: PresetName[] = ['balanced', 'precise', 'saver'];

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function loadSavedTrip(): TripData | null {
  try {
    const f = new File(Paths.document, TRIP_FILE);
    return f.exists ? (JSON.parse(f.textSync()) as TripData) : null;
  } catch {
    return null;
  }
}

function saveTrip(trip: TripData) {
  const f = new File(Paths.document, TRIP_FILE);
  if (!f.exists) f.create();
  f.write(JSON.stringify(trip));
}

async function shareText(name: string, text: string, mimeType: string) {
  const f = new File(Paths.cache, name);
  if (f.exists) f.delete();
  f.create();
  f.write(text);
  await Sharing.shareAsync(f.uri, { mimeType });
}

function Button(props: { label: string; onPress: () => void; tone?: 'primary' | 'danger' }) {
  return (
    <Pressable
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.button,
        props.tone === 'primary' && styles.primary,
        props.tone === 'danger' && styles.danger,
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.buttonText, props.tone && styles.buttonTextInverse]}>{props.label}</Text>
    </Pressable>
  );
}

export default function MapScreen() {
  const styleUrl = useMemo(() => ensureStyleFile(), []);
  const mapRef = useRef<MapRef>(null);

  const [trip, setTrip] = useState<TripData | null>(() => loadSavedTrip());
  const [recording, setRecording] = useState(false);
  const [preset, setPreset] = useState<PresetName>('balanced');
  const [records, setRecords] = useState<LogRecord[]>([]);
  const [follow, setFollow] = useState(true);
  const [status, setStatus] = useState('');
  const [showTools, setShowTools] = useState(false);

  const router = useRouter();
  const insets = useSafeAreaInsets();
  const settings = useSettings();

  // --- Navigation: active path, live position, profile, selection ---------
  const lines = useMemo(
    () => (trip?.features ?? []).filter((f): f is Route | Track => f.kind !== 'waypoint'),
    [trip],
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const active =
    lines.find((f) => f.id === activeId) ??
    lines.find((f) => f.kind === 'route') ??
    lines[0] ??
    null;
  const navPath = useMemo(() => (active ? pathFromFeature(active) : null), [active]);
  const profile = useMemo(() => (navPath ? buildProfile(navPath) : null), [navPath]);
  const [navExpanded, setNavExpanded] = useState(false);
  // Selection is tied to the path it was made on, so switching paths clears it.
  const [selection, setSelection] = useState<{ pathId: string; d: number } | null>(null);
  const selectedD = selection && selection.pathId === active?.id ? selection.d : null;
  const setSelectedD = useCallback(
    (d: number | null) => setSelection(d === null || !active ? null : { pathId: active.id, d }),
    [active],
  );

  // Snap each new fix to the path, using the previous snap as a hint so
  // out-and-back routes stay on the leg being walked. Computed during render
  // when inputs change (React's "adjust state on prop change" pattern).
  const live = useLivePosition(!!navPath);
  const [snapState, setSnapState] = useState<{
    path: typeof navPath;
    live: typeof live;
    snap: Snap | null;
  } | null>(null);
  if (snapState?.path !== navPath || snapState?.live !== live) {
    const hint = snapState?.path === navPath ? snapState?.snap?.segment : undefined;
    const next = navPath && live ? snapToPath(navPath, [live.lon, live.lat], { hint }) : null;
    setSnapState({ path: navPath, live, snap: next });
  }
  const snap = snapState?.path === navPath && snapState?.live === live ? snapState.snap : null;

  const selectionGeo = useMemo((): GeoJSON.FeatureCollection => {
    if (!navPath || selectedD === null) return EMPTY_FC;
    const [lon, lat] = positionAt(navPath, selectedD);
    return {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [lon, lat] } }],
    };
  }, [navPath, selectedD]);

  const tripGeo = useMemo((): GeoJSON.FeatureCollection => {
    if (!trip) return EMPTY_FC;
    const fc = toGeoJson(trip) as unknown as GeoJSON.FeatureCollection;
    return {
      ...fc,
      features: fc.features.map((f) => ({
        ...f,
        properties: { ...f.properties, fid: f.id, active: f.id === active?.id },
      })),
    };
  }, [trip, active?.id]);
  const recordedGeo = useMemo(() => {
    const t = recordsToTrip(records, { maxAccuracyM: 50 });
    return t.features.length ? (toGeoJson(t) as unknown as GeoJSON.FeatureCollection) : EMPTY_FC;
  }, [records]);

  const refreshLog = useCallback(async () => setRecords(await readLog()), []);

  // Sync recording state on launch, and refresh the drawn track while visible.
  useEffect(() => {
    isRecording().then(setRecording);
    readLog().then(setRecords);
  }, []);
  useEffect(() => {
    if (!recording) return;
    let timer: ReturnType<typeof setInterval> | null = setInterval(refreshLog, 15_000);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        readLog().then(setRecords);
        if (!timer) timer = setInterval(refreshLog, 15_000);
      } else if (timer) {
        clearInterval(timer); // no polling while backgrounded
        timer = null;
      }
    });
    return () => {
      if (timer) clearInterval(timer);
      sub.remove();
    };
  }, [recording, refreshLog]);

  const onImport = async () => {
    try {
      const picked = await File.pickFileAsync();
      if (picked.canceled) return;
      const text = await picked.result.text();
      const { trip: t, warnings, format } = importTripText(text, { filename: picked.result.name });
      if (!t.metadata.name) t.metadata.name = picked.result.name;
      saveTrip(t);
      setTrip(t);
      setActiveId(null);
      setFollow(false);
      setStatus(
        `Imported ${format.toUpperCase()}: ${t.features.length} feature(s)` +
          (warnings.length ? `, ${warnings.length} warning(s)` : ''),
      );
      if (warnings.length) Alert.alert('Import warnings', warnings.slice(0, 8).join('\n'));
    } catch (e) {
      Alert.alert('Import failed', (e as Error).message);
    }
  };

  const onDownload = async () => {
    const map = mapRef.current;
    if (!map) return;
    const bounds = (await map.getBounds()) as Bounds;
    const zoom = await map.getZoom();
    const minZoom = Math.max(8, Math.floor(zoom) - 2);
    const maxZoom = Math.min(15, USGS_MAX_ZOOM);
    const tiles = countTiles(bounds, minZoom, maxZoom);
    const size = formatBytes(estimateRasterBytes(tiles));
    if (tiles > MAX_DOWNLOAD_TILES) {
      Alert.alert(
        'Area too large',
        `${tiles.toLocaleString()} tiles (~${size}). Zoom in and try again (limit ${MAX_DOWNLOAD_TILES.toLocaleString()}).`,
      );
      return;
    }
    Alert.alert(
      'Download visible area?',
      `Zoom ${minZoom}–${maxZoom}: ${tiles.toLocaleString()} tiles, roughly ${size}. Use Wi-Fi.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Download',
          onPress: async () => {
            try {
              OfflineManager.setTileCountLimit(MAX_DOWNLOAD_TILES + 1000);
              await OfflineManager.createPack(
                {
                  mapStyle: styleUrl,
                  bounds,
                  minZoom,
                  maxZoom,
                  metadata: { name: `Area ${new Date().toISOString()}` },
                },
                (_pack, s) =>
                  setStatus(
                    s.state === 'complete'
                      ? `Download complete: ${s.completedTileCount} tiles, ${formatBytes(s.completedTileSize)}`
                      : `Downloading… ${s.percentage.toFixed(0)}%`,
                  ),
                (_pack, err) => setStatus(`Download error: ${err.message}`),
              );
            } catch (e) {
              Alert.alert('Download failed', (e as Error).message);
            }
          },
        },
      ],
    );
  };

  const onRegions = async () => {
    const packs = await OfflineManager.getPacks();
    if (!packs.length) {
      Alert.alert('Offline areas', 'None downloaded yet.');
      return;
    }
    const lines = await Promise.all(
      packs.map(async (p) => {
        const s = await p.status();
        return `• ${s.state}, ${s.completedTileCount} tiles, ${formatBytes(s.completedTileSize)}`;
      }),
    );
    Alert.alert('Offline areas', lines.join('\n'), [
      { text: 'OK' },
      {
        text: 'Delete all',
        style: 'destructive',
        onPress: async () => {
          for (const p of packs) await OfflineManager.deletePack(p.id);
          setStatus('Deleted offline areas');
        },
      },
    ]);
  };

  const onRecord = async () => {
    try {
      if (recording) {
        await stopRecording();
        setRecording(false);
        await refreshLog();
        setStatus('Recording stopped');
        return;
      }
      const perm = await requestPermissions();
      if (perm === 'denied') {
        Alert.alert('Location permission needed', 'Enable location access in Settings.');
        return;
      }
      if (perm === 'foreground-only') {
        Alert.alert(
          'Background location not allowed',
          'Recording will stop when the screen locks. Choose "Always" in Settings for the battery test.',
        );
      }
      await startRecording(preset);
      setRecording(true);
      setStatus(`Recording (${PRESETS[preset].label})`);
    } catch (e) {
      Alert.alert('Recording error', (e as Error).message);
    }
  };

  const onStats = async () => {
    const recs = await readLog();
    setRecords(recs);
    const s = summarize(recs);
    const fmt = (n: number | null, d = 1) => (n === null ? '–' : n.toFixed(d));
    Alert.alert(
      'Recording stats',
      [
        `Fixes: ${s.fixCount}`,
        `Duration: ${fmt(s.durationHours, 2)} h`,
        `Battery: ${fmt(s.batteryStartPct, 0)}% → ${fmt(s.batteryEndPct, 0)}%`,
        `Drain: ${fmt(s.drainPctPerHour)} %/h${s.chargingDetected ? ' (charging detected: unreliable)' : ''}`,
        `Median accuracy: ${fmt(s.medianAccuracyM, 0)} m`,
        `Gaps > 2 min: ${s.gapCount} (longest ${fmt(s.longestGapSec / 60)} min)`,
      ].join('\n'),
      [
        { text: 'OK' },
        {
          text: 'Clear log',
          style: 'destructive',
          onPress: async () => {
            if (recording) {
              Alert.alert('Stop recording first');
              return;
            }
            clearLog();
            setRecords([]);
          },
        },
      ],
    );
  };

  const onExport = async () => {
    const recs = await readLog();
    if (!recs.length) {
      Alert.alert('Nothing recorded yet');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    Alert.alert('Export recording', undefined, [
      {
        text: 'Track (GPX)',
        onPress: () =>
          shareText(
            `track-${stamp}.gpx`,
            writeGpx(recordsToTrip(recs, { name: `Recording ${stamp}` })),
            'application/gpx+xml',
          ),
      },
      {
        text: 'Battery log (CSV)',
        onPress: () => shareText(`battery-${stamp}.csv`, batteryCsv(recs), 'text/csv'),
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const onFeaturePress = (e: { nativeEvent: { features: GeoJSON.Feature[] } }) => {
    const f = e.nativeEvent.features[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const title = (p.name as string) || String(p.kind ?? 'Feature');
    const body = [p.desc, p.cmt, p.sym && `Symbol: ${p.sym}`].filter(Boolean).join('\n\n');
    if ((p.kind === 'route' || p.kind === 'track') && typeof p.fid === 'string' && !p.active) {
      const fid = p.fid;
      Alert.alert(title, body || undefined, [
        { text: 'Close', style: 'cancel' },
        {
          text: 'Navigate this',
          onPress: () => {
            setActiveId(fid);
            setNavExpanded(true);
          },
        },
      ]);
      return;
    }
    Alert.alert(title, body || undefined);
  };

  const cyclePreset = () => {
    if (recording) return;
    setPreset(PRESET_ORDER[(PRESET_ORDER.indexOf(preset) + 1) % PRESET_ORDER.length]);
  };

  return (
    <View style={styles.root}>
      <Map
        ref={mapRef}
        style={styles.map}
        mapStyle={styleUrl}
        preferredFramesPerSecond={30}
        compass
        scaleBar
        attribution
        logo={false}
        onRegionWillChange={(e) => {
          if (e.nativeEvent.userInteraction) setFollow(false);
        }}
      >
        <Camera
          initialViewState={{ center: [-82.0, 35.9], zoom: 10 }}
          trackUserLocation={follow ? 'course' : undefined}
          maxZoom={17}
        />
        <NativeUserLocation mode="course" />

        <GeoJSONSource id="trip" data={tripGeo} onPress={onFeaturePress} hitbox={{ top: 22, right: 22, bottom: 22, left: 22 }}>
          <Layer
            id="trip-route"
            type="line"
            filter={['==', ['get', 'kind'], 'route']}
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{
              'line-color': '#1f5fd1',
              'line-width': ['case', ['get', 'active'], 6, 3],
              'line-dasharray': [2, 1],
            }}
          />
          <Layer
            id="trip-track"
            type="line"
            filter={['==', ['get', 'kind'], 'track']}
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{ 'line-color': '#c2185b', 'line-width': ['case', ['get', 'active'], 6, 3] }}
          />
          <Layer
            id="trip-waypoints"
            type="circle"
            filter={['==', ['get', 'kind'], 'waypoint']}
            paint={{
              'circle-radius': 8,
              'circle-color': '#ff9800',
              'circle-stroke-color': '#000000',
              'circle-stroke-width': 2,
            }}
          />
        </GeoJSONSource>

        <GeoJSONSource id="recorded" data={recordedGeo}>
          <Layer
            id="recorded-line"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{ 'line-color': '#e53935', 'line-width': 5, 'line-opacity': 0.85 }}
          />
        </GeoJSONSource>

        <GeoJSONSource id="selection" data={selectionGeo}>
          <Layer
            id="selection-point"
            type="circle"
            paint={{
              'circle-radius': 9,
              'circle-color': '#ff9800',
              'circle-stroke-color': '#ffffff',
              'circle-stroke-width': 3,
            }}
          />
        </GeoJSONSource>
      </Map>

      <View style={[styles.bottom, { paddingBottom: Math.max(insets.bottom, 10) }]}>
        {active && navPath && (
          <NavPanel
            name={active.name ?? (active.kind === 'route' ? 'Route' : 'Track')}
            path={navPath}
            profile={profile}
            snap={snap}
            settings={settings}
            expanded={navExpanded}
            onToggle={() => setNavExpanded((e) => !e)}
            selectedD={selectedD}
            onSelect={setSelectedD}
            onOpenSettings={() => router.push('/settings')}
          />
        )}
        <View style={styles.tools}>
          {!!status && (
            <Text style={styles.status} numberOfLines={2}>
              {status}
            </Text>
          )}
          <View style={styles.row}>
            <Button label="Import" onPress={onImport} />
            <Button label={follow ? 'Following' : 'Follow me'} onPress={() => setFollow(true)} />
            <Button label={showTools ? 'Less' : 'More'} onPress={() => setShowTools((v) => !v)} />
          </View>
          {showTools && (
            <>
              <View style={styles.row}>
                <Button label="Download area" onPress={onDownload} />
                <Button label="Areas" onPress={onRegions} />
                <Button label="Settings" onPress={() => router.push('/settings')} />
              </View>
              <View style={styles.row}>
                <Button
                  label={recording ? 'Stop' : 'Record'}
                  tone={recording ? 'danger' : 'primary'}
                  onPress={onRecord}
                />
                <Button label={PRESETS[preset].label.split(' (')[0]} onPress={cyclePreset} />
                <Button label="Stats" onPress={onStats} />
                <Button label="Export" onPress={onExport} />
              </View>
              {trip && (
                <View style={styles.row}>
                  <Button
                    label="Clear trip"
                    onPress={() => {
                      const f = new File(Paths.document, TRIP_FILE);
                      if (f.exists) f.delete();
                      setTrip(null);
                    }}
                  />
                </View>
              )}
            </>
          )}
          {recording && !showTools && <Text style={styles.status}>● Recording</Text>}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  map: { flex: 1 },
  bottom: { backgroundColor: '#111' },
  tools: { paddingHorizontal: 10, paddingTop: 8, gap: 8 },
  status: { color: '#fff', fontSize: 15 },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  button: {
    flexGrow: 1,
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#f2f2f2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: '#2e7d32' },
  danger: { backgroundColor: '#c62828' },
  pressed: { opacity: 0.6 },
  buttonText: { fontSize: 16, fontWeight: '600', color: '#111' },
  buttonTextInverse: { color: '#fff' },
});
