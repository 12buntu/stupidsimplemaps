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
          <label>Units
            <select name="units">
              <option value="imperial" ${prefs.units === 'imperial' ? 'selected' : ''}>Miles / feet</option>
              <option value="metric" ${prefs.units === 'metric' ? 'selected' : ''}>Kilometers / meters</option>
            </select></label>
          <label>Route on
            <select name="routeOn">
              <option value="both" ${(prefs.routeOn || 'both') === 'both' ? 'selected' : ''}>Your lines and mapped trails</option>
              <option value="drawn" ${prefs.routeOn === 'drawn' ? 'selected' : ''}>Your lines only</option>
              <option value="trails" ${prefs.routeOn === 'trails' ? 'selected' : ''}>Mapped trails only</option>
            </select>
            <small>With both, your lines win where they overlap a mapped trail.</small></label>
          <label>Tobler pace factor <output>${prefs.pace}</output>
            <input name="pace" type="range" min="0.5" max="1.5" step="0.05" value="${prefs.pace}">
            <small>1 = Tobler's hiking function. 0.8 = 20% slower (heavy pack), 1.2 = 20% faster.</small></label>
          <label>Naismith flat speed (km/h)
            <input name="flatKmh" type="number" min="1" max="10" step="0.5" value="${prefs.flatKmh}"></label>
          <label>Naismith climb rate (m of ascent per hour)
            <input name="climbMPerH" type="number" min="100" max="1500" step="50" value="${prefs.climbMPerH}"></label>
          <label class="check"><input name="langmuir" type="checkbox" ${prefs.langmuir ? 'checked' : ''}> Langmuir corrections for descents</label>
        </fieldset>` : ''}
        <fieldset>
          <legend>Map data sources (used when saving a new trip)</legend>
          <label>Basemap (PMTiles or regions.json URL)
            <input name="basemapUrl" type="url" placeholder="https://…/regions.json" value="${esc(src.basemapUrl)}">
            <small>Our R2 region list or a Protomaps .pmtiles file on a host that allows CORS range requests. Empty = terrain only.</small></label>
          <label>Terrain tiles (terrarium PNG, XYZ template or .pmtiles URL)
            <input name="terrainUrl" type="url" value="${esc(src.terrainUrl)}"></label>
          <label>Trail layer (.pmtiles URL)
            <input name="trailsUrl" type="url" placeholder="From the basemap region list" value="${esc(src.trailsUrl)}">
            <small>Default trails for display and routing. Empty = the trail layer that comes with the basemap region.</small></label>
        </fieldset>
        <div class="row end">
          <button class="btn" value="cancel">Cancel</button>
          <button class="btn primary" value="save">Save</button>
        </div>
      </form>
    </dialog>`);
  document.body.append(dlg);
  const pace = dlg.querySelector('[name=pace]');
  pace?.addEventListener('input', () => (pace.previousElementSibling.textContent = pace.value));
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
