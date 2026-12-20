// Build the static site into dist/:
//   - copy app/ as-is (no bundler: native ES modules + an import map)
//   - copy the runtime libraries from node_modules into dist/vendor/
//   - generate the Protomaps basemap layers, download sprites + a subset of glyphs (cached in .cache/)
//   - render PNG icons from the SVG, stamp the service worker with a version and precache list
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { layers, namedFlavor } from '@protomaps/basemaps';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const cache = path.join(root, '.cache');
const nm = (p) => path.join(root, 'node_modules', p);

const ASSETS = 'https://raw.githubusercontent.com/protomaps/basemaps-assets/main';
const FONTS = ['Noto Sans Regular', 'Noto Sans Medium', 'Noto Sans Italic'];
// Latin, Latin-1, Latin Extended, Greek/Cyrillic, general punctuation.
const RANGES = ['0-255', '256-511', '512-767', '768-1023', '1024-1279', '8192-8447'];
const SPRITES = ['light.json', 'light.png', 'light@2x.json', 'light@2x.png'];

async function cached(url, rel) {
  const file = path.join(cache, rel);
  if (!existsSync(file)) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(await res.arrayBuffer()));
  }
  return file;
}

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

await rm(dist, { recursive: true, force: true });
await cp(path.join(root, 'app'), dist, { recursive: true });
// Deploy-time config: default basemap source (a .pmtiles URL or a regions.json index).
await writeFile(path.join(dist, 'config.json'), JSON.stringify({
  basemapUrl: process.env.BASEMAP_URL || '',
  // Unset = the built-in default (Nominatim); GEOCODER_URL=off turns place search off.
  ...(process.env.GEOCODER_URL ? { geocoderUrl: process.env.GEOCODER_URL === 'off' ? '' : process.env.GEOCODER_URL } : {}),
}));
const vendor = path.join(dist, 'vendor');
await mkdir(vendor, { recursive: true });

// Runtime libraries.
await cp(nm('maplibre-gl/dist/maplibre-gl.mjs'), path.join(vendor, 'maplibre-gl.mjs'));
await cp(nm('maplibre-gl/dist/maplibre-gl-worker.mjs'), path.join(vendor, 'maplibre-gl-worker.mjs'));
await cp(nm('maplibre-gl/dist/maplibre-gl.css'), path.join(vendor, 'maplibre-gl.css'));
await cp(nm('pmtiles/dist/esm/index.js'), path.join(vendor, 'pmtiles.mjs'));
await cp(nm('fflate/esm/browser.js'), path.join(vendor, 'fflate.mjs'));
await cp(nm('maplibre-contour/dist/index.mjs'), path.join(vendor, 'maplibre-contour.mjs'));
// UI font (IBM Plex Sans, OFL), bundled so it works offline. Latin subset only.
for (const f of ['400-normal', '400-italic', '600-normal', '700-normal'])
  await cp(nm(`@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-${f}.woff2`), path.join(vendor, 'plex', `plex-sans-${f}.woff2`));
// Mono for the stat tiles' numbers.
for (const f of ['400-normal', '600-normal'])
  await cp(nm(`@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-${f}.woff2`), path.join(vendor, 'plex', `plex-mono-${f}.woff2`));
await cp(nm('@fontsource/ibm-plex-sans/LICENSE'), path.join(vendor, 'plex', 'LICENSE.txt')).catch(() => {});
// Strip source map comments (maps are not shipped).
for (const f of ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'pmtiles.mjs', 'maplibre-contour.mjs']) {
  const p = path.join(vendor, f);
  await writeFile(p, (await readFile(p, 'utf8')).replace(/\n\/\/# sourceMappingURL=.*$/m, ''));
}

// Basemap style layers (source name "protomaps"), English labels.
await writeFile(path.join(vendor, 'basemap-layers.json'), JSON.stringify(layers('protomaps', namedFlavor('light'), { lang: 'en' })));

// Sprites and glyphs.
for (const s of SPRITES) await cp(await cached(`${ASSETS}/sprites/v4/${s}`, `sprites/${s}`), path.join(vendor, 'sprites', s));
for (const font of FONTS)
  for (const r of RANGES) {
    const rel = `fonts/${font}/${r}.pbf`;
    await cp(await cached(`${ASSETS}/${encodeURI(rel)}`, rel), path.join(vendor, rel));
  }

// Icons: rasterize a simple version of the SVG (no image libraries needed).
// maskable: Android crops icons to its own shape (circle, squircle…), so shrink the mountain into
// the middle 80% safe zone and let the background fill to the edges.
function png(size, maskable = false) {
  const px = Buffer.alloc(size * (size * 4 + 1));
  const bg = [0x18, 0x3d, 0x2b]; // forest
  const snow = [0xe6, 0xdc, 0xc3]; // parchment
  const inMountain = (x, y) => {
    // polygon (40,400) (190,170) (260,270) (330,190) (472,400) in a 512 box
    let X = (x / size) * 512;
    let Y = (y / size) * 512;
    if (maskable) {
      X = 256 + (X - 256) / 0.7;
      Y = 285 + (Y - 256) / 0.7;
    }
    if (Y > 400) return false;
    const pts = [[40, 400], [190, 170], [260, 270], [330, 190], [472, 400]];
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > Y !== yj > Y && X < ((xj - xi) * (Y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  for (let y = 0; y < size; y++) {
    px[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const c = inMountain(x + 0.5, y + 0.5) ? snow : bg;
      px.set([...c, 255], y * (size * 4 + 1) + 1 + x * 4);
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(px)), chunk('IEND', Buffer.alloc(0))]);
}
for (const s of [180, 192, 512]) await writeFile(path.join(dist, 'icons', `icon-${s}.png`), png(s));
await writeFile(path.join(dist, 'icons', 'icon-maskable-512.png'), png(512, true));

// Service worker: version = hash of every shipped file; precache everything except sw.js itself.
const files = (await walk(dist)).filter((f) => !f.endsWith('sw.js')).sort();
const hash = createHash('sha256');
for (const f of files) hash.update(f).update(await readFile(f));
const version = hash.digest('hex').slice(0, 12);
// The desktop trip planner is online-only: keep it out of the phone's offline cache.
const ONLINE_ONLY = /^(plan\/|js\/plan|js\/planner|css\/plan)/;
const precache = ['./', ...files.filter((f) => !ONLINE_ONLY.test(path.relative(dist, f).split(path.sep).join('/'))).map((f) => './' + path.relative(dist, f).split(path.sep).map(encodeURIComponent).join('/'))];
const swPath = path.join(dist, 'sw.js');
await writeFile(swPath, (await readFile(swPath, 'utf8'))
    .replace("'dev'; /*VERSION*/", `${JSON.stringify(version)};`)
    .replace("['./']; /*PRECACHE*/", `${JSON.stringify(precache)};`));
await writeFile(path.join(dist, '.nojekyll'), '');

let total = 0;
for (const f of files) total += (await stat(f)).size;
console.log(`dist/ built: ${files.length} files, ${(total / 1e6).toFixed(1)} MB, version ${version}`);
