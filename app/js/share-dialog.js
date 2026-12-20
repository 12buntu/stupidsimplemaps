// "Share this trip" dialog: a link that carries the trip (no upload anywhere), or a GeoJSON file.

import { h, esc, formatBytes } from './ui.js';
import { shareLink, tripToGeoJSON, LONG_LINK, DESC_MAX } from './share.js';

const appBase = () => location.href.split('#')[0];

export async function openShareDialog(meta, features) {
  // Built before any button is tapped: iOS only opens the share sheet straight from a tap.
  // Links need CompressionStream (Safari 16.4+); without it the file still works.
  const link = await shareLink(meta, features, appBase()).catch((e) => {
    console.warn('No share link', e);
    return null;
  });
  const fileName = `${meta.name.replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '-') || 'trip'}.geojson`;
  const file = new File([JSON.stringify(tripToGeoJSON(meta, features))], fileName, { type: 'application/geo+json' });
  const canShare = !!navigator.share;
  const canShareFile = !!navigator.canShare?.({ files: [file] });
  const long = link && link.length > LONG_LINK;
  const cutNotes = features.some((f) => (f.properties?.description || '').length > DESC_MAX);

  const dlg = h(`
    <dialog class="settings share">
      <form method="dialog">
        <h3>Share “${esc(meta.name)}”</h3>
        ${link ? `
        <p>The link opens this app with your lines and waypoints. Whoever opens it downloads the same map area themselves. Nothing is uploaded anywhere: the trip is inside the link.</p>
        <p class="muted small">Link: ${link.length.toLocaleString()} characters.${long ? ' <span class="warn">That’s long: some apps may cut it off. If it doesn’t open, send the file instead.</span>' : ''}${cutNotes ? ` Notes longer than ${DESC_MAX} characters are shortened in the link; the file keeps them whole.` : ''}</p>
        <div class="row">
          ${canShare ? '<button type="button" class="btn primary" data-x="share">Share link…</button>' : ''}
          <button type="button" class="btn${canShare ? '' : ' primary'}" data-x="copy">Copy link</button>
        </div>` : '<p class="warn">This browser can’t make share links (it needs a newer version). You can still send the trip as a file.</p>'}
        <p class="muted small">Or send a GeoJSON file (${formatBytes(file.size)}, full detail). It opens in CalTopo, QGIS or geojson.io, and in this app under <b>New trip</b>.</p>
        <div class="row"><button type="button" class="btn" data-x="file">${canShareFile ? 'Share GeoJSON file…' : 'Download GeoJSON file'}</button></div>
        <p class="status muted small" role="status"></p>
        <div class="row end"><button class="btn">Done</button></div>
      </form>
    </dialog>`);
  document.body.append(dlg);
  const status = (msg) => (dlg.querySelector('.status').textContent = msg);
  const notCancelled = (e) => e?.name !== 'AbortError';

  dlg.querySelector('[data-x=share]')?.addEventListener('click', () =>
    navigator.share({ title: meta.name, url: link }).catch((e) => notCancelled(e) && status(`Couldn’t open the share sheet: ${e.message}`)));
  if (link) dlg.querySelector('[data-x=copy]').onclick = () =>
    navigator.clipboard.writeText(link).then(() => status('Link copied.'), (e) => status(`Couldn’t copy: ${e.message}`));
  dlg.querySelector('[data-x=file]').onclick = () => {
    if (canShareFile) {
      navigator.share({ files: [file], title: meta.name }).catch((e) => notCancelled(e) && status(`Couldn’t share the file: ${e.message}`));
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = fileName;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  return dlg;
}
