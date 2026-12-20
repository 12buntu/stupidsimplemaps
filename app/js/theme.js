// Palette shared by the map style, map overlays and the elevation chart (CSS has the same values).
export const C = {
  forest: '#183D2B',
  bark: '#563B29',
  ember: '#C66B32',
  gold: '#DCAF45',
  parchment: '#E6DCC3',
  emberText: '#9A4A1C', // ember dark enough for small text
  goldText: '#7A5A10',
  gps: '#2F6FD0', // location stays blue so it never reads as a trail or route
};

// Square grid of bark dots on parchment, 10 CSS px apart: the map's background where nothing
// is saved or tiles have not drawn yet. Registered on demand (styleimagemissing).
export const DOTS_IMAGE = 'ssm-dots';
export function addDotsImage(map) {
  if (map.hasImage(DOTS_IMAGE)) return;
  const s = 20; // 10 px at pixelRatio 2
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d');
  ctx.fillStyle = C.parchment;
  ctx.fillRect(0, 0, s, s);
  ctx.fillStyle = 'rgba(86, 59, 41, 0.24)';
  ctx.beginPath();
  ctx.arc(s / 2, s / 2, 2.3, 0, Math.PI * 2);
  ctx.fill();
  map.addImage(DOTS_IMAGE, ctx.getImageData(0, 0, s, s), { pixelRatio: 2 });
}
export function useDots(map) {
  // MapLibre 6 fires styleimagemissing only after a tile has given up on the image, so fill-pattern tiles
  // came out blank; the resolver adds it before the tile is built.
  map.setMissingStyleImageResolver?.((id) => { if (id === DOTS_IMAGE) addDotsImage(map); });
  map.on('styleimagemissing', (e) => {
    if (e.id === DOTS_IMAGE) addDotsImage(map);
  });
}
