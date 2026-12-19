// One-time MapLibre setup shared by every screen: worker location and the pmtiles:// protocol.
import * as maplibregl from 'maplibre-gl';
import { Protocol } from 'pmtiles';

maplibregl.setWorkerUrl(new URL('../vendor/maplibre-gl-worker.mjs', import.meta.url).href);
export const protocol = new Protocol();
maplibregl.addProtocol('pmtiles', protocol.tile);
export { maplibregl };
