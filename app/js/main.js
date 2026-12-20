// App entry: routing between the trip list, the importer and a trip's map.
import { listTrips, deleteTrip, sweepIncomplete } from './opfs.js';
import { h, esc, formatBytes } from './ui.js';
import { loadConfig } from './sources.js';
import { tagRoot, lockPageZoom, isTouchFirst, isStandalone, separateAppStorage, canPromptInstall, promptInstall, onInstallChange, installSteps } from './platform.js';

tagRoot();
lockPageZoom();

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

// Opening a trip: phones and tablets go to the trip's map (the navigator), with Edit for the planner;
// computers go to the planner, with Preview for the map.
const navHref = (id) => `#/trip/${encodeURIComponent(id)}`;
const planHref = (id) => `plan/#trip=${encodeURIComponent(id)}`;

// Once per launch: storage left behind by saves that were killed (app closed mid-download).
let swept = null;

async function renderList() {
  document.title = 'Stupid Simple Maps';
  await (swept ||= sweepIncomplete().catch(() => {}));
  const trips = await listTrips();
  const est = await navigator.storage.estimate?.().catch(() => null);
  const persisted = await navigator.storage.persisted?.().catch(() => false);
  root.innerHTML = '';
  const page = h(`
    <div class="page">
      <header><h2>Stupid Simple Maps</h2></header>
      ${installHint()}
      <ul class="trips">
        ${trips.map((t) => `
          <li data-id="${esc(t.id)}">
            ${t.broken
              ? `<div class="broken"><b>${esc(t.name)}</b><span>Did not finish saving</span></div>`
              : `<a href="${isTouchFirst ? navHref(t.id) : planHref(t.id)}">
              <b>${esc(t.name)}</b>
              <span>${t.counts?.line ?? 0} lines · ${t.counts?.point ?? 0} waypoints · ${formatBytes(t.bytes)} · ${new Date(t.createdAt).toLocaleDateString()}</span>
            </a>`}
            ${t.broken ? '' : isTouchFirst
              ? `<a class="btn small" href="${planHref(t.id)}" aria-label="Edit in the trip planner">Edit</a>`
              : `<a class="btn small" href="${navHref(t.id)}" aria-label="Preview the trip as it looks on a phone">Preview</a>`}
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
  page.querySelector('[data-x=install]')?.addEventListener('click', async () => {
    if (await promptInstall()) renderList();
  });
  page.querySelectorAll('[data-x=del]').forEach((btn) => {
    btn.onclick = async () => {
      if (btn.dataset.confirm) {
        await deleteTrip(btn.closest('li').dataset.id);
        renderList();
      } else {
        btn.dataset.confirm = '1';
        btn.textContent = 'Confirm delete';
        btn.classList.add('danger');
      }
    };
  });
  // Add shared trip: read the link from the clipboard (some browsers ask to allow Paste), or paste it by hand.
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

/**
 * Install advice for this browser. On iOS, browser and Home Screen app keep separate trips, so
 * installing first matters; elsewhere the installed app shares the browser's trips.
 */
function installHint() {
  if (isStandalone()) return '';
  if (separateAppStorage)
    return `
      <div class="hint install">
        <p><b>Install the app first.</b> It works offline from your Home Screen like a normal app, no App Store needed:</p>
        <ol>
          ${installSteps()}
          <li>Add your trips there: <b>New trip</b> for a CalTopo file, or <b>Add shared trip</b> after copying a link someone sent you.</li>
        </ol>
        <p class="muted small">Why: on iPhone and iPad the browser and the installed app keep separate trips, so trips you save here won’t show up in the app. The installed app also keeps them more reliably; the browser may clear a site’s data after a few weeks without a visit.</p>
      </div>`;
  if (canPromptInstall())
    return `
      <div class="hint install row">
        <p><b>Install the app</b> for its own icon and a full-screen map. Trips you save here show up there too.</p>
        <button class="btn primary" data-x="install">Install</button>
      </div>`;
  const steps = installSteps();
  return steps
    ? `
      <div class="hint install">
        <p><b>Tip: install the app</b> for its own icon and a full-screen map. Trips you save here show up there too.</p>
        <ol>${steps}</ol>
      </div>`
    : '';
}
// The install prompt can arrive after the list is drawn: redraw it to offer the button.
onInstallChange(() => {
  if ((location.hash || '#/') === '#/') renderList();
});

window.addEventListener('hashchange', render);
navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator) {
  // A new version installs in the background and then waits: this page keeps the code it started
  // with (mixing old and new modules breaks things). Offer a button that switches and reloads.
  // Check for updates whenever the app comes back to the screen too (a Home Screen app is often
  // resumed, not relaunched).
  let switching = false;
  const hadController = !!navigator.serviceWorker.controller; // false on the very first visit
  const offerUpdate = (worker) => {
    if (!navigator.serviceWorker.controller || document.querySelector('.update-ready')) return;
    const b = document.createElement('button');
    b.className = 'update-ready';
    b.textContent = worker ? 'Update ready · tap to reload' : 'App updated · tap to reload';
    b.onclick = () => {
      if (!worker) return location.reload();
      b.disabled = true;
      switching = true;
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
      worker.postMessage('skipWaiting');
    };
    document.body.append(b);
  };
  // Switched from another tab: this one now runs on the new version's files, so reload soon.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (switching || !hadController) return;
    document.querySelector('.update-ready')?.remove();
    offerUpdate(null);
  });
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    if (reg.waiting) offerUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => w.state === 'installed' && offerUpdate(w));
    });
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && reg.update().catch(() => {}));
  }).catch((e) => console.warn('SW registration failed', e));
}
loadConfig().then(render);
