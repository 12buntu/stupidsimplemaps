// The default trail network of a trip: trail lines decoded from the trip's own trails.pmtiles
// (saved at trip creation), joined across tile borders, for routing and for tapping a trail.
// Pure module apart from the archive it reads; used by the importer and the tests.

import { tilesInBbox } from './geo.js';
import { tileLines, joinPieces } from './mvt.js';

export const TRAILS_LAYER = 'trails';

/**
 * @param archive  pmtiles.PMTiles over the trails file
 * @param bbox     [w, s, e, n] of the trip
 * @param zoom     zoom to read (the archive's max zoom: full detail)
 * @returns {Promise<Array<{id:string, props:object, coords:number[][]}>>}
 */
export async function readNetwork(archive, bbox, zoom, { signal } = {}) {
  const pieces = [];
  for (const { x, y } of tilesInBbox(bbox, zoom, zoom)) {
    signal?.throwIfAborted();
    const r = await archive.getZxy(zoom, x, y);
    if (r) pieces.push(...tileLines(new Uint8Array(r.data), TRAILS_LAYER, zoom, x, y));
  }
  return joinPieces(pieces).map((p, i) => ({
    id: `t${p.id ?? 'x'}-${i}`,
    props: tidyProps(p.props),
    coords: p.coords,
  }));
}

const KEEP = ['name', 'kind', 'src', 'route', 'rnet', 'ref', 'sac', 'class'];
function tidyProps(p) {
  const out = {};
  for (const k of KEEP) if (p[k] != null && p[k] !== '') out[k] = p[k];
  return out;
}

/** Human label for a default trail. */
export function trailLabel(props) {
  if (props.name) return props.name;
  if (props.route) return props.route;
  const kinds = { track: 'Track', bridleway: 'Bridleway', steps: 'Steps', cycleway: 'Bike path', footway: 'Footpath' };
  return kinds[props.kind] || 'Unnamed trail';
}

export const SOURCE_LABEL = { osm: 'OpenStreetMap', usfs: 'US Forest Service', nps: 'National Park Service' };
