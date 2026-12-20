// What this device and browser can do. Prefer feature checks; the few user-agent checks left are
// for behavior no API reports (install steps, iOS keeping browser and Home Screen data apart).

const ua = navigator.userAgent;

/** iPhone/iPad, any browser (they all run WebKit). iPadOS reports itself as a Mac with touch. */
export const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
export const isAndroid = /Android/.test(ua);
/** Has a touch screen and no fine pointer: phones and tablets. */
export const isTouchFirst = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;

export const isStandalone = () =>
  matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;

/**
 * On iOS the Home Screen app and the browser keep separate storage, so a trip saved in Safari is
 * not in the app. Android and desktop browsers share storage with the installed app.
 */
export const separateAppStorage = isIOS;

// Chromium (Android, desktop Chrome/Edge, Samsung Internet) offers a real install prompt; it can
// fire before any page renders, so catch it as soon as this module loads.
let deferredPrompt = null;
const installListeners = new Set();
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  installListeners.forEach((f) => f());
});
window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  installListeners.forEach((f) => f());
});
export const canPromptInstall = () => !!deferredPrompt;
export function onInstallChange(f) {
  installListeners.add(f);
  return () => installListeners.delete(f);
}
export async function promptInstall() {
  if (!deferredPrompt) return false;
  const e = deferredPrompt;
  deferredPrompt = null;
  await e.prompt();
  const { outcome } = await e.userChoice;
  return outcome === 'accepted';
}

/** Install steps for browsers without a prompt, or '' when there is nothing useful to say. */
export function installSteps() {
  if (isIOS)
    return `<li>Tap the browser’s <b>Share</b> button (the square with an arrow; in Safari on iOS 26 it’s under <b>⋯</b> next to the address bar).</li>
      <li>Tap <b>Add to Home Screen</b>. Leave <b>Open as Web App</b> on, then tap <b>Add</b>.</li>
      <li>Close the browser and open the <b>Stupid Simple Maps</b> icon on your Home Screen.</li>`;
  if (isAndroid)
    return `<li>Open the browser menu (<b>⋮</b>) and tap <b>Install app</b> or <b>Add to Home screen</b>.</li>
      <li>Open the <b>Stupid Simple Maps</b> icon from your Home screen or app drawer.</li>`;
  return '';
}

/**
 * Stop the whole page from zooming on touch screens (pinch and double-tap): the map has its own
 * zoom, and a zoomed interface hides the buttons. Text stays at the system text size.
 */
export function lockPageZoom() {
  // Safari's own pinch events: ignored by everything else. Pinches on the map canvas still reach
  // MapLibre, which reads touch events, not these.
  const stop = (e) => e.preventDefault();
  for (const t of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(t, stop, { passive: false });
  // Two-finger touches outside the map: block the browser's pinch zoom (iOS ignores user-scalable).
  document.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 1 && !e.target.closest?.('.maplibregl-canvas-container, canvas.profile')) e.preventDefault();
    },
    { passive: false },
  );
}

/** Mark the root element so CSS can adapt: html.ios, html.android, html.standalone, html.touch. */
export function tagRoot() {
  const c = document.documentElement.classList;
  c.toggle('ios', isIOS);
  c.toggle('android', isAndroid);
  c.toggle('touch', isTouchFirst);
  const upd = () => c.toggle('standalone', isStandalone());
  upd();
  matchMedia('(display-mode: standalone)').addEventListener?.('change', upd);
}

/** Where the person allows location after denying it, worded for their device. */
export function locationHelp() {
  if (isIOS) return 'Allow it in Settings › Privacy & Security › Location Services, for the browser or the Stupid Simple Maps app.';
  if (isAndroid) return 'Allow it for this site from the icon left of the address, or in the app’s settings (long-press its icon › App info › Permissions).';
  return 'Allow it for this site from the icon left of the address bar.';
}
