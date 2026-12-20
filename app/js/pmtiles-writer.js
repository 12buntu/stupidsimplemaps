// Streaming PMTiles v3 writer.
//
// Layout: [header + root directory, padded to 16 KiB][tile data][leaf directories][metadata]
// Tile data is written as tiles arrive, so a whole region never has to sit in memory.
// The sink is anything with `write(position, Uint8Array)` and optional `truncate(size)`/`close()`.
// Spec: https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md

import { zxyToTileId } from 'pmtiles';

const HEADER_LEN = 127;
const RESERVED = 16384;

export const TileType = { Unknown: 0, Mvt: 1, Png: 2, Jpeg: 3, Webp: 4, Avif: 5 };
export const Compression = { Unknown: 0, None: 1, Gzip: 2, Brotli: 3, Zstd: 4 };
export { zxyToTileId };

export async function gzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function writeVarint(out, n) {
  while (n >= 0x80) {
    out.push((n % 0x80) | 0x80);
    n = Math.floor(n / 0x80);
  }
  out.push(n);
}

export function serializeDirectory(entries) {
  const out = [];
  writeVarint(out, entries.length);
  let last = 0;
  for (const e of entries) {
    writeVarint(out, e.tileId - last);
    last = e.tileId;
  }
  for (const e of entries) writeVarint(out, e.runLength);
  for (const e of entries) writeVarint(out, e.length);
  entries.forEach((e, i) => {
    if (i > 0 && e.offset === entries[i - 1].offset + entries[i - 1].length) writeVarint(out, 0);
    else writeVarint(out, e.offset + 1);
  });
  return new Uint8Array(out);
}

function setU64(view, pos, n) {
  view.setUint32(pos, n % 0x100000000, true);
  view.setUint32(pos + 4, Math.floor(n / 0x100000000), true);
}

export class PMTilesWriter {
  constructor(sink) {
    this.sink = sink;
    this.dataLen = 0;
    this.entries = [];
    this.contents = new Map(); // contentKey -> {offset, length}
    this.queue = Promise.resolve();
    this.minZoom = 99;
    this.maxZoom = -1;
  }

  /**
   * Add one tile. `contentKey` (optional) lets identical tiles share bytes: pass the same key
   * for the same content, e.g. the tile's offset in the source archive.
   */
  addTile(z, x, y, bytes, contentKey) {
    // A failed write (disk full) stops the copy at the next tile instead of at finish().
    if (this.error) throw this.error;
    const tileId = zxyToTileId(z, x, y);
    this.minZoom = Math.min(this.minZoom, z);
    this.maxZoom = Math.max(this.maxZoom, z);
    const known = contentKey !== undefined && this.contents.get(contentKey);
    if (known) {
      this.entries.push({ tileId, offset: known.offset, length: known.length });
      return this.queue;
    }
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const offset = this.dataLen;
    this.dataLen += data.length;
    this.entries.push({ tileId, offset, length: data.length });
    if (contentKey !== undefined) this.contents.set(contentKey, { offset, length: data.length });
    this.queue = this.queue
      .then(() => this.sink.write(RESERVED + offset, data))
      .catch((e) => {
        this.error ||= e;
        throw this.error;
      });
    this.queue.catch(() => {}); // reported through addTile/finish, not as unhandled
    return this.queue;
  }

  /** Resolves when every tile so far is written; rejects with the first write error. */
  drain() {
    return this.queue;
  }

  get tileCount() {
    return this.entries.length;
  }

  /**
   * Write directories, metadata and header. Returns the total file size.
   * opts: {tileType, tileCompression, bounds:[w,s,e,n], center:[lon,lat,zoom], metadata:{}}
   */
  async finish(opts) {
    await this.queue;
    if (!this.entries.length) throw new Error('No tiles to write');

    // Sort and run-length-encode identical consecutive tiles.
    const sorted = this.entries.slice().sort((a, b) => a.tileId - b.tileId);
    const entries = [];
    for (const e of sorted) {
      const prev = entries[entries.length - 1];
      if (prev && prev.tileId === e.tileId) continue; // duplicate add, keep first
      if (prev && e.tileId === prev.tileId + prev.runLength && e.offset === prev.offset && e.length === prev.length) {
        prev.runLength++;
      } else entries.push({ ...e, runLength: 1 });
    }
    const uniqueOffsets = new Set(entries.map((e) => e.offset)).size;

    // Root directory must fit in the first 16 KiB after the header; otherwise use leaves.
    let root = await gzip(serializeDirectory(entries));
    let leaves = new Uint8Array(0);
    if (root.length > RESERVED - HEADER_LEN) {
      for (let leafSize = 4096; ; leafSize *= 2) {
        const parts = [];
        const rootEntries = [];
        let off = 0;
        for (let i = 0; i < entries.length; i += leafSize) {
          const chunk = entries.slice(i, i + leafSize);
          const bytes = await gzip(serializeDirectory(chunk));
          rootEntries.push({ tileId: chunk[0].tileId, offset: off, length: bytes.length, runLength: 0 });
          parts.push(bytes);
          off += bytes.length;
        }
        root = await gzip(serializeDirectory(rootEntries));
        if (root.length <= RESERVED - HEADER_LEN) {
          leaves = new Uint8Array(off);
          let p = 0;
          for (const b of parts) leaves.set(b, p), (p += b.length);
          break;
        }
      }
    }

    const meta = await gzip(new TextEncoder().encode(JSON.stringify(opts.metadata || {})));
    const leafOffset = RESERVED + this.dataLen;
    const metaOffset = leafOffset + leaves.length;
    if (leaves.length) await this.sink.write(leafOffset, leaves);
    await this.sink.write(metaOffset, meta);

    const head = new Uint8Array(HEADER_LEN + root.length);
    const v = new DataView(head.buffer);
    head.set(new TextEncoder().encode('PMTiles'), 0);
    v.setUint8(7, 3);
    setU64(v, 8, HEADER_LEN); // root dir offset
    setU64(v, 16, root.length);
    setU64(v, 24, metaOffset);
    setU64(v, 32, meta.length);
    setU64(v, 40, leafOffset);
    setU64(v, 48, leaves.length);
    setU64(v, 56, RESERVED);
    setU64(v, 64, this.dataLen);
    setU64(v, 72, entries.reduce((n, e) => n + e.runLength, 0));
    setU64(v, 80, entries.length);
    setU64(v, 88, uniqueOffsets);
    v.setUint8(96, 0); // not clustered: tiles are written in arrival order
    v.setUint8(97, Compression.Gzip);
    v.setUint8(98, opts.tileCompression ?? Compression.None);
    v.setUint8(99, opts.tileType ?? TileType.Unknown);
    v.setUint8(100, this.minZoom);
    v.setUint8(101, this.maxZoom);
    const b = opts.bounds || [-180, -85, 180, 85];
    v.setInt32(102, Math.round(b[0] * 1e7), true);
    v.setInt32(106, Math.round(b[1] * 1e7), true);
    v.setInt32(110, Math.round(b[2] * 1e7), true);
    v.setInt32(114, Math.round(b[3] * 1e7), true);
    const c = opts.center || [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2, this.minZoom];
    v.setUint8(118, c[2]);
    v.setInt32(119, Math.round(c[0] * 1e7), true);
    v.setInt32(123, Math.round(c[1] * 1e7), true);
    head.set(root, HEADER_LEN);
    await this.sink.write(0, head);

    const size = metaOffset + meta.length;
    if (this.sink.truncate) await this.sink.truncate(size);
    if (this.sink.close) await this.sink.close();
    return size;
  }
}

/** In-memory sink, for tests and small files. */
export class MemorySink {
  constructor() {
    this.buf = new Uint8Array(1 << 16);
    this.size = 0;
  }
  write(pos, data) {
    const end = pos + data.length;
    if (end > this.buf.length) {
      const nb = new Uint8Array(Math.max(end, this.buf.length * 2));
      nb.set(this.buf.subarray(0, this.size));
      this.buf = nb;
    }
    this.buf.set(data, pos);
    this.size = Math.max(this.size, end);
  }
  bytes() {
    return this.buf.slice(0, this.size);
  }
}

/** PMTiles `Source` over a Blob/File (OPFS files, tests). Key must be unique per archive. */
export class BlobSource {
  constructor(blob, key) {
    this.blob = blob;
    this.key = key;
  }
  getKey() {
    return this.key;
  }
  async getBytes(offset, length) {
    return { data: await this.blob.slice(offset, offset + length).arrayBuffer() };
  }
}
