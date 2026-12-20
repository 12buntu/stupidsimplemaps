// The trip screen: offline map, GPS, compass, elevation profiles, time estimates, rerouting.

import { PMTiles } from 'pmtiles';
import { maplibregl, protocol } from './maplibre-setup.js';
import mlcontour from 'maplibre-contour';
import { BlobSource } from './pmtiles-writer.js';
import { getFile, readJSON, writeJSON, tripSetting, setTripSetting } from './opfs.js';
import { DESC_MAX } from './share.js';
import { buildStyle, contourOptions } from './style.js';
import { buildGraph, snapToGraph, route, routeVia, bestInsertion, viaNames } from './graph.js';
import { pacingTimer } from './timer.js';
import { profile, toblerTime, naismithTime, formatDuration, formatDistance, formatElevation } from './timing.js';
import { circleRing, padBbox } from './geo.js';
import { drawProfile } from './chart.js';
import { DemSampler } from './dem.js';
import { personalDefaults, openSettings } from './settings.js';
import { h, esc } from './ui.js';
import { trailLabel, trimNetwork, mergeOverlaps, SOURCE_LABEL } from './network.js';
import { C, useDots } from './theme.js';
import { locationHelp } from './platform.js';


const EMPTY = { type: 'FeatureCollection', features: [] };

export async function openTrip(root, id) {
  const meta = await readJSON(id, 'meta.json');
  const data = await readJSON(id, 'trip.json');
  const prefs = () => ({ ...personalDefaults(), ...tripSetting(id, 'prefs', {}) });
  document.title = meta.name;

  root.innerHTML = '';
  document.documentElement.classList.add('on-map');
  const shell = h(`
    <div class="trip">
      <div id="map"></div>
      <div class="topbar">
        <a class="btn round" href="#/" aria-label="All trips">‹</a>
        <div class="title">${esc(meta.name)}</div>
        <button class="btn round" data-act="share" aria-label="Share this trip"><svg width="20" height="22" viewBox="0 0 20 22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14V2M5.5 6.5 10 2l4.5 4.5M6 10H3v10h14V10h-3"/></svg></button>
        <button class="btn round" data-act="settings" aria-label="Settings">⚙︎</button>
      </div>
      <button class="timer-chip hidden"></button>
      <div class="fabs">
        <button class="btn round" data-act="locate" aria-pressed="false" aria-label="Show my location">◎</button>
        <button class="btn round" data-act="compass" aria-pressed="false" aria-label="Compass heading">➤</button>
        <button class="btn round" data-act="route" aria-pressed="false" aria-label="Route between two points">⤳</button>
        <button class="btn round" data-act="timer" aria-label="Pacing timer"><svg width="20" height="22" viewBox="0 0 20 22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="13" r="7.2"/><path d="M8 2h4M10 2v3.8M10 13V9M16.2 6.8l1.3-1.3"/></svg></button>
      </div>
      <div class="sheet hidden" id="sheet"></div>
    </div>`);
  root.append(shell);
  const sheet = shell.querySelector('#sheet');

  // ---- local archives --------------------------------------------------------------------
  let basemap = null;
  if (meta.basemap) {
    const file = await getFile(id, meta.basemap.file);
    const archive = new PMTiles(new BlobSource(file, `${id}/basemap`));
    protocol.add(archive);
    basemap = { url: `pmtiles://${id}/basemap`, attribution: meta.basemap.attribution };
  }
  let dem = null;
  let contours = null;
  let sampler = null;
  if (meta.terrain) {
    const file = await getFile(id, meta.terrain.file);
    const archive = new PMTiles(new BlobSource(file, `${id}/terrain`));
    protocol.add(archive);
    dem = { url: `pmtiles://${id}/terrain`, maxzoom: meta.terrain.maxZoom, attribution: meta.terrain.attribution };
    sampler = new DemSampler(archive, meta.terrain.maxZoom);
    const demSource = new mlcontour.DemSource({
      url: 'ssmdem://{z}/{x}/{y}',
      encoding: 'terrarium',
      maxzoom: meta.terrain.maxZoom,
      minzoom: meta.terrain.minZoom,
      sparse: true, // a neighbor outside the saved area is left out instead of failing the tile
      worker: false,
    });
    demSource.manager.getTile = async (url) => {
      const [z, x, y] = url.slice('ssmdem://'.length).split('/').map(Number);
      const r = await archive.getZxy(z, x, y);
      if (!r) throw Object.assign(new Error('Outside saved area'), { status: 404 });
      return { data: new Blob([r.data], { type: 'image/png' }) };
    };
    demSource.setupMaplibre(maplibregl);
    contours = { source: demSource };
  }
  let trails = null;
  let network = [];
  if (meta.trails) {
    const file = await getFile(id, meta.trails.file);
    protocol.add(new PMTiles(new BlobSource(file, `${id}/trails`)));
    trails = { url: `pmtiles://${id}/trails`, attribution: meta.trails.attribution };
    network = (await readJSON(id, meta.trails.network).catch(() => ({ lines: [] }))).lines;
  }
  const contourUrl = () => (contours ? contours.source.contourProtocolUrl(contourOptions(prefs().units)) : null);

  const style = await buildStyle({ basemap, dem, contours: contourUrl(), units: prefs().units, bounds: meta.bbox, trails });
  const map = new maplibregl.Map({
    container: shell.querySelector('#map'),
    style,
    bounds: meta.bbox,
    fitBoundsOptions: { padding: 20 },
    maxBounds: padBbox(meta.bbox, 15),
    maxZoom: 18,
    attributionControl: { compact: true },
    dragRotate: true,
  });
  useDots(map);
  map.addControl(new maplibregl.ScaleControl({ unit: prefs().units }), 'bottom-left');
  map.addControl(new maplibregl.NavigationControl({ showZoom: false, visualizePitch: false }), 'top-right');
  await new Promise((r) => map.once('load', r));
  window.__ssmMap = map; // handy for debugging and automated tests

  // ---- trip layers -----------------------------------------------------------------------
  const fc = data.features;
  map.addSource('trip', { type: 'geojson', data: fc });
  map.addSource('route', { type: 'geojson', data: EMPTY });
  map.addSource('marks', { type: 'geojson', data: EMPTY });
  map.addSource('me', { type: 'geojson', data: EMPTY });
  map.addSource('hover', { type: 'geojson', data: EMPTY });
  map.addSource('sel', { type: 'geojson', data: EMPTY });
  addArrowImage(map);
  const add = (l) => map.addLayer(l);
  add({ id: 'trip-area-fill', type: 'fill', source: 'trip', filter: ['==', ['get', 'kind'], 'area'], paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.12 } });
  add({ id: 'trip-area-line', type: 'line', source: 'trip', filter: ['==', ['get', 'kind'], 'area'], paint: { 'line-color': ['get', 'color'], 'line-width': 1.5, 'line-dasharray': [2, 1] } });
  add({ id: 'trip-line-casing', type: 'line', source: 'trip', filter: ['==', ['get', 'kind'], 'line'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.parchment, 'line-width': ['+', ['get', 'width'], 3], 'line-opacity': 0.85 } });
  add({ id: 'trip-line', type: 'line', source: 'trip', filter: ['==', ['get', 'kind'], 'line'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'] } });
  // Selected line or trail: gold on a forest casing.
  add({ id: 'trip-line-selected-casing', type: 'line', source: 'trip', filter: ['==', ['get', 'id'], ''], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.forest, 'line-width': ['+', ['get', 'width'], 6] } });
  add({ id: 'trip-line-selected', type: 'line', source: 'trip', filter: ['==', ['get', 'id'], ''], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.gold, 'line-width': ['+', ['get', 'width'], 3] } });
  add({ id: 'sel-casing', type: 'line', source: 'sel', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.forest, 'line-width': 8 } });
  add({ id: 'sel-line', type: 'line', source: 'sel', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.gold, 'line-width': 5 } });
  add({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.parchment, 'line-width': 9 } });
  add({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.ember, 'line-width': 5 } });
  add({ id: 'trip-points', type: 'circle', source: 'trip', filter: ['==', ['get', 'kind'], 'point'], paint: { 'circle-radius': 6, 'circle-color': ['get', 'color'], 'circle-stroke-color': C.parchment, 'circle-stroke-width': 2 } });
  add({
    id: 'trip-labels', type: 'symbol', source: 'trip', filter: ['all', ['==', ['get', 'kind'], 'point'], ['!=', ['get', 'name'], '']],
    layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Medium'], 'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true },
    paint: { 'text-color': C.forest, 'text-halo-color': C.parchment, 'text-halo-width': 1.5 },
  });
  add({ id: 'marks', type: 'circle', source: 'marks', paint: { 'circle-radius': 9, 'circle-color': ['match', ['get', 'which'], 'A', C.forest, 'B', C.ember, C.bark], 'circle-stroke-color': C.parchment, 'circle-stroke-width': 2.5 } });
  add({ id: 'marks-label', type: 'symbol', source: 'marks', layout: { 'text-field': ['get', 'which'], 'text-font': ['Noto Sans Medium'], 'text-size': 11, 'text-allow-overlap': true }, paint: { 'text-color': '#fff' } });
  add({ id: 'hover', type: 'circle', source: 'hover', paint: { 'circle-radius': 6, 'circle-color': C.forest, 'circle-stroke-color': C.parchment, 'circle-stroke-width': 2 } });
  add({ id: 'me-accuracy', type: 'fill', source: 'me', filter: ['==', ['get', 'part'], 'accuracy'], paint: { 'fill-color': C.gps, 'fill-opacity': 0.14 } });
  add({ id: 'me-heading', type: 'symbol', source: 'me', filter: ['all', ['==', ['get', 'part'], 'dot'], ['has', 'heading']], layout: { 'icon-image': 'ssm-arrow', 'icon-rotate': ['get', 'heading'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
  add({ id: 'me-dot', type: 'circle', source: 'me', filter: ['==', ['get', 'part'], 'dot'], paint: { 'circle-radius': 7, 'circle-color': C.gps, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5 } });

  // ---- trail network: your lines + the default trails saved with the trip ----------------
  const lines = fc.features.filter((f) => f.properties.kind === 'line');
  const lineName = new Map(lines.map((f) => [f.properties.id, f.properties.name || 'your line']));
  // Overlapping lines (yours among themselves, and yours over mapped trails) are merged for
  // routing, or the route flips between them every few metres.
  const drawn = mergeOverlaps(lines.map((f) => ({ id: f.properties.id, coords: f.geometry.coordinates })));
  for (const l of drawn) lineName.set(l.id, lineName.get(l.base));
  // Settings › "Route on": your lines + trails (default), your lines only, or trails only.
  const routeOn = network.length ? prefs().routeOn || 'both' : 'drawn';
  const routeNet = routeOn === 'drawn' ? [] : routeOn === 'trails' ? network : trimNetwork(network, drawn);
  for (const l of routeNet) lineName.set(l.id, trailLabel(l.props));
  const graph = buildGraph([...(routeOn === 'trails' ? [] : drawn), ...routeNet.map((l) => ({ id: l.id, coords: l.coords }))]);

  function selectLine(id) {
    for (const l of ['trip-line-selected-casing', 'trip-line-selected']) map.setFilter(l, ['==', ['get', 'id'], id]);
  }

  // ---- state & sheet ---------------------------------------------------------------------
  const state = { mode: 'browse', A: null, B: null, me: null, heading: null, follow: false, gps: false };
  const units = () => prefs().units;

  function showSheet(html) {
    sheet.innerHTML = `<button class="sheet-close" aria-label="Close">×</button>${html}`;
    sheet.classList.remove('hidden', 'mini');
    shown = null;
    sheet.querySelector('.sheet-close').onclick = closeSheet;
    placeFabs();
  }
  function placeFabs() {
    const fabs = shell.querySelector('.fabs');
    fabs.style.bottom = sheet.classList.contains('hidden') ? '' : `${sheet.offsetHeight + 12}px`;
  }
  // The sheet also changes height on rotation, minimising and content changes.
  const sheetSize = new ResizeObserver(() => placeFabs());
  sheetSize.observe(sheet);
  function closeSheet() {
    sheet.classList.add('hidden');
    shown = null;
    placeFabs();
    selectLine('');
    map.getSource('hover').setData(EMPTY);
    map.getSource('sel').setData(EMPTY);
    if (state.mode === 'route') exitRoute();
  }

  function statsHtml(coords) {
    const p = profile(coords);
    const pr = prefs();
    return {
      p,
      html: `
      <p class="mini-sum">${formatDistance(p.length, units())} · ↑ ${formatElevation(p.gain, units())} · ↓ ${formatElevation(p.loss, units())}</p>
      <div class="stats">
        <div><b>${formatDistance(p.length, units())}</b><span>distance</span></div>
        <div><b>↑ ${formatElevation(p.gain, units())}</b><span>gain</span></div>
        <div><b>↓ ${formatElevation(p.loss, units())}</b><span>loss</span></div>
      </div>
      <div class="stats">
        <div><b>${formatDuration(toblerTime(coords, pr.pace))}</b><span>Tobler${pr.pace !== 1 ? ` ×${pr.pace}` : ''}</span></div>
        <div><b>${formatDuration(naismithTime(coords, { flatKmh: pr.flatKmh, climbMPerH: pr.climbMPerH, langmuir: pr.langmuir }))}</b><span>Naismith</span></div>
        <div><b>${formatElevation(p.min, units())}–${formatElevation(p.max, units())}</b><span>range</span></div>
      </div>
      <canvas class="profile"></canvas>`,
    };
  }

  // The profile in the sheet. The minimized view keeps only the title, a one-line summary and the chart, so the
  // map stays in sight while a finger scrubs the dot along the path. The choice carries over to the next path.
  let shown = null; // { p, coords, idx, chart } for the profile in the open sheet
  let profileMini = false;
  function attachProfile(p, coords) {
    shown = { p, coords, idx: null, chart: null };
    const btn = h('<button class="sheet-mini"></button>');
    btn.onclick = () => {
      profileMini = !profileMini;
      showMini();
    };
    sheet.querySelector('.sheet-close').after(btn);
    showMini();
  }
  function showMini() {
    const btn = sheet.querySelector('.sheet-mini');
    sheet.classList.toggle('mini', profileMini);
    btn.textContent = profileMini ? '▴' : '▾';
    btn.setAttribute('aria-label', profileMini ? 'Show stats' : 'Minimize to profile');
    sheet.scrollTop = 0;
    const s = shown;
    s.chart = drawProfile(sheet.querySelector('canvas.profile'), s.p, units(), (i) => {
      s.idx = i;
      map.getSource('hover').setData(i == null ? EMPTY : { type: 'Feature', geometry: { type: 'Point', coordinates: s.coords[i] }, properties: {} });
      if (i != null) keepInView(s.coords[i]);
    });
    if (s.idx != null) s.chart?.render(s.idx);
    placeFabs();
  }
  // Pan just enough to keep the dot in the part of the map the sheet and top bar don't cover.
  function keepInView(c) {
    const pt = map.project(c);
    const el = map.getContainer();
    const top = shell.querySelector('.topbar').getBoundingClientRect().bottom + 16;
    const bottom = el.clientHeight - sheet.offsetHeight - 16;
    if (pt.x >= 16 && pt.x <= el.clientWidth - 16 && pt.y >= top && pt.y <= bottom) return;
    map.easeTo({ center: c, offset: [0, (top - sheet.offsetHeight) / 2], duration: 250 });
  }

  function showLine(f) {
    selectLine(f.properties.id);
    const coords = f.geometry.coordinates;
    const { p, html } = statsHtml(coords);
    showSheet(`<h3>${esc(f.properties.name || 'Path')}</h3>${f.properties.description ? `<p class="desc">${esc(f.properties.description)}</p>` : ''}${html}
      <div class="row"><button class="btn" data-x="reverse">Reverse direction</button></div>`);
    attachProfile(p, coords);
    sheet.querySelector('[data-x=reverse]').onclick = () => {
      showLine({ ...f, geometry: { ...f.geometry, coordinates: coords.slice().reverse() } });
    };
  }

  // A default trail (from the trip's trail layer): name, source, and the same stats as a line.
  function showTrail(l) {
    selectLine('');
    map.getSource('sel').setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: l.coords }, properties: {} });
    const p = l.props;
    const bits = [
      p.route && p.route !== p.name ? `Part of ${esc(p.route)}` : '',
      p.ref ? `Trail ${esc(p.ref)}` : '',
      p.kind && p.kind !== 'path' ? esc(p.kind) : '',
      p.sac ? `difficulty ${esc(p.sac.replace(/_/g, ' '))}` : p.class ? `trail class ${esc(p.class)}` : '',
      SOURCE_LABEL[p.src] || '',
    ].filter(Boolean);
    const coords = l.coords;
    const { p: prof, html } = statsHtml(coords);
    showSheet(`<h3>${esc(trailLabel(p))}</h3><p class="muted">${bits.join(' · ')}</p>${html}
      <div class="row"><button class="btn" data-x="reverse">Reverse direction</button></div>`);
    attachProfile(prof, coords);
    sheet.querySelector('[data-x=reverse]').onclick = () => showTrail({ ...l, coords: coords.slice().reverse() });
  }

  // Network line under a tap: the tile feature id ties it to its pieces; pick the nearest one.
  function trailAt(feature, lngLat) {
    const fid = `t${feature.id}-`;
    const p = [lngLat.lng, lngLat.lat];
    let best = null;
    for (const l of network) {
      if (!l.id.startsWith(fid)) continue;
      for (const c of l.coords) {
        const d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2;
        if (!best || d < best.d) best = { l, d };
      }
    }
    return best?.l;
  }

  function showPoint(f) {
    const c = f.geometry.coordinates;
    showSheet(`<h3>${esc(f.properties.name || 'Waypoint')}</h3>
      ${f.properties.description ? `<p class="desc">${esc(f.properties.description)}</p>` : ''}
      <p class="muted">Elevation ${formatElevation(c[2], units())} · ${c[1].toFixed(5)}, ${c[0].toFixed(5)}</p>
      <div class="row">
        <button class="btn" data-x="from">Route from here</button>
        <button class="btn" data-x="to">Route to here</button>
        <button class="btn primary" data-x="me" ${state.me ? '' : 'disabled'}>From my location</button>
      </div>
      <div class="row"><button class="btn small" data-x="edit">Edit</button><button class="btn small" data-x="del">Delete</button></div>`);
    sheet.querySelector('[data-x=edit]').onclick = () => pinForm(f);
    sheet.querySelector('[data-x=del]').onclick = async (ev) => {
      const btn = ev.currentTarget;
      if (!btn.dataset.confirm) {
        btn.dataset.confirm = '1';
        btn.textContent = 'Tap again to delete';
        btn.classList.add('danger');
        return;
      }
      fc.features.splice(fc.features.indexOf(f), 1);
      closeSheet();
      await savePoints().catch((e) => toast(`Couldn’t save: ${e.message}`));
    };
    sheet.querySelector('[data-x=from]').onclick = () => startRoute({ A: c });
    sheet.querySelector('[data-x=to]').onclick = () => startRoute({ B: c });
    sheet.querySelector('[data-x=me]').onclick = () => startRoute({ A: state.me, B: c });
  }

  // ---- pins: long-press the map to drop a named pin; tap a pin to edit or delete it -------
  async function savePoints() {
    map.getSource('trip').setData(fc);
    meta.counts = { ...(meta.counts || {}), point: fc.features.filter((x) => x.properties.kind === 'point').length };
    await writeJSON(id, 'trip.json', data);
    await writeJSON(id, 'meta.json', meta);
  }
  const pointAt = (c) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: c } });
  /** Form for a new pin at lonLat, or for editing an existing waypoint f. */
  function pinForm(f, lonLat) {
    let at = f ? f.geometry.coordinates : lonLat;
    showSheet(`<h3>${f ? 'Edit waypoint' : 'New pin'}</h3>
      <form class="pin">
        <label>Name <input name="name" type="text" maxlength="60" placeholder="Pin" value="${esc(f?.properties.name || '')}"></label>
        <label>Note <span class="muted small count"></span>
          <textarea name="description" rows="2" maxlength="${DESC_MAX}">${esc(f?.properties.description || '')}</textarea></label>
        <div class="row">
          ${!f && state.me ? '<button type="button" class="btn small" data-x="here">Put it at my location</button>' : ''}
        </div>
        <div class="row end"><button type="button" class="btn" data-x="cancel">Cancel</button><button class="btn primary">Save</button></div>
      </form>`);
    map.getSource('hover').setData(pointAt(at));
    const form = sheet.querySelector('form.pin');
    const count = () => (form.querySelector('.count').textContent = `${form.description.value.length}/${DESC_MAX}`);
    form.description.oninput = count;
    count();
    form.querySelector('[data-x=cancel]').onclick = closeSheet;
    const here = form.querySelector('[data-x=here]');
    if (here) here.onclick = () => {
      at = state.me;
      map.getSource('hover').setData(pointAt(at));
      map.easeTo({ center: at });
      here.disabled = true;
    };
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const name = form.name.value.trim();
      const description = form.description.value.trim().slice(0, Math.max(DESC_MAX, f?.properties.description?.length || 0));
      if (f) Object.assign(f.properties, { name, description });
      else {
        const c = [at[0], at[1]];
        const ele = sampler ? await sampler.elevation(c[0], c[1]).catch(() => null) : null;
        if (ele != null) c.push(ele);
        fc.features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: { id: `p${Date.now().toString(36)}`, kind: 'point', name, description, color: '#d9381e', width: 3 } });
      }
      closeSheet();
      try {
        await savePoints();
        toast(f ? 'Waypoint saved' : 'Pin saved');
      } catch (e) {
        toast(`Couldn’t save: ${e.message}`);
      }
    };
    if (!f) form.name.focus();
  }
  // Long-press (touch) or right-click (mouse) drops a pin.
  let pressedAt = 0;
  const dropPin = (ll) => {
    if (Date.now() - pressedAt < 1000) return; // touch and contextmenu can both fire
    pressedAt = Date.now();
    pinForm(null, ll);
  };
  {
    const box = map.getCanvasContainer();
    map.getCanvas().style.webkitTouchCallout = 'none';
    let lp = null;
    const cancel = () => {
      clearTimeout(lp?.t);
      lp = null;
    };
    box.addEventListener('touchstart', (ev) => {
      cancel();
      if (ev.touches.length !== 1) return;
      const r = box.getBoundingClientRect();
      const p = [ev.touches[0].clientX - r.left, ev.touches[0].clientY - r.top];
      lp = { p, t: setTimeout(() => {
        const ll = map.unproject(p);
        lp = null;
        navigator.vibrate?.(15);
        dropPin([ll.lng, ll.lat]);
      }, 550) };
    }, { passive: true });
    box.addEventListener('touchmove', (ev) => {
      const r = box.getBoundingClientRect();
      const t = ev.touches[0];
      if (lp && (ev.touches.length !== 1 || Math.hypot(t.clientX - r.left - lp.p[0], t.clientY - r.top - lp.p[1]) > 10)) cancel();
    }, { passive: true });
    box.addEventListener('touchend', cancel, { passive: true });
    box.addEventListener('touchcancel', cancel, { passive: true });
    map.on('contextmenu', (e) => dropPin([e.lngLat.lng, e.lngLat.lat]));
  }

  // ---- routing ---------------------------------------------------------------------------
  // A route goes A -> stop 1 -> stop 2 -> ... -> B. Stops force a particular way when there are
  // several, and give a time for each leg. Points are snapToGraph() results.
  state.stops = [];
  const routePoints = () => [state.A, ...state.stops, state.B].filter(Boolean);
  const stopLabel = (i, n) => (i === 0 ? 'A' : i === n - 1 ? 'B' : String(i));

  function renderMarks() {
    const pts = [state.A, ...state.stops, state.B];
    const n = pts.length;
    const feats = pts
      .map((p, i) => p && { type: 'Feature', geometry: { type: 'Point', coordinates: p.coord }, properties: { which: stopLabel(i, n) } })
      .filter(Boolean);
    map.getSource('marks').setData({ type: 'FeatureCollection', features: feats });
  }

  function setMark(which, lonLat) {
    state[which] = lonLat ? snapToGraph(graph, lonLat) : null;
    renderMarks();
  }

  function addStop(lonLat) {
    const P = snapToGraph(graph, lonLat);
    if (!P) return;
    const pts = [state.A, ...state.stops, state.B];
    state.stops.splice(bestInsertion(graph, pts, P) - 1, 0, P);
    renderMarks();
  }

  function startRoute({ A, B } = {}) {
    if (!graph.edges.length) {
      showSheet('<h3>Route</h3><p>This trip has no lines or trails to route along. Import paths from CalTopo, or save the trip with Trails ticked.</p>');
      return;
    }
    state.mode = 'route';
    setPressed(shell.querySelector('[data-act=route]'), 'on', true);
    selectLine('');
    state.stops = [];
    setMark('A', A || null);
    setMark('B', B || null);
    updateRoute();
  }

  function exitRoute() {
    state.mode = 'browse';
    setPressed(shell.querySelector('[data-act=route]'), 'on', false);
    state.stops = [];
    setMark('A', null);
    setMark('B', null);
    map.getSource('route').setData(EMPTY);
  }

  function routeControls() {
    return `<div class="row">
      <button class="btn" data-x="meA" ${state.me ? '' : 'disabled'}>Start at my location</button>
      <button class="btn" data-x="swap">Reverse</button>
      ${state.stops.length ? '<button class="btn" data-x="unstop">Remove stops</button>' : ''}
      <button class="btn" data-x="clear">Clear</button>
    </div>`;
  }

  function updateRoute() {
    const far = (s) => (s && s.dist > 150 ? ` <span class="warn">(${formatDistance(s.dist, units())} from the nearest trail)</span>` : '');
    const pts = routePoints();
    const n = pts.length;
    if (!state.A || !state.B) {
      map.getSource('route').setData(EMPTY);
      showSheet(`<h3>Route on ${{ both: 'your lines and trails', drawn: 'your lines', trails: 'mapped trails' }[routeOn]}</h3>
        <p>${!state.A ? 'Tap the map to set the <b>start</b> (A).' : `Start set${far(state.A)}. Tap to set the <b>end</b> (B).`}</p>${routeControls()}`);
    } else {
      const r = routeVia(graph, pts);
      if (r.failed != null) {
        map.getSource('route').setData(EMPTY);
        const leg = `${stopLabel(r.failed, n)} and ${stopLabel(r.failed + 1, n)}`;
        showSheet(`<h3>No connection</h3><p>${n > 2 ? leg : 'These points'} are on trails that don't connect${network.length ? ' inside the saved area' : ' in the imported map'}.</p>${routeControls()}`);
      } else {
        map.getSource('route').setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: r.coords }, properties: {} });
        const { p, html } = statsHtml(r.coords);
        const via = viaNames(r.legs, (l) => lineName.get(l));
        const viaHtml = via.length ? `<p class="via">Via ${via.map((n) => `<b>${esc(n)}</b>`).join(' → ')}</p>` : '';
        const farHtml = pts.some((x) => x.dist > 150) ? `<p>${pts.map((x, i) => (far(x) ? `${stopLabel(i, n)}${far(x)}` : '')).filter(Boolean).join(' ')}</p>` : '';
        const pace = prefs().pace;
        const legsHtml = n > 2
          ? `<table class="legs">${r.parts.map((part, i) => {
              const pp = profile(part.coords);
              return `<tr><th>${stopLabel(i, n)} → ${stopLabel(i + 1, n)}</th><td>${formatDistance(pp.length, units())}</td><td>↑ ${formatElevation(pp.gain, units())}</td><td>${formatDuration(toblerTime(part.coords, pace))}</td></tr>`;
            }).join('')}</table>`
          : '';
        showSheet(`<h3>${pts.map((_, i) => stopLabel(i, n)).join(' → ')} on trails</h3>${farHtml}${viaHtml}${legsHtml}${html}
          <p class="muted">Tap the map to add a stop; tap a numbered stop to remove it.</p>${routeControls()}`);
        attachProfile(p, r.coords);
      }
    }
    const q = (s) => sheet.querySelector(s);
    q('[data-x=meA]').onclick = () => {
      setMark('A', state.me);
      updateRoute();
    };
    q('[data-x=swap]').onclick = () => {
      const a = state.A?.coord;
      const b = state.B?.coord;
      state.stops.reverse();
      setMark('A', b || null);
      setMark('B', a || null);
      updateRoute();
    };
    const un = q('[data-x=unstop]');
    if (un)
      un.onclick = () => {
        state.stops = [];
        renderMarks();
        updateRoute();
      };
    q('[data-x=clear]').onclick = () => {
      state.stops = [];
      setMark('A', null);
      setMark('B', null);
      updateRoute();
    };
  }

  // In route mode a tap on (or right next to) a waypoint uses the waypoint's exact spot.
  function tapTarget(e) {
    const box = [
      [e.point.x - 14, e.point.y - 14],
      [e.point.x + 14, e.point.y + 14],
    ];
    const mark = map.queryRenderedFeatures(box, { layers: ['marks'] })[0];
    if (mark) return { mark: mark.properties.which };
    const pt = map.queryRenderedFeatures(box, { layers: ['trip-points'] })[0];
    if (pt) return { ll: fc.features.find((f) => f.properties.id === pt.properties.id)?.geometry.coordinates };
    return { ll: [e.lngLat.lng, e.lngLat.lat] };
  }

  // ---- map interaction -------------------------------------------------------------------
  map.on('click', (e) => {
    if (Date.now() - pressedAt < 700) return; // the tap that ended a long-press
    if (state.mode === 'route') {
      const t = tapTarget(e);
      if (t.mark && /^\d+$/.test(t.mark)) {
        state.stops.splice(Number(t.mark) - 1, 1); // tap a stop to remove it
        renderMarks();
      } else if (t.mark) {
        return; // A or B: leave as is
      } else if (!state.A) setMark('A', t.ll);
      else if (!state.B) setMark('B', t.ll);
      else addStop(t.ll);
      updateRoute();
      return;
    }
    const box = [
      [e.point.x - 12, e.point.y - 12],
      [e.point.x + 12, e.point.y + 12],
    ];
    const pt = map.queryRenderedFeatures(box, { layers: ['trip-points'] })[0];
    if (pt) return showPoint(fc.features.find((f) => f.properties.id === pt.properties.id));
    const ln = map.queryRenderedFeatures(box, { layers: ['trip-line'] })[0];
    if (ln) return showLine(fc.features.find((f) => f.properties.id === ln.properties.id));
    if (trails) {
      const tf = map.queryRenderedFeatures(box, { layers: ['trails-line', 'trails-route-halo'] })[0];
      const l = tf && trailAt(tf, e.lngLat);
      if (l) return showTrail(l);
    }
    closeSheet();
  });
  for (const l of ['trip-points', 'trip-line', ...(trails ? ['trails-line'] : [])]) {
    map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', l, () => (map.getCanvas().style.cursor = ''));
  }
  map.on('dragstart', () => {
    if (state.follow) {
      state.follow = false;
      setPressed(shell.querySelector('[data-act=locate]'), 'follow', false);
    }
  });

  // ---- GPS: only while the app is on screen ----------------------------------------------
  let watchId = null;
  let disposed = false;
  const startGps = () => {
    if (watchId != null || !('geolocation' in navigator)) return;
    watchId = navigator.geolocation.watchPosition(onPosition, onGpsError, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
  };
  const stopGps = () => {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
  };
  async function onPosition(pos) {
    const c = [pos.coords.longitude, pos.coords.latitude];
    const ele = sampler ? await sampler.elevation(c[0], c[1]) : null;
    if (disposed) return; // a fix that was in flight when the trip closed
    state.me = ele != null ? [...c, ele] : c;
    state.accuracy = pos.coords.accuracy;
    renderMe();
    timer.onPosition(state.me);
    if (state.follow) map.easeTo({ center: c, duration: 500 });
    shell.querySelector('[data-act=locate]').classList.add('on');
  }
  function onGpsError(err) {
    // A denied watch is dead: forget it, so the next tap on locate (after the person allows
    // location in Settings) starts a new one instead of doing nothing.
    if (err.code === 1) stopGps();
    toast(err.code === 1 ? `Location permission denied. ${locationHelp()}` : 'Waiting for GPS…');
  }
  function renderMe() {
    if (!state.me) return;
    const dotProps = { part: 'dot' };
    if (state.heading != null) dotProps.heading = state.heading;
    map.getSource('me').setData({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [circleRing(state.me, state.accuracy || 10)] }, properties: { part: 'accuracy' } },
        { type: 'Feature', geometry: { type: 'Point', coordinates: state.me }, properties: dotProps },
      ],
    });
  }
  const onVisibility = () => {
    if (document.visibilityState === 'visible' && state.gps) startGps();
    else stopGps();
  };
  document.addEventListener('visibilitychange', onVisibility);
  if (tripSetting(id, 'gps', false)) {
    state.gps = true;
    startGps();
  }

  shell.querySelector('[data-act=locate]').onclick = (ev) => {
    state.gps = true;
    setTripSetting(id, 'gps', true);
    startGps();
    state.follow = !state.follow;
    setPressed(ev.currentTarget, 'follow', state.follow);
    if (state.follow && state.me) map.easeTo({ center: state.me, zoom: Math.max(map.getZoom(), 14) });
    else if (!state.me) toast('Finding your location…');
  };

  // ---- compass: iOS asks for permission, and only from a tap -----------------------------
  // iOS gives webkitCompassHeading; Chrome/Edge/Samsung on Android give deviceorientationabsolute
  // (alpha counter-clockwise from north); Firefox gives deviceorientation with absolute=true.
  // Both are measured for the device held upright, so add the screen rotation in landscape.
  // Laptops and desktops have no compass: no event arrives, so say so and turn it back off.
  let compassOn = false;
  let compassSeen = false;
  let compassCheck = null;
  const screenAngle = () => screen.orientation?.angle ?? (typeof window.orientation === 'number' ? window.orientation : 0);
  const onOrientation = (e) => {
    let hd = null;
    if (typeof e.webkitCompassHeading === 'number' && e.webkitCompassHeading >= 0) hd = e.webkitCompassHeading;
    else if (e.absolute && e.alpha != null) hd = 360 - e.alpha;
    if (hd == null) return;
    compassSeen = true;
    const heading = Math.round((((hd + screenAngle()) % 360) + 360) % 360);
    if (heading === state.heading) return;
    state.heading = heading;
    // Orientation events come at up to 60 Hz: redraw the GPS layer at most once per frame.
    meFrame ||= requestAnimationFrame(() => {
      meFrame = 0;
      if (!disposed) renderMe();
    });
  };
  let meFrame = 0;
  const stopCompass = () => {
    compassOn = false;
    clearTimeout(compassCheck);
    window.removeEventListener('deviceorientation', onOrientation);
    window.removeEventListener('deviceorientationabsolute', onOrientation);
    state.heading = null;
    renderMe();
    setPressed(shell.querySelector('[data-act=compass]'), 'on', false);
  };
  shell.querySelector('[data-act=compass]').onclick = async (ev) => {
    const btn = ev.currentTarget;
    if (compassOn) return stopCompass();
    if (typeof DeviceOrientationEvent === 'undefined') return toast('This device has no compass.');
    try {
      if (typeof DeviceOrientationEvent.requestPermission === 'function') {
        // Safari answers granted/denied; newer Chrome has this too and can answer 'prompt' when
        // it shows no dialog. Only a clear 'denied' stops here; no readings is caught below.
        const res = await DeviceOrientationEvent.requestPermission();
        if (res === 'denied') throw new Error('denied');
      }
    } catch {
      return toast('Compass permission was not granted.');
    }
    // Android fires both events; listen to the absolute one when it exists so the relative one
    // (absolute=false, ignored above anyway) costs nothing.
    window.addEventListener('ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation', onOrientation);
    compassOn = true;
    compassSeen = false;
    setPressed(btn, 'on', true);
    if (!state.gps) shell.querySelector('[data-act=locate]').click();
    compassCheck = setTimeout(() => {
      if (compassOn && !compassSeen) {
        stopCompass();
        toast('No compass reading from this device.');
      }
    }, 3000);
  };

  // ---- pacing timer ----------------------------------------------------------------------
  const timer = pacingTimer({
    id,
    chip: shell.querySelector('.timer-chip'),
    showSheet: (html) => {
      if (state.mode === 'route') exitRoute();
      selectLine('');
      showSheet(html);
    },
    isOpen: () => !sheet.classList.contains('hidden'),
    getMe: () => state.me,
    ensureGps: () => {
      if (state.gps) return;
      state.gps = true;
      setTripSetting(id, 'gps', true);
      startGps();
    },
    routeBetween: (a, b) => {
      const A = snapToGraph(graph, a);
      const B = snapToGraph(graph, b);
      const r = A && B && route(graph, A, B);
      return r && { length: r.length, seconds: r.seconds, far: Math.max(A.dist, B.dist) };
    },
    prefs,
    setPace: (pace) => {
      const p = { ...prefs(), pace };
      setTripSetting(id, 'prefs', p);
      localStorage.setItem('ssm:personal-defaults', JSON.stringify(p));
    },
    units,
  });
  shell.querySelector('[data-act=timer]').onclick = () => timer.open();

  shell.querySelector('[data-act=route]').onclick = () => {
    if (state.mode === 'route') closeSheet();
    else startRoute({});
  };

  shell.querySelector('[data-act=share]').onclick = async () => {
    const { openShareDialog } = await import('./share-dialog.js');
    openShareDialog(meta, fc.features).catch((e) => toast(`Couldn’t prepare the share: ${e.message}`));
  };

  shell.querySelector('[data-act=settings]').onclick = () =>
    openSettings({
      trip: meta,
      prefs: prefs(),
      onSave: (p) => {
        setTripSetting(id, 'prefs', p);
        location.reload();
      },
    });

  function toast(msg) {
    let t = document.querySelector('.toast');
    if (!t) document.body.append((t = h('<div class="toast"></div>')));
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 3500);
  }

  return () => {
    disposed = true;
    document.documentElement.classList.remove('on-map');
    stopGps();
    cancelAnimationFrame(meFrame);
    sheetSize.disconnect();
    if (window.__ssmMap === map) delete window.__ssmMap;
    timer.dispose();
    document.removeEventListener('visibilitychange', onVisibility);
    clearTimeout(compassCheck);
    window.removeEventListener('deviceorientation', onOrientation);
    window.removeEventListener('deviceorientationabsolute', onOrientation);
    map.remove();
  };
}

/** Toggle button state: the look (class) and what screen readers hear (aria-pressed) together. */
function setPressed(btn, cls, on) {
  btn.classList.toggle(cls, on);
  btn.setAttribute('aria-pressed', String(on));
}

function addArrowImage(map) {
  const s = 48;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(47, 111, 208, 0.85)';
  ctx.beginPath();
  ctx.moveTo(s / 2, 2);
  ctx.lineTo(s / 2 + 9, s / 2 - 4);
  ctx.lineTo(s / 2 - 9, s / 2 - 4);
  ctx.closePath();
  ctx.fill();
  map.addImage('ssm-arrow', ctx.getImageData(0, 0, s, s), { pixelRatio: 2 });
}
