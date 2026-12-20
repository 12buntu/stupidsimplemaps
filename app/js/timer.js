// Pacing timer. Stores only timestamps (per trip), so it keeps time while the app is in the
// background or closed; the display ticks only while the app is on screen.
// On finish it compares the timed moving time with Tobler's time for the trail path between the
// start and end GPS positions, and suggests a pace factor.

import { esc } from './ui.js';
import { tripSetting, setTripSetting } from './opfs.js';
import { timerElapsed, suggestPace, formatClock, formatDuration, formatDistance } from './timing.js';
import { haversine } from './geo.js';

const ICON = '<svg width="13" height="14" viewBox="0 0 20 22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="13" r="7.2"/><path d="M8 2h4M10 2v3.8M10 13V9M16.2 6.8l1.3-1.3"/></svg>';

export function pacingTimer({ id, chip, showSheet, isOpen, getMe, ensureGps, routeBetween, prefs, setPace, units }) {
  let t = tripSetting(id, 'timer', null);
  const save = () => (t ? setTripSetting(id, 'timer', t) : localStorage.removeItem(`ssm:trip:${id}:timer`));
  const running = () => t && !t.endedAt && !t.pausedAt;

  function tick() {
    const live = t && !t.endedAt;
    chip.classList.toggle('hidden', !live);
    chip.classList.toggle('paused', !!t?.pausedAt);
    const txt = formatClock(timerElapsed(t));
    if (live) {
      chip.innerHTML = `${ICON} ${txt}`;
      chip.setAttribute('aria-label', `Pacing timer, ${txt}${t.pausedAt ? ', paused' : ''}`);
    }
    const clock = isOpen() && document.querySelector('.sheet .timer-clock');
    if (clock) clock.textContent = txt;
  }
  let iv = null;
  const sync = () => {
    tick();
    const want = running() && document.visibilityState === 'visible';
    if (want && !iv) iv = setInterval(tick, 1000);
    if (!want && iv) (clearInterval(iv), (iv = null));
  };
  document.addEventListener('visibilitychange', sync);
  chip.onclick = () => open();

  function finish() {
    const now = Date.now();
    t.endedAt = t.pausedAt ?? now;
    t.to = getMe();
    t.result = null;
    if (t.from && t.to) {
      const r = routeBetween(t.from, t.to);
      if (r) t.result = { length: r.length, seconds: r.seconds, far: r.far };
    }
  }

  function resultHtml() {
    const moving = timerElapsed(t) / 1000;
    let body;
    if (!t.from || !t.to) {
      body = `<p class="muted">No GPS position at the ${t.from ? 'end' : 'start'}, so there’s nothing to compare with. Turn on location (◎) before starting and finishing.</p>`;
    } else if (!t.result) {
      body = `<p class="muted">Start and end aren’t connected by the trip’s lines or trails.</p>`;
    } else if (t.result.length < 300 || haversine(t.from, t.to) < 100) {
      body = `<p class="muted">Start and end are too close together (a loop?). Time a one-way stretch of trail to get a suggestion.</p>`;
    } else {
      const f = suggestPace(t.result.seconds, moving);
      const cur = prefs().pace;
      body = `<div class="stats">
          <div><b>${formatDistance(t.result.length, units())}</b><span>on trail</span></div>
          <div><b>${formatDuration(t.result.seconds)}</b><span>Tobler ×1</span></div>
          <div><b>×${f}</b><span>your pace</span></div>
        </div>
        ${t.result.far > 150 ? `<p class="warn">Start or end was ${formatDistance(t.result.far, units())} from the nearest trail, so this is rough.</p>` : ''}
        <p class="muted">Assumes you walked the fastest trail path between start and end.${f === 0.5 || f === 1.5 ? ' Clamped to the 0.5–1.5 range.' : ''}</p>
        <div class="row">${f === cur ? `<span class="muted">Already your pace factor.</span>` : `<button class="btn primary" data-x="use" data-pace="${f}">Use ×${f} (now ×${cur})</button>`}</div>`;
    }
    return `<p>Moving time <b>${formatDuration(moving)}</b></p>${body}`;
  }

  function open() {
    let html;
    if (!t) {
      html = `<h3>Pacing timer</h3>
        <p class="muted">Keeps time even with the app closed. With location on, it compares your time between start and end with Tobler’s estimate and suggests a pace factor.</p>
        <div class="row"><button class="btn primary" data-x="start">Start</button></div>`;
    } else if (!t.endedAt) {
      html = `<h3>Pacing timer${t.pausedAt ? ' (paused)' : ''}</h3>
        <div class="timer-clock">${formatClock(timerElapsed(t))}</div>
        ${t.from ? '' : '<p class="warn">No GPS position at the start, so no pace suggestion.</p>'}
        <div class="row">
          <button class="btn" data-x="pause">${t.pausedAt ? 'Resume' : 'Pause'}</button>
          <button class="btn primary" data-x="finish">Finish here</button>
          <button class="btn" data-x="reset">Reset</button>
        </div>`;
    } else {
      html = `<h3>Pacing timer: done</h3>${resultHtml()}<div class="row"><button class="btn" data-x="reset">New timer</button></div>`;
    }
    showSheet(html);
    const on = (x, fn) => {
      const b = document.querySelector(`.sheet [data-x=${x}]`);
      if (b) b.onclick = fn;
    };
    on('start', () => {
      ensureGps();
      t = { startedAt: Date.now(), pausedMs: 0, from: getMe() };
      save(), sync(), open();
    });
    on('pause', () => {
      if (t.pausedAt) (t.pausedMs += Date.now() - t.pausedAt), delete t.pausedAt;
      else t.pausedAt = Date.now();
      save(), sync(), open();
    });
    on('use', (ev) => (setPace(Number(ev.currentTarget.dataset.pace)), open()));
    on('finish', () => (finish(), save(), sync(), open()));
    on('reset', (ev) => {
      const b = ev.currentTarget;
      if (!t.endedAt && !b.dataset.confirm) {
        b.dataset.confirm = '1';
        b.textContent = 'Tap again to reset';
        b.classList.add('danger');
        return;
      }
      t = null;
      save(), sync(), open();
    });
  }

  // A timer started without a fix picks up the first position, if it comes within a minute.
  function onPosition(me) {
    if (t && !t.endedAt && !t.from && Date.now() - t.startedAt < 60000) {
      t.from = me;
      save();
      if (isOpen() && document.querySelector('.sheet .timer-clock')) open();
    }
  }

  sync();
  return {
    open,
    onPosition,
    dispose() {
      if (iv) clearInterval(iv);
      document.removeEventListener('visibilitychange', sync);
    },
  };
}
