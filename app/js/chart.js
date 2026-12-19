// Elevation profile chart on a <canvas>. Calls onHover(index | null) as the finger moves.

import { formatDistance, formatElevation } from './timing.js';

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
    ctx.fillStyle = '#777';
    ctx.font = '13px system-ui';
    ctx.fillText('No elevation data for this path', pad.l, cssH / 2);
    return;
  }
  let lo = prof.min;
  let hi = prof.max;
  const span = Math.max(hi - lo, 30);
  lo -= span * 0.08;
  hi = lo + span * 1.16;
  const X = (d) => pad.l + (d / prof.length) * W;
  const Y = (e) => pad.t + H - ((e - lo) / (hi - lo)) * H;

  const render = (hoverIdx) => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.beginPath();
    let started = false;
    prof.ele.forEach((e, i) => {
      if (e == null) return;
      const x = X(prof.dist[i]);
      const y = Y(e);
      if (!started) ctx.moveTo(x, y), (started = true);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#b3541e';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.lineTo(X(prof.length), pad.t + H);
    ctx.lineTo(X(0), pad.t + H);
    ctx.closePath();
    ctx.fillStyle = 'rgba(179, 84, 30, 0.18)';
    ctx.fill();

    ctx.fillStyle = '#555';
    ctx.font = '11px system-ui';
    ctx.textAlign = 'right';
    ctx.fillText(formatElevation(prof.max, units), pad.l - 4, Y(prof.max) + 4);
    ctx.fillText(formatElevation(prof.min, units), pad.l - 4, Y(prof.min) + 4);
    ctx.textAlign = 'left';
    ctx.fillText('0', pad.l, cssH - 5);
    ctx.textAlign = 'right';
    ctx.fillText(formatDistance(prof.length, units), pad.l + W, cssH - 5);

    if (hoverIdx != null && prof.ele[hoverIdx] != null) {
      const x = X(prof.dist[hoverIdx]);
      ctx.strokeStyle = '#222';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + H);
      ctx.stroke();
      const label = `${formatElevation(prof.ele[hoverIdx], units)} · ${formatDistance(prof.dist[hoverIdx], units)}`;
      ctx.textAlign = x > pad.l + W / 2 ? 'right' : 'left';
      ctx.fillStyle = '#111';
      ctx.fillText(label, x + (ctx.textAlign === 'left' ? 4 : -4), pad.t + 10);
    }
  };
  render(null);

  const pick = (ev) => {
    const r = canvas.getBoundingClientRect();
    const d = ((ev.clientX - r.left - pad.l) / W) * prof.length;
    if (d < 0 || d > prof.length) return null;
    let lo2 = 0;
    let hi2 = prof.dist.length - 1;
    while (hi2 - lo2 > 1) {
      const m = (lo2 + hi2) >> 1;
      if (prof.dist[m] < d) lo2 = m;
      else hi2 = m;
    }
    return d - prof.dist[lo2] < prof.dist[hi2] - d ? lo2 : hi2;
  };
  canvas.onpointerdown = canvas.onpointermove = (ev) => {
    const i = pick(ev);
    render(i);
    onHover?.(i);
  };
  canvas.onpointerleave = () => {
    render(null);
    onHover?.(null);
  };
}
