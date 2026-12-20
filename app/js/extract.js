// Copy a region of a remote tileset into a local PMTiles archive.
//
// Remote PMTiles: like `pmtiles extract`, we walk the archive's directories for the tiles
// in the bbox, then fetch tile bytes in a few merged HTTP range requests and copy them
// unchanged (no decompress/recompress).
// Remote XYZ template ({z}/{x}/{y}): one request per tile.

import { PMTiles, SharedPromiseCache, FetchSource, findTile, zxyToTileId } from 'pmtiles';
import { tilesInBbox, tileCount } from './geo.js';

const MAX_GAP = 64 * 1024; // merge tile reads separated by less than this
const MAX_RANGE = 4 * 1024 * 1024; // but keep each request under this

export function isPMTilesUrl(url) {
  return /\.pmtiles(\?|#|$)/i.test(url);
}

/** Header of a remote PMTiles archive (zoom range, tile type, bounds). */
export async function remoteHeader(url) {
  return new PMTiles(new FetchSource(url)).getHeader();
}

async function pool(items, n, fn, signal) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      signal?.throwIfAborted();
      const item = items[i++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/**
 * Extract bbox, zooms [minZ, maxZ] from a remote PMTiles into `writer`.
 * Returns {tileType, tileCompression, minZoom, maxZoom, tiles, bytes, attribution}.
 */
export async function extractPMTiles(source, bbox, minZ, maxZ, writer, { onProgress, signal, concurrency = 6 } = {}) {
  const src = typeof source === 'string' ? new FetchSource(source) : source;
  const cache = new SharedPromiseCache(4096);
  const archive = new PMTiles(src, cache);
  const header = await archive.getHeader();
  minZ = Math.max(minZ, header.minZoom);
  maxZ = Math.min(maxZ, header.maxZoom);

  // 1. Resolve every tile in the bbox to its byte range in the source.
  const wanted = []; // {z,x,y, offset, length}
  const resolve = async ({ z, x, y }) => {
    const id = zxyToTileId(z, x, y);
    let dOff = header.rootDirectoryOffset;
    let dLen = header.rootDirectoryLength;
    for (let depth = 0; depth <= 3; depth++) {
      const dir = await cache.getDirectory(src, dOff, dLen, header, signal);
      const e = findTile(dir, id);
      if (!e) return;
      if (e.runLength > 0) {
        wanted.push({ z, x, y, offset: header.tileDataOffset + e.offset, length: e.length });
        return;
      }
      dOff = header.leafDirectoryOffset + e.offset;
      dLen = e.length;
    }
  };
  const all = [...tilesInBbox(bbox, minZ, maxZ)];
  onProgress?.({ phase: 'index', done: 0, total: all.length });
  let resolved = 0;
  await pool(all, 8, async (t) => {
    await resolve(t);
    if (++resolved % 200 === 0) onProgress?.({ phase: 'index', done: resolved, total: all.length });
  }, signal);

  // 2. Group by unique content, sort by offset, merge into ranges.
  const byOffset = new Map();
  for (const t of wanted) {
    if (!byOffset.has(t.offset)) byOffset.set(t.offset, { offset: t.offset, length: t.length, tiles: [] });
    byOffset.get(t.offset).tiles.push(t);
  }
  const contents = [...byOffset.values()].sort((a, b) => a.offset - b.offset);
  const ranges = [];
  for (const c of contents) {
    const r = ranges[ranges.length - 1];
    if (r && c.offset - (r.offset + r.length) <= MAX_GAP && c.offset + c.length - r.offset <= MAX_RANGE) {
      r.length = c.offset + c.length - r.offset;
      r.contents.push(c);
    } else ranges.push({ offset: c.offset, length: c.length, contents: [c] });
  }

  // 3. Fetch and copy.
  const totalBytes = contents.reduce((n, c) => n + c.length, 0);
  let doneBytes = 0;
  let doneTiles = 0;
  onProgress?.({ phase: 'tiles', done: 0, total: totalBytes, tiles: 0 });
  await pool(ranges, concurrency, async (r) => {
    const { data } = await src.getBytes(r.offset, r.length, signal, header.etag);
    const buf = new Uint8Array(data);
    // A short reply (dropped connection, proxy, CDN ignoring Range) would otherwise be saved
    // as truncated tiles in a trip that looks complete.
    if (buf.byteLength !== r.length)
      throw new Error(`The map server sent ${buf.byteLength} bytes instead of ${r.length}. Try saving again.`);
    for (const c of r.contents) {
      const bytes = buf.slice(c.offset - r.offset, c.offset - r.offset + c.length);
      for (const t of c.tiles) writer.addTile(t.z, t.x, t.y, bytes, c.offset);
      doneBytes += c.length;
      doneTiles += c.tiles.length;
    }
    // Wait for this range to reach the disk: a write error (disk full) stops the copy here, and
    // fetched bytes don't pile up in memory faster than they are written.
    await writer.drain?.();
    onProgress?.({ phase: 'tiles', done: doneBytes, total: totalBytes, tiles: doneTiles });
  }, signal);

  let attribution;
  try {
    attribution = (await archive.getMetadata())?.attribution;
  } catch {
    /* metadata is optional */
  }
  return {
    tileType: header.tileType,
    tileCompression: header.tileCompression,
    minZoom: minZ,
    maxZoom: maxZ,
    tiles: wanted.length,
    bytes: totalBytes,
    attribution,
  };
}

/** Extract bbox, zooms [minZ, maxZ] from an XYZ URL template into `writer`. Missing tiles (404) are skipped. */
export async function extractXYZ(template, bbox, minZ, maxZ, writer, { onProgress, signal, concurrency = 8 } = {}) {
  const all = [...tilesInBbox(bbox, minZ, maxZ)];
  let done = 0;
  let bytes = 0;
  let stored = 0;
  onProgress?.({ phase: 'tiles', done: 0, total: all.length });
  await pool(all, concurrency, async ({ z, x, y }) => {
    const url = template.replace('{z}', z).replace('{x}', x).replace('{y}', y);
    let res;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await fetch(url, { signal });
        if (res.ok || res.status === 404 || attempt >= 2) break;
      } catch (e) {
        if (signal?.aborted || attempt >= 2) throw e;
      }
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
    if (res.ok) {
      const data = new Uint8Array(await res.arrayBuffer());
      bytes += data.length;
      stored++;
      await writer.addTile(z, x, y, data);
    } else if (res.status !== 404) throw new Error(`Tile ${z}/${x}/${y}: HTTP ${res.status}`);
    done++;
    onProgress?.({ phase: 'tiles', done, total: all.length });
  }, signal);
  return { tiles: stored, bytes, minZoom: minZ, maxZoom: maxZ };
}

export { tileCount };
