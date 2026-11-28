/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** [west, south, east, north] in degrees. */
export type Bounds = [number, number, number, number];

const MAX_LAT = 85.0511287798066; // Web Mercator limit

function clampLat(lat: number): number {
  return Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
}

/** Web Mercator (slippy map) tile X index for a longitude at zoom z. */
export function lonToTileX(lon: number, z: number): number {
  const n = 2 ** z;
  return Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
}

/** Web Mercator (slippy map) tile Y index for a latitude at zoom z. */
export function latToTileY(lat: number, z: number): number {
  const n = 2 ** z;
  const rad = (clampLat(lat) * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return Math.min(n - 1, Math.max(0, y));
}

/** Number of tiles covering `bounds` at each zoom from minZoom to maxZoom inclusive. */
export function countTiles(bounds: Bounds, minZoom: number, maxZoom: number): number {
  const [west, south, east, north] = bounds;
  let total = 0;
  for (let z = Math.floor(minZoom); z <= Math.floor(maxZoom); z++) {
    const x0 = lonToTileX(west, z);
    const x1 = lonToTileX(east, z);
    const y0 = latToTileY(north, z);
    const y1 = latToTileY(south, z);
    total += (Math.abs(x1 - x0) + 1) * (Math.abs(y1 - y0) + 1);
  }
  return total;
}

/**
 * Rough download size for raster topo tiles. USGS topo PNG/JPEG tiles average
 * very roughly 15–40 KB; 25 KB is a planning midpoint, not a measurement.
 */
export function estimateRasterBytes(tileCount: number, avgTileBytes = 25_000): number {
  return tileCount * avgTileBytes;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}
