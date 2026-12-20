// Elevation profile chart on a <canvas>. Calls onHover(index | null) as the finger moves.
// Returns { render(index | null) } to redraw with a marker (null when there is no elevation data).

import { formatDistance, formatElevation } from './timing.js';
import { C } from './theme.js';

const FONT = "'IBM Plex Sans', -apple-system, system-ui, sans-serif";
const STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100];

/** Grid step for the distance axis, in display units (mi or km): the smallest that gives at most 6 lines. */
export function gridStep(lengthDisplay) {
  return STEPS.find((t) => lengthDisplay / t <= 6) ?? STEPS.at(-1);
}

export function drawProfile(canvas, prof, units, onHover) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 300;
  const cssH = canvas.clientHeight || 120;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext('2d');
  const pad = { l: 46, r: 8, t: 8, b: 20 };
  const W = cssW - pad.l - pad.r;
  const H = cssH - pad.t - pad.b;

  if (!prof.hasEle || prof.length <= 0) {
    ctx.scale(dpr, dpr);
    ctx.fillStyle = C.bark;
    ctx.font = `13px ${FONT}`;
    ctx.fillText('No elevation data for this path', pad.l, cssH / 2);
    return null;
  }
  let lo = prof.min;
  let hi = prof.max;
  const span = Math.max(hi - lo, 30);
  lo -= span * 0.08;
  hi = lo + span * 1.16;
  const X = (d) => pad.l + (d / prof.length) * W;
  const Y = (e) => pad.t + H - ((e - lo) / (hi - lo)) * H;

  // Vertical lines at a round distance (every mile, 0.5 mi, 5 km…).
  const unitM = units === 'imperial' ? 1609.344 : 1000;
  const step = gridStep(prof.length / unitM);
  const grid = [];
  for (let k = 1; k * step * unitM < prof.length - step * unitM * 0.25; k++) grid.push(k * step);

  const render = (hoverIdx) => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.font = `11px ${FONT}`;
    ctx.strokeStyle = 'rgba(86, 59, 41, 0.35)';
    ctx.fillStyle = C.bark;
    ctx.lineWidth = 1;
    ctx.textAlign = 'center';
    ctx.setLineDash([2, 3]);
    for (const g of grid) {
      const x = Math.round(X(g * unitM)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + H);
      ctx.stroke();
      if (x < pad.l + W - 50) ctx.fillText(String(g), x, cssH - 5);
    }
    ctx.setLineDash([]);
    ctx.beginPath();
    let started = false;
    prof.ele.forEach((e, i) => {
      if (e == null) return;
      const x = X(prof.dist[i]);
      const y = Y(e);
      if (!started) ctx.moveTo(x, y), (started = true);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = C.ember;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineTo(X(prof.length), pad.t + H);
    ctx.lineTo(X(0), pad.t + H);
    ctx.closePath();
    ctx.fillStyle = 'rgba(198, 107, 50, 0.22)';
    ctx.fill();

    ctx.fillStyle = C.bark;
    ctx.textAlign = 'right';
    ctx.fillText(formatElevation(prof.max, units), pad.l - 4, Y(prof.max) + 4);
    ctx.fillText(formatElevation(prof.min, units), pad.l - 4, Y(prof.min) + 4);
    ctx.textAlign = 'left';
    ctx.fillText('0', pad.l, cssH - 5);
    ctx.textAlign = 'right';
    ctx.fillText(formatDistance(prof.length, units), pad.l + W, cssH - 5);

    if (hoverIdx != null && prof.ele[hoverIdx] != null) {
      const x = X(prof.dist[hoverIdx]);
      ctx.strokeStyle = C.forest;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + H);
      ctx.stroke();
      const label = `${formatElevation(prof.ele[hoverIdx], units)} · ${formatDistance(prof.dist[hoverIdx], units)}`;
      ctx.textAlign = x > pad.l + W / 2 ? 'right' : 'left';
      ctx.fillStyle = C.forest;
      ctx.fillText(label, x + (ctx.textAlign === 'left' ? 4 : -4), pad.t + 10);
    }
  };
  render(null);

  // Dragging past either end pins the dot to that end, so a finger can sweep the whole path.
  const pick = (ev) => {
    const r = canvas.getBoundingClientRect();
    const d = Math.min(Math.max(((ev.clientX - r.left - pad.l) / W) * prof.length, 0), prof.length);
    let lo2 = 0;
    let hi2 = prof.dist.length - 1;
    while (hi2 - lo2 > 1) {
      const m = (lo2 + hi2) >> 1;
      if (prof.dist[m] < d) lo2 = m;
      else hi2 = m;
    }
    return d - prof.dist[lo2] < prof.dist[hi2] - d ? lo2 : hi2;
  };
  const show = (i) => {
    render(i);
    onHover?.(i);
  };
  canvas.onpointerdown = (ev) => {
    canvas.setPointerCapture?.(ev.pointerId);
    show(pick(ev));
  };
  // A mouse hovers without a button down; a finger or pen only moves while touching.
  canvas.onpointermove = (ev) => {
    if (ev.pointerType === 'mouse' || canvas.hasPointerCapture?.(ev.pointerId)) show(pick(ev));
  };
  // After a finger lifts, the dot stays put so the map can be read; a mouse clears it on leaving.
  canvas.onpointerleave = (ev) => {
    if (ev.pointerType === 'mouse') show(null);
  };
  return { render };
}
