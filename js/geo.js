// GPS <-> hole image coordinates. Pure functions (no DOM), unit-tested.
//
// An image can carry img.geo in one of two forms:
//  - 'osm-local': made by tools/build_course.py (OpenStreetMap course file):
//      origin lon/lat, rotation, px per metre and frame margins of the rendered map.
//  - 'two-point': made in the app by standing on two known points (tee, green
//      centre) and recording GPS at each: {pts:[{lon,lat,x,y}, {lon,lat,x,y}]}.
// Both map (lon, lat) to normalised image coords {x, y} and back.

const R = 6371008.8;
const DEG = Math.PI / 180;
const kx = lat => DEG * R * Math.cos(lat * DEG);   // metres per degree of longitude
const KY = DEG * R;                                   // metres per degree of latitude

export function metersBetween(a, b) {
  const lat0 = (a.lat + b.lat) / 2;
  return Math.hypot((b.lon - a.lon) * kx(lat0), (b.lat - a.lat) * KY);
}

export function hasGeo(img) {
  const g = img?.geo;
  if (!g) return false;
  if (g.type === 'osm-local') return Array.isArray(g.originLonLat) && g.pxPerM > 0;
  if (g.type === 'two-point') return g.pts?.length === 2;
  return false;
}

// complex helpers for the two-point similarity transform
const cmul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cdiv = (a, b) => { const d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
const csub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cadd = (a, b) => [a[0] + b[0], a[1] + b[1]];

function twoPoint(img) {
  const [p, q] = img.geo.pts;
  const lat0 = p.lat;
  // geo as complex: east + i*south (image y points down)
  const gz = pt => [(pt.lon - p.lon) * kx(lat0), -(pt.lat - p.lat) * KY];
  const iz = pt => [pt.x * img.width, pt.y * img.height];
  const A = cdiv(csub(iz(q), iz(p)), csub(gz(q), gz(p)));   // px per metre (with rotation)
  return { p, lat0, A, B: iz(p) };
}

/** GPS -> normalised image coords, or null if the image has no geo reference. */
export function lonLatToNorm(img, lon, lat) {
  if (!hasGeo(img)) return null;
  const g = img.geo;
  if (g.type === 'osm-local') {
    const [o0, o1] = g.originLonLat;
    const e = (lon - o0) * kx(g.lat0), n = (lat - o1) * KY;
    const ca = Math.cos(g.rotationRad), sa = Math.sin(g.rotationRad);
    const xr = e * ca - n * sa, yr = e * sa + n * ca;          // right, forward (metres)
    return { x: (xr + g.side_m) * g.pxPerM / img.width, y: (g.fwd_m - yr) * g.pxPerM / img.height };
  }
  const t = twoPoint(img);
  const z = cadd(cmul(t.A, [(lon - t.p.lon) * kx(t.lat0), -(lat - t.p.lat) * KY]), t.B);
  return { x: z[0] / img.width, y: z[1] / img.height };
}

/** Normalised image coords -> {lon, lat}, or null. */
export function normToLonLat(img, p) {
  if (!hasGeo(img) || !p) return null;
  const g = img.geo;
  if (g.type === 'osm-local') {
    const [o0, o1] = g.originLonLat;
    const xr = p.x * img.width / g.pxPerM - g.side_m, yr = g.fwd_m - p.y * img.height / g.pxPerM;
    const ca = Math.cos(g.rotationRad), sa = Math.sin(g.rotationRad);
    const e = ca * xr + sa * yr, n = -sa * xr + ca * yr;
    return { lon: o0 + e / kx(g.lat0), lat: o1 + n / KY };
  }
  const t = twoPoint(img);
  const m = cdiv(csub([p.x * img.width, p.y * img.height], t.B), t.A);
  return { lon: t.p.lon + m[0] / kx(t.lat0), lat: t.p.lat - m[1] / KY };
}

/** Image pixels per metre (for drawing the GPS accuracy circle). */
export function pxPerMeter(img) {
  if (!hasGeo(img)) return null;
  if (img.geo.type === 'osm-local') return img.geo.pxPerM;
  const A = twoPoint(img).A;
  return Math.hypot(A[0], A[1]);
}

/** Build a 'two-point' geo record from two image points and the GPS fixes taken there. */
export function makeTwoPointGeo(a, b) {
  return { type: 'two-point', pts: [{ lon: a.lon, lat: a.lat, x: a.x, y: a.y }, { lon: b.lon, lat: b.lat, x: b.x, y: b.y }], at: new Date().toISOString() };
}

/** Average several GPS fixes ({lat, lon, accuracy}), weighting the more accurate ones more. */
export function averageFixes(fixes) {
  if (!fixes.length) return null;
  let w = 0, lat = 0, lon = 0;
  for (const f of fixes) { const wi = 1 / Math.max(1, f.accuracy) ** 2; w += wi; lat += f.lat * wi; lon += f.lon * wi; }
  const best = Math.min(...fixes.map(f => f.accuracy));
  return { lat: lat / w, lon: lon / w, accuracy: best / Math.sqrt(fixes.length), n: fixes.length };
}

/**
 * Suggests which hole you are on from GPS, without flip-flopping:
 *  - only when you are within reach of a tee (default 25 m, more if GPS is poor),
 *  - the same hole must win `need` fixes in a row, spread over at least `minMs`,
 *  - a suggestion you dismiss stays quiet until you have walked away from that tee.
 * It never changes the hole itself; the screen shows a "Go to hole N" button.
 * tees: [{holeId, number, lon, lat}] (several per hole allowed: White, Red...)
 */
export class HoleSuggester {
  constructor({ reach = 25, need = 3, minMs = 6000, leave = 45 } = {}) {
    Object.assign(this, { reach, need, minMs, leave });
    this.cand = null; this.count = 0; this.since = 0; this.dismissed = new Map();
  }
  nearest(tees, fix) {
    let best = null;
    for (const t of tees) {
      const d = metersBetween(fix, t);
      if (!best || d < best.d) best = { holeId: t.holeId, number: t.number, d };
    }
    return best;
  }
  /** Returns {holeId, number, d} to suggest, or null. */
  update(tees, fix, currentHoleId, now = Date.now()) {
    if (!fix || !tees.length || !(fix.accuracy < 60)) { this.cand = null; this.count = 0; return null; }
    // forget dismissals once you are well away from that hole's tees
    for (const [hid] of this.dismissed) {
      const ds = tees.filter(t => t.holeId === hid).map(t => metersBetween(fix, t));
      if (!ds.length || Math.min(...ds) > this.leave) this.dismissed.delete(hid);
    }
    const n = this.nearest(tees, fix);
    const reach = Math.max(this.reach, fix.accuracy * 1.5);
    if (!n || n.d > reach) { this.cand = null; this.count = 0; return null; }
    if (this.cand !== n.holeId) { this.cand = n.holeId; this.count = 1; this.since = now; return null; }
    this.count++;
    if (this.count < this.need || now - this.since < this.minMs) return null;
    if (n.holeId === currentHoleId || this.dismissed.has(n.holeId)) return null;
    return n;
  }
  dismiss(holeId) { this.dismissed.set(holeId, true); }
}
