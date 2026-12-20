// Elevation lookups from a terrarium-encoded DEM tileset (local PMTiles).
//   elevation = R * 256 + G + B / 256 - 32768

import { lonLatToTileFrac } from './geo.js';

async function decodePng(bytes) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  const canvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(bmp.width, bmp.height)
      : Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const { data, width, height } = ctx.getImageData(0, 0, bmp.width, bmp.height);
  const h = new Float32Array(width * height);
  for (let i = 0; i < h.length; i++) h[i] = data[4 * i] * 256 + data[4 * i + 1] + data[4 * i + 2] / 256 - 32768;
  return { width, height, h };
}

export class DemSampler {
  /** @param archive a pmtiles.PMTiles over the trip's DEM file; zoom = its max zoom */
  constructor(archive, zoom) {
    this.archive = archive;
    this.zoom = zoom;
    this.tiles = new Map();
  }

  async tile(x, y) {
    const k = `${x}/${y}`;
    if (!this.tiles.has(k)) {
      this.tiles.set(
        k,
        this.archive.getZxy(this.zoom, x, y).then((r) => (r ? decodePng(r.data) : null)),
      );
      if (this.tiles.size > 64) this.tiles.delete(this.tiles.keys().next().value);
    }
    return this.tiles.get(k);
  }

  /** Bilinear elevation in meters at [lon, lat], or null outside the saved area. */
  async elevation(lon, lat) {
    const [fx, fy] = lonLatToTileFrac(lon, lat, this.zoom);
    const t = await this.tile(Math.floor(fx), Math.floor(fy));
    if (!t) return null;
    const px = (fx - Math.floor(fx)) * t.width - 0.5;
    const py = (fy - Math.floor(fy)) * t.height - 0.5;
    const x0 = Math.max(0, Math.min(t.width - 1, Math.floor(px)));
    const y0 = Math.max(0, Math.min(t.height - 1, Math.floor(py)));
    const x1 = Math.min(t.width - 1, x0 + 1);
    const y1 = Math.min(t.height - 1, y0 + 1);
    const ax = Math.max(0, Math.min(1, px - x0));
    const ay = Math.max(0, Math.min(1, py - y0));
    const g = (x, y) => t.h[y * t.width + x];
    const top = g(x0, y0) * (1 - ax) + g(x1, y0) * ax;
    const bot = g(x0, y1) * (1 - ax) + g(x1, y1) * ax;
    const e = (top * (1 - ay) + bot * ay);
    // Terrarium has no nodata value; treat anything off the planet's range as missing.
    if (!Number.isFinite(e) || e < -500 || e > 9000) return null;
    return Math.round(e * 10) / 10;
  }

  /** Set coords[i][2] from the DEM, in place. Keeps an existing value where the DEM has none. */
  async annotate(coords) {
    for (const c of coords) {
      const e = await this.elevation(c[0], c[1]);
      if (e != null) c[2] = e;
    }
    return coords;
  }
}
