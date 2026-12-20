// Render the app icons from scripts/icons/logo.svg into app/icons/*.png.
// Run by hand after changing the logo: `node scripts/render-icons.mjs` (needs Playwright with
// Chromium; it is not a project dependency). The PNGs are committed, so builds don't need it.
//   icon-180.png           iOS apple-touch-icon: full-bleed square, iOS rounds the corners itself
//   icon-maskable-512.png  Android maskable: full-bleed square, Android crops to its own shape
//   icon-192/512.png       manifest "any": the rounded tile with its forest rim, transparent corners
//   favicon-32/48.png      browser tab icons (rounded tile)
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// require() also finds a globally installed Playwright, which ESM import does not.
const { chromium } = createRequire(import.meta.url)('playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rounded = await readFile(path.join(root, 'scripts/icons/logo.svg'), 'utf8');
// Full bleed: square corners, no rim (the band art already reaches every edge).
const full = rounded
  .replace(/<rect id="rim"[^>]*\/>/, '')
  .replaceAll(' rx="96"', '');

const out = [
  ['icon-180.png', 180, full],
  ['icon-maskable-512.png', 512, full],
  ['icon-192.png', 192, rounded],
  ['icon-512.png', 512, rounded],
  ['favicon-32.png', 32, rounded],
  ['favicon-48.png', 48, rounded],
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, size, svg] of out) {
  await page.setViewportSize({ width: size, height: size });
  const sized = svg.replace('width="512" height="512"', `width="${size}" height="${size}"`);
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block}</style>${sized}`);
  const png = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  await writeFile(path.join(root, 'app/icons', name), png);
}
await browser.close();

// The logo has five flat colours, so a 64-colour palette PNG looks the same at about a fifth of
// the size. Uses Python's Pillow when it is installed; otherwise the full-colour PNGs stay.
const QUANTIZE = `import sys
from PIL import Image
for f in sys.argv[1:]:
    Image.open(f).quantize(64, method=Image.Quantize.FASTOCTREE).save(f, optimize=True)`;
const files = out.map(([name]) => path.join(root, 'app/icons', name));
try {
  execFileSync('python3', ['-I', '-c', QUANTIZE, ...files], { stdio: 'inherit' });
} catch {
  console.warn('Pillow not available: PNGs left at full colour');
}
for (const f of files) console.log(path.basename(f), (await readFile(f)).length, 'bytes');
