import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PMTiles } from 'pmtiles';
import { PMTilesWriter, MemorySink, BlobSource, TileType, Compression } from '../app/js/pmtiles-writer.js';
import { extractPMTiles } from '../app/js/extract.js';
import { tilesInBbox } from '../app/js/geo.js';

const tileBytes = (z, x, y) => new TextEncoder().encode(`tile ${z}/${x}/${y}`);

async function build(tiles, { dedupeBlank = false } = {}) {
  const sink = new MemorySink();
  const w = new PMTilesWriter(sink);
  for (const { z, x, y } of tiles) {
    if (dedupeBlank && (x + y) % 3 === 0) w.addTile(z, x, y, new Uint8Array([9, 9, 9]), 'blank');
    else w.addTile(z, x, y, tileBytes(z, x, y));
  }
  await w.finish({ tileType: TileType.Png, tileCompression: Compression.None, bounds: [-1, -1, 1, 1], metadata: { name: 't' } });
  return sink.bytes();
}

test('writer round-trips through the pmtiles reader (root directory only)', async () => {
  const tiles = [...tilesInBbox([-10, -10, 10, 10], 0, 6)];
  const bytes = await build(tiles, { dedupeBlank: true });
  const p = new PMTiles(new BlobSource(new Blob([bytes]), 'a'));
  const h = await p.getHeader();
  assert.equal(h.minZoom, 0);
  assert.equal(h.maxZoom, 6);
  assert.equal(h.leafDirectoryLength, 0);
  for (const t of tiles) {
    const r = await p.getZxy(t.z, t.x, t.y);
    const expect = (t.x + t.y) % 3 === 0 ? '\t\t\t' : `tile ${t.z}/${t.x}/${t.y}`;
    assert.equal(new TextDecoder().decode(r.data), expect);
  }
  assert.equal(await p.getZxy(6, 0, 0), undefined);
  assert.deepEqual(await p.getMetadata(), { name: 't' });
});

test('writer uses leaf directories for many tiles', async () => {
  const tiles = [...tilesInBbox([-60, -60, 60, 60], 0, 9)];
  assert.ok(tiles.length > 20000);
  const bytes = await build(tiles);
  const p = new PMTiles(new BlobSource(new Blob([bytes]), 'b'));
  const h = await p.getHeader();
  assert.ok(h.leafDirectoryLength > 0);
  for (const t of [tiles[0], tiles[777], tiles[tiles.length - 1], tiles[15000]]) {
    const r = await p.getZxy(t.z, t.x, t.y);
    assert.equal(new TextDecoder().decode(r.data), `tile ${t.z}/${t.x}/${t.y}`);
  }
});

test('extract copies a bbox from a remote archive over HTTP range requests', async () => {
  const world = [...tilesInBbox([-60, -60, 60, 60], 0, 9)];
  const src = await build(world, { dedupeBlank: true });
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '');
    const [a, b] = m ? [+m[1], +m[2]] : [0, src.length - 1];
    res.writeHead(m ? 206 : 200, { 'Content-Length': b - a + 1, 'Accept-Ranges': 'bytes' });
    res.end(src.subarray(a, b + 1));
  });
  await new Promise((r) => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/world.pmtiles`;
  try {
    const bbox = [5, 5, 12, 12];
    const sink = new MemorySink();
    const w = new PMTilesWriter(sink);
    const info = await extractPMTiles(url, bbox, 3, 8, w);
    await w.finish({ tileType: info.tileType, tileCompression: info.tileCompression, bounds: bbox });
    const want = [...tilesInBbox(bbox, 3, 8)];
    assert.equal(info.tiles, want.length);
    const p = new PMTiles(new BlobSource(new Blob([sink.bytes()]), 'c'));
    for (const t of want) {
      const r = await p.getZxy(t.z, t.x, t.y);
      const expect = (t.x + t.y) % 3 === 0 ? '\t\t\t' : `tile ${t.z}/${t.x}/${t.y}`;
      assert.equal(new TextDecoder().decode(r.data), expect);
    }
    assert.equal(await p.getZxy(9, 300, 200), undefined);
    assert.ok(requests < want.length, `merged reads: ${requests} requests for ${want.length} tiles`);
  } finally {
    server.close();
  }
});

test('a failed write stops the writer at the next tile, not only at finish', async () => {
  let writes = 0;
  const sink = {
    async write() {
      if (++writes >= 2) throw new Error('QuotaExceededError: disk full');
    },
  };
  const w = new PMTilesWriter(sink);
  w.addTile(0, 0, 0, new Uint8Array([1]));
  w.addTile(1, 0, 0, new Uint8Array([2]));
  await assert.rejects(w.drain(), /disk full/);
  assert.throws(() => w.addTile(1, 1, 0, new Uint8Array([3])), /disk full/);
  await assert.rejects(w.finish({}), /disk full/);
});
