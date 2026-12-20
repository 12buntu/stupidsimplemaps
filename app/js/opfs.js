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

/** Name of the Web Lock held while a trip is being saved. */
export const saveLock = (id) => `ssm:save:${id}`;

/**
 * Delete folders of saves that never finished (no meta.json), unless a save for that trip is
 * still running in this or another tab. Without Web Locks, leaves them for the Delete button.
 */
export async function sweepIncomplete() {
  if (!navigator.locks) return;
  for (const t of await listTrips()) {
    if (!t.broken) continue;
    await navigator.locks
      .request(saveLock(t.id), { ifAvailable: true }, async (lock) => lock && deleteTrip(t.id))
      .catch((e) => console.warn('Could not remove unfinished trip', t.id, e));
  }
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
  try {
    await call({ cmd: 'open', path: [ROOT, id], name });
  } catch (e) {
    worker.terminate();
    throw e;
  }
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
    /** Stop writing and release the file, so the folder can be deleted. Never throws. */
    async abort() {
      // Closing the sync access handle releases the file lock now; terminating alone releases it
      // at some later point, and deleting the folder before that fails.
      await Promise.race([call({ cmd: 'close' }).catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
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
