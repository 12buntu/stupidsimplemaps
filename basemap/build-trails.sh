#!/usr/bin/env bash
# Build one region's trail layer: build-trails.sh '<regions.json row>' out.pmtiles
# Needs osmium-tool, tippecanoe, and pyosmium in $PYTHON (default python3).
set -euo pipefail
ROW=$1
OUT=$2
PYTHON=${PYTHON:-python3}
HERE=$(cd "$(dirname "$0")" && pwd)
BBOX=$(jq -r '.bbox | join(",")' <<<"$ROW")
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# OSM: Geofabrik extracts, reduced to trail ways and hiking route relations (with members).
for G in $(jq -r '.osm[]' <<<"$ROW"); do
  N=$(basename "$G")
  curl -sSfL --retry 3 -o "$WORK/$N.osm.pbf" "https://download.geofabrik.de/$G-latest.osm.pbf"
  osmium tags-filter "$WORK/$N.osm.pbf" \
    w/highway=path,footway,track,bridleway,steps,cycleway r/route=hiking,foot \
    -o "$WORK/$N.trails.pbf" --overwrite
  rm "$WORK/$N.osm.pbf"
done
osmium merge "$WORK"/*.trails.pbf -o "$WORK/all.pbf" --overwrite

"$PYTHON" -I "$HERE/trails.py" --osm "$WORK/all.pbf" --bbox="$BBOX" \
  --sources "$HERE/trail-sources.json" --out "$WORK/trails.geojsonl"

tippecanoe -q -o "$OUT" -l trails -Z8 -z14 \
  -j "$("$PYTHON" -I "$HERE/trails.py" --print-filter)" \
  --simplify-only-low-zooms --no-tile-size-limit --no-feature-limit --force \
  --attribution='© OpenStreetMap contributors; US Forest Service; National Park Service' \
  "$WORK/trails.geojsonl"
