// Traced hole features (fairway, bunkers, water...) and the drawn "map" view.
// Features are stored on the image record in that image's normalised
// coordinates, so drawings, photos and shots always line up.
import { smoothClosed, inArea } from './geom.js';

export const FEATURE_TYPES = [
  { id: 'fairway', label: 'Fairway' },
  { id: 'bunker', label: 'Bunker' },
  { id: 'water', label: 'Water' },
  { id: 'teebox', label: 'Tee box' },
  { id: 'trees', label: 'Trees' },
  { id: 'green2', label: 'Other green' },
];
const DRAW_ORDER = ['trees', 'fairway', 'teebox', 'green2', 'bunker', 'water'];

export const features = img => (img?.features || []).filter(f => f.pts?.length >= 3);
export const hasMap = img => features(img).length > 0 || img?.green?.outline?.length >= 3;

/** 'map' | 'photo' | 'both' actually used for this image. */
export function effectiveStyle(pref, img) {
  if (!hasMap(img)) return 'photo';
  // only a green edge drawn (e.g. a screenshot course): the drawn map would be nearly empty, so show the photo
  if (!features(img).length && pref !== 'both') return 'photo';
  return pref === 'photo' || pref === 'both' ? pref : 'map';
}

/** Shapes for MapView, drawn under the markers. */
export function mapShapes(img, style, { editing = false } = {}) {
  const shapes = [];
  const map = style !== 'photo';
  if (style === 'map') shapes.push({ type: 'rect', cls: 'f-rough' });
  if (map) {
    const fs = features(img).slice().sort((a, b) => DRAW_ORDER.indexOf(a.type) - DRAW_ORDER.indexOf(b.type));
    for (const f of fs) shapes.push({ type: 'poly', pts: smoothClosed(f.pts), cls: `f-${f.type}${style === 'both' ? ' see' : ''}` });
  }
  if (img?.green?.outline?.length >= 3) shapes.push({ type: 'poly', pts: smoothClosed(img.green.outline), cls: map ? `f-green${style === 'both' ? ' see' : ''}` : 'green-outline' + (editing ? ' editing' : '') });
  return shapes;
}

export function inGreen(p, img) { return inArea(p, img?.green?.outline); }

/** Where a ball finished: water > bunker > green > fairway > rough. null if nothing traced. */
export function lieOf(p, img) {
  if (!p || !img) return null;
  const fs = features(img);
  const inType = t => fs.some(f => f.type === t && inArea(p, f.pts));
  if (inType('water')) return 'water';
  if (inType('bunker')) return 'bunker';
  const g = inGreen(p, img);
  if (g) return 'green';
  if (inType('fairway')) return 'fairway';
  if (fs.some(f => f.type === 'fairway') && g != null) return 'rough';
  return null;
}

/** Hazard counts for a set of shots on one image; null per type if not traced. */
export function hazardCounts(shots, img) {
  const fs = features(img);
  const out = {};
  for (const t of ['bunker', 'water']) {
    const polys = fs.filter(f => f.type === t);
    if (!polys.length) { out[t] = null; continue; }
    const hits = shots.filter(s => polys.some(f => inArea(s.landing, f.pts))).length;
    out[t] = { hits, n: shots.length, pct: shots.length ? (100 * hits) / shots.length : 0 };
  }
  return out;
}
