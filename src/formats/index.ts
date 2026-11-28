/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IdGenerator, newId } from '../core/id';
import { ImportError, ImportResult, TripData } from '../core/model';
import { parseGeoJson, writeGeoJson } from './geojson';
import { parseGpx, writeGpx } from './gpx';

export type TripFileFormat = 'gpx' | 'geojson';

export { parseGeoJson, toGeoJson, writeGeoJson } from './geojson';
export { parseGpx, writeGpx } from './gpx';

/** Detect format from the file name first, falling back to sniffing the content. */
export function detectFormat(text: string, filename?: string): TripFileFormat | null {
  const ext = filename?.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (ext === 'gpx') return 'gpx';
  if (ext === 'geojson' || ext === 'json') return 'geojson';
  const head = text.replace(/^﻿/, '').trimStart();
  if (head.startsWith('<')) return 'gpx';
  if (head.startsWith('{')) return 'geojson';
  return null;
}

export interface ImportOptions {
  filename?: string;
  idGen?: IdGenerator;
}

export function importTripText(
  text: string,
  opts: ImportOptions = {},
): ImportResult & { format: TripFileFormat } {
  const clean = text.replace(/^﻿/, '');
  const format = detectFormat(clean, opts.filename);
  const idGen = opts.idGen ?? newId;
  if (format === 'gpx') return { format, ...parseGpx(clean, idGen) };
  if (format === 'geojson') return { format, ...parseGeoJson(clean, idGen) };
  throw new ImportError('Unrecognized file: expected GPX or GeoJSON.');
}

export function exportTrip(trip: TripData, format: TripFileFormat): string {
  return format === 'gpx' ? writeGpx(trip) : writeGeoJson(trip, true);
}
