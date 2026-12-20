// Where the trip planner keeps things. Two kinds of storage, kept apart on purpose:
//
//  FILE  (stable)   The GeoJSON file you save with Ctrl+S / Cmd+S. It is the copy to keep: it
//                   lives on your disk, outside the browser, and opens in the planner, the app
//                   and CalTopo. `PlanFile` below is the only code that writes it.
//
//  CACHE (volatile) This browser's localStorage and IndexedDB: the autosaved draft, the planner's
//                   preferences and a pointer to the last saved file. Browsers clear these when
//                   site data is cleared, in private windows, when space runs low, and Safari after
//                   7 days without a visit. They are a convenience, never the only copy. `cache`
//                   below is the only code that touches them.
//
// The app's saved trips (OPFS, see opfs.js) are browser storage too: `deviceTrips` reads and
// updates them, and the planner says so whenever it writes there.

import { listTrips, readJSON as readTripJSON, writeJSON as writeTripJSON } from './opfs.js';
import { summarize } from './geojson.js';
import { sanitizePlan } from './plan-core.js';

const DRAFT_KEY = 'ssm:plan:draft';
const PREFS_KEY = 'ssm:plan:prefs';
const FILE_STATE_KEY = 'ssm:plan:file'; // {name, savedAt, dirty}: which file the draft belongs to
const IDB = 'ssm-plan';

function readJSON(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
}
function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // full or blocked: the cache is best-effort by design
  }
}

// ---- CACHE (volatile) --------------------------------------------------------------------------

export const cache = {
  kind: 'cache',
  /** The autosaved draft, or null. */
  loadDraft() {
    return sanitizePlan(readJSON(DRAFT_KEY)); // malformed parts dropped, null if not a plan
  },
  /** Forget a draft that can't be drawn, so it doesn't break every later visit. */
  clearDraft() {
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch {
      /* storage blocked: nothing to clear */
    }
  },
  /** Autosave after every edit. Returns false when the browser refused (the edit is kept in memory). */
  saveDraft: (plan) => writeJSON(DRAFT_KEY, plan),
  loadPrefs: () => readJSON(PREFS_KEY) || {},
  savePrefs: (prefs) => writeJSON(PREFS_KEY, prefs),
  loadFileState: () => readJSON(FILE_STATE_KEY) || { name: null, savedAt: null, dirty: true }, // never saved: not in a file
  saveFileState: (s) => writeJSON(FILE_STATE_KEY, s),

  // A FileSystemFileHandle can be kept in IndexedDB (not localStorage), so Ctrl+S after a reload
  // still writes the same file. Losing it only means the next save asks where to save again.
  async loadHandle() {
    try {
      const db = await idb();
      return await new Promise((res, rej) => {
        const r = db.transaction('h').objectStore('h').get('file');
        r.onsuccess = () => res(r.result || null);
        r.onerror = () => rej(r.error);
      });
    } catch {
      return null;
    }
  },
  async saveHandle(handle) {
    try {
      const db = await idb();
      await new Promise((res, rej) => {
        const t = db.transaction('h', 'readwrite');
        if (handle) t.objectStore('h').put(handle, 'file');
        else t.objectStore('h').delete('file');
        t.oncomplete = res;
        t.onerror = () => rej(t.error);
      });
    } catch {
      /* best-effort */
    }
  },
};

let dbp = null;
function idb() {
  dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open(IDB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('h');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}

// ---- FILE (stable) -----------------------------------------------------------------------------

/** Browsers with the File System Access API (Chrome, Edge, Opera) can write the same file again. */
export const canWriteFiles = typeof window !== 'undefined' && 'showSaveFilePicker' in window;
const PICKER_TYPES = [{ description: 'GeoJSON', accept: { 'application/geo+json': ['.geojson'], 'application/json': ['.json'] } }];

export const fileNameFor = (name) => `${(name || '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'trip'}.geojson`;

/**
 * The GeoJSON file the plan is saved to. With the File System Access API, the first save asks
 * where, and later saves overwrite that file; elsewhere every save downloads a fresh copy.
 */
export class PlanFile {
  constructor() {
    this.handle = null;
    this.state = cache.loadFileState();
  }
  async restore() {
    if (canWriteFiles) this.handle = await cache.loadHandle();
    if (this.handle && this.state.name !== this.handle.name) this.state.name = this.handle.name;
  }
  get name() {
    return this.state.name;
  }
  get dirty() {
    return this.state.dirty;
  }
  /** Mark that the draft now differs from the file (or, with no file yet, isn't saved anywhere stable). */
  touch() {
    if (this.state.dirty) return;
    this.state.dirty = true;
    cache.saveFileState(this.state);
  }
  /** Forget the file: the next save asks where (a new plan, or one opened from a link or trip). */
  detach(dirty = true) {
    this.handle = null;
    this.state = { name: null, savedAt: null, dirty };
    cache.saveHandle(null);
    cache.saveFileState(this.state);
  }
  /** A file the user opened becomes the save target when the browser gave us a handle to it. */
  attach(handle, name) {
    this.handle = handle || null;
    this.state = { name: name || handle?.name || null, savedAt: null, dirty: false };
    cache.saveHandle(this.handle);
    cache.saveFileState(this.state);
  }

  /**
   * Write `text` to the file. `as`: always ask where. Returns {how: 'written'|'downloaded', name}
   * or null when the user cancelled the picker.
   */
  async save(text, suggestedName, { as = false } = {}) {
    if (canWriteFiles) {
      let handle = as ? null : this.handle;
      if (handle && (await handle.queryPermission?.({ mode: 'readwrite' })) !== 'granted') {
        // After a reload the browser asks again; Ctrl+S counts as the click it needs.
        if ((await handle.requestPermission?.({ mode: 'readwrite' }).catch(() => 'denied')) !== 'granted') handle = null;
      }
      if (!handle) {
        try {
          handle = await window.showSaveFilePicker({ suggestedName, types: PICKER_TYPES });
        } catch (e) {
          if (e.name === 'AbortError') return null;
          throw e;
        }
      }
      const w = await handle.createWritable();
      await w.write(new Blob([text], { type: 'application/geo+json' }));
      await w.close();
      this.handle = handle;
      cache.saveHandle(handle);
      this.mark(handle.name);
      return { how: 'written', name: handle.name };
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/geo+json' }));
    a.download = suggestedName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    this.mark(suggestedName);
    return { how: 'downloaded', name: suggestedName };
  }
  mark(name) {
    this.state = { name, savedAt: new Date().toISOString(), dirty: false };
    cache.saveFileState(this.state);
  }

  /** Ask for a file to open; returns {file, handle} or null. Falls back to the given <input type=file>. */
  static async pick(input) {
    if (!('showOpenFilePicker' in window)) {
      input.click();
      return null; // the input's change handler takes it from here
    }
    try {
      const [handle] = await window.showOpenFilePicker({ types: [{ description: 'Trip files', accept: { 'application/geo+json': ['.geojson'], 'application/json': ['.json'], 'application/gpx+xml': ['.gpx'], 'application/vnd.google-earth.kml+xml': ['.kml'], 'application/vnd.google-earth.kmz': ['.kmz'] } }], excludeAcceptAllOption: false });
      return { file: await handle.getFile(), handle };
    } catch (e) {
      if (e.name === 'AbortError') return null;
      input.click();
      return null;
    }
  }
}

// ---- the app's trips on this device (OPFS, browser storage) -------------------------------------

export const deviceTrips = {
  kind: 'device',
  /** Finished trips, newest first. Empty when this browser has no trip storage. */
  async list() {
    try {
      return (await listTrips()).filter((t) => !t.broken);
    } catch {
      return [];
    }
  },
  async read(id) {
    const [meta, data] = await Promise.all([readTripJSON(id, 'meta.json'), readTripJSON(id, 'trip.json')]);
    return { meta, data };
  },
  /**
   * Replace a saved trip's lines and waypoints, keeping its downloaded map. Only when everything
   * lies inside the area that was saved with it; returns false otherwise.
   */
  async update(id, fc, planMember, name) {
    const { meta, data } = await this.read(id);
    if (!fitsInside(fc, meta.bbox)) return false;
    await writeTripJSON(id, 'trip.json', { ...data, features: fc, plan: planMember });
    await writeTripJSON(id, 'meta.json', { ...meta, name: name || meta.name, counts: summarize(fc), updatedAt: new Date().toISOString() });
    return true;
  },
};

export function fitsInside(fc, b) {
  if (!b) return false;
  const ok = (c) => c[0] >= b[0] && c[0] <= b[2] && c[1] >= b[1] && c[1] <= b[3];
  const all = (g) => (typeof g[0] === 'number' ? ok(g) : g.every(all));
  return fc.features.every((f) => !f.geometry || all(f.geometry.coordinates));
}
