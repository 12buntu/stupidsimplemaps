/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GeoJSON (RFC 7946) import and export.
 *
 * Mapping:
 *   waypoint <-> Point
 *   route    <-> LineString with properties.kind = "route"
 *   track    <-> LineString (one segment) or MultiLineString, properties.kind = "track"
 * Per-point timestamps use the common `coordinateProperties.times` convention
 * (also read: legacy `coordTimes`). On import, a LineString with timestamps or
 * kind = "track" becomes a track; otherwise it becomes a route.
 *
 * Not representable in GeoJSON (dropped on export): GPX <extensions>, the
 * extra wptType fields (sat, hdop, ...), and per-point names on tracks.
 * Polygons are not yet supported and are skipped with a warning.
 */

import { IdGenerator, newId } from '../core/id';
import {
  ImportError,
  ImportResult,
  isValidLatLon,
  LineMeta,
  Link,
  PointData,
  Position,
  TripData,
  TripFeature,
  TripMetadata,
} from '../core/model';

// Minimal GeoJSON types (kept local to avoid a dependency).
type GeoPosition = number[];
export type GeoJsonGeometry =
  | { type: 'Point'; coordinates: GeoPosition }
  | { type: 'MultiPoint'; coordinates: GeoPosition[] }
  | { type: 'LineString'; coordinates: GeoPosition[] }
  | { type: 'MultiLineString'; coordinates: GeoPosition[][] }
  | { type: 'Polygon'; coordinates: GeoPosition[][] }
  | { type: 'MultiPolygon'; coordinates: GeoPosition[][][] }
  | { type: 'GeometryCollection'; geometries: GeoJsonGeometry[] };

export interface GeoJsonFeature {
  type: 'Feature';
  id?: string | number;
  geometry: GeoJsonGeometry | null;
  properties: Record<string, unknown> | null;
}

export interface GeoJsonFeatureCollection {
  type: 'FeatureCollection';
  features: GeoJsonFeature[];
  /** Foreign members (allowed by RFC 7946 §6.1). */
  name?: string;
  description?: string;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

function compact(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out;
}

function pointProps(p: PointData): Record<string, unknown> {
  return compact({
    name: p.name,
    desc: p.desc,
    cmt: p.cmt,
    sym: p.sym,
    type: p.type,
    time: p.time,
    links: p.links,
  });
}

function lineProps(m: LineMeta): Record<string, unknown> {
  return compact({
    name: m.name,
    desc: m.desc,
    cmt: m.cmt,
    src: m.src,
    number: m.number,
    type: m.type,
    links: m.links,
  });
}

function featureToGeoJson(f: TripFeature): GeoJsonFeature {
  if (f.kind === 'waypoint') {
    return {
      type: 'Feature',
      id: f.id,
      geometry: { type: 'Point', coordinates: [...f.position] },
      properties: { kind: 'waypoint', ...pointProps(f) },
    };
  }
  if (f.kind === 'route') {
    const props: Record<string, unknown> = { kind: 'route', ...lineProps(f) };
    const names = f.points.map((p) => p.name ?? null);
    const times = f.points.map((p) => p.time ?? null);
    const coordProps = compact({
      names: names.some((n) => n !== null) ? names : undefined,
      times: times.some((t) => t !== null) ? times : undefined,
    });
    if (Object.keys(coordProps).length) props.coordinateProperties = coordProps;
    return {
      type: 'Feature',
      id: f.id,
      geometry: { type: 'LineString', coordinates: f.points.map((p) => [...p.position]) },
      properties: props,
    };
  }
  const props: Record<string, unknown> = { kind: 'track', ...lineProps(f) };
  const segCoords = f.segments.map((s) => s.points.map((p) => [...p.position]));
  const segTimes = f.segments.map((s) => s.points.map((p) => p.time ?? null));
  const hasTimes = segTimes.some((s) => s.some((t) => t !== null));
  const single = f.segments.length === 1;
  if (hasTimes) props.coordinateProperties = { times: single ? segTimes[0] : segTimes };
  return {
    type: 'Feature',
    id: f.id,
    geometry: single
      ? { type: 'LineString', coordinates: segCoords[0] }
      : { type: 'MultiLineString', coordinates: segCoords },
    properties: props,
  };
}

export function toGeoJson(trip: TripData): GeoJsonFeatureCollection {
  const fc: GeoJsonFeatureCollection = {
    type: 'FeatureCollection',
    features: trip.features.map(featureToGeoJson),
  };
  if (trip.metadata.name) fc.name = trip.metadata.name;
  if (trip.metadata.desc) fc.description = trip.metadata.desc;
  return fc;
}

export function writeGeoJson(trip: TripData, pretty = false): string {
  return JSON.stringify(toGeoJson(trip), null, pretty ? 2 : undefined);
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

function str(v: unknown): string | undefined {
  if (typeof v === 'string') return v === '' ? undefined : v;
  if (typeof v === 'number') return String(v);
  return undefined;
}

function toPosition(c: unknown): Position | null {
  if (!Array.isArray(c) || c.length < 2) return null;
  const [lon, lat, ele] = c as unknown[];
  if (typeof lon !== 'number' || typeof lat !== 'number' || !isValidLatLon(lat, lon)) return null;
  return typeof ele === 'number' && Number.isFinite(ele) ? [lon, lat, ele] : [lon, lat];
}

function parseLinks(v: unknown): Link[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const links = v
    .filter((l): l is Record<string, unknown> => typeof l === 'object' && l !== null)
    .map((l) => {
      const href = str(l.href);
      if (!href) return null;
      const link: Link = { href };
      const t = str(l.text);
      const ty = str(l.type);
      if (t) link.text = t;
      if (ty) link.type = ty;
      return link;
    })
    .filter((l): l is Link => l !== null);
  return links.length ? links : undefined;
}

/** Common property aliases from other tools (simplestyle-spec, togeojson, CalTopo). */
function readPointMeta(props: Record<string, unknown>): Omit<PointData, 'position'> {
  return compact({
    name: str(props.name) ?? str(props.title),
    desc: str(props.desc) ?? str(props.description),
    cmt: str(props.cmt),
    sym: str(props.sym) ?? str(props['marker-symbol']),
    type: str(props.type),
    time: str(props.time),
    links: parseLinks(props.links),
  }) as Omit<PointData, 'position'>;
}

function readLineMeta(props: Record<string, unknown>): LineMeta {
  const num = typeof props.number === 'number' ? props.number : undefined;
  return compact({
    name: str(props.name) ?? str(props.title),
    desc: str(props.desc) ?? str(props.description),
    cmt: str(props.cmt),
    src: str(props.src),
    number: num,
    type: str(props.type),
    links: parseLinks(props.links),
  }) as LineMeta;
}

function readTimes(props: Record<string, unknown>): unknown {
  const cp = props.coordinateProperties;
  if (cp && typeof cp === 'object' && 'times' in cp) return (cp as Record<string, unknown>).times;
  return props.coordTimes;
}

function readNames(props: Record<string, unknown>): unknown {
  const cp = props.coordinateProperties;
  if (cp && typeof cp === 'object' && 'names' in cp) return (cp as Record<string, unknown>).names;
  return undefined;
}

function at(arr: unknown, i: number): string | undefined {
  return Array.isArray(arr) ? str(arr[i]) : undefined;
}

class Converter {
  features: TripFeature[] = [];
  warnings: string[] = [];
  constructor(private idGen: IdGenerator) {}

  private linePoints(
    coords: unknown,
    times: unknown,
    names: unknown,
  ): { points: PointData[]; bad: number } {
    const points: PointData[] = [];
    let bad = 0;
    if (!Array.isArray(coords)) return { points, bad };
    coords.forEach((c, i) => {
      const position = toPosition(c);
      if (!position) {
        bad++;
        return;
      }
      const p: PointData = { position };
      const t = at(times, i);
      const n = at(names, i);
      if (t) p.time = t;
      if (n) p.name = n;
      points.push(p);
    });
    return { points, bad };
  }

  private label(props: Record<string, unknown>, index: number): string {
    const name = str(props.name) ?? str(props.title);
    return name ? `Feature "${name}"` : `Feature #${index + 1}`;
  }

  geometry(geom: GeoJsonGeometry, props: Record<string, unknown>, index: number) {
    const where = this.label(props, index);
    switch (geom.type) {
      case 'Point':
      case 'MultiPoint': {
        const coords = geom.type === 'Point' ? [geom.coordinates] : geom.coordinates;
        let bad = 0;
        for (const c of coords) {
          const position = toPosition(c);
          if (!position) {
            bad++;
            continue;
          }
          this.features.push({
            id: this.idGen(),
            kind: 'waypoint',
            position,
            ...readPointMeta(props),
          });
        }
        if (bad) this.warnings.push(`${where}: skipped ${bad} point(s) with invalid coordinates.`);
        return;
      }
      case 'LineString': {
        const times = readTimes(props);
        const asTrack =
          props.kind === 'track' || (props.kind !== 'route' && Array.isArray(times));
        const { points, bad } = this.linePoints(geom.coordinates, times, readNames(props));
        if (bad) this.warnings.push(`${where}: skipped ${bad} invalid point(s).`);
        if (!points.length) {
          this.warnings.push(`${where} has no valid points and was skipped.`);
          return;
        }
        const meta = readLineMeta(props);
        this.features.push(
          asTrack
            ? { id: this.idGen(), kind: 'track', ...meta, segments: [{ points }] }
            : { id: this.idGen(), kind: 'route', ...meta, points },
        );
        return;
      }
      case 'MultiLineString': {
        const times = readTimes(props);
        const meta = readLineMeta(props);
        let bad = 0;
        const lines = (Array.isArray(geom.coordinates) ? geom.coordinates : []).map((line, i) => {
          const r = this.linePoints(line, Array.isArray(times) ? times[i] : undefined, undefined);
          bad += r.bad;
          return r.points;
        });
        if (bad) this.warnings.push(`${where}: skipped ${bad} invalid point(s).`);
        const nonEmpty = lines.filter((l) => l.length);
        if (!nonEmpty.length) {
          this.warnings.push(`${where} has no valid points and was skipped.`);
          return;
        }
        if (props.kind === 'route') {
          for (const points of nonEmpty) {
            this.features.push({ id: this.idGen(), kind: 'route', ...meta, points });
          }
        } else {
          this.features.push({
            id: this.idGen(),
            kind: 'track',
            ...meta,
            segments: nonEmpty.map((points) => ({ points })),
          });
        }
        return;
      }
      case 'GeometryCollection':
        for (const g of geom.geometries ?? []) this.geometry(g, props, index);
        return;
      case 'Polygon':
      case 'MultiPolygon':
        this.warnings.push(`${where}: ${geom.type} geometries are not supported yet; skipped.`);
        return;
      default:
        this.warnings.push(
          `${where}: unknown geometry type "${(geom as { type?: unknown }).type}"; skipped.`,
        );
    }
  }
}

const GEOMETRY_TYPES = new Set([
  'Point',
  'MultiPoint',
  'LineString',
  'MultiLineString',
  'Polygon',
  'MultiPolygon',
  'GeometryCollection',
]);

export function parseGeoJson(input: string | unknown, idGen: IdGenerator = newId): ImportResult {
  let obj: unknown = input;
  if (typeof input === 'string') {
    try {
      obj = JSON.parse(input);
    } catch (e) {
      throw new ImportError(`Invalid JSON: ${(e as Error).message}`);
    }
  }
  if (!obj || typeof obj !== 'object') throw new ImportError('Not a GeoJSON object.');
  const root = obj as Record<string, unknown>;

  let features: GeoJsonFeature[];
  if (root.type === 'FeatureCollection' && Array.isArray(root.features)) {
    features = root.features as GeoJsonFeature[];
  } else if (root.type === 'Feature') {
    features = [root as unknown as GeoJsonFeature];
  } else if (typeof root.type === 'string' && GEOMETRY_TYPES.has(root.type)) {
    features = [
      { type: 'Feature', geometry: root as unknown as GeoJsonGeometry, properties: {} },
    ];
  } else {
    throw new ImportError('Not GeoJSON (expected a FeatureCollection, Feature, or Geometry).');
  }

  const conv = new Converter(idGen);
  features.forEach((f, i) => {
    if (!f || typeof f !== 'object') return;
    const props =
      f.properties && typeof f.properties === 'object'
        ? (f.properties as Record<string, unknown>)
        : {};
    if (!f.geometry) {
      conv.warnings.push(`Feature #${i + 1} has no geometry; skipped.`);
      return;
    }
    conv.geometry(f.geometry, props, i);
  });

  const metadata: TripMetadata = compact({
    name: str(root.name),
    desc: str(root.description),
  }) as TripMetadata;
  return { trip: { metadata, features: conv.features }, warnings: conv.warnings };
}
