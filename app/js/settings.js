// Personal preferences (units, pace) and data sources.
// Preferences are saved per trip (namespaced); the last values used become the default for new trips.

import { h, esc } from './ui.js';
import { appSettings, saveAppSettings, DEFAULTS } from './sources.js';

const PERSONAL_KEY = 'ssm:personal-defaults';

export function personalDefaults() {
  const fallback = {
    units: /^en-(US|LR|MM)/.test(navigator.language) ? 'imperial' : 'metric',
    pace: 1,
    routeOn: 'both',
    flatKmh: 5,
    climbMPerH: 600,
    langmuir: false,
  };
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(PERSONAL_KEY) || '{}') };
  } catch {
    return fallback;
  }
}

// Two or three choices show as a row of buttons (radio inputs, so FormData reads them as before).
function segmented(name, value, options, label) {
  return `<div class="seg" role="radiogroup" aria-label="${esc(label)}">${options
    .map(([v, text]) => `<label><input type="radio" name="${name}" value="${v}" ${v === value ? 'checked' : ''}><span>${text}</span></label>`)
    .join('')}</div>`;
}

const TIPS = {
  tobler: ['Tobler\'s hiking function', 'Walking speed from the slope of each step. Fastest, about 6 km/h, on a gentle downhill; slower uphill and on steep descents. The pace factor scales it to you.'],
  naismith: ['Naismith\'s rule', 'A flat walking speed plus extra time for every bit of climbing: by default 5 km/h, plus one hour for each 600 m of ascent. Simple and a little conservative.'],
  langmuir: ['Langmuir corrections', 'Refines Naismith for descents: gentle downhills (5–12°) save about 10 minutes per 300 m, steep ones (over 12°) cost about 10 minutes per 300 m.'],
};
const info = (key) => `<button type="button" class="info" data-tip="${key}" aria-label="What is this?" aria-expanded="false">i</button>`;

/** Modal with personal prefs (when `prefs` given) and the app's data sources. */
export function openSettings({ trip, prefs, onSave }) {
  const src = appSettings();
  const dlg = h(`
    <dialog class="settings">
      <form method="dialog">
        <h3>Settings</h3>
        ${prefs ? `
        <fieldset>
          <legend>${trip ? `For “${esc(trip.name)}”` : 'Hiking'}</legend>
          <div class="field"><span>Units</span>
            ${segmented('units', prefs.units, [['imperial', 'Miles / feet'], ['metric', 'Km / meters']], 'Units')}</div>
          <div class="field"><span>Route on</span>
            ${segmented('routeOn', prefs.routeOn || 'both', [['both', 'Both'], ['drawn', 'Your lines'], ['trails', 'Trails']], 'Route on')}
            <small>Both: your lines and mapped trails; your lines win where they overlap.</small></div>
          <label><span class="with-info"><span>Tobler pace factor <output>${prefs.pace}</output></span>${info('tobler')}</span>
            <input name="pace" type="range" min="0.5" max="1.5" step="0.05" value="${prefs.pace}">
            <small>0.8 = 20% slower (heavy pack), 1.2 = 20% faster.</small></label>
          <label><span class="with-info">Naismith flat speed (km/h)${info('naismith')}</span>
            <input name="flatKmh" type="number" min="1" max="10" step="0.5" value="${prefs.flatKmh}"></label>
          <label>Naismith climb rate (m of ascent per hour)
            <input name="climbMPerH" type="number" min="100" max="1500" step="50" value="${prefs.climbMPerH}"></label>
          <div class="with-info"><label class="check"><input name="langmuir" type="checkbox" ${prefs.langmuir ? 'checked' : ''}> Langmuir corrections for descents</label>${info('langmuir')}</div>
        </fieldset>` : ''}
        <details class="advanced" ${prefs ? '' : 'open'}>
          <summary>Advanced: map data sources</summary>
          <p class="muted small">Used when saving a new trip.</p>
          <label>Basemap (PMTiles or regions.json URL)
            <input name="basemapUrl" type="url" placeholder="https://…/regions.json" value="${esc(src.basemapUrl)}">
            <small>Our R2 region list or a Protomaps .pmtiles file on a host that allows CORS range requests. Empty = terrain only.</small></label>
          <label>Terrain tiles (terrarium PNG, XYZ template or .pmtiles URL)
            <input name="terrainUrl" type="url" value="${esc(src.terrainUrl)}"></label>
          <label>Trail layer (.pmtiles URL)
            <input name="trailsUrl" type="url" placeholder="From the basemap region list" value="${esc(src.trailsUrl)}">
            <small>Default trails for display and routing. Empty = the trail layer that comes with the basemap region.</small></label>
        </details>
        <div class="row end">
          <button class="btn" value="cancel">Cancel</button>
          <button class="btn primary" value="save">Save</button>
        </div>
      </form>
      <div class="tip hidden" role="note"><b></b><p></p></div>
    </dialog>`);
  // (i) buttons: one explanation at a time, under the button; tap again or elsewhere to close.
  const tip = dlg.querySelector('.tip');
  let tipFor = null;
  const closeTip = () => {
    tip.classList.add('hidden');
    tipFor?.setAttribute('aria-expanded', 'false');
    tipFor = null;
  };
  dlg.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.info');
    if (!btn) {
      if (!ev.target.closest('.tip')) closeTip();
      return;
    }
    ev.preventDefault();
    if (tipFor === btn) return closeTip();
    closeTip();
    const [title, text] = TIPS[btn.dataset.tip];
    tip.querySelector('b').textContent = title;
    tip.querySelector('p').textContent = text;
    tip.classList.remove('hidden');
    const d = dlg.getBoundingClientRect();
    const b = btn.getBoundingClientRect();
    tip.style.top = `${b.bottom - d.top + dlg.scrollTop + 8}px`;
    tipFor = btn;
    btn.setAttribute('aria-expanded', 'true');
  });
  document.body.append(dlg);
  const pace = dlg.querySelector('[name=pace]');
  pace?.addEventListener('input', () => (dlg.querySelector('output').textContent = pace.value));
  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'save') {
      const f = new FormData(dlg.querySelector('form'));
      saveAppSettings({
        basemapUrl: (f.get('basemapUrl') || '').trim(),
        terrainUrl: (f.get('terrainUrl') || '').trim() || DEFAULTS.terrainUrl,
        terrainAttribution: src.terrainAttribution,
        trailsUrl: (f.get('trailsUrl') || '').trim(),
      });
      if (prefs) {
        const p = {
          units: f.get('units'),
          routeOn: f.get('routeOn') || 'both',
          pace: Number(f.get('pace')),
          flatKmh: Number(f.get('flatKmh')),
          climbMPerH: Number(f.get('climbMPerH')),
          langmuir: f.get('langmuir') === 'on',
        };
        localStorage.setItem(PERSONAL_KEY, JSON.stringify(p));
        onSave?.(p);
      } else onSave?.();
    }
    dlg.remove();
  });
  dlg.showModal();
}
