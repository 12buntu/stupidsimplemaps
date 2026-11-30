/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { memo, useMemo, useState } from 'react';
import { GestureResponderEvent, LayoutChangeEvent, StyleSheet, View } from 'react-native';
import Svg, { Circle, Line, Path, Text as SvgText } from 'react-native-svg';

import { elevationAt, Profile } from '../core/profile';
import { formatDistance, formatElevation, UnitSystem } from '../core/units';

const PAD = { left: 52, right: 10, top: 10, bottom: 20 };
const MAX_POINTS = 400;

interface Props {
  profile: Profile;
  units: UnitSystem;
  height?: number;
  /** Meters along the path of the user's (snapped) position, if on the path. */
  currentD: number | null;
  /** Meters along the path of the selected point. */
  selectedD: number | null;
  onSelect: (d: number) => void;
}

function ElevationProfileImpl({ profile, units, height = 150, currentD, selectedD, onSelect }: Props) {
  const [width, setWidth] = useState(0);
  const plotW = Math.max(1, width - PAD.left - PAD.right);
  const plotH = height - PAD.top - PAD.bottom;

  const scale = useMemo(() => {
    const range = Math.max(30, profile.maxEle - profile.minEle);
    const lo = profile.minEle - range * 0.08;
    const hi = profile.maxEle + range * 0.08;
    return {
      x: (d: number) => PAD.left + (d / profile.totalDist) * plotW,
      y: (e: number) => PAD.top + (1 - (e - lo) / (hi - lo)) * plotH,
    };
  }, [profile, plotW, plotH]);

  const { line, area } = useMemo(() => {
    const s = profile.samples;
    const stride = Math.max(1, Math.ceil(s.length / MAX_POINTS));
    const pts: string[] = [];
    for (let i = 0; i < s.length; i += stride) pts.push(`${scale.x(s[i].d).toFixed(1)},${scale.y(s[i].ele).toFixed(1)}`);
    const last = s[s.length - 1];
    pts.push(`${scale.x(last.d).toFixed(1)},${scale.y(last.ele).toFixed(1)}`);
    const l = `M${pts.join('L')}`;
    const base = (PAD.top + plotH).toFixed(1);
    const a = `${l}L${scale.x(last.d).toFixed(1)},${base}L${PAD.left},${base}Z`;
    return { line: l, area: a };
  }, [profile, scale, plotH]);

  const handleTouch = (e: GestureResponderEvent) => {
    if (width <= 0) return;
    const x = e.nativeEvent.locationX;
    const d = ((x - PAD.left) / plotW) * profile.totalDist;
    onSelect(Math.max(0, Math.min(profile.totalDist, d)));
  };

  const marker = (d: number, color: string, r: number) => {
    const x = scale.x(d);
    const y = scale.y(elevationAt(profile, d));
    return (
      <>
        <Line x1={x} x2={x} y1={PAD.top} y2={PAD.top + plotH} stroke={color} strokeWidth={1.5} strokeDasharray="4,3" />
        <Circle cx={x} cy={y} r={r} fill={color} stroke="#ffffff" strokeWidth={2} />
      </>
    );
  };

  return (
    <View
      style={[styles.box, { height }]}
      onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={handleTouch}
      onResponderMove={handleTouch}
      accessibilityLabel="Elevation profile. Touch and drag to select a point."
    >
      {width > 0 && (
        <Svg width={width} height={height}>
          <Path d={area} fill="#8d6e63" fillOpacity={0.35} />
          <Path d={line} stroke="#5d4037" strokeWidth={2} fill="none" />
          <SvgText x={PAD.left - 6} y={PAD.top + 10} fill="#ddd" fontSize={11} textAnchor="end">
            {formatElevation(profile.maxEle, units)}
          </SvgText>
          <SvgText x={PAD.left - 6} y={PAD.top + plotH} fill="#ddd" fontSize={11} textAnchor="end">
            {formatElevation(profile.minEle, units)}
          </SvgText>
          <SvgText x={PAD.left} y={height - 4} fill="#ddd" fontSize={11}>
            0
          </SvgText>
          <SvgText x={PAD.left + plotW} y={height - 4} fill="#ddd" fontSize={11} textAnchor="end">
            {formatDistance(profile.totalDist, units)}
          </SvgText>
          {selectedD !== null && marker(selectedD, '#ff9800', 6)}
          {currentD !== null && marker(currentD, '#2979ff', 7)}
        </Svg>
      )}
    </View>
  );
}

export const ElevationProfile = memo(ElevationProfileImpl);

const styles = StyleSheet.create({
  box: { width: '100%' },
});
