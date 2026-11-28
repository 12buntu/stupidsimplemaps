/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPX 1.0 / 1.1 import and GPX 1.1 export.
 *
 * Import is tolerant: invalid points are skipped with a warning rather than
 * failing the whole file. Export targets the GPX 1.1 schema element order.
 * <extensions> blocks are carried through verbatim, together with the root
 * namespace declarations they depend on.
 *
 * Known gaps (not yet preserved): metadata <author>, <copyright>; GPX 1.0
 * point <course>/<speed> (not valid in GPX 1.1).
 */

import { XMLParser } from 'fast-xml-parser';

import { IdGenerator, newId } from '../core/id';
import {
  ImportError,
  ImportResult,
  isValidLatLon,
  LineMeta,
  Link,
  PointData,
  Position,
  Route,
  Track,
  TrackSegment,
  TripData,
  TripFeature,
  TripMetadata,
  Waypoint,
} from '../core/model';
import { escapeXml, formatNumber } from './xml';

const GPX11_NS = 'http://www.topografix.com/GPX/1/1';
const XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance';
const GPX11_XSD = 'http://www.topografix.com/GPX/1/1/gpx.xsd';

/** Simple wptType fields stored in PointData.extra, split by schema position. */
const EXTRA_BEFORE_NAME = ['magvar', 'geoidheight'] as const;
const EXTRA_AFTER_DESC = ['src'] as const;
const EXTRA_AFTER_TYPE = ['fix', 'sat', 'hdop', 'vdop', 'pdop', 'ageofdgpsdata', 'dgpsid'] as const;
const EXTRA_FIELDS: readonly string[] = [
  ...EXTRA_BEFORE_NAME,
  ...EXTRA_AFTER_DESC,
  ...EXTRA_AFTER_TYPE,
];

const ARRAY_TAGS = new Set(['wpt', 'rte', 'rtept', 'trk', 'trkseg', 'trkpt', 'link']);

type XmlNode = Record<string, unknown>;

function makeParser(): XMLParser {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    ignoreDeclaration: true,
    ignorePiTags: true,
    stopNodes: ['*.extensions'],
    isArray: (tagName) => ARRAY_TAGS.has(tagName),
  });
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

function text(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') return v === '' ? undefined : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'object' && '#text' in (v as XmlNode)) return text((v as XmlNode)['#text']);
  return undefined;
}

function rawXml(v: unknown): string | undefined {
  const s = text(v);
  const trimmed = s?.trim();
  return trimmed ? trimmed : undefined;
}

function asArray(v: unknown): XmlNode[] {
  if (v === undefined || v === null) return [];
  return (Array.isArray(v) ? v : [v]).filter(
    (x): x is XmlNode => typeof x === 'object' && x !== null,
  );
}

function parseLinks(node: XmlNode): Link[] | undefined {
  const links: Link[] = [];
  for (const l of asArray(node.link)) {
    const href = text(l['@_href']);
    if (!href) continue;
    const link: Link = { href };
    const t = text(l.text);
    const ty = text(l.type);
    if (t) link.text = t;
    if (ty) link.type = ty;
    links.push(link);
  }
  // GPX 1.0: <url> and <urlname>
  const url = text(node.url);
  if (url) {
    const link: Link = { href: url };
    const urlname = text(node.urlname);
    if (urlname) link.text = urlname;
    links.push(link);
  }
  return links.length ? links : undefined;
}

function setIf<T extends object, K extends keyof T>(obj: T, key: K, value: T[K] | undefined) {
  if (value !== undefined) obj[key] = value;
}

function parsePoint(node: XmlNode): PointData | null {
  const lat = parseFloat(text(node['@_lat']) ?? '');
  const lon = parseFloat(text(node['@_lon']) ?? '');
  if (!isValidLatLon(lat, lon)) return null;

  const ele = parseFloat(text(node.ele) ?? '');
  const position: Position = Number.isFinite(ele) ? [lon, lat, ele] : [lon, lat];
  const p: PointData = { position };

  setIf(p, 'time', text(node.time));
  setIf(p, 'name', text(node.name));
  setIf(p, 'cmt', text(node.cmt));
  setIf(p, 'desc', text(node.desc));
  setIf(p, 'sym', text(node.sym));
  setIf(p, 'type', text(node.type));
  setIf(p, 'links', parseLinks(node));

  const extra: Record<string, string> = {};
  for (const f of EXTRA_FIELDS) {
    const v = text(node[f]);
    if (v !== undefined) extra[f] = v;
  }
  if (Object.keys(extra).length) p.extra = extra;

  setIf(p, 'extensionsXml', rawXml(node.extensions));
  return p;
}

function parseLineMeta(node: XmlNode): LineMeta {
  const m: LineMeta = {};
  setIf(m, 'name', text(node.name));
  setIf(m, 'cmt', text(node.cmt));
  setIf(m, 'desc', text(node.desc));
  setIf(m, 'src', text(node.src));
  setIf(m, 'links', parseLinks(node));
  const num = parseInt(text(node.number) ?? '', 10);
  if (Number.isFinite(num)) m.number = num;
  setIf(m, 'type', text(node.type));
  setIf(m, 'extensionsXml', rawXml(node.extensions));
  return m;
}

function label(kind: string, name: string | undefined, index: number): string {
  return name ? `${kind} "${name}"` : `${kind} #${index + 1}`;
}

export function parseGpx(xml: string, idGen: IdGenerator = newId): ImportResult {
  let doc: XmlNode;
  try {
    doc = makeParser().parse(xml, true) as XmlNode;
  } catch (e) {
    throw new ImportError(`Invalid XML: ${(e as Error).message}`);
  }
  const root = doc.gpx;
  if (!root || typeof root !== 'object') {
    throw new ImportError('Not a GPX file (no <gpx> root element).');
  }
  const gpx = root as XmlNode;
  const warnings: string[] = [];
  const features: TripFeature[] = [];

  // Namespace declarations needed by preserved extension XML.
  const namespaces: Record<string, string> = {};
  for (const [k, v] of Object.entries(gpx)) {
    if (k.startsWith('@_xmlns:')) {
      const prefix = k.slice('@_xmlns:'.length);
      const uri = text(v);
      if (uri && prefix !== 'xsi') namespaces[prefix] = uri;
    }
  }

  // Metadata: GPX 1.1 uses <metadata>; GPX 1.0 puts these fields on the root.
  const metaNode = (asArray(gpx.metadata)[0] ?? gpx) as XmlNode;
  const metadata: TripMetadata = {};
  setIf(metadata, 'name', text(metaNode.name));
  setIf(metadata, 'desc', text(metaNode.desc));
  setIf(metadata, 'time', text(metaNode.time));
  setIf(metadata, 'keywords', text(metaNode.keywords));
  setIf(metadata, 'links', parseLinks(metaNode));
  if (metaNode !== gpx) setIf(metadata, 'extensionsXml', rawXml(metaNode.extensions));

  let badWaypoints = 0;
  for (const w of asArray(gpx.wpt)) {
    const p = parsePoint(w);
    if (!p) {
      badWaypoints++;
      continue;
    }
    const wp: Waypoint = { id: idGen(), kind: 'waypoint', ...p };
    features.push(wp);
  }
  if (badWaypoints) warnings.push(`Skipped ${badWaypoints} waypoint(s) with invalid coordinates.`);

  asArray(gpx.rte).forEach((r, i) => {
    const meta = parseLineMeta(r);
    const points: PointData[] = [];
    let bad = 0;
    for (const rp of asArray(r.rtept)) {
      const p = parsePoint(rp);
      if (p) points.push(p);
      else bad++;
    }
    if (bad) warnings.push(`${label('Route', meta.name, i)}: skipped ${bad} invalid point(s).`);
    if (!points.length) {
      warnings.push(`${label('Route', meta.name, i)} has no valid points and was skipped.`);
      return;
    }
    const route: Route = { id: idGen(), kind: 'route', ...meta, points };
    features.push(route);
  });

  asArray(gpx.trk).forEach((t, i) => {
    const meta = parseLineMeta(t);
    const segments: TrackSegment[] = [];
    let bad = 0;
    for (const s of asArray(t.trkseg)) {
      const points: PointData[] = [];
      for (const tp of asArray(s.trkpt)) {
        const p = parsePoint(tp);
        if (p) points.push(p);
        else bad++;
      }
      if (!points.length) continue;
      const seg: TrackSegment = { points };
      setIf(seg, 'extensionsXml', rawXml(s.extensions));
      segments.push(seg);
    }
    if (bad) warnings.push(`${label('Track', meta.name, i)}: skipped ${bad} invalid point(s).`);
    if (!segments.length) {
      warnings.push(`${label('Track', meta.name, i)} has no valid points and was skipped.`);
      return;
    }
    const track: Track = { id: idGen(), kind: 'track', ...meta, segments };
    features.push(track);
  });

  const trip: TripData = { metadata, features };
  if (Object.keys(namespaces).length) trip.namespaces = namespaces;
  setIf(trip, 'rootExtensionsXml', rawXml(gpx.extensions));
  return { trip, warnings };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

function el(tag: string, value: string | undefined): string {
  return value === undefined || value === '' ? '' : `<${tag}>${escapeXml(value)}</${tag}>`;
}

function linksXml(links: Link[] | undefined): string {
  if (!links) return '';
  return links
    .map(
      (l) =>
        `<link href="${escapeXml(l.href)}">${el('text', l.text)}${el('type', l.type)}</link>`,
    )
    .join('');
}

function extensionsXml(raw: string | undefined): string {
  return raw ? `<extensions>${raw}</extensions>` : '';
}

function extraXml(p: PointData, fields: readonly string[]): string {
  if (!p.extra) return '';
  return fields.map((f) => el(f, p.extra?.[f])).join('');
}

/** One point per line; children in GPX 1.1 wptType order. */
function pointXml(tag: string, p: PointData): string {
  const [lon, lat, ele] = p.position;
  const children =
    (ele !== undefined ? el('ele', formatNumber(ele)) : '') +
    el('time', p.time) +
    extraXml(p, EXTRA_BEFORE_NAME) +
    el('name', p.name) +
    el('cmt', p.cmt) +
    el('desc', p.desc) +
    extraXml(p, EXTRA_AFTER_DESC) +
    linksXml(p.links) +
    el('sym', p.sym) +
    el('type', p.type) +
    extraXml(p, EXTRA_AFTER_TYPE) +
    extensionsXml(p.extensionsXml);
  const open = `<${tag} lat="${formatNumber(lat)}" lon="${formatNumber(lon)}"`;
  return children ? `${open}>${children}</${tag}>` : `${open}/>`;
}

function lineMetaXml(m: LineMeta, indent: string): string[] {
  return [
    el('name', m.name),
    el('cmt', m.cmt),
    el('desc', m.desc),
    el('src', m.src),
    linksXml(m.links),
    m.number !== undefined ? el('number', String(m.number)) : '',
    el('type', m.type),
    extensionsXml(m.extensionsXml),
  ]
    .filter(Boolean)
    .map((s) => indent + s);
}

function computeBounds(features: TripFeature[]) {
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;
  const visit = (p: PointData) => {
    const [lon, lat] = p.position;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  };
  for (const f of features) {
    if (f.kind === 'waypoint') visit(f);
    else if (f.kind === 'route') f.points.forEach(visit);
    else f.segments.forEach((s) => s.points.forEach(visit));
  }
  return Number.isFinite(minLat) ? { minLat, minLon, maxLat, maxLon } : null;
}

export interface GpxWriteOptions {
  creator?: string;
}

export function writeGpx(trip: TripData, opts: GpxWriteOptions = {}): string {
  const creator = opts.creator ?? 'Stupid Simple Maps';
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>'];

  const nsAttrs = Object.entries(trip.namespaces ?? {})
    .filter(([prefix]) => prefix !== 'xsi')
    .map(([prefix, uri]) => ` xmlns:${prefix}="${escapeXml(uri)}"`)
    .join('');
  out.push(
    `<gpx version="1.1" creator="${escapeXml(creator)}" xmlns="${GPX11_NS}"` +
      ` xmlns:xsi="${XSI_NS}"${nsAttrs}` +
      ` xsi:schemaLocation="${GPX11_NS} ${GPX11_XSD}">`,
  );

  const m = trip.metadata;
  const bounds = computeBounds(trip.features);
  const metaChildren = [
    el('name', m.name),
    el('desc', m.desc),
    linksXml(m.links),
    el('time', m.time),
    el('keywords', m.keywords),
    bounds
      ? `<bounds minlat="${bounds.minLat}" minlon="${bounds.minLon}" maxlat="${bounds.maxLat}" maxlon="${bounds.maxLon}"/>`
      : '',
    extensionsXml(m.extensionsXml),
  ].filter(Boolean);
  if (metaChildren.length) {
    out.push('  <metadata>', ...metaChildren.map((c) => '    ' + c), '  </metadata>');
  }

  // GPX 1.1 requires all <wpt> before <rte> before <trk>.
  for (const f of trip.features) if (f.kind === 'waypoint') out.push('  ' + pointXml('wpt', f));
  for (const f of trip.features) {
    if (f.kind !== 'route') continue;
    out.push('  <rte>', ...lineMetaXml(f, '    '));
    for (const p of f.points) out.push('    ' + pointXml('rtept', p));
    out.push('  </rte>');
  }
  for (const f of trip.features) {
    if (f.kind !== 'track') continue;
    out.push('  <trk>', ...lineMetaXml(f, '    '));
    for (const s of f.segments) {
      out.push('    <trkseg>');
      for (const p of s.points) out.push('      ' + pointXml('trkpt', p));
      if (s.extensionsXml) out.push('      ' + extensionsXml(s.extensionsXml));
      out.push('    </trkseg>');
    }
    out.push('  </trk>');
  }

  if (trip.rootExtensionsXml) out.push('  ' + extensionsXml(trip.rootExtensionsXml));
  out.push('</gpx>', '');
  return out.join('\n');
}
