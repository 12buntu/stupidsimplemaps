// Place search for the trip planner: one text box that takes coordinates (decimal, DMS, UTM,
// MGRS, plus codes), map links (Google, OSM, Apple, CalTopo, Bing, geo:) and place names.
// Everything except place names is parsed here, offline, with no network call. Place names go
// to a geocoder (Nominatim by default) within its usage policy: one search per Enter, no
// search-as-you-type, at most one request a second, results cached.

/** @typedef {{c:[number,number], label:string, name?:string, zoom?:number, bbox?:number[], note?:string}} Hit */

const R = Math.PI / 180;
const okLat = (v) => Number.isFinite(v) && Math.abs(v) <= 90;
const okLon = (v) => Number.isFinite(v) && Math.abs(v) <= 180;
const round6 = (v) => Math.round(v * 1e6) / 1e6;
export const fmtLatLon = (lat, lon) => `${round6(lat).toFixed(5)}, ${round6(lon).toFixed(5)}`;
const hit = (lat, lon, extra = {}) => ({ c: [round6(lon), round6(lat)], label: fmtLatLon(lat, lon), ...extra });

/**
 * Read a search box entry. Returns one of:
 *   {kind:'hits', hits:[Hit...]}         coordinates or a link with coordinates (first = best reading)
 *   {kind:'name', q, plus?}              text to send to the geocoder (plus: short plus code to recover near it)
 *   {kind:'error', message}              looked like coordinates or a link but couldn't be read
 *   {kind:'empty'}
 * `center` ([lon, lat], the map centre) recovers short plus codes such as "CWC8+R9".
 */
export function parseQuery(text, { center = null } = {}) {
  const s = String(text ?? '').trim();
  if (!s) return { kind: 'empty' };
  if (/^(https?:\/\/|geo:|www\.|maps\.|goo\.gl|[a-z0-9.-]+\.[a-z]{2,}\/)/i.test(s)) return parseLink(s, center);
  const plus = parsePlusCode(s, center);
  if (plus) return plus;
  const grid = parseMgrs(s) || parseUtm(s);
  if (grid) return grid;
  if (looksLikeCoords(s)) {
    const r = parseLatLon(s);
    return r.hits ? { kind: 'hits', hits: r.hits } : { kind: 'error', message: r.error };
  }
  return { kind: 'name', q: s };
}

// ---- latitude / longitude ---------------------------------------------------------------

const LABELS = /\b(latitude|longitude|lat|lon|lng|long)\b\s*[:=]?/gi;
const UNIT_WORDS = /\b(deg|degrees?|min|mins|minutes?|sec|secs|seconds?)\b/gi;

function looksLikeCoords(s) {
  const t = s.replace(LABELS, ' ').replace(UNIT_WORDS, ' ').replace(/(?<=\d)[dms](?![a-z])/g, ' ').replace(/\b[NSEW]\b|(?<=\d|[°'"′″’”])[NSEW]|[NSEW](?=\s*\d)/gi, ' ');
  return /\d/.test(t) && /^[\d\s.,;:°º˚'′’"″”+\-−/()]+$/.test(t);
}

/**
 * Decimal degrees, degrees + decimal minutes, or degrees-minutes-seconds, with signs or N/S/E/W
 * before or after each number. With N/S/E/W the order doesn't matter. Without them the order is
 * read as latitude, longitude (ISO 6709, Google, CalTopo) unless the first number can't be a
 * latitude; when both orders are possible the other one is offered second.
 */
export function parseLatLon(input) {
  let s = input.replace(/[−–]/g, '-').replace(/[′’‘]/g, "'").replace(/[″”“]/g, '"').replace(/''/g, '"').replace(/[º˚]/g, '°');
  // "lon … lat …" labels in that order mean the numbers come longitude first.
  const labels = [...s.matchAll(LABELS)].map((m) => m[1].toLowerCase());
  const lonFirst = labels.length === 2 && /^lo|^lng/.test(labels[0]) && /^lat/.test(labels[1]);
  s = s.replace(LABELS, ' ').replace(/\b(deg|degrees?)\b/gi, '°').replace(/\b(min|mins|minutes?)\b/gi, "'").replace(/\b(sec|secs|seconds?)\b/gi, '"');
  // European decimal commas: "36,2 -81,7" (and only then) — a lone comma otherwise separates.
  if (/^\s*[+-]?\d+,\d+\s+[+-]?\d+,\d+\s*$/.test(s)) s = s.replace(/,/g, '.');

  const items = [];
  // Units: ° ' " (spaces allowed before them) or d m s written right after the number.
  const re = /([+-]?\d+(?:\.\d+)?)(?:\s*(°|'|")|([dms])(?![a-z]))?|([NSEWnsew])|([,;/])|(\S)/g;
  const UNIT = { d: '°', m: "'", s: '"' };
  for (const m of s.matchAll(re)) {
    if (m[1] != null) items.push({ num: parseFloat(m[1]), neg: m[1].startsWith('-'), mark: m[2] || UNIT[m[3]] || '' });
    else if (m[4]) items.push({ hemi: m[4].toUpperCase() });
    else if (m[5]) items.push({ sep: true });
    else if (!'()'.includes(m[6]) && m[6] !== ':') return { error: `Couldn't read “${input}” as coordinates.` };
  }
  const prefix = items[0]?.hemi != null;
  const groups = [];
  let cur = { nums: [], hemi: null };
  const close = () => {
    if (cur.nums.length || cur.hemi) groups.push(cur);
    cur = { nums: [], hemi: null };
  };
  for (const it of items) {
    if (it.hemi) {
      if (prefix) {
        close();
        cur.hemi = it.hemi;
      } else {
        cur.hemi = it.hemi;
        close();
      }
    } else if (it.sep) close();
    else {
      if (it.mark === '°' && cur.nums.length) close();
      cur.nums.push(it);
    }
  }
  close();
  let parts = groups.filter((g) => g.nums.length);
  if (parts.length !== groups.length) return { error: 'A N/S/E/W letter has no number next to it.' };
  // "36 12 30 81 40 0" — no separators or symbols: split the numbers evenly.
  if (parts.length === 1 && [2, 4, 6].includes(parts[0].nums.length) && parts[0].nums.every((n) => !n.mark)) {
    const n = parts[0].nums;
    parts = [{ nums: n.slice(0, n.length / 2), hemi: null }, { nums: n.slice(n.length / 2), hemi: parts[0].hemi }];
  }
  if (parts.length !== 2) return { error: 'Coordinates need two numbers: latitude and longitude.' };

  const vals = [];
  for (const p of parts) {
    const v = componentValue(p);
    if (typeof v === 'string') return { error: v };
    vals.push({ v, axis: p.hemi ? ('NS'.includes(p.hemi) ? 'lat' : 'lon') : null });
  }
  const [a, b] = vals;
  if (a.axis && b.axis) {
    if (a.axis === b.axis) return { error: 'Both numbers are marked as the same direction (N/S or E/W).' };
    const [lat, lon] = a.axis === 'lat' ? [a.v, b.v] : [b.v, a.v];
    return okLat(lat) && okLon(lon) ? { hits: [hit(lat, lon)] } : { error: 'Latitude must be within ±90° and longitude within ±180°.' };
  }
  if (a.axis || b.axis) {
    const latFirst = a.axis === 'lat' || b.axis === 'lon';
    const [lat, lon] = latFirst ? [a.v, b.v] : [b.v, a.v];
    return okLat(lat) && okLon(lon) ? { hits: [hit(lat, lon)] } : { error: 'Latitude must be within ±90° and longitude within ±180°.' };
  }
  const labelled = labels.length === 2 && labels.some((l) => l.startsWith('lat')) && labels.some((l) => !l.startsWith('lat'));
  const [x, y] = lonFirst ? [b.v, a.v] : [a.v, b.v];
  if (labelled) return okLat(x) && okLon(y) ? { hits: [hit(x, y)] } : { error: 'Latitude must be within ±90° and longitude within ±180°.' };
  const asLatLon = okLat(x) && okLon(y);
  const asLonLat = okLat(y) && okLon(x);
  if (asLatLon && asLonLat && x !== y) return { hits: [hit(x, y, { note: 'latitude, longitude' }), hit(y, x, { note: 'read as longitude, latitude' })] };
  if (asLatLon) return { hits: [hit(x, y)] };
  if (asLonLat) return { hits: [hit(y, x, { note: 'read as longitude, latitude (the first number is over 90)' })] };
  return { error: 'Latitude must be within ±90° and longitude within ±180°.' };
}

function componentValue({ nums, hemi }) {
  let d = 0, m = 0, sec = 0;
  const slots = ['°', "'", '"'];
  let next = 0;
  for (const n of nums) {
    const i = n.mark ? slots.indexOf(n.mark) : next;
    if (i < next || i > 2) return 'Degrees, minutes and seconds are out of order.';
    if (i > 0 && (n.neg || n.num >= 60)) return 'Minutes and seconds must be between 0 and 60.';
    if (i === 0) d = n.num;
    else if (i === 1) m = n.num;
    else sec = n.num;
    next = i + 1;
  }
  if ((m && !Number.isInteger(d)) || (sec && !Number.isInteger(m))) return 'Only the last of degrees, minutes, seconds can have decimals.';
  const neg = nums[0].neg;
  let v = Math.abs(d) + m / 60 + sec / 3600;
  if (neg || hemi === 'S' || hemi === 'W') v = -v;
  if (neg && (hemi === 'S' || hemi === 'W')) v = -Math.abs(v); // "-36 S" is still south
  return v;
}

// ---- UTM and MGRS (WGS84) ----------------------------------------------------------------

const A = 6378137;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);
const K0 = 0.9996;
const BANDS = 'CDEFGHJKLMNPQRSTUVWX'; // 8° bands from 80°S; X is 12°
const bandOf = (lat) => BANDS[Math.min(19, Math.max(0, Math.floor((lat + 80) / 8)))];

/** UTM easting/northing (south: northing with the 10 000 km false northing) → [lat, lon]. */
export function utmToLatLon(zone, south, easting, northing) {
  const x = easting - 500000;
  const y = south ? northing - 10000000 : northing;
  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const mu = y / K0 / (A * (1 - E2 / 4 - (3 * E2 ** 2) / 64 - (5 * E2 ** 3) / 256));
  const p = mu + (1.5 * e1 - (27 / 32) * e1 ** 3) * Math.sin(2 * mu) + ((21 / 16) * e1 ** 2 - (55 / 32) * e1 ** 4) * Math.sin(4 * mu)
    + ((151 / 96) * e1 ** 3) * Math.sin(6 * mu) + ((1097 / 512) * e1 ** 4) * Math.sin(8 * mu);
  const sp = Math.sin(p), cp = Math.cos(p), tp = Math.tan(p);
  const n1 = A / Math.sqrt(1 - E2 * sp * sp);
  const t1 = tp * tp;
  const c1 = EP2 * cp * cp;
  const r1 = (A * (1 - E2)) / (1 - E2 * sp * sp) ** 1.5;
  const d = x / (n1 * K0);
  const lat = p - ((n1 * tp) / r1) * (d ** 2 / 2 - ((5 + 3 * t1 + 10 * c1 - 4 * c1 ** 2 - 9 * EP2) * d ** 4) / 24
    + ((61 + 90 * t1 + 298 * c1 + 45 * t1 ** 2 - 252 * EP2 - 3 * c1 ** 2) * d ** 6) / 720);
  const lon = (d - ((1 + 2 * t1 + c1) * d ** 3) / 6 + ((5 - 2 * c1 + 28 * t1 - 3 * c1 ** 2 + 8 * EP2 + 24 * t1 ** 2) * d ** 5) / 120) / cp;
  return [lat / R, (zone - 1) * 6 - 180 + 3 + lon / R];
}

/** [lat, lon] → UTM northing in a given zone (only what MGRS decoding needs). */
function utmNorthing(lat, lonOffsetDeg = 0) {
  const p = lat * R;
  const sp = Math.sin(p), cp = Math.cos(p), tp = Math.tan(p);
  const n = A / Math.sqrt(1 - E2 * sp * sp);
  const t = tp * tp;
  const c = EP2 * cp * cp;
  const a = lonOffsetDeg * R * cp;
  const m = A * ((1 - E2 / 4 - (3 * E2 ** 2) / 64 - (5 * E2 ** 3) / 256) * p - ((3 * E2) / 8 + (3 * E2 ** 2) / 32 + (45 * E2 ** 3) / 1024) * Math.sin(2 * p)
    + ((15 * E2 ** 2) / 256 + (45 * E2 ** 3) / 1024) * Math.sin(4 * p) - ((35 * E2 ** 3) / 3072) * Math.sin(6 * p));
  return K0 * (m + n * tp * (a ** 2 / 2 + ((5 - t + 9 * c + 4 * c ** 2) * a ** 4) / 24));
}

/** "17S 437070 4006359", "17N 437070mE 4006359mN", "17 S 437070 4006359". */
export function parseUtm(s) {
  const m = s.trim().match(/^(\d{1,2})\s*([C-HJ-NP-X])?\s*,?\s+(\d{5,7}(?:\.\d+)?)\s*(?:m\s*)?E?\s*,?\s+(\d{1,8}(?:\.\d+)?)\s*(?:m\s*)?N?$/i);
  if (!m) return null;
  const zone = +m[1];
  const letter = (m[2] || 'N').toUpperCase();
  const e = parseFloat(m[3]);
  const n = parseFloat(m[4]);
  if (zone < 1 || zone > 60 || e < 100000 || e > 900000 || n > 10000000) return { kind: 'error', message: 'That UTM coordinate is out of range.' };
  // The letter is a latitude band (C–X, GPS/CalTopo style); "N" and "S" are also read as hemispheres.
  const read = (south) => {
    const [lat, lon] = utmToLatLon(zone, south, e, n);
    return okLat(lat) && Math.abs(lat) <= 84.5 ? hit(lat, lon, { zone: true }) : null;
  };
  const north = read(false), southH = read(true);
  const label = `UTM ${zone}${m[2] ? letter : ''} ${Math.round(e)} ${Math.round(n)}`;
  const hits = [];
  if (letter === 'S') {
    // Band S (32–40°N) if it fits; else the southern hemisphere.
    if (north && bandOf(north.c[1]) === 'S') hits.push({ ...north, label, note: 'band S (northern hemisphere)' }, ...(southH ? [{ ...southH, label, note: 'southern hemisphere' }] : []));
    else if (southH) hits.push({ ...southH, label, note: 'southern hemisphere' });
  } else {
    const south = letter < 'N';
    const h = south ? southH : north;
    if (h) hits.push({ ...h, label, note: m[2] && letter !== 'N' && bandOf(h.c[1]) !== letter ? `not in band ${letter}` : undefined });
  }
  for (const x of hits) delete x.zone;
  return hits.length ? { kind: 'hits', hits } : { kind: 'error', message: 'That UTM coordinate is out of range.' };
}

const COLS = ['STUVWXYZ', 'ABCDEFGH', 'JKLMNPQR']; // by zone % 3
const ROWS = 'ABCDEFGHJKLMNPQRSTUV';

/** "17SMA3706906358", "17S MA 37069 06358", "17SMA 370 063" (1 to 5 digit pairs). */
export function parseMgrs(s) {
  const m = s.trim().toUpperCase().match(/^(\d{1,2})\s*([C-HJ-NP-X])\s*([A-HJ-NP-Z])([A-HJ-NP-V])\s*(\d{0,10})\s*(\d{0,5})$/);
  if (!m) return null;
  const zone = +m[1];
  const band = m[2];
  let digits = m[5] + m[6];
  if (digits.length % 2) return { kind: 'error', message: 'An MGRS grid reference needs as many easting digits as northing digits.' };
  const half = digits.length / 2;
  const scale = 10 ** (5 - half);
  const e100 = COLS[zone % 3].indexOf(m[3]);
  const row = ROWS.indexOf(m[4]);
  if (zone < 1 || zone > 60 || e100 < 0 || row < 0) return { kind: 'error', message: 'That MGRS grid square doesn’t exist.' };
  // Centre of the square the digits name (e.g. 100 m square for 3+3 digits).
  const easting = (e100 + 1) * 100000 + (half ? +digits.slice(0, half) * scale : 0) + scale / 2;
  let northing = (((row - (zone % 2 ? 0 : 5)) % 20) + 20) % 20 * 100000 + (half ? +digits.slice(half) * scale : 0) + scale / 2;
  const bandLat = (BANDS.indexOf(band) - 10) * 8; // southern edge of the band
  const south = bandLat < 0;
  const minN = (south ? 10000000 : 0) + (bandLat >= 0 ? utmNorthing(bandLat, 0) : -utmNorthing(-bandLat, 3)) - 100000;
  while (northing < minN) northing += 2000000;
  const [lat, lon] = utmToLatLon(zone, south, easting, northing);
  if (!okLat(lat) || bandOf(lat) !== band) return { kind: 'error', message: 'That MGRS grid square isn’t in its latitude band.' };
  return { kind: 'hits', hits: [hit(lat, lon, { label: `MGRS ${zone}${band} ${m[3]}${m[4]} ${digits.slice(0, half)} ${digits.slice(half)}`.trim(), zoom: Math.min(16, 9 + half * 1.5) })] };
}

// ---- Open Location Code (plus codes) -----------------------------------------------------

const OLC = '23456789CFGHJMPQRVWX';

function olcDecode(code) {
  const c = code.replace('+', '').replace(/0+$/, '');
  let lat = -90, lon = -180, res = 20;
  for (let i = 0; i < Math.min(10, c.length); i += 2) {
    lat += OLC.indexOf(c[i]) * res;
    lon += OLC.indexOf(c[i + 1] ?? '2') * res;
    if (i + 2 < Math.min(10, c.length)) res /= 20;
  }
  let rLat = res, rLon = res;
  for (let i = 10; i < c.length; i++) {
    rLat /= 5;
    rLon /= 4;
    const d = OLC.indexOf(c[i]);
    lat += Math.floor(d / 4) * rLat;
    lon += (d % 4) * rLon;
  }
  return [lat + rLat / 2, lon + rLon / 2, Math.max(rLat, rLon)];
}

function olcEncode(lat, lon) {
  let la = Math.min(89.9999999, Math.max(-90, lat)) + 90, lo = ((((lon + 180) % 360) + 360) % 360);
  let out = '', res = 20;
  for (let i = 0; i < 5; i++) {
    const a = Math.floor(la / res), b = Math.floor(lo / res);
    out += OLC[a] + OLC[b];
    la -= a * res;
    lo -= b * res;
    res /= 20;
  }
  return `${out.slice(0, 8)}+${out.slice(8)}`;
}

/** Full ("87C4VXXX+XX") or short ("VXXX+XX", near `center` or a place named after it) plus codes. */
export function parsePlusCode(s, center) {
  const m = s.trim().match(/^([23456789CFGHJMPQRVWX]{2,8}0*)\+([23456789CFGHJMPQRVWX]{0,7})(?:[\s,]+(.+))?$/i);
  if (!m) return null;
  const code = `${m[1]}+${m[2]}`.toUpperCase();
  const pre = m[1].replace(/0+$/, '');
  if (m[1].length === 8 && /^[2-9C][2-9CFGHJMPQRVWX]/.test(pre)) {
    const [lat, lon, res] = olcDecode(code);
    return { kind: 'hits', hits: [hit(lat, lon, { label: `Plus code ${code}`, zoom: res < 0.001 ? 17 : res < 0.01 ? 15 : 12 })] };
  }
  if (m[1].length % 2 || m[1].length > 8 || m[1].length < 2) return { kind: 'error', message: 'That plus code is incomplete.' };
  if (m[3]) return { kind: 'name', q: m[3], plus: code };
  if (!center) return { kind: 'error', message: 'Short plus codes need a town after them, e.g. “CWC8+R9 Boone, NC”.' };
  return { kind: 'hits', hits: [recoverPlus(code, center)] };
}

/** A short plus code recovered near [lon, lat] (the spec's nearest-match rule). */
export function recoverPlus(code, [refLon, refLat]) {
  const pad = 8 - code.indexOf('+');
  const res = 20 ** (2 - pad / 2);
  let [lat, lon, cell] = olcDecode(olcEncode(refLat, refLon).slice(0, pad) + code);
  if (refLat + res / 2 < lat && lat - res >= -90) lat -= res;
  else if (refLat - res / 2 > lat && lat + res <= 90) lat += res;
  if (refLon + res / 2 < lon) lon -= res;
  else if (refLon - res / 2 > lon) lon += res;
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  return hit(lat, lon, { label: `Plus code ${code}`, zoom: cell < 0.001 ? 17 : 15 });
}

// ---- links ---------------------------------------------------------------------------------

const ZOOM = (v) => {
  const z = parseFloat(v);
  return Number.isFinite(z) && z > 0 && z <= 22 ? z : undefined;
};

/** "36.2,-81.7" style pair inside a link (always latitude first in these services). */
function pair(v, sep = /[,~\s]+/) {
  if (v == null) return null;
  const [a, b] = String(v).trim().split(sep).map(Number);
  return okLat(a) && okLon(b) && !(a === 0 && b === 0) ? [a, b] : null;
}

/** Coordinates (or a place name) out of a map link; no network call. */
export function parseLink(text, center = null) {
  let u;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return { kind: 'error', message: 'That link couldn’t be read.' };
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const q = u.searchParams;
  const hash = new URLSearchParams(u.hash.replace(/^#/, ''));
  const out = (lat, lon, zoom, src) => ({ kind: 'hits', hits: [hit(lat, lon, { zoom, note: src })] });
  const fromText = (t, src) => {
    if (!t) return null;
    const r = parseQuery(t.replace(/\+/g, ' '), { center });
    if (r.kind === 'hits') return { kind: 'hits', hits: r.hits.slice(0, 1).map((h) => ({ ...h, note: src })) };
    return r.kind === 'name' ? r : null;
  };

  if (u.protocol === 'geo:') {
    // geo:36.2,-81.7[,alt][;u=…][?z=14] or geo:0,0?q=36.2,-81.7(Label) or geo:0,0?q=Place
    const [path, query = ''] = decodeURIComponent(text.slice(4)).split('?');
    const p = pair(path.split(';')[0].split(',').slice(0, 2).join(','));
    const gq = new URLSearchParams(query);
    const z = ZOOM(gq.get('z'));
    if (p) return out(p[0], p[1], z, 'geo: link');
    const qq = gq.get('q')?.replace(/\(.*\)\s*$/, '');
    return fromText(qq, 'geo: link') || { kind: 'error', message: 'That geo: link has no location.' };
  }

  if (host === 'maps.app.goo.gl' || host === 'goo.gl' || host === 'g.co' || host.endsWith('.page.link')) {
    return { kind: 'error', message: 'Short Google links can’t be opened from here. Open the link, then copy the full address from the browser bar and paste that.' };
  }

  if (/^(maps\.)?google\.[a-z.]+$/.test(host) || host === 'maps.google.com') {
    const path = decodeURIComponent(u.pathname);
    const pin = path.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/); // the place's own pin
    const view = path.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(\d+(?:\.\d+)?)z)?/); // where the map was looking
    const zoom = ZOOM(view?.[3]);
    if (pin && okLat(+pin[1]) && okLon(+pin[2])) return out(+pin[1], +pin[2], zoom ?? 15, 'Google Maps pin');
    for (const k of ['q', 'query', 'll', 'center', 'destination', 'daddr', 'sll', 'viewpoint']) {
      const p = pair(q.get(k));
      if (p) return out(p[0], p[1], ZOOM(q.get('z')) ?? zoom, 'Google Maps link');
    }
    const place = path.match(/\/maps\/(?:place|search)\/([^/]+)/)?.[1]?.replace(/\+/g, ' ');
    const named = fromText(place, 'Google Maps link');
    if (named?.kind === 'hits') return named;
    if (view && okLat(+view[1]) && okLon(+view[2]) && !named) return out(+view[1], +view[2], zoom, 'Google Maps view');
    if (named) return named;
    const qq = fromText(q.get('q') || q.get('query'), 'Google Maps link');
    if (qq) return qq;
    if (view && okLat(+view[1]) && okLon(+view[2])) return out(+view[1], +view[2], zoom, 'Google Maps view');
    return { kind: 'error', message: 'That Google Maps link has no coordinates or place in it.' };
  }

  if (host.endsWith('openstreetmap.org') || host === 'osm.org') {
    const mlat = +q.get('mlat'), mlon = +q.get('mlon');
    const map = (hash.get('map') || '').split('/');
    if (q.has('mlat') && okLat(mlat) && okLon(mlon)) return out(mlat, mlon, ZOOM(map[0]) ?? 15, 'OpenStreetMap marker');
    if (map.length >= 3 && okLat(+map[1]) && okLon(+map[2])) return out(+map[1], +map[2], ZOOM(map[0]), 'OpenStreetMap view');
    const lat = +q.get('lat'), lon = +q.get('lon');
    if (q.has('lat') && okLat(lat) && okLon(lon)) return out(lat, lon, ZOOM(q.get('zoom')), 'OpenStreetMap link');
    return fromText(q.get('query'), 'OpenStreetMap link') || { kind: 'error', message: 'That OpenStreetMap link has no location in it. Use one with #map=… or a marker.' };
  }

  if (host === 'maps.apple.com' || host === 'maps.apple') {
    for (const k of ['coordinate', 'll', 'sll', 'center', 'daddr']) {
      const p = pair(q.get(k));
      if (p) return out(p[0], p[1], ZOOM(q.get('z')), 'Apple Maps link');
    }
    return fromText(q.get('q') || q.get('address') || q.get('name'), 'Apple Maps link') || { kind: 'error', message: 'That Apple Maps link has no location in it.' };
  }

  if (host.endsWith('caltopo.com') || host.endsWith('sartopo.com')) {
    const p = pair(hash.get('ll') || q.get('ll'));
    if (p) return out(p[0], p[1], ZOOM(hash.get('z') || q.get('z')), 'CalTopo link');
    return { kind: 'error', message: 'That CalTopo link has no #ll= position. Shared map links (/m/…) need the map opened and exported instead.' };
  }

  if (host === 'bing.com' && u.pathname.startsWith('/maps')) {
    const p = pair(q.get('cp'), /~/) || pair((q.get('sp') || '').replace(/^point\./, '').split('_').slice(0, 2).join(','));
    if (p) return out(p[0], p[1], ZOOM(q.get('lvl')), 'Bing Maps link');
    return fromText(q.get('q') || q.get('where1'), 'Bing Maps link') || { kind: 'error', message: 'That Bing Maps link has no location in it.' };
  }

  // Any other link that carries lat/lon parameters.
  for (const [la, lo] of [['lat', 'lon'], ['lat', 'lng'], ['latitude', 'longitude'], ['mlat', 'mlon']]) {
    for (const ps of [q, hash]) {
      if (ps.has(la) && ps.has(lo) && okLat(+ps.get(la)) && okLon(+ps.get(lo))) return out(+ps.get(la), +ps.get(lo), ZOOM(ps.get('z') || ps.get('zoom')), host);
    }
  }
  for (const k of ['ll', 'q', 'center']) {
    const p = pair(q.get(k)) || pair(hash.get(k));
    if (p) return out(p[0], p[1], undefined, host);
  }
  return { kind: 'error', message: `No coordinates found in that ${host} link. Links from Google Maps, OpenStreetMap, Apple Maps, CalTopo and Bing work, and so do geo: links.` };
}

// ---- geocoder (place names) ----------------------------------------------------------------

export const GEOCODER_ATTRIBUTION = 'Search © <a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors, via <a href="https://nominatim.org" target="_blank" rel="noopener">Nominatim</a>';
const CACHE_KEY = 'ssm:plan:geocache';
const CACHE_MAX = 60;
const CACHE_DAYS = 30;
const MIN_GAP_MS = 1100; // Nominatim: at most 1 request a second

let lastRequest = 0;
let queue = Promise.resolve();
const memo = new Map();

function readCache(store) {
  try {
    return JSON.parse(store?.getItem(CACHE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

/**
 * Place names → hits, from a Nominatim-compatible /search endpoint. One request per call (the
 * caller only calls on Enter), spaced at least 1.1 s apart, cached in memory and localStorage.
 * `viewbox` ([w, s, e, n], the visible map) ranks nearby places first without excluding others.
 */
export async function geocode(q, { url, viewbox = null, lang = '', fetchFn = globalThis.fetch, store = globalThis.localStorage, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!url) throw new Error('Place search is turned off.');
  const query = q.trim().replace(/\s+/g, ' ');
  // Widen the bias box outward to whole degrees, so panning nearby still hits the cache.
  const vb = viewbox ? [Math.floor(viewbox[0]), Math.floor(viewbox[1]), Math.ceil(viewbox[2]), Math.ceil(viewbox[3])]
    .map((v, i) => Math.max(-(i % 2 ? 90 : 180), Math.min(i % 2 ? 90 : 180, v))).join(',') : '';
  const key = `${query.toLowerCase()}|${vb}|${lang}`;
  if (memo.has(key)) return memo.get(key);
  const cache = readCache(store);
  const cached = cache[key];
  if (cached && now() - cached.t < CACHE_DAYS * 864e5) {
    memo.set(key, cached.hits);
    return cached.hits;
  }
  const params = new URLSearchParams({ q: query, format: 'jsonv2', limit: '8', addressdetails: '0' });
  if (vb) params.set('viewbox', vb);
  if (lang) params.set('accept-language', lang);
  const run = async () => {
    const wait = lastRequest + MIN_GAP_MS - now();
    if (wait > 0) await sleep(wait);
    lastRequest = now();
    // Browsers send the page's origin as Referer, which identifies the app to the service.
    const res = await fetchFn(`${url}${url.includes('?') ? '&' : '?'}${params}`, { referrerPolicy: 'strict-origin-when-cross-origin', headers: { Accept: 'application/json' } });
    if (res.status === 429) throw new Error('The place search service is busy. Wait a few seconds and try again.');
    if (!res.ok) throw new Error(`Place search failed (HTTP ${res.status}).`);
    return res.json();
  };
  const job = queue.then(run, run);
  queue = job.catch(() => {});
  const list = await job;
  const hits = (Array.isArray(list) ? list : []).map((r) => {
    const lat = +r.lat, lon = +r.lon;
    const bb = r.boundingbox?.map(Number); // [s, n, w, e]
    return hit(lat, lon, {
      label: r.display_name || r.name || fmtLatLon(lat, lon),
      name: r.name || String(r.display_name || '').split(',')[0],
      note: [r.type, r.category].filter((x) => x && x !== 'yes').map((x) => x.replace(/_/g, ' '))[0],
      bbox: bb?.length === 4 && bb.every(Number.isFinite) ? [bb[2], bb[0], bb[3], bb[1]] : undefined,
    });
  }).filter((h) => okLat(h.c[1]) && okLon(h.c[0]));
  memo.set(key, hits);
  cache[key] = { t: now(), hits };
  const keys = Object.keys(cache).sort((a, b) => cache[b].t - cache[a].t);
  for (const k of keys.slice(CACHE_MAX)) delete cache[k];
  try {
    store?.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* storage full: the in-memory cache still works */
  }
  return hits;
}

/** For tests: forget the in-memory cache and request timing. */
export function _resetGeocoder() {
  memo.clear();
  lastRequest = 0;
  queue = Promise.resolve();
}
