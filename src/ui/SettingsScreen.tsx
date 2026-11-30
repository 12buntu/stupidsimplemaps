/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { DEFAULT_TIME_SETTINGS, MODEL_INFO, TimeModel } from '../core/timeEstimate';
import {
  climbFromDisplay,
  climbToDisplay,
  speedFromDisplay,
  speedToDisplay,
  UnitSystem,
} from '../core/units';
import { updateSettings, updateTimeSettings, useSettings } from '../settings/store';

function Segmented<T extends string>(props: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <View style={styles.segmented}>
      {props.options.map((o) => {
        const on = o.value === props.value;
        return (
          <Pressable
            key={o.value}
            onPress={() => props.onChange(o.value)}
            style={[styles.segment, on && styles.segmentOn]}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
          >
            <Text style={[styles.segmentText, on && styles.segmentTextOn]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Numeric field that commits a clamped value when editing ends. */
function NumberField(props: {
  label: string;
  value: number;
  unit: string;
  min: number;
  max: number;
  decimals?: number;
  help?: string;
  onCommit: (v: number) => void;
}) {
  const fmt = (v: number) => v.toFixed(props.decimals ?? 1);
  // Local text only while editing; otherwise show the stored value.
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? fmt(props.value);

  const commit = () => {
    if (draft === null) return;
    const v = parseFloat(draft.replace(',', '.'));
    setDraft(null);
    if (!Number.isFinite(v)) return;
    props.onCommit(Math.max(props.min, Math.min(props.max, v)));
  };

  return (
    <View style={styles.field}>
      <View style={styles.fieldRow}>
        <Text style={styles.label}>{props.label}</Text>
        <TextInput
          style={styles.input}
          value={text}
          onChangeText={setDraft}
          onEndEditing={commit}
          onSubmitEditing={commit}
          keyboardType="decimal-pad"
          returnKeyType="done"
          selectTextOnFocus
        />
        <Text style={styles.unit}>{props.unit}</Text>
      </View>
      {props.help && <Text style={styles.help}>{props.help}</Text>}
    </View>
  );
}

export default function SettingsScreen() {
  const s = useSettings();
  const t = s.time;
  const u: UnitSystem = s.units;
  const imperial = u === 'imperial';

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.section}>Units</Text>
      <Segmented
        value={u}
        options={[
          { value: 'imperial', label: 'Miles / feet' },
          { value: 'metric', label: 'Kilometers / meters' },
        ]}
        onChange={(units) => updateSettings({ units })}
      />

      <Text style={styles.section}>Time estimate</Text>
      <Segmented<TimeModel>
        value={t.model}
        options={[
          { value: 'naismith', label: 'Naismith' },
          { value: 'langmuir', label: '+ Langmuir' },
          { value: 'tobler', label: 'Tobler' },
        ]}
        onChange={(model) => updateTimeSettings({ model })}
      />
      <Text style={styles.help}>{MODEL_INFO[t.model].summary}</Text>

      {t.model !== 'tobler' ? (
        <>
          <NumberField
            label="Flat speed"
            value={speedToDisplay(t.flatSpeedKmh, u)}
            unit={imperial ? 'mi/h' : 'km/h'}
            min={0.5}
            max={10}
            onCommit={(v) => updateTimeSettings({ flatSpeedKmh: speedFromDisplay(v, u) })}
          />
          <NumberField
            label="Climb rate"
            value={climbToDisplay(t.climbMetersPerHour, u)}
            unit={imperial ? 'ft/h' : 'm/h'}
            min={50}
            max={imperial ? 5000 : 1500}
            decimals={0}
            help="Extra hour per this much ascent."
            onCommit={(v) => updateTimeSettings({ climbMetersPerHour: climbFromDisplay(v, u) })}
          />
          <View style={styles.presets}>
            <Pressable
              style={styles.preset}
              onPress={() => updateTimeSettings({ flatSpeedKmh: speedFromDisplay(3, 'imperial'), climbMetersPerHour: climbFromDisplay(2000, 'imperial') })}
            >
              <Text style={styles.presetText}>Original: 3 mi/h, 2,000 ft/h</Text>
            </Pressable>
            <Pressable
              style={styles.preset}
              onPress={() => updateTimeSettings({ flatSpeedKmh: 5, climbMetersPerHour: 600 })}
            >
              <Text style={styles.presetText}>Metric: 5 km/h, 600 m/h</Text>
            </Pressable>
          </View>
          {t.model === 'langmuir' && (
            <Text style={styles.help}>
              Langmuir: on descents of 5–12°, subtract 10 min per 300 m (1,000 ft) down. Steeper than
              12°, add 10 min per 300 m down.
            </Text>
          )}
        </>
      ) : (
        <View style={styles.field}>
          <View style={styles.fieldRow}>
            <Text style={styles.label}>Off-trail (×0.6 speed)</Text>
            <Switch
              value={t.toblerOffTrail}
              onValueChange={(toblerOffTrail) => updateTimeSettings({ toblerOffTrail })}
            />
          </View>
          <Text style={styles.help}>
            Tobler: 6·e^(−3.5·|slope + 0.05|) km/h. About 3.1 mi/h (5 km/h) on the flat, fastest on a
            gentle downhill.
          </Text>
        </View>
      )}

      <Text style={styles.section}>Personal adjustments</Text>
      <NumberField
        label="Pace factor"
        value={t.paceFactor}
        unit="×"
        min={0.5}
        max={3}
        decimals={2}
        help="Multiplies moving time. 1.2 = 20% slower (heavy pack, rough trail); 0.9 = 10% faster."
        onCommit={(paceFactor) => updateTimeSettings({ paceFactor })}
      />
      <NumberField
        label="Breaks"
        value={t.breakMinutesPerHour}
        unit="min/h"
        min={0}
        max={30}
        decimals={0}
        help="Rest time added per hour of walking."
        onCommit={(breakMinutesPerHour) => updateTimeSettings({ breakMinutesPerHour })}
      />

      <Pressable style={styles.reset} onPress={() => updateSettings({ time: DEFAULT_TIME_SETTINGS })}>
        <Text style={styles.resetText}>Reset time estimate to defaults</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#121212' },
  content: { padding: 16, gap: 10, paddingBottom: 48 },
  section: { color: '#fff', fontSize: 18, fontWeight: '700', marginTop: 12 },
  segmented: { flexDirection: 'row', backgroundColor: '#2a2a2a', borderRadius: 10, padding: 3 },
  segment: { flex: 1, minHeight: 44, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  segmentOn: { backgroundColor: '#e0e0e0' },
  segmentText: { color: '#e0e0e0', fontSize: 15, fontWeight: '600' },
  segmentTextOn: { color: '#111' },
  field: { gap: 4 },
  fieldRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 },
  label: { color: '#fff', fontSize: 16, flex: 1 },
  input: {
    backgroundColor: '#2a2a2a',
    color: '#fff',
    fontSize: 17,
    minWidth: 90,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    textAlign: 'right',
  },
  unit: { color: '#bdbdbd', fontSize: 15, width: 48 },
  help: { color: '#9e9e9e', fontSize: 13 },
  presets: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  preset: { backgroundColor: '#2a2a2a', borderRadius: 8, paddingHorizontal: 12, minHeight: 40, justifyContent: 'center' },
  presetText: { color: '#e0e0e0', fontSize: 14 },
  reset: { marginTop: 20, alignSelf: 'flex-start', paddingVertical: 10 },
  resetText: { color: '#ef9a9a', fontSize: 16, fontWeight: '600' },
});
