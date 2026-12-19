// Per-trip storage in the Origin Private File System:  /trips/<tripId>/{meta.json, trip.json, *.pmtiles}
// Small per-trip settings live in localStorage under "ssm:trip:<tripId>:*".

const ROOT = 'trips';

async function rootDir(create = true) {
  const r = await navigator.storage.getDirectory();
  return r.getDirectoryHandle(ROOT, { create });
}

export async function tripDir(id, create = false) {
  return (await rootDir(true)).getDirectoryHandle(id, { create });
}

export async function writeJSON(id, name, obj) {
  const sink = await openSink(id, name);
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  await sink.write(0, bytes);
  await sink.close();
}

export async function readJSON(id, name) {
  const dir = await tripDir(id);
  const f = await (await dir.getFileHandle(name)).getFile();
  return JSON.parse(await f.text());
}

export async function getFile(id, name) {
  const dir = await tripDir(id);
  return (await dir.getFileHandle(name)).getFile();
}

/** All trips with a finished meta.json, newest first. */
export async function listTrips() {
  const out = [];
  const root = await rootDir(true);
  for await (const [name, handle] of root.entries()) {
    if (handle.kind !== 'directory') continue;
    try {
      const meta = JSON.parse(await (await (await handle.getFileHandle('meta.json')).getFile()).text());
      out.push(meta);
    } catch {
      out.push({ id: name, broken: true, name: `${name} (incomplete)` });
    }
  }
  return out.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export async function deleteTrip(id) {
  const root = await rootDir(true);
  await root.removeEntry(id, { recursive: true });
  for (const k of Object.keys(localStorage)) if (k.startsWith(`ssm:trip:${id}:`)) localStorage.removeItem(k);
}

/** A write sink (position, bytes) for one OPFS file, backed by a worker. */
export async function openSink(id, name) {
  const worker = new Worker(new URL('./opfs-worker.js', import.meta.url));
  let seq = 0;
  const pending = new Map();
  worker.onmessage = ({ data }) => {
    const p = pending.get(data.id);
    pending.delete(data.id);
    if (data.ok) p.resolve();
    else p.reject(new Error(data.error));
  };
  const call = (msg, transfer) =>
    new Promise((resolve, reject) => {
      const mid = ++seq;
      pending.set(mid, { resolve, reject });
      worker.postMessage({ ...msg, id: mid }, transfer || []);
    });
  await call({ cmd: 'open', path: [ROOT, id], name });
  return {
    write(pos, data) {
      const copy = data.slice();
      return call({ cmd: 'write', pos, buf: copy.buffer }, [copy.buffer]);
    },
    truncate(size) {
      return call({ cmd: 'truncate', size });
    },
    async close() {
      await call({ cmd: 'close' });
      worker.terminate();
    },
    abort() {
      worker.terminate();
    },
  };
}

export function tripSetting(id, key, fallback) {
  const v = localStorage.getItem(`ssm:trip:${id}:${key}`);
  return v == null ? fallback : JSON.parse(v);
}

export function setTripSetting(id, key, value) {
  localStorage.setItem(`ssm:trip:${id}:${key}`, JSON.stringify(value));
}
