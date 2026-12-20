#!/usr/bin/env python3
"""Build the trail layer for one basemap region, as newline-delimited GeoJSON for tippecanoe.

Sources (all optional except OSM):
  * OpenStreetMap: footpaths, tracks, bridleways and steps, with names, plus membership in
    hiking route relations (Appalachian Trail, Mountains-to-Sea Trail, ...).
  * Official trail datasets from ArcGIS REST services (USFS, NPS), public domain. Only the
    parts that OSM does not already have (more than MATCH_M from any OSM trail) are kept, so
    the map is not cluttered with near-duplicate lines and the routing graph gains only the
    missing pieces. Each kept piece is joined to the OSM trail it starts or ends near.

Usage:
  trails.py --osm trails.osm.pbf --bbox W,S,E,N [--sources trail-sources.json] --out trails.geojsonl

Needs: pyosmium (pip install osmium). Official sources use only the standard library and are
best-effort: a source that fails is reported and skipped.
"""

import argparse
import json
import math
import sys
import time
import urllib.parse
import urllib.request

import osmium

TRAIL_HIGHWAYS = {'path', 'footway', 'track', 'bridleway', 'steps', 'cycleway'}
SKIP_FOOTWAY = {'sidewalk', 'crossing', 'access_aisle', 'traffic_island'}
NO_ACCESS = {'private', 'no'}
NETWORK_RANK = {'iwn': 4, 'nwn': 3, 'rwn': 2, 'lwn': 1}

MATCH_M = 25  # an official trail closer than this to an OSM trail is "already in OSM"
MIN_GAP_M = 150  # keep only official-only stretches at least this long
SAMPLE_M = 15
CELL_M = 50


# For tippecanoe -j: route members from z8/z10, named trails from z12, everything from z13.
# (Per-feature "tippecanoe": {"minzoom"} drops some lines at higher zooms in tippecanoe 2.49.)
TIPPECANOE_FILTER = {'*': ['any', ['>=', '$zoom', 13], ['all', ['>=', '$zoom', 12], ['<=', 'mz', 12]],
                           ['all', ['>=', '$zoom', 10], ['<=', 'mz', 10]], ['<=', 'mz', 8]]}


def warn(msg):
    # Shows up as an annotation on the GitHub Actions run.
    print(f'::warning::{msg}', file=sys.stderr)


# ---- OpenStreetMap ---------------------------------------------------------------------

class Routes(osmium.SimpleHandler):
    """Pass 1: hiking route relations -> way id -> [(rank, name, network)]."""

    def __init__(self):
        super().__init__()
        self.ways = {}

    def relation(self, r):
        t = r.tags
        if t.get('type') not in ('route', 'superroute') or t.get('route') not in ('hiking', 'foot'):
            return
        name = t.get('name') or t.get('ref')
        if not name:
            return
        net = t.get('network', '')
        rank = NETWORK_RANK.get(net, 0)
        for m in r.members:
            if m.type == 'w':
                self.ways.setdefault(m.ref, []).append((rank, name, net))


class Ways(osmium.SimpleHandler):
    """Pass 2: trail ways with geometry."""

    def __init__(self, routes, bbox, emit):
        super().__init__()
        self.routes = routes
        self.bbox = bbox
        self.emit = emit
        self.count = 0

    def way(self, w):
        t = w.tags
        hw = t.get('highway')
        rel = self.routes.get(w.id)
        if hw not in TRAIL_HIGHWAYS and not rel:
            return
        if hw == 'footway' and t.get('footway') in SKIP_FOOTWAY and not rel:
            return
        if t.get('access') in NO_ACCESS and t.get('foot') not in ('yes', 'designated', 'permissive') and not rel:
            return
        if t.get('foot') == 'no' and not rel:
            return
        try:
            coords = [(round(n.lon, 7), round(n.lat, 7)) for n in w.nodes if n.location.valid()]
        except osmium.InvalidLocationError:
            return
        if len(coords) < 2:
            return
        w0, s0, e0, n0 = self.bbox
        if all(not (w0 <= x <= e0 and s0 <= y <= n0) for x, y in coords):
            return
        # Ways that are only here because a hiking route uses them: a road walk is a road, not a
        # trail (shown as such in the app); members without a highway tag stay 'path'.
        kind = hw if hw in TRAIL_HIGHWAYS else 'road' if hw else 'path'
        props = {'src': 'osm', 'kind': kind}
        name = t.get('name')
        if name:
            props['name'] = name
        if t.get('ref'):
            props['ref'] = t.get('ref')
        if t.get('sac_scale'):
            props['sac'] = t.get('sac_scale')
        if t.get('informal') == 'yes':
            props['informal'] = 1
        minzoom = 13
        if rel:
            rel = sorted(set(rel), reverse=True)
            props['route'] = '; '.join(dict.fromkeys(n for _, n, _ in rel))
            best = rel[0][0]
            props['rnet'] = rel[0][2] or 'lwn'
            minzoom = 8 if best >= 3 else 10
        elif name:
            minzoom = 12
        self.count += 1
        self.emit(props, [coords], minzoom)


def osm_trails(path, bbox, emit):
    routes = Routes()
    routes.apply_file(path)
    print(f'OSM: {len(routes.ways)} ways in hiking routes', file=sys.stderr)
    ways = Ways(routes.ways, bbox, emit)
    ways.apply_file(path, locations=True, idx='flex_mem')
    print(f'OSM: {ways.count} trail ways', file=sys.stderr)


# ---- ArcGIS REST (official datasets) ---------------------------------------------------

def http_json(url, params, tries=4):
    data = urllib.parse.urlencode(params).encode()
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers={'User-Agent': 'stupidsimplemaps-trails/1'})
            with urllib.request.urlopen(req, timeout=120) as r:
                out = json.load(r)
            if 'error' in out:
                raise RuntimeError(out['error'])
            return out
        except Exception as e:  # noqa: BLE001
            if i == tries - 1:
                raise
            print(f'  retry after {e}', file=sys.stderr)
            time.sleep(5 * (i + 1))


def check_fields(src):
    """Warn about configured attribute names the layer doesn't have (services change)."""
    try:
        info = http_json(src['url'], {'f': 'json'}, tries=2)
    except Exception as e:  # noqa: BLE001
        warn(f"{src['id']}: couldn't read layer info: {e}")
        return
    names = [f['name'] for f in info.get('fields') or []]
    print(f"  layer '{info.get('name')}', fields: {', '.join(names)}", file=sys.stderr)
    for key in ('name', 'ref', 'class'):
        if src.get(key) and src[key].lower() not in [n.lower() for n in names]:
            warn(f"{src['id']}: field {src[key]} not found; available: {', '.join(names)}")


def arcgis_features(layer_url, bbox, where='1=1', batch=250):
    """All features of an ArcGIS layer intersecting bbox, as GeoJSON features (lon/lat)."""
    geom = {
        'geometry': ','.join(map(str, bbox)),
        'geometryType': 'esriGeometryEnvelope',
        'inSR': 4326,
        'spatialRel': 'esriSpatialRelIntersects',
    }
    ids = http_json(f'{layer_url}/query', {**geom, 'where': where, 'returnIdsOnly': 'true', 'f': 'json'})
    oids = sorted(ids.get('objectIds') or [])
    print(f'  {len(oids)} features', file=sys.stderr)
    for i in range(0, len(oids), batch):
        page = http_json(f'{layer_url}/query', {
            'objectIds': ','.join(map(str, oids[i:i + batch])),
            'outFields': '*',
            'outSR': 4326,
            'geometryPrecision': 7,
            'f': 'geojson',
        })
        yield from page.get('features', [])


def lines_of(geometry):
    if not geometry:
        return []
    if geometry['type'] == 'LineString':
        return [geometry['coordinates']]
    if geometry['type'] == 'MultiLineString':
        return geometry['coordinates']
    return []


# ---- conflation: keep only what OSM lacks ------------------------------------------------

class OsmIndex:
    def __init__(self, lat0):
        self.kx = 111320 * math.cos(math.radians(lat0))
        self.ky = 110540
        self.wanted = None  # only index segments in these cells (None = all)
        self.segs = []  # (ax, ay, bx, by, lon/lat of a, lon/lat of b)
        self.cells = {}

    def xy(self, c):
        return c[0] * self.kx, c[1] * self.ky

    def add_line(self, coords):
        for a, b in zip(coords, coords[1:]):
            ax, ay = self.xy(a)
            bx, by = self.xy(b)
            cells = [(cx, cy)
                     for cx in range(int(min(ax, bx) // CELL_M), int(max(ax, bx) // CELL_M) + 1)
                     for cy in range(int(min(ay, by) // CELL_M), int(max(ay, by) // CELL_M) + 1)]
            if self.wanted is not None:
                cells = [c for c in cells if c in self.wanted]
                if not cells:
                    continue
            si = len(self.segs)
            self.segs.append((ax, ay, bx, by, a, b))
            for c in cells:
                self.cells.setdefault(c, []).append(si)

    def nearest(self, c, max_d):
        """(distance, lon/lat of the nearest point) on any OSM trail within max_d, or None."""
        px, py = self.xy(c)
        r = int(math.ceil(max_d / CELL_M))
        cx0, cy0 = int(px // CELL_M), int(py // CELL_M)
        best = None
        seen = set()
        for cx in range(cx0 - r, cx0 + r + 1):
            for cy in range(cy0 - r, cy0 + r + 1):
                for si in self.cells.get((cx, cy), ()):
                    if si in seen:
                        continue
                    seen.add(si)
                    ax, ay, bx, by, a, b = self.segs[si]
                    dx, dy = bx - ax, by - ay
                    L = dx * dx + dy * dy
                    t = 0 if L == 0 else max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L))
                    qx, qy = ax + t * dx, ay + t * dy
                    d = math.hypot(px - qx, py - qy)
                    if d <= max_d and (best is None or d < best[0]):
                        best = (d, (round(a[0] + t * (b[0] - a[0]), 7), round(a[1] + t * (b[1] - a[1]), 7)))
        return best


def densify(coords, idx, step, flags=None):
    """Points every <= step metres. If flags is a list, it gets True for original vertices."""
    out = [tuple(coords[0][:2])]
    if flags is not None:
        flags.append(True)
    for a, b in zip(coords, coords[1:]):
        ax, ay = idx.xy(a)
        bx, by = idx.xy(b)
        n = max(1, int(math.hypot(bx - ax, by - ay) // step))
        for k in range(1, n + 1):
            t = k / n
            out.append((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
            if flags is not None:
                flags.append(k == n)
    return out


def length_m(coords, idx):
    s = 0
    for a, b in zip(coords, coords[1:]):
        ax, ay = idx.xy(a)
        bx, by = idx.xy(b)
        s += math.hypot(bx - ax, by - ay)
    return s


def gaps(coords, idx):
    """Stretches of an official line that are not near any OSM trail, joined to OSM at their ends."""
    orig = []
    pts = densify(coords, idx, SAMPLE_M, orig)
    near = [idx.nearest(p, MATCH_M) for p in pts]
    out = []
    i = 0
    while i < len(pts):
        if near[i]:
            i += 1
            continue
        j = i
        while j < len(pts) and not near[j]:
            j += 1
        # Original vertices only (plus the first and last sample), not every sample.
        piece = [p for k, p in enumerate(pts[i:j], i) if orig[k] or k in (i, j - 1)]
        # Start/end on the OSM trail where the official line leaves/rejoins it.
        if i > 0:
            piece.insert(0, near[i - 1][1])
        if j < len(pts):
            piece.append(near[j][1])
        if len(piece) >= 2 and length_m(piece, idx) >= MIN_GAP_M:
            out.append([(round(x, 7), round(y, 7)) for x, y in piece])
        i = j
    return out


def fetch_official(sources, bbox):
    """[(source id, props, [line coords...])] for every official source that answers."""
    out = []
    for src in sources:
        sid = src['id']
        print(f'{sid}: {src["url"]}', file=sys.stderr)
        feats = []
        check_fields(src)
        try:
            for f in arcgis_features(src['url'], bbox, src.get('where', '1=1')):
                p = {k.lower(): v for k, v in (f.get('properties') or {}).items()}
                get = lambda key: (p.get(src[key].lower()) if src.get(key) else None)  # noqa: E731
                props = {'src': sid, 'kind': 'path'}
                name = get('name')
                if isinstance(name, str) and name.strip() and name.strip().upper() not in ('N/A', 'UNKNOWN', 'NONE', 'UNNAMED'):
                    props['name'] = name.strip().title() if name.isupper() else name.strip()
                ref = get('ref')
                if ref not in (None, ''):
                    props['ref'] = str(ref)
                cls = get('class')
                if cls not in (None, ''):
                    props['class'] = str(cls)
                lines = [l for l in lines_of(f.get('geometry')) if len(l) >= 2]
                if lines:
                    feats.append((props, lines))
        except Exception as e:  # noqa: BLE001
            warn(f'{sid} trails skipped: {e}')
            continue
        if not feats:
            warn(f'{sid}: no trails in this region (check the service URL and filter)')
        out.append((sid, feats))
    return out


def needed_cells(official, idx):
    cells = set()
    for _, feats in official:
        for _, lines in feats:
            for line in lines:
                for p in densify(line, idx, SAMPLE_M):
                    x, y = idx.xy(p)
                    cx, cy = int(x // CELL_M), int(y // CELL_M)
                    for dx in (-1, 0, 1):
                        for dy in (-1, 0, 1):
                            cells.add((cx + dx, cy + dy))
    return cells


def conflate(official, idx, emit):
    for sid, feats in official:
        kept = total = 0
        for props, lines in feats:
            for line in lines:
                total += 1
                for piece in gaps(line, idx):
                    kept += 1
                    emit(props, [piece], 12 if 'name' in props else 13)
        print(f'{sid}: {total} lines, kept {kept} pieces that OSM lacks', file=sys.stderr)


# ---- main ------------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--osm')
    ap.add_argument('--bbox')
    ap.add_argument('--sources', help='JSON list of official ArcGIS trail layers')
    ap.add_argument('--out')
    ap.add_argument('--print-filter', action='store_true', help='print the tippecanoe -j filter and exit')
    a = ap.parse_args()
    if a.print_filter:
        print(json.dumps(TIPPECANOE_FILTER))
        return
    bbox = [float(v) for v in a.bbox.split(',')]

    official = []
    if a.sources:
        with open(a.sources) as f:
            official = fetch_official(json.load(f), bbox)
    idx = OsmIndex((bbox[1] + bbox[3]) / 2)
    idx.wanted = needed_cells(official, idx)

    out = open(a.out, 'w')
    fid = [0]
    counts = {}

    def emit(props, lines, minzoom):
        for coords in lines:
            fid[0] += 1
            counts[props['src']] = counts.get(props['src'], 0) + 1
            out.write(json.dumps({
                'type': 'Feature',
                'id': fid[0],
                # Lowest zoom to show it at; tippecanoe's -j filter reads this (see TIPPECANOE_FILTER).
                'properties': {**props, 'mz': minzoom},
                'geometry': {'type': 'LineString', 'coordinates': coords},
            }, separators=(',', ':')) + '\n')

    def emit_osm(props, lines, minzoom):
        if idx.wanted:
            for coords in lines:
                idx.add_line(coords)
        emit(props, lines, minzoom)

    osm_trails(a.osm, bbox, emit_osm)
    conflate(official, idx, emit)
    out.close()
    print(f'wrote {fid[0]} features: {counts}', file=sys.stderr)
    print(f'::notice::trails {counts}', file=sys.stderr)


if __name__ == '__main__':
    main()
