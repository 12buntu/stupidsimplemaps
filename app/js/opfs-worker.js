// Dedicated worker that writes files in the Origin Private File System.
// Sync access handles exist only in workers, and they are the one OPFS write API
// that every current browser supports, Safari on iOS included.
let handle = null;

self.onmessage = async ({ data }) => {
  const { id, cmd } = data;
  try {
    if (cmd === 'open') {
      let dir = await navigator.storage.getDirectory();
      for (const part of data.path) dir = await dir.getDirectoryHandle(part, { create: true });
      const fh = await dir.getFileHandle(data.name, { create: true });
      handle = await fh.createSyncAccessHandle();
      handle.truncate(0);
    } else if (cmd === 'write') {
      const buf = new Uint8Array(data.buf);
      let done = 0;
      while (done < buf.length) done += handle.write(buf.subarray(done), { at: data.pos + done });
    } else if (cmd === 'truncate') {
      handle.truncate(data.size);
    } else if (cmd === 'close') {
      if (handle) {
        handle.flush();
        handle.close();
        handle = null;
      }
    }
    self.postMessage({ id, ok: true });
  } catch (e) {
    self.postMessage({ id, ok: false, error: `${e.name || 'Error'}: ${e.message || e}` });
  }
};
