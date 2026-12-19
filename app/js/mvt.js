// Minimal Mapbox Vector Tile (MVT v2) reader: just enough to pull line features out of a
// tile as lon/lat, clipped to the tile's own bounds. Pure module (no DOM), used by the app
// to turn the trip's trail tiles into a routable network, and by the tests.

// ---- protobuf --------------------------------------------------------------------------
class Reader {
  constructor(buf) {
    this.b = buf;
    this.p = 0;
  }
  varint() {
    let v = 0;
    let shift = 0;
    for (;;) {
      const byte = this.b[this.p++];
      v += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return v;
      shift += 7;
    }
  }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.p += 8;
    else if (wire === 2) this.p += this.varint();
    else if (wire === 5) this.p += 4;
    else throw new Error(`mvt: unsupported wire type ${wire}`);
  }
  bytes() {
    const n = this.varint();
    const out = this.b.subarray(this.p, this.p + n);
    this.p += n;
    return out;
  }
  packed() {
    const end = this.varint() + this.p;
    const out = [];
    while (this.p < end) out.push(this.varint());
    return out;
  }
}

const utf8 = new TextDecoder();

function readValue(buf) {
  const r = new Reader(buf);
  let v = null;
  while (r.p < buf.length) {
    const tag = r.varint();
    const f = tag >> 3;
    const w = tag & 7;
    if (f === 1) v = utf8.decode(r.bytes());
    else if (f === 2) (v = new DataView(buf.buffer, buf.byteOffset + r.p, 4).getFloat32(0, true)), (r.p += 4);
    else if (f === 3) (v = new DataView(buf.buffer, buf.byteOffset + r.p, 8).getFloat64(0, true)), (r.p += 8);
    else if (f === 4) v = r.varint(); // int64 (non-negative in practice)
    else if (f === 5) v = r.varint(); // uint64
    else if (f === 6) {
      const n = r.varint();
      v = n % 2 ? -(n + 1) / 2 : n / 2; // sint64 zigzag
    } else if (f === 7) v = !!r.varint();
    else r.skip(w);
  }
  return v;
}

/**
 * Decode the raw features of one layer.
 * @returns {{extent:number, features:Array<{id:number|null, type:number, props:object, geom:number[]}>} | null}
 */
export function decodeLayer(bytes, layerName) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const r = new Reader(buf);
  while (r.p < buf.length) {
    const tag = r.varint();
    if (tag >> 3 !== 3 || (tag & 7) !== 2) {
      r.skip(tag & 7);
      continue;
    }
    const layer = parseLayer(r.bytes());
    if (layer.name === layerName) return layer;
  }
  return null;
}

function parseLayer(buf) {
  const r = new Reader(buf);
  const keys = [];
  const values = [];
  const raw = [];
  let name = '';
  let extent = 4096;
  while (r.p < buf.length) {
    const tag = r.varint();
    const f = tag >> 3;
    if (f === 1) name = utf8.decode(r.bytes());
    else if (f === 2) raw.push(r.bytes());
    else if (f === 3) keys.push(utf8.decode(r.bytes()));
    else if (f === 4) values.push(readValue(r.bytes()));
    else if (f === 5) extent = r.varint();
    else r.skip(tag & 7);
  }
  const features = raw.map((fb) => {
    const fr = new Reader(fb);
    const feat = { id: null, type: 0, props: {}, geom: [] };
    while (fr.p < fb.length) {
      const tag = fr.varint();
      const f = tag >> 3;
      if (f === 1) feat.id = fr.varint();
      else if (f === 2) {
        const t = fr.packed();
        for (let i = 0; i + 1 < t.length; i += 2) feat.props[keys[t[i]]] = values[t[i + 1]];
      } else if (f === 3) feat.type = fr.varint();
      else if (f === 4) feat.geom = fr.packed();
      else fr.skip(tag & 7);
    }
    return feat;
  });
  return { name, extent, features };
}

/** Line geometry commands -> arrays of [x, y] in tile units. */
export function decodeLines(geom) {
  const lines = [];
  let x = 0;
  let y = 0;
  let cur = null;
  for (let i = 0; i < geom.length; ) {
    const cmd = geom[i] & 7;
    const count = geom[i++] >> 3;
    if (cmd === 7) continue; // ClosePath (polygons only)
    for (let k = 0; k < count; k++) {
      const dx = geom[i++];
      const dy = geom[i++];
      x += (dx >> 1) ^ -(dx & 1);
      y += (dy >> 1) ^ -(dy & 1);
      if (cmd === 1) lines.push((cur = [[x, y]]));
      else cur.push([x, y]);
    }
  }
  return lines.filter((l) => l.length >= 2);
}

// Clip a polyline to the square [0, e] x [0, e] (Liang-Barsky per segment).
// Returns the pieces inside. Points on the border are shared exactly by neighbouring tiles,
// because both compute them from the same integer vertices.
export function clipLine(pts, e) {
  const out = [];
  let cur = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    const dx = x1 - x0;
    const dy = y1 - y0;
    let t0 = 0;
    let t1 = 1;
    let ok = true;
    for (const [p, q] of [
      [-dx, x0],
      [dx, e - x0],
      [-dy, y0],
      [dy, e - y0],
    ]) {
      if (p === 0) {
        if (q < 0) ok = false;
      } else {
        const t = q / p;
        if (p < 0) t0 = Math.max(t0, t);
        else t1 = Math.min(t1, t);
      }
    }
    if (!ok || t0 > t1) {
      cur = null;
      continue;
    }
    const a = t0 === 0 ? [x0, y0] : [x0 + t0 * dx, y0 + t0 * dy];
    const b = t1 === 1 ? [x1, y1] : [x0 + t1 * dx, y0 + t1 * dy];
    if (!cur || t0 > 0) {
      if (a[0] === b[0] && a[1] === b[1]) continue;
      out.push((cur = [a]));
    }
    cur.push(b);
    if (t1 < 1) cur = null;
  }
  return out.filter((l) => l.length >= 2);
}

/**
 * Line features of `layerName` in tile z/x/y, clipped to the tile, as lon/lat.
 * @returns {Array<{id:number|null, props:object, coords:number[][]}>}
 */
export function tileLines(bytes, layerName, z, x, y) {
  const layer = decodeLayer(bytes, layerName);
  if (!layer) return [];
  const e = layer.extent;
  const world = e * 2 ** z;
  const toLonLat = ([px, py]) => {
    const gx = x * e + px;
    const gy = y * e + py;
    const lon = (gx / world) * 360 - 180;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / world))) * 180) / Math.PI;
    return [Math.round(lon * 1e7) / 1e7, Math.round(lat * 1e7) / 1e7];
  };
  const out = [];
  for (const f of layer.features) {
    if (f.type !== 2) continue;
    for (const line of decodeLines(f.geom))
      for (const piece of clipLine(line, e)) out.push({ id: f.id, props: f.props, coords: piece.map(toLonLat) });
  }
  return out;
}

/**
 * Join pieces of the same feature (same id) whose ends meet exactly, e.g. one trail cut
 * into pieces at tile borders. Pieces without an id are left as they are.
 */
export function joinPieces(pieces) {
  const byId = new Map();
  const out = [];
  for (const p of pieces) {
    if (p.id == null) out.push(p);
    else (byId.get(p.id) || byId.set(p.id, []).get(p.id)).push(p);
  }
  const k = (c) => c[0] + ',' + c[1];
  for (const group of byId.values()) {
    let chains = group.map((p) => ({ ...p, coords: p.coords.slice() }));
    let merged = true;
    while (merged && chains.length > 1) {
      merged = false;
      const ends = new Map();
      for (let i = 0; i < chains.length; i++) {
        const c = chains[i].coords;
        for (const key of [k(c[0]), k(c.at(-1))]) (ends.get(key) || ends.set(key, []).get(key)).push(i);
      }
      const used = new Set();
      const next = [];
      for (let i = 0; i < chains.length; i++) {
        if (used.has(i)) continue;
        used.add(i);
        let c = chains[i].coords;
        for (let grew = true; grew; ) {
          grew = false;
          for (const atEnd of [true, false]) {
            const key = k(atEnd ? c.at(-1) : c[0]);
            const j = (ends.get(key) || []).find((j) => !used.has(j));
            if (j === undefined) continue;
            used.add(j);
            let d = chains[j].coords;
            if (atEnd) {
              if (k(d[0]) !== key) d = d.slice().reverse();
              c = c.concat(d.slice(1));
            } else {
              if (k(d.at(-1)) !== key) d = d.slice().reverse();
              c = d.slice(0, -1).concat(c);
            }
            grew = merged = true;
          }
        }
        next.push({ ...chains[i], coords: c });
      }
      chains = next;
    }
    out.push(...chains);
  }
  return out;
}
