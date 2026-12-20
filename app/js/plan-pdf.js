// Printable maps for the planner, the parts with no DOM: map scale and paging math, scale bars,
// where waypoints fall along a line, and a minimal PDF writer (one JPEG per page). Pure module.

import { haversine, makeProjector, projectOnSegment } from './geo.js';
import { toblerSeconds } from './timing.js';

export const PAPER = { letter: [8.5, 11], a4: [8.27, 11.69] }; // inches, portrait
export const MARGIN_IN = 0.4; // printers can't reach the edge
export const HEADER_IN = 0.42;
export const FOOTER_IN = 0.62;
export const OVERLAP = 0.06; // neighbouring map pages share this fraction of a frame
export const MAX_PAGES = 16;
/** Scales a "Fit" rounds up to. 1:24,000 is the USGS quad, 1:25,000 / 1:50,000 the metric ones. */
export const NICE_SCALES = [5000, 10000, 15000, 20000, 24000, 25000, 30000, 40000, 50000, 62500, 75000, 100000,
  125000, 150000, 200000, 250000, 300000, 400000, 500000, 750000, 1000000];

const CSS_DPI = 96; // the map renders at 96 CSS px per inch, so labels print at their screen size in points
const WORLD_M = 2 * Math.PI * 6378137; // Web Mercator equator
const TILE = 512; // MapLibre: world is 512 * 2^zoom CSS px wide

/** Page and map-frame size in inches. */
export function layout(paper, landscape) {
  const [w, h] = landscape ? [...PAPER[paper]].reverse() : PAPER[paper];
  return { w, h, frame: { x: MARGIN_IN, y: MARGIN_IN + HEADER_IN, w: w - 2 * MARGIN_IN, h: h - 2 * MARGIN_IN - HEADER_IN - FOOTER_IN } };
}

const mercX = (lon) => (lon + 180) / 360;
const mercY = (lat) => (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
const lonOf = (x) => x * 360 - 180;
const latOf = (y) => (360 / Math.PI) * Math.atan(Math.exp(Math.PI * (1 - 2 * y))) - 90;

/** MapLibre zoom that prints at 1:scale at this latitude. */
export function zoomForScale(scale, lat) {
  const mPerCssPx = (scale * 0.0254) / CSS_DPI;
  return Math.log2((WORLD_M * Math.cos((lat * Math.PI) / 180)) / (TILE * mPerCssPx));
}

/** Ground metres per inch of paper at this zoom and latitude. */
export function metersPerInch(zoom, lat) {
  return ((WORLD_M * Math.cos((lat * Math.PI) / 180)) / (TILE * 2 ** zoom)) * CSS_DPI;
}

/** Smallest scale (1:n) that fits bbox in a frame of fw x fh inches, rounded up to a NICE_SCALES value. */
export function fitScale(bbox, fw, fh, pad = 0.04) {
  const lat = (bbox[1] + bbox[3]) / 2;
  const wx = Math.max(mercX(bbox[2]) - mercX(bbox[0]), 1e-9) * (1 + 2 * pad);
  const wy = Math.max(mercY(bbox[1]) - mercY(bbox[3]), 1e-9) * (1 + 2 * pad);
  const z = Math.log2(Math.min((fw * CSS_DPI) / (TILE * wx), (fh * CSS_DPI) / (TILE * wy)));
  const exact = metersPerInch(z, lat) / 0.0254;
  return NICE_SCALES.find((s) => s >= exact * 0.999) ?? Math.ceil(exact / 1e5) * 1e5;
}

/** Wider than tall (in Mercator) means landscape paper. */
export function prefersLandscape(bbox) {
  return mercX(bbox[2]) - mercX(bbox[0]) > mercY(bbox[1]) - mercY(bbox[3]);
}

/**
 * Map pages covering bbox at 1:scale: a grid of frames, centred on the bbox, that overlap a little.
 * Returns {zoom, cols, rows, pages: [{center:[lon,lat], col, row}]}.
 */
export function pageGrid(bbox, scale, fw, fh) {
  const lat0 = (bbox[1] + bbox[3]) / 2;
  const zoom = zoomForScale(scale, lat0);
  const world = TILE * 2 ** zoom;
  const pw = (fw * CSS_DPI) / world; // frame size in Mercator units
  const ph = (fh * CSS_DPI) / world;
  const x0 = mercX(bbox[0]);
  const x1 = mercX(bbox[2]);
  const y0 = mercY(bbox[3]);
  const y1 = mercY(bbox[1]);
  const step = (n, p) => (n <= 1 ? 0 : p * (1 - OVERLAP));
  const count = (span, p) => (span <= p ? 1 : 1 + Math.ceil((span - p) / (p * (1 - OVERLAP)) - 1e-9));
  const cols = count(x1 - x0, pw);
  const rows = count(y1 - y0, ph);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const pages = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const x = cx + (c - (cols - 1) / 2) * step(cols, pw);
      const y = cy + (r - (rows - 1) / 2) * step(rows, ph);
      pages.push({ center: [lonOf(x), latOf(y)], col: c, row: r });
    }
  return { zoom, cols, rows, pages };
}

const BAR = {
  imperial: { unit: 1609.344, steps: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50], label: (v) => `${v} mi` },
  metric: { unit: 1000, steps: [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 50], label: (v) => (v < 1 ? `${v * 1000} m` : `${v} km`) },
};
/** Longest round scale bar that fits in maxIn inches: {inches, label, parts}. */
export function scaleBar(mPerIn, maxIn, units) {
  const b = BAR[units === 'imperial' ? 'imperial' : 'metric'];
  const fits = b.steps.filter((v) => (v * b.unit) / mPerIn <= maxIn);
  const v = fits.at(-1) ?? b.steps[0];
  const digits = String(v).replace('.', '').replace(/^0+/, '');
  return { inches: (v * b.unit) / mPerIn, label: b.label(v), parts: digits === '2' ? 4 : 5, value: v };
}

export function formatScale(scale) {
  return `1:${Math.round(scale).toLocaleString('en-US')}`;
}

/**
 * Where each waypoint falls along a line: every pass within maxM of it (a loop can pass twice).
 * points: [[lon, lat], ...]. Returns [{p (point index), d (m along), ele, t (s at pace 1)}] sorted by d.
 */
export function marksAlong(coords, points, maxM = 150) {
  if (coords.length < 2) return [];
  const proj = makeProjector(coords[0][1]);
  const xy = coords.map((c) => proj.fwd(c));
  const dist = [0];
  const time = [0];
  for (let i = 1; i < coords.length; i++) {
    const len = haversine(coords[i - 1], coords[i]);
    dist.push(dist[i - 1] + len);
    time.push(time[i - 1] + toblerSeconds(len, (coords[i][2] ?? 0) - (coords[i - 1][2] ?? 0)));
  }
  const out = [];
  points.forEach((pt, p) => {
    const q = proj.fwd(pt);
    const passes = [];
    let run = null;
    const flush = () => {
      if (run) passes.push(run.best);
      run = null;
    };
    for (let i = 1; i < xy.length; i++) {
      const { t, d2 } = projectOnSegment(q, xy[i - 1], xy[i]);
      if (d2 > maxM * maxM) {
        // A pass ends once the line has moved well away (2x) from the point.
        if (run && d2 > 4 * maxM * maxM) flush();
        continue;
      }
      const a = coords[i - 1];
      const b = coords[i];
      const ele = a[2] != null && b[2] != null ? a[2] + t * (b[2] - a[2]) : a[2] ?? b[2] ?? null;
      const cand = { p, d: dist[i - 1] + t * (dist[i] - dist[i - 1]), ele, t: time[i - 1] + t * (time[i] - time[i - 1]), d2 };
      if (!run) run = { best: cand };
      else if (d2 < run.best.d2) run.best = cand;
    }
    flush();
    // A loop passes its start twice at about the same distance; a switchback passing a
    // waypoint again 100 m off is not a second visit.
    const best = Math.sqrt(Math.min(...passes.map((m) => m.d2)));
    const keep = Math.max(40, 1.5 * best) ** 2;
    out.push(...passes.filter((m) => m.d2 <= keep));
  });
  return out.map(({ d2, ...m }) => m).sort((a, b) => a.d - b.d);
}

/** A round step for an axis spanning `span`, giving about `n` ticks. */
export function niceStep(span, n = 5) {
  const raw = span / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((s) => s >= raw);
}

// ---- PDF --------------------------------------------------------------------------------------

const enc = new TextEncoder();
const pdfString = (s) => `(${String(s).replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, '\\$&')})`;

/**
 * A PDF with one full-page JPEG per page. pages: [{w, h (points), jpeg: Uint8Array, px: [width, height]}].
 */
export function makePdf(pages, opts) {
  const chunks = makePdfParts(pages, opts);
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) out.set(c, o), (o += c.length);
  return out;
}

/** The same PDF as a list of byte chunks, for `new Blob(chunks)` without one more full copy. */
export function makePdfParts(pages, { title = '', creator = 'Stupid Simple Maps' } = {}) {
  const chunks = [];
  const offsets = [];
  let size = 0;
  const put = (x) => {
    const b = typeof x === 'string' ? enc.encode(x) : x;
    chunks.push(b);
    size += b.length;
  };
  const obj = (n, body, stream) => {
    offsets[n] = size;
    put(`${n} 0 obj\n${body}\n`);
    if (stream) {
      put('stream\n');
      put(stream);
      put('\nendstream\n');
    }
    put('endobj\n');
  };
  // 1 catalog, 2 page tree, 3 info, then per page: page, content, image.
  const pageObj = (i) => 4 + i * 3;
  put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ')}] >>`);
  obj(3, `<< /Title ${pdfString(title)} /Creator ${pdfString(creator)} /Producer ${pdfString(creator)} >>`);
  pages.forEach((pg, i) => {
    const n = pageObj(i);
    const w = +pg.w.toFixed(2);
    const h = +pg.h.toFixed(2);
    const content = enc.encode(`q ${w} 0 0 ${h} 0 0 cm /Im Do Q`);
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`);
    obj(n + 1, `<< /Length ${content.length} >>`, content);
    obj(n + 2, `<< /Type /XObject /Subtype /Image /Width ${pg.px[0]} /Height ${pg.px[1]} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.length} >>`, pg.jpeg);
  });
  const count = 4 + pages.length * 3;
  const xref = size;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let n = 1; n < count; n++) table += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  put(table);
  put(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return chunks;
}
