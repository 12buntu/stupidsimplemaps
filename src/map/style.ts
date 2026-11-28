/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StyleSpecification } from '@maplibre/maplibre-react-native';
import { File, Paths } from 'expo-file-system';

/**
 * USGS The National Map "USGSTopo" cached basemap (public domain, US only).
 * ArcGIS tile order is z/y/x. Cached levels go to about z16.
 */
export const USGS_TOPO_TILES =
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}';
export const USGS_MAX_ZOOM = 16;

export function usgsTopoStyle(): StyleSpecification {
  return {
    version: 8,
    name: 'USGS Topo',
    sources: {
      usgs: {
        type: 'raster',
        tiles: [USGS_TOPO_TILES],
        tileSize: 256,
        maxzoom: USGS_MAX_ZOOM,
        attribution: 'USGS The National Map',
      },
    },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#ece8df' } },
      { id: 'usgs', type: 'raster', source: 'usgs' },
    ],
  };
}

/**
 * Offline packs are keyed to a style *URL*, so the style is written to a local
 * file and the same file:// URL is used for both the map and offline downloads.
 */
export function ensureStyleFile(): string {
  const file = new File(Paths.document, 'style-usgs-topo.json');
  const json = JSON.stringify(usgsTopoStyle());
  if (!file.exists || file.textSync() !== json) {
    if (!file.exists) file.create();
    file.write(json);
  }
  return file.uri;
}
