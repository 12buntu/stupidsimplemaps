// App entry: routing between the trip list, the importer and a trip's map.
import { listTrips, deleteTrip } from './opfs.js';
import { h, esc, formatBytes } from './ui.js';
import { loadConfig } from './sources.js';

const root = document.getElementById('app');
let cleanup = null;

async function render() {
  cleanup?.();
  cleanup = null;
  const hash = location.hash || '#/';
  try {
    if (hash.startsWith('#/trip/')) {
      const { openTrip } = await import('./mapview.js');
      cleanup = await openTrip(root, decodeURIComponent(hash.slice(7)));
    } else if (hash === '#/new') {
      const { openImporter } = await import('./importer.js');
      cleanup = await openImporter(root);
    } else if (hash.startsWith('#/s/')) {
      const { decodeRecipe, recipeToGeoJSON } = await import('./share.js');
      const geojson = recipeToGeoJSON(await decodeRecipe(hash.slice(4)));
      const { openImporter } = await import('./importer.js');
      cleanup = await openImporter(root, { geojson, link: location.href });
    } else {
      await renderList();
    }
  } catch (e) {
    console.error(e);
    root.innerHTML = '';
    root.append(h(`<div class="page"><header><a class="btn round" href="#/">‹</a><h2>Something went wrong</h2></header><p class="error">${esc(e.message)}</p></div>`));
  }
}

async function renderList() {
  document.title = 'Stupid Simple Maps';
  const trips = await listTrips();
  const est = await navigator.storage.estimate?.().catch(() => null);
  const persisted = await navigator.storage.persisted?.().catch(() => false);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  root.innerHTML = '';
  const page = h(`
    <div class="page">
      <header><h2>Stupid Simple Maps</h2></header>
      ${ios && !standalone ? `
      <div class="hint install">
        <p><b>Install the app first.</b> It works offline from your Home Screen like a normal app, no App Store needed:</p>
        <ol>
          <li>Tap Safari’s <b>Share</b> button (the square with an arrow; on iOS 26 it’s under <b>⋯</b> next to the address bar).</li>
          <li>Scroll down and tap <b>Add to Home Screen</b>. Leave <b>Open as Web App</b> on, then tap <b>Add</b>.</li>
          <li>Close Safari and open the <b>Maps</b> icon you just added to your Home Screen (not Apple Maps).</li>
          <li>Add your trips there: <b>New trip</b> for a CalTopo file, or <b>Add shared trip</b> after copying a link someone sent you.</li>
        </ol>
        <p class="muted small">Why: Safari and the installed app keep separate trips, so trips you save here won’t show up in the app. The installed app also keeps them more reliably; Safari may clear a site’s data after a few weeks without a visit.</p>
      </div>` : ''}
      <ul class="trips">
        ${trips.map((t) => `
          <li data-id="${esc(t.id)}">
            <a href="#/trip/${encodeURIComponent(t.id)}" class="${t.broken ? 'disabled' : ''}">
              <b>${esc(t.name)}</b>
              <span>${t.broken ? 'Did not finish saving' : `${t.counts?.line ?? 0} lines · ${t.counts?.point ?? 0} waypoints · ${formatBytes(t.bytes)} · ${new Date(t.createdAt).toLocaleDateString()}`}</span>
            </a>
            <button class="btn small" data-x="del" aria-label="Delete">Delete</button>
          </li>`).join('')}
      </ul>
      ${trips.length ? '' : `<p class="muted">No trips yet. Export a map from CalTopo as GeoJSON and tap <b>New trip</b>, or, if someone sent you a trip link, copy it and tap <b>Add shared trip</b>. Everything is saved on this device and works offline.</p>`}
      <div class="row"><a class="btn primary" href="#/new">+ New trip</a><button class="btn" data-x="paste">Add shared trip</button></div>
      <form class="paste hidden">
        <label>Paste a shared trip link <input name="link" type="text" inputmode="url" placeholder="https://…#/s/…" autocomplete="off"></label>
        <p class="error hidden"></p>
        <div class="row end"><button class="btn primary">Open</button></div>
      </form>
      <p class="small"><a href="plan/">Trip planner</a> <span class="muted">· draw a route along trails, then save it here or send it to a phone</span></p>
      <p class="muted small">${est ? `Using ${formatBytes(est.usage)} of ${formatBytes(est.quota)} available.` : ''} ${persisted ? 'Storage is persistent.' : 'Storage may be cleared by the system if space runs low.'}</p>
    </div>`);
  page.querySelectorAll('[data-x=del]').forEach((btn) => {
    btn.onclick = async () => {
      if (btn.dataset.confirm) {
        await deleteTrip(btn.closest('li').dataset.id);
        renderList();
      } else {
        btn.dataset.confirm = '1';
        btn.textContent = 'Tap again to delete';
        btn.classList.add('danger');
      }
    };
  });
  // Add shared trip: read the link from the clipboard (iOS asks to allow Paste), or paste it by hand.
  const form = page.querySelector('form.paste');
  const err = form.querySelector('.error');
  const openShared = async (text) => {
    const { findPayload } = await import('./share.js');
    const payload = findPayload(text);
    if (payload) location.hash = `#/s/${payload}`;
    return !!payload;
  };
  page.querySelector('[data-x=paste]').onclick = async () => {
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch {
      /* not allowed or not supported: fall back to the field */
    }
    if (await openShared(text)) return;
    form.classList.remove('hidden');
    err.textContent = text ? 'The clipboard doesn’t hold a trip link. Paste it below.' : '';
    err.classList.toggle('hidden', !text);
    form.link.focus();
  };
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    if (await openShared(form.link.value)) return;
    err.textContent = 'That isn’t a trip link. It should contain “#/s/”.';
    err.classList.remove('hidden');
  };
  root.append(page);
}

window.addEventListener('hashchange', render);
navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator) {
  // A new version installs in the background and takes over at once, but this page keeps running
  // the code it started with: offer a reload. Check for updates whenever the app comes back to
  // the screen too (a Home Screen app is often resumed, not relaunched).
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || document.querySelector('.update-ready')) return;
    const b = document.createElement('button');
    b.className = 'update-ready';
    b.textContent = 'App updated · tap to reload';
    b.onclick = () => location.reload();
    document.body.append(b);
  });
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && reg.update().catch(() => {}));
  }).catch((e) => console.warn('SW registration failed', e));
}
loadConfig().then(render);
