/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Canonical in-app representation of trip data.
 *
 * Designed to hold everything GPX 1.1 can express (so GPX round-trips are
 * lossless for the fields we model) while mapping cleanly onto GeoJSON.
 * Coordinates use GeoJSON order: [longitude, latitude, elevation?] in WGS84.
 */

/** [lon, lat] or [lon, lat, elevationMeters] */
export type Position = [number, number] | [number, number, number];

export interface Link {
  href: string;
  text?: string;
  type?: string;
}

/**
 * A single GPX point (wptType): standalone waypoint, route point, or track point.
 */
export interface PointData {
  position: Position;
  /** ISO 8601 timestamp, kept verbatim from the source. */
  time?: string;
  name?: string;
  cmt?: string;
  desc?: string;
  /** GPX <sym>: icon/symbol name. */
  sym?: string;
  type?: string;
  links?: Link[];
  /**
   * Other simple GPX wptType fields (magvar, geoidheight, src, fix, sat, hdop,
   * vdop, pdop, ageofdgpsdata, dgpsid), kept as strings for lossless export.
   */
  extra?: Record<string, string>;
  /** Raw inner XML of <extensions>, preserved verbatim for re-export. */
  extensionsXml?: string;
}

/** Descriptive fields shared by routes and tracks (GPX rteType / trkType). */
export interface LineMeta {
  name?: string;
  cmt?: string;
  desc?: string;
  src?: string;
  links?: Link[];
  number?: number;
  type?: string;
  extensionsXml?: string;
}

export interface Waypoint extends PointData {
  id: string;
  kind: 'waypoint';
}

/** A planned path: an ordered list of points to follow. */
export interface Route extends LineMeta {
  id: string;
  kind: 'route';
  points: PointData[];
}

export interface TrackSegment {
  points: PointData[];
  extensionsXml?: string;
}

/** A recorded path: one or more continuous segments of timestamped points. */
export interface Track extends LineMeta {
  id: string;
  kind: 'track';
  segments: TrackSegment[];
}

export type TripFeature = Waypoint | Route | Track;

export interface TripMetadata {
  name?: string;
  desc?: string;
  time?: string;
  keywords?: string;
  links?: Link[];
  extensionsXml?: string;
}

export interface TripData {
  metadata: TripMetadata;
  features: TripFeature[];
  /**
   * XML namespace declarations from the source GPX root (prefix -> URI), so that
   * preserved extension XML (e.g. gpxtpx:TrackPointExtension) stays valid on export.
   */
  namespaces?: Record<string, string>;
  /** Raw inner XML of the GPX root-level <extensions>, preserved verbatim. */
  rootExtensionsXml?: string;
}

export interface ImportResult {
  trip: TripData;
  /** Non-fatal problems: skipped invalid points, unsupported geometries, etc. */
  warnings: string[];
}

export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportError';
  }
}

export function isValidLatLon(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}
