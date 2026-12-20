// Read a trip file in any supported format into GeoJSON: GeoJSON itself, GPX, KML and KMZ.
// GPX and KML go through a tiny XML reader below (no DOMParser, so it also runs in workers and
// tests). Output uses the same properties CalTopo's GeoJSON does (title, description, stroke),
// so normalizeGeoJSON() and the planner's importGeoJSON() take it unchanged.

/** Accept list for file inputs; also used to strip the extension from a file name. */
export const TRIP_FILE_ACCEPT = '.json,.geojson,.gpx,.kml,.kmz,application/geo+json,application/json,application/gpx+xml,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz';
export const TRIP_FILE_EXT = /\.(geo)?json$|\.gpx$|\.kmz?$/i;

/** Largest trip file, and largest KML inside a KMZ. A big multi-day GPX is a few MB. */
export const MAX_TRIP_FILE = 50e6;

/** A File (or Blob with a name) to a GeoJSON object. Throws a readable Error on anything else. */
export async function readTripFile(file) {
  const name = file.name || '';
  if (file.size > MAX_TRIP_FILE) throw new Error(`File is too big (${Math.round(file.size / 1e6)} MB; the limit is ${MAX_TRIP_FILE / 1e6} MB).`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  // KMZ is a zip holding a .kml: "PK" signature.
  if (/\.kmz$/i.test(name) || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    const { unzipSync } = await import('fflate');
    let tooBig = false;
    const entries = unzipSync(bytes, {
      // originalSize comes from the zip directory; fflate also stops at it while inflating.
      filter: (f) => /\.kml$/i.test(f.name) && !(tooBig ||= f.originalSize > MAX_TRIP_FILE),
    });
    if (tooBig) throw new Error(`The KML inside this KMZ is too big (limit ${MAX_TRIP_FILE / 1e6} MB).`);
    const key = Object.keys(entries).sort((a, b) => (a === 'doc.kml' ? -1 : b === 'doc.kml' ? 1 : a.split('/').length - b.split('/').length))[0];
    if (!key) throw new Error('No KML inside this KMZ.');
    return kmlToGeoJSON(new TextDecoder().decode(entries[key]));
  }
  return parseTripText(new TextDecoder().decode(bytes));
}

/** Text of a GeoJSON, GPX or KML file to GeoJSON, by content (the extension is not trusted). */
export function parseTripText(text) {
  const t = text.replace(/^\uFEFF/, '').trimStart();
  if (t.startsWith('{') || t.startsWith('[')) return JSON.parse(t);
  if (t.startsWith('<')) {
    const root = parseXML(t);
    if (root.name === 'gpx') return gpxToGeoJSON(root);
    if (root.name === 'kml') return kmlToGeoJSON(root);
    throw new Error(`Unsupported XML file (<${root.name}>). Use GeoJSON, GPX or KML.`);
  }
  throw new Error('Not a GeoJSON, GPX or KML file.');
}

// ---- Minimal XML reader -------------------------------------------------------------------
// Elements, attributes, text, CDATA and entities; skips comments, declarations, DOCTYPE and
// processing instructions. Namespace prefixes are dropped (gx:Track -> Track).

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m);
const local = (n) => n.slice(n.indexOf(':') + 1);

export function parseXML(src) {
  const top = { name: '#doc', attrs: {}, children: [], text: '' };
  const stack = [top];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const cur = stack[stack.length - 1];
    if (lt < 0) break;
    if (lt > i) cur.text += unescape(src.slice(i, lt));
    if (src.startsWith('<!--', lt)) { i = end(src, '-->', lt); continue; }
    if (src.startsWith('<![CDATA[', lt)) { const e = end(src, ']]>', lt); cur.text += src.slice(lt + 9, e - 3); i = e; continue; }
    if (src.startsWith('<?', lt)) { i = end(src, '?>', lt); continue; }
    if (src.startsWith('<!', lt)) { i = skipDecl(src, lt); continue; }
    const gt = tagEnd(src, lt);
    const body = src.slice(lt + 1, gt);
    i = gt + 1;
    if (body[0] === '/') {
      const n = local(body.slice(1).trim());
      // Pop to the matching element; tolerates a stray close tag.
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === n) { stack.length = k; break; }
      continue;
    }
    const selfClose = body.endsWith('/');
    const m = /^([^\s/>]+)/.exec(body);
    if (!m) continue;
    const el = { name: local(m[1]), attrs: {}, children: [], text: '' };
    for (const a of body.slice(m[1].length).matchAll(/([^\s=/]+)\s*=\s*("([^"]*)"|'([^']*)')/g))
      el.attrs[local(a[1])] = unescape(a[3] ?? a[4]);
    cur.children.push(el);
    if (!selfClose) stack.push(el);
  }
  const root = top.children[0];
  if (!root) throw new Error('Empty or invalid XML.');
  return root;
}
function end(src, token, from) {
  const e = src.indexOf(token, from);
  if (e < 0) throw new Error('Truncated XML.');
  return e + token.length;
}
function tagEnd(src, from) {
  let q = null;
  for (let k = from + 1; k < src.length; k++) {
    const c = src[k];
    if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') return k;
  }
  throw new Error('Truncated XML.');
}
function skipDecl(src, from) {
  // <!DOCTYPE ... [ ... ]>
  let depth = 0;
  for (let k = from + 2; k < src.length; k++) {
    if (src[k] === '[') depth++;
    else if (src[k] === ']') depth--;
    else if (src[k] === '>' && depth <= 0) return k + 1;
  }
  throw new Error('Truncated XML.');
}

const kids = (el, name) => (el ? el.children.filter((c) => c.name === name) : []);
const kid = (el, name) => el?.children.find((c) => c.name === name);
const txt = (el) => (el ? el.text.trim() : '');
function* descendants(el, name) {
  for (const c of el.children) {
    if (c.name === name) yield c;
    yield* descendants(c, name);
  }
}
const num = (s) => (s === '' || s == null ? NaN : Number(s));
/** A real longitude/latitude pair (rejects blanks parsed as 0 and swapped or junk values). */
const okLonLat = (lon, lat) => Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90;
/** Number(''), Number(' ') and Number(null) are 0; a blank must not become 0 degrees. */
const numOrNaN = (t) => (t == null || String(t).trim() === '' ? NaN : Number(t));

const fc = (features, name) => ({ type: 'FeatureCollection', ...(name ? { name } : {}), features });
const feature = (geometry, props) => ({ type: 'Feature', properties: props, geometry });

// ---- GPX ----------------------------------------------------------------------------------

function gpxPt(el) {
  const lon = num(el.attrs.lon), lat = num(el.attrs.lat);
  if (!okLonLat(lon, lat)) return null;
  const ele = num(txt(kid(el, 'ele')));
  return Number.isFinite(ele) ? [lon, lat, ele] : [lon, lat];
}
function gpxProps(el) {
  const p = { title: txt(kid(el, 'name')) };
  const d = txt(kid(el, 'desc')) || txt(kid(el, 'cmt'));
  if (d) p.description = d;
  // Line colour from the gpx_style (<line><color>) or Garmin (<DisplayColor>) extensions.
  const ext = kid(el, 'extensions');
  if (ext) {
    const hex = txt(kid(kid(ext, 'line'), 'color'));
    if (/^[0-9a-f]{6}$/i.test(hex)) p.stroke = `#${hex}`;
    else {
      const named = [...descendants(ext, 'DisplayColor')].map(txt)[0];
      if (named && GARMIN[named]) p.stroke = GARMIN[named];
    }
  }
  return p;
}
const GARMIN = { Black: '#000000', DarkRed: '#8b0000', DarkGreen: '#006400', DarkYellow: '#b5b500', DarkBlue: '#00008b', DarkMagenta: '#8b008b', DarkCyan: '#008b8b', LightGray: '#d3d3d3', DarkGray: '#a9a9a9', Red: '#ff0000', Green: '#00b000', Yellow: '#e0e000', Blue: '#0000ff', Magenta: '#ff00ff', Cyan: '#00c0c0', White: '#ffffff' };

export function gpxToGeoJSON(src) {
  const root = typeof src === 'string' ? parseXML(src) : src;
  const out = [];
  for (const w of kids(root, 'wpt')) {
    const c = gpxPt(w);
    if (c) out.push(feature({ type: 'Point', coordinates: c }, gpxProps(w)));
  }
  for (const r of kids(root, 'rte')) {
    const cs = kids(r, 'rtept').map(gpxPt).filter(Boolean);
    if (cs.length >= 2) out.push(feature({ type: 'LineString', coordinates: cs }, gpxProps(r)));
  }
  for (const t of kids(root, 'trk')) {
    const segs = kids(t, 'trkseg').map((s) => kids(s, 'trkpt').map(gpxPt).filter(Boolean)).filter((s) => s.length >= 2);
    if (segs.length) out.push(feature(segs.length === 1 ? { type: 'LineString', coordinates: segs[0] } : { type: 'MultiLineString', coordinates: segs }, gpxProps(t)));
  }
  return fc(out, txt(kid(kid(root, 'metadata'), 'name')));
}

// ---- KML ----------------------------------------------------------------------------------

function kmlCoords(s) {
  // Tuples are "lon,lat[,alt]" separated by whitespace; some writers put spaces after the commas.
  return s.trim().replace(/\s*,\s*/g, ',').split(/\s+/).map((t) => t.split(',').map(numOrNaN))
    .filter((c) => c.length >= 2 && okLonLat(c[0], c[1]))
    .map((c) => (c.length > 2 && Number.isFinite(c[2]) && c[2] !== 0 ? [c[0], c[1], c[2]] : [c[0], c[1]]));
}
/** KML colours are aabbggrr. */
function kmlColor(s) {
  const m = /^\s*#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})\s*$/i.exec(s || '');
  return m ? `#${m[4]}${m[3]}${m[2]}`.toLowerCase() : null;
}
function kmlGeoms(el) {
  const out = [];
  for (const c of el.children) {
    switch (c.name) {
      case 'Point': { const p = kmlCoords(txt(kid(c, 'coordinates')))[0]; if (p) out.push({ type: 'Point', coordinates: p }); break; }
      case 'LineString': { const l = kmlCoords(txt(kid(c, 'coordinates'))); if (l.length >= 2) out.push({ type: 'LineString', coordinates: l }); break; }
      case 'LinearRing': { const l = kmlCoords(txt(kid(c, 'coordinates'))); if (l.length >= 4) out.push({ type: 'Polygon', coordinates: [l] }); break; }
      case 'Polygon': {
        const ring = (b) => kmlCoords(txt(kid(kid(b, 'LinearRing'), 'coordinates')));
        const outer = ring(kid(c, 'outerBoundaryIs'));
        if (outer.length >= 4) out.push({ type: 'Polygon', coordinates: [outer, ...kids(c, 'innerBoundaryIs').map(ring).filter((r) => r.length >= 4)] });
        break;
      }
      case 'Track': {
        const l = kids(c, 'coord').map((x) => txt(x).trim().split(/\s+/).map(numOrNaN)).filter((v) => okLonLat(v[0], v[1])).map((v) => (Number.isFinite(v[2]) ? v.slice(0, 3) : v.slice(0, 2)));
        if (l.length >= 2) out.push({ type: 'LineString', coordinates: l });
        break;
      }
      case 'MultiGeometry': case 'MultiTrack': out.push(...kmlGeoms(c)); break;
    }
  }
  return out;
}

export function kmlToGeoJSON(src) {
  const root = typeof src === 'string' ? parseXML(src) : src;
  // Shared styles: <Style id> and <StyleMap id> (its "normal" pair) to a line colour.
  const styles = new Map();
  for (const s of descendants(root, 'Style')) if (s.attrs.id) styles.set(s.attrs.id, s);
  const maps = new Map();
  for (const m of descendants(root, 'StyleMap')) if (m.attrs.id) maps.set(m.attrs.id, m);
  const styleColor = (style, tag) => kmlColor(txt(kid(kid(style, tag), 'color')));
  const resolve = (url, tag, depth = 0) => {
    const id = (url || '').trim().replace(/^.*#/, '');
    if (!id || depth > 3) return null;
    if (styles.has(id)) return styleColor(styles.get(id), tag);
    const m = maps.get(id);
    if (!m) return null;
    const pair = kids(m, 'Pair').find((p) => txt(kid(p, 'key')) === 'normal') || kid(m, 'Pair');
    return kid(pair, 'Style') ? styleColor(kid(pair, 'Style'), tag) : resolve(txt(kid(pair, 'styleUrl')), tag, depth + 1);
  };

  const out = [];
  for (const pm of descendants(root, 'Placemark')) {
    const geoms = kmlGeoms(pm);
    if (!geoms.length) continue;
    const base = { title: txt(kid(pm, 'name')) };
    const d = txt(kid(pm, 'description'));
    if (d) base.description = d.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();
    const inline = kid(pm, 'Style');
    const url = txt(kid(pm, 'styleUrl'));
    const line = (inline && styleColor(inline, 'LineStyle')) || resolve(url, 'LineStyle');
    const icon = (inline && styleColor(inline, 'IconStyle')) || resolve(url, 'IconStyle');
    for (const g of geoms) {
      const p = { ...base };
      const c = g.type === 'Point' ? icon : line;
      // Google's default white icon tint says nothing about the point; keep the app default.
      if (c && !(g.type === 'Point' && c === '#ffffff')) p[g.type === 'Point' ? 'marker-color' : 'stroke'] = c;
      out.push(feature(g, p));
    }
  }
  const doc = kid(root, 'Document') || kid(root, 'Folder');
  return fc(out, txt(kid(doc, 'name')));
}
