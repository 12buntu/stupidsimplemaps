// "Print a PDF map" for the planner: map pages at a true scale with scale bars, and optional
// elevation-profile pages with the waypoints marked. Pages are drawn on a canvas at 200 dpi
// (the map from an off-screen MapLibre copy of the planner's map) and packed into a PDF as JPEGs
// by plan-pdf.js. No libraries.

import { maplibregl } from './maplibre-setup.js';
import { C, useDots } from './theme.js';
import { h } from './ui.js';
import { bboxOf } from './geo.js';
import { gridStep } from './chart.js';
import { profile, toblerTime, naismithTime, formatDuration, formatDistance, formatElevation } from './timing.js';
import * as K from './plan-pdf.js';

const DPI = 200;
const FONT = "'IBM Plex Sans', -apple-system, system-ui, sans-serif";
const PREFS_KEY = 'ssm:plan:print';
const SCALES = [10000, 24000, 25000, 50000, 62500, 100000];
const JPEG_Q = 0.9;
const px = (inches) => Math.round(inches * DPI);
const pt = (points) => (points * DPI) / 72;

/**
 * opts: {map, features (the plan as exported: routed lines + waypoints), name, prefs: planner prefs}.
 */
export function openPrintDialog({ map, features, name, prefs }) {
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {};
    } catch {
      return {};
    }
  })();
  const lines = features.filter((f) => f.properties.kind === 'line');
  const tripBox = features.length ? bboxOf({ type: 'FeatureCollection', features }) : null;
  const o = {
    paper: saved.paper || (navigator.language === 'en-US' || navigator.language === 'en-CA' ? 'letter' : 'a4'),
    orient: saved.orient || 'auto',
    area: tripBox ? saved.area || 'trip' : 'view',
    scale: saved.scale || 'fit',
    profiles: lines.length ? saved.profiles ?? true : false,
  };
  const seg = (nm, opts) => `<div class="seg" role="radiogroup">${opts.map(([v, label]) =>
    `<label><input type="radio" name="${nm}" value="${v}"${o[nm] === v ? ' checked' : ''}${nm === 'area' && v === 'trip' && !tripBox ? ' disabled' : ''}><span>${label}</span></label>`).join('')}</div>`;
  const dlg = h(`
    <dialog class="settings print">
      <form method="dialog">
        <h3>Print a PDF map</h3>
        <div class="field">Paper ${seg('paper', [['letter', 'Letter'], ['a4', 'A4']])}</div>
        <div class="field">Orientation ${seg('orient', [['auto', 'Auto'], ['portrait', 'Portrait'], ['landscape', 'Landscape']])}</div>
        <div class="field">Area ${seg('area', [['trip', 'Whole trip'], ['view', 'Current view']])}</div>
        <label>Scale
          <select name="scale"><option value="fit">Fit on one page</option>${SCALES.map((s) => `<option value="${s}">${K.formatScale(s)}</option>`).join('')}</select>
          <small>A fixed scale splits a big area over several overlapping pages. 1:24,000 matches USGS topo quads.</small></label>
        <label class="check"><input type="checkbox" name="profiles"${o.profiles ? ' checked' : ''}${lines.length ? '' : ' disabled'}> Elevation profiles with waypoints <small>${lines.length ? 'Extra page: one profile per line, waypoints numbered as on the map, with distances and times.' : 'Needs a line with at least two points.'}</small></label>
        <p class="summary muted small"></p>
        <p class="status small" role="status"></p>
        <div class="row end"><button class="btn" value="cancel">Close</button><button type="button" class="btn primary" data-x="make">Make PDF</button></div>
      </form>
    </dialog>`);
  document.body.append(dlg);
  const $ = (s) => dlg.querySelector(s);
  $('[name=scale]').value = o.scale;
  const status = (msg) => ($('.status').textContent = msg || '');

  const viewBox = () => map.getBounds().toArray().flat();
  function pagePlan() {
    const bbox = o.area === 'trip' && tripBox ? tripBox : viewBox();
    const landscape = o.orient === 'auto' ? K.prefersLandscape(bbox) : o.orient === 'landscape';
    const L = K.layout(o.paper, landscape);
    const scale = o.scale === 'fit' ? K.fitScale(bbox, L.frame.w, L.frame.h) : +o.scale;
    return { L, landscape, scale, grid: K.pageGrid(bbox, scale, L.frame.w, L.frame.h) };
  }
  function summary() {
    const pp = pagePlan();
    const n = pp.grid.pages.length;
    const tooMany = n > K.MAX_PAGES;
    $('.summary').textContent = `${n} map page${n === 1 ? '' : 's'}${n > 1 ? ` (${pp.grid.cols} × ${pp.grid.rows})` : ''} at ${K.formatScale(pp.scale)}, ${o.paper === 'a4' ? 'A4' : 'Letter'} ${pp.landscape ? 'landscape' : 'portrait'}${o.profiles ? ', then elevation profiles' : ''}.${tooMany ? ` That's over ${K.MAX_PAGES} pages: choose a smaller scale (bigger number) or Fit.` : ''} Print at 100% / Actual size so the scale holds.`;
    $('[data-x=make]').disabled = tooMany;
    return pp;
  }
  dlg.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name in o) o[t.name] = t.type === 'checkbox' ? t.checked : t.value;
    localStorage.setItem(PREFS_KEY, JSON.stringify(o));
    summary();
  });
  summary();

  let busy = false;
  $('[data-x=make]').onclick = async () => {
    if (busy) return;
    busy = true;
    const btn = $('[data-x=make]');
    btn.disabled = true;
    try {
      const pp = summary();
      const ctx = { name: name || 'Trip', units: prefs.units === 'imperial' ? 'imperial' : 'metric', prefs, features, lines };
      const pages = await renderMapPages(map, pp, ctx, (i, n) => status(`Drawing map page ${i} of ${n}…`));
      if (o.profiles) pages.push(...(await renderProfilePages(o.paper, ctx)));
      status('Making the PDF…');
      const pdf = new Blob(K.makePdfParts(pages, { title: ctx.name }), { type: 'application/pdf' });
      download(pdf, `${fileSafe(ctx.name)}.pdf`);
      status(`Done: ${pages.length} page${pages.length === 1 ? '' : 's'}, ${(pdf.size / 1048576).toFixed(1)} MB. Check your downloads.`);
    } catch (e) {
      console.error(e);
      status(`Couldn't make the PDF: ${e.message}`);
    } finally {
      busy = false;
      summary();
    }
  };
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  return dlg;
}

// ---- map pages -----------------------------------------------------------------------------

/** The planner's style for paper: no editing handles, every line drawn alike, numbered waypoints, start/end dots. */
function printStyle(map, features) {
  const style = structuredClone(map.getStyle());
  style.layers = style.layers.filter((l) => l.id !== 'plan-hover' && l.id !== 'plan-legs-hit');
  for (const f of style.sources['plan-legs']?.data?.features || []) f.properties.active = false;
  const ends = [];
  for (const f of features) if (f.properties.kind === 'line') {
    const c = f.geometry.coordinates;
    ends.push({ type: 'Feature', geometry: { type: 'Point', coordinates: c[c.length - 1] }, properties: { i: 1, role: 'end', sel: false } });
    ends.push({ type: 'Feature', geometry: { type: 'Point', coordinates: c[0] }, properties: { i: 0, role: 'start', sel: false } });
  }
  if (style.sources['plan-pts']) style.sources['plan-pts'].data = { type: 'FeatureCollection', features: ends };
  if (style.sources['plan-wpts']) style.sources['plan-wpts'].data = {
    type: 'FeatureCollection',
    features: points(features).map((p, k) => ({ type: 'Feature', geometry: p.geometry, properties: { id: String(k), name: wptLabel(p, k), sel: false } })),
  };
  return style;
}
const points = (features) => features.filter((f) => f.properties.kind === 'point');
const wptLabel = (p, k) => `${k + 1}${p.properties.name ? ` ${p.properties.name}` : ''}`;

function attribution(style) {
  const seen = new Set();
  for (const s of Object.values(style.sources)) if (s.attribution) {
    const t = new DOMParser().parseFromString(s.attribution, 'text/html').body.textContent.trim();
    if (t) seen.add(t);
  }
  return [...seen].join(' · ');
}

/** Resolves true when every tile has drawn, false after `ms` (draw whatever arrived rather than hang). */
function idle(m, ms = IDLE_MS) {
  return new Promise((res) => {
    const done = (ok) => {
      clearTimeout(t);
      m.off('idle', onIdle);
      res(ok);
    };
    const onIdle = () => done(true);
    const t = setTimeout(() => done(false), ms);
    m.once('idle', onIdle);
    m.triggerRepaint();
  });
}
const IDLE_MS = 20_000;

async function renderMapPages(map, pp, ctx, progress) {
  const { L, grid, scale } = pp;
  const style = printStyle(map, ctx.features);
  const credits = attribution(style);
  const cssW = Math.round(L.frame.w * 96);
  const cssH = Math.round(L.frame.h * 96);
  const holder = document.createElement('div');
  holder.style.cssText = `position:fixed;left:${-cssW - 200}px;top:0;width:${cssW}px;height:${cssH}px;pointer-events:none`;
  document.body.append(holder);
  const pm = new maplibregl.Map({
    container: holder,
    style,
    center: grid.pages[0].center,
    zoom: grid.zoom,
    maxZoom: 24,
    interactive: false,
    attributionControl: false,
    fadeDuration: 0,
    pixelRatio: DPI / 96,
    canvasContextAttributes: { preserveDrawingBuffer: true, antialias: true },
  });
  useDots(pm);
  // Safari drops WebGL contexts under memory pressure; a lost context draws blank pages.
  let lost = false;
  pm.getCanvas().addEventListener('webglcontextlost', () => (lost = true));
  await fontsReady();
  const out = [];
  try {
    await new Promise((res, rej) => {
      pm.once('load', res);
      pm.once('error', (e) => rej(e.error || new Error('map error')));
    });
    for (let i = 0; i < grid.pages.length; i++) {
      progress(i + 1, grid.pages.length);
      const page = grid.pages[i];
      pm.jumpTo({ center: page.center, zoom: grid.zoom });
      const complete = await idle(pm);
      if (lost) throw new Error('the browser ran out of graphics memory. Try fewer pages or a smaller scale.');
      const { canvas, g } = blankPage(L.w, L.h);
      const f = L.frame;
      g.drawImage(pm.getCanvas(), px(f.x), px(f.y), px(f.w), px(f.h));
      g.strokeStyle = C.forest;
      g.lineWidth = pt(0.75);
      g.strokeRect(px(f.x), px(f.y), px(f.w), px(f.h));
      header(g, L.w, ctx.name, grid.pages.length > 1 ? `Map ${i + 1} of ${grid.pages.length} · row ${page.row + 1}, column ${page.col + 1}` : '');
      mapFooter(g, L, { scale, mPerIn: K.metersPerInch(grid.zoom, page.center[1]), units: ctx.units, credits });
      if (!complete) incompleteNote(g, f);
      out.push(await toPage(canvas, L.w, L.h));
    }
  } finally {
    pm.remove();
    holder.remove();
  }
  return out;
}

function blankPage(wIn, hIn) {
  const canvas = document.createElement('canvas');
  canvas.width = px(wIn);
  canvas.height = px(hIn);
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.textBaseline = 'alphabetic';
  return { canvas, g };
}

async function fontsReady() {
  await Promise.all([`600 20px ${FONT}`, `400 20px ${FONT}`].map((f) => document.fonts?.load(f).catch(() => {})));
}

const font = (g, size, weight = 400) => (g.font = `${weight} ${pt(size)}px ${FONT}`);

function header(g, wIn, title, right) {
  const y = px(K.MARGIN_IN + 0.27);
  g.fillStyle = C.forest;
  g.textAlign = 'left';
  font(g, 14, 600);
  g.fillText(title, px(K.MARGIN_IN), y, px(wIn - 2 * K.MARGIN_IN - 3));
  if (right) {
    g.textAlign = 'right';
    font(g, 9);
    g.fillStyle = C.bark;
    g.fillText(right, px(wIn - K.MARGIN_IN), y);
  }
}

/** Said on the page itself, so a printout with missing tiles isn't mistaken for a complete map. */
function incompleteNote(g, f) {
  const text = 'Some map tiles did not load in time: this page may be incomplete.';
  font(g, 8, 600);
  const w = g.measureText(text).width + pt(12);
  const x = px(f.x + f.w) - w - pt(6);
  const y = px(f.y) + pt(6);
  g.fillStyle = 'rgba(255,255,255,.9)';
  g.fillRect(x, y, w, pt(16));
  g.fillStyle = C.ember;
  g.textAlign = 'left';
  g.fillText(text, x + pt(6), y + pt(11.5));
}

function mapFooter(g, L, { scale, mPerIn, units, credits }) {
  const f = L.frame;
  const top = f.y + f.h + 0.14;
  const x = px(f.x);
  const maxIn = Math.min(2.6, f.w * 0.34);
  const other = units === 'imperial' ? 'metric' : 'imperial';
  const w1 = scaleBarAt(g, x, px(top), mPerIn, maxIn, units);
  const w2 = scaleBarAt(g, x, px(top + 0.2), mPerIn, maxIn, other);
  g.textAlign = 'left';
  g.fillStyle = C.forest;
  font(g, 8, 600);
  g.fillText(`Scale ${K.formatScale(scale)}`, x, px(top + 0.5));
  const noteX = x + g.measureText(`Scale ${K.formatScale(scale)}`).width + pt(14);
  font(g, 7.5);
  g.fillStyle = C.bark;
  const note = 'Print at 100% / Actual size';
  g.fillText(note, noteX, px(top + 0.5));
  const textEnd = noteX + g.measureText(note).width;

  // North arrow: the map is drawn north-up (Web Mercator).
  const nx = Math.max(x + Math.max(w1, w2), textEnd) + px(0.35);
  const ny = px(top);
  g.fillStyle = C.forest;
  g.beginPath();
  g.moveTo(nx, ny - px(0.02));
  g.lineTo(nx + px(0.07), ny + px(0.26));
  g.lineTo(nx, ny + px(0.2));
  g.lineTo(nx - px(0.07), ny + px(0.26));
  g.closePath();
  g.fill();
  font(g, 8, 600);
  g.textAlign = 'center';
  g.fillText('N', nx, ny + px(0.4));

  // Credits and date, right-aligned, wrapped into the space left of the arrow.
  const right = px(f.x + f.w);
  const room = right - nx - px(0.35);
  g.textAlign = 'right';
  g.fillStyle = C.bark;
  font(g, 6.5);
  // Data credits are required, so they always print in full; the date and app name fill any
  // room left in the first three rows.
  const creditRows = credits ? wrap(g, credits, room) : [];
  const rows = [...creditRows, ...wrap(g, `Printed ${new Date().toLocaleDateString()} · Stupid Simple Maps`, room)].slice(0, Math.max(3, creditRows.length));
  rows.forEach((r, i) => g.fillText(r, right, px(top + 0.08) + i * pt(8.5)));
}

/** A scale bar with alternating segments; returns its width in px including the label. */
function scaleBarAt(g, x, y, mPerIn, maxIn, units) {
  const b = K.scaleBar(mPerIn, maxIn, units);
  const w = px(b.inches);
  const hgt = px(0.06);
  const seg = w / b.parts;
  g.lineWidth = pt(0.6);
  g.strokeStyle = C.forest;
  for (let k = 0; k < b.parts; k++) {
    g.fillStyle = k % 2 ? '#fff' : C.forest;
    g.fillRect(x + k * seg, y, seg, hgt);
  }
  g.strokeRect(x, y, w, hgt);
  g.fillStyle = C.forest;
  g.textAlign = 'left';
  font(g, 7.5);
  g.fillText(b.label, x + w + pt(4), y + hgt);
  return w + pt(4) + g.measureText(b.label).width;
}

function wrap(g, text, width) {
  const words = text.split(' ');
  const rows = [];
  let cur = '';
  for (const wd of words) {
    const t = cur ? `${cur} ${wd}` : wd;
    if (g.measureText(t).width > width && cur) rows.push(cur), (cur = wd);
    else cur = t;
  }
  if (cur) rows.push(cur);
  return rows;
}

// ---- profile pages -------------------------------------------------------------------------

const CHART_IN = 2.3;
const ROW_IN = 0.21;

async function renderProfilePages(paper, ctx) {
  await fontsReady();
  const L = K.layout(paper, false);
  const pts = points(ctx.features);
  const pace = ctx.prefs.pace || 1;
  const left = K.MARGIN_IN;
  const width = L.w - 2 * K.MARGIN_IN;
  const bottom = L.h - K.MARGIN_IN - 0.25;
  const pages = [];
  let page = null;
  let y = 0;
  const newPage = () => {
    page = blankPage(L.w, L.h);
    pages.push(page);
    header(page.g, L.w, ctx.name, 'Elevation profiles');
    y = K.MARGIN_IN + HEADER_GAP;
  };
  const marked = new Set();
  newPage();
  ctx.lines.forEach((line, li) => {
    const coords = line.geometry.coordinates;
    const prof = profile(coords);
    const marks = K.marksAlong(coords, pts.map((p) => p.geometry.coordinates));
    for (const m of marks) marked.add(m.p);
    const total = toblerTime(coords, pace);
    const rows = [
      { label: 'Start', d: 0, ele: prof.ele[0], t: 0 },
      ...marks.map((m) => ({ num: m.p + 1, label: pts[m.p].properties.name || `Waypoint ${m.p + 1}`, d: m.d, ele: m.ele, t: m.t / pace })),
      { label: 'End', d: prof.length, ele: prof.ele.at(-1), t: total },
    ];
    // Keep the heading, chart, table head and two rows together.
    if (y + 0.55 + CHART_IN + ROW_IN * 3 > bottom && y > K.MARGIN_IN + HEADER_GAP) newPage();
    const g = page.g;
    g.fillStyle = line.properties.color || C.ember;
    g.fillRect(px(left), px(y + 0.06), px(0.14), px(0.14));
    g.fillStyle = C.forest;
    g.textAlign = 'left';
    font(g, 12, 600);
    g.fillText(line.properties.name || `Line ${li + 1}`, px(left + 0.22), px(y + 0.2));
    font(g, 8.5);
    g.fillStyle = C.bark;
    const u = ctx.units;
    g.fillText([formatDistance(prof.length, u), `gain ${formatElevation(prof.gain, u)}`, `loss ${formatElevation(prof.loss, u)}`,
      `Tobler ×${pace}: ${formatDuration(total)}`, `Naismith: ${formatDuration(naismithTime(coords, ctx.prefs))}`].join('  ·  '), px(left), px(y + 0.42));
    y += 0.5;
    drawChart(g, px(left), px(y), px(width), px(CHART_IN), prof, marks, u);
    y += CHART_IN + 0.15;
    const head = () => {
      tableRow(page.g, left, y, width, ['#', 'Waypoint', 'Distance', 'Elevation', 'Leg', 'Total'], true);
      y += ROW_IN;
    };
    head();
    rows.forEach((r, k) => {
      if (y + ROW_IN > bottom) {
        newPage();
        page.g.fillStyle = C.bark;
        font(page.g, 9, 600);
        page.g.textAlign = 'left';
        page.g.fillText(`${line.properties.name || `Line ${li + 1}`} (continued)`, px(left), px(y + 0.15));
        y += 0.3;
        head();
      }
      const prev = rows[k - 1];
      tableRow(page.g, left, y, width, [r.num ?? '', r.label, formatDistance(r.d, u), formatElevation(r.ele, u),
        prev ? formatDuration(r.t - prev.t) : '', formatDuration(r.t)], false, k % 2 === 1);
      y += ROW_IN;
    });
    y += 0.3;
  });
  const missing = pts.map((_, i) => i).filter((i) => !marked.has(i));
  if (missing.length) {
    if (y + 0.4 > bottom) newPage();
    const g = page.g;
    g.fillStyle = C.bark;
    g.textAlign = 'left';
    font(g, 8);
    const rows = wrap(g, `Not on any line (more than 150 m away), so not in the profiles: ${missing.map((i) => wptLabel(pts[i], i)).join(', ')}.`, px(width));
    rows.forEach((r, i) => g.fillText(r, px(left), px(y + 0.12) + i * pt(10)));
  }
  const note = `Times: Tobler's hiking function ×${pace} (moving time, no breaks). Elevations from terrain data, not GPS.`;
  const out = [];
  for (const [i, p] of pages.entries()) {
    p.g.fillStyle = C.bark;
    p.g.textAlign = 'left';
    font(p.g, 7);
    p.g.fillText(note, px(K.MARGIN_IN), px(L.h - K.MARGIN_IN));
    if (pages.length > 1) {
      p.g.textAlign = 'right';
      p.g.fillText(`${i + 1} / ${pages.length}`, px(L.w - K.MARGIN_IN), px(L.h - K.MARGIN_IN));
    }
    out.push(await toPage(p.canvas, L.w, L.h));
  }
  return out;
}
const HEADER_GAP = 0.55;

const COLS = [0.04, 0.38, 0.13, 0.13, 0.15, 0.17]; // fractions of the table width
function tableRow(g, leftIn, yIn, widthIn, cells, isHead, shade) {
  const x0 = px(leftIn);
  const w = px(widthIn);
  if (shade) {
    g.fillStyle = 'rgba(230, 220, 195, 0.55)';
    g.fillRect(x0, px(yIn), w, px(ROW_IN));
  }
  if (isHead) {
    g.strokeStyle = C.forest;
    g.lineWidth = pt(0.6);
    g.beginPath();
    g.moveTo(x0, px(yIn + ROW_IN) - 1);
    g.lineTo(x0 + w, px(yIn + ROW_IN) - 1);
    g.stroke();
  }
  font(g, 8.5, isHead ? 600 : 400);
  g.fillStyle = C.forest;
  let x = x0;
  cells.forEach((c, i) => {
    const cw = COLS[i] * w;
    const rightAlign = i >= 2;
    g.textAlign = rightAlign ? 'right' : 'left';
    g.fillText(String(c), rightAlign ? x + cw - pt(4) : x + pt(3), px(yIn + ROW_IN - 0.06), cw - pt(6));
    x += cw;
  });
}

function drawChart(g, x0, y0, w, hgt, prof, marks, units) {
  const pad = { l: px(0.6), r: px(0.12), t: px(0.42), b: px(0.28) };
  const W = w - pad.l - pad.r;
  const H = hgt - pad.t - pad.b;
  g.textBaseline = 'alphabetic';
  if (!prof.hasEle || prof.length <= 0) {
    g.fillStyle = C.bark;
    font(g, 10);
    g.textAlign = 'left';
    g.fillText('No elevation data for this line', x0 + pad.l, y0 + hgt / 2);
    return;
  }
  const k = units === 'imperial' ? 3.28084 : 1;
  const unitM = units === 'imperial' ? 1609.344 : 1000;
  let lo = prof.min * k;
  let hi = prof.max * k;
  const span = Math.max(hi - lo, units === 'imperial' ? 100 : 30);
  const step = K.niceStep(span * 1.1, 4);
  lo = Math.floor((lo - span * 0.05) / step) * step;
  hi = Math.ceil((hi + span * 0.05) / step) * step;
  const X = (d) => x0 + pad.l + (d / prof.length) * W;
  const Y = (eDisp) => y0 + pad.t + H - ((eDisp - lo) / (hi - lo)) * H;

  g.lineWidth = pt(0.5);
  g.strokeStyle = 'rgba(86, 59, 41, 0.3)';
  g.fillStyle = C.bark;
  font(g, 7.5);
  g.textAlign = 'right';
  for (let e = lo; e <= hi + 1e-6; e += step) {
    const y = Math.round(Y(e)) + 0.5;
    g.beginPath();
    g.moveTo(x0 + pad.l, y);
    g.lineTo(x0 + pad.l + W, y);
    g.stroke();
    g.fillText(`${Math.round(e).toLocaleString()}${units === 'imperial' ? ' ft' : ' m'}`, x0 + pad.l - pt(4), y + pt(2.5));
  }
  const dstep = gridStep(prof.length / unitM);
  g.textAlign = 'center';
  g.setLineDash([pt(1.5), pt(2)]);
  for (let d = dstep; d * unitM < prof.length - dstep * unitM * 0.25; d += dstep) {
    const x = Math.round(X(d * unitM)) + 0.5;
    g.beginPath();
    g.moveTo(x, y0 + pad.t);
    g.lineTo(x, y0 + pad.t + H);
    g.stroke();
    g.fillText(String(+d.toFixed(2)), x, y0 + hgt - pt(3));
  }
  g.setLineDash([]);
  g.textAlign = 'left';
  g.fillText('0', x0 + pad.l, y0 + hgt - pt(3));
  g.textAlign = 'right';
  g.fillText(formatDistance(prof.length, units), x0 + pad.l + W, y0 + hgt - pt(3));

  g.beginPath();
  let started = false;
  let lastX = X(0);
  prof.ele.forEach((e, i) => {
    if (e == null) return;
    const x = X(prof.dist[i]);
    lastX = x;
    if (!started) g.moveTo(x, Y(e * k)), (started = true);
    else g.lineTo(x, Y(e * k));
  });
  g.strokeStyle = C.ember;
  g.lineWidth = pt(1.4);
  g.lineJoin = 'round';
  g.stroke();
  g.lineTo(lastX, y0 + pad.t + H);
  g.lineTo(X(0), y0 + pad.t + H);
  g.closePath();
  g.fillStyle = 'rgba(198, 107, 50, 0.18)';
  g.fill();
  g.strokeStyle = C.bark;
  g.lineWidth = pt(0.6);
  g.strokeRect(x0 + pad.l, y0 + pad.t, W, H);

  // Waypoints: a dot on the profile, a dashed drop line, and a numbered badge above the chart,
  // stepped up a row where badges would overlap.
  const r = pt(6);
  const rowsEnd = [];
  for (const m of marks) {
    const x = X(m.d);
    let row = 0;
    while (rowsEnd[row] != null && x - rowsEnd[row] < 2 * r + pt(1) && row < 2) row++;
    rowsEnd[row] = x;
    const by = y0 + pad.t - r - pt(2) - row * (2 * r + pt(1));
    const ey = m.ele != null ? Y(m.ele * k) : y0 + pad.t + H;
    g.strokeStyle = C.forest;
    g.lineWidth = pt(0.6);
    g.setLineDash([pt(2), pt(1.5)]);
    g.beginPath();
    g.moveTo(x, by + r);
    g.lineTo(x, ey);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = '#d9381e';
    g.beginPath();
    g.arc(x, ey, pt(2.6), 0, Math.PI * 2);
    g.fill();
    g.fillStyle = C.forest;
    g.beginPath();
    g.arc(x, by, r, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    font(g, m.p + 1 > 99 ? 5.5 : 7, 600);
    g.fillText(String(m.p + 1), x, by + pt(2.5));
  }
}

// ---- output --------------------------------------------------------------------------------

async function toPage(canvas, wIn, hIn) {
  const blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Page image failed (too large?)'))), 'image/jpeg', JPEG_Q));
  const size = [canvas.width, canvas.height];
  canvas.width = canvas.height = 0; // Safari holds canvas memory until then, and caps the total
  return { w: wIn * 72, h: hIn * 72, jpeg: new Uint8Array(await blob.arrayBuffer()), px: size };
}

const fileSafe = (s) => s.replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '-') || 'trip';

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
