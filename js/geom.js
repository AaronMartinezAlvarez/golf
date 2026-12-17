// Pure geometry + statistics. No DOM access, so it can be unit-tested in Node.
//
// Coordinate conventions
//  * "norm" points: {x, y} in [0,1], fractions of the hole image width/height,
//    origin top-left, y pointing down. Stored for every shot, so markers stay
//    aligned at any zoom or screen size.
//  * "px" points: norm * natural image size. Used for all geometry, because a
//    non-square image would distort angles/distances in norm space.
//  * Yards are only produced when the image has a scale calibration
//    (yardsPerPx). Otherwise distance functions return null.

// Points may lie a little outside the image (big misses marked beyond the picture edge).
export const NORM_MARGIN = 1;
export function isValidNorm(p) {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) &&
    p.x >= -NORM_MARGIN && p.x <= 1 + NORM_MARGIN && p.y >= -NORM_MARGIN && p.y <= 1 + NORM_MARGIN;
}

export function toPx(p, img) {
  return { x: p.x * img.width, y: p.y * img.height };
}

export function toNorm(p, img) {
  return { x: p.x / img.width, y: p.y / img.height };
}

export function pxDist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** yards per image pixel, or null when the image is not scale-calibrated. */
export function yardsPerPx(img) {
  const s = img && img.scale;
  if (!s || !s.toScaleConfirmed || !(s.yardsPerPx > 0)) return null;
  return s.yardsPerPx;
}

/** Distance in yards between two norm points, or null if not calibrated. */
export function distYds(a, b, img) {
  const k = yardsPerPx(img);
  if (k == null || !isValidNorm(a) || !isValidNorm(b)) return null;
  return pxDist(toPx(a, img), toPx(b, img)) * k;
}

/** Compute yards-per-pixel from two norm points and a known distance. */
export function computeScale(a, b, yards, img) {
  if (!isValidNorm(a) || !isValidNorm(b) || !(yards > 0)) return null;
  const d = pxDist(toPx(a, img), toPx(b, img));
  if (d < 5) return null; // points too close to give a stable scale
  return yards / d;
}

/** Ray-casting point-in-polygon. Valid in norm space (affine invariant). */
export function pointInPolygon(p, poly) {
  if (!p || !Array.isArray(poly) || poly.length < 3) return null;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) &&
        p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * Landing position relative to the target, in a golfer-centred frame.
 * Axes: "long" runs along tee->target (positive = past the target),
 * "lat" is perpendicular (positive = right of the line, as seen from the tee).
 * Returns values in image px, plus yards when the image is scale-calibrated.
 * Returns null when tee/target/landing are missing or tee==target.
 */
export function targetRelative(landing, target, tee, img) {
  if (![landing, target, tee].every(isValidNorm)) return null;
  const L = toPx(landing, img), T = toPx(target, img), E = toPx(tee, img);
  const fx = T.x - E.x, fy = T.y - E.y;
  const len = Math.hypot(fx, fy);
  if (len < 1e-6) return null;
  const ux = fx / len, uy = fy / len;      // forward unit vector
  const rx = -uy, ry = ux;                 // right unit vector (image y points down)
  const dx = L.x - T.x, dy = L.y - T.y;
  const longPx = dx * ux + dy * uy;
  const latPx = dx * rx + dy * ry;
  const k = yardsPerPx(img);
  return {
    latPx, longPx, teeToTargetPx: len,
    lat: k == null ? null : latPx * k,
    long: k == null ? null : longPx * k,
    teeToTarget: k == null ? null : len * k,
  };
}

// ---------------------------------------------------------------- statistics

export function mean(xs) {
  return xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : NaN;
}

export function sd(xs) {
  const n = xs.length;
  if (n < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, v) => s + (v - m) ** 2, 0) / (n - 1));
}

/** Upper quantile of the F(2, k) distribution: closed form exists for df1 = 2. */
export function fQuantile2(k, p) {
  return (k / 2) * (Math.pow(1 - p, -2 / k) - 1);
}

/**
 * Bivariate summary + ellipses for points [{x,y}] (any consistent units).
 *
 * prediction ellipse: region expected to contain a stated fraction (default
 *   95%) of *future individual shots*, assuming roughly bivariate-normal
 *   scatter. Accounts for the uncertainty of estimating mean and covariance
 *   from n shots (Hotelling-type prediction region), so it is wider at small n.
 * mean confidence ellipse: region for the *average* landing position. Shrinks
 *   as n grows. This is NOT shot variability.
 *
 * Ellipses are withheld (reason given) for n < minN or near-degenerate data.
 */
export function bivariateSummary(pts, { p = 0.95, minN = 5 } = {}) {
  const n = pts.length;
  const out = { n, mean: null, cov: null, sdX: NaN, sdY: NaN, prediction: null, meanCI: null, reason: null };
  if (n === 0) { out.reason = 'No shots'; return out; }
  const mx = mean(pts.map(q => q.x)), my = mean(pts.map(q => q.y));
  out.mean = { x: mx, y: my };
  if (n < 2) { out.reason = 'Need at least 2 shots for spread'; return out; }
  let sxx = 0, syy = 0, sxy = 0;
  for (const q of pts) { const dx = q.x - mx, dy = q.y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  sxx /= n - 1; syy /= n - 1; sxy /= n - 1;
  out.cov = { xx: sxx, yy: syy, xy: sxy };
  out.sdX = Math.sqrt(sxx); out.sdY = Math.sqrt(syy);
  if (n < minN) { out.reason = `Ellipse needs at least ${minN} shots (have ${n})`; return out; }
  // eigen decomposition of 2x2 symmetric matrix
  const tr = sxx + syy, det = sxx * syy - sxy * sxy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc, l2 = tr / 2 - disc;
  if (!(l1 > 0) || l2 <= l1 * 1e-4) { out.reason = 'Shots lie almost on a line; ellipse would be misleading'; return out; }
  const angle = Math.abs(sxy) < 1e-12 ? (sxx >= syy ? 0 : Math.PI / 2) : Math.atan2(l1 - sxx, sxy);
  const F = fQuantile2(n - 2, p);
  const kPred = (2 * (n - 1) * (n + 1)) / (n * (n - 2)) * F;
  const kMean = (2 * (n - 1)) / (n * (n - 2)) * F;
  const mk = k => ({ cx: mx, cy: my, rx: Math.sqrt(k * l1), ry: Math.sqrt(k * l2), angle, p });
  out.prediction = mk(kPred);
  out.meanCI = mk(kMean);
  return out;
}

/** Sample points along an ellipse for drawing. */
export function ellipsePoints(e, steps = 72) {
  const pts = [], c = Math.cos(e.angle), s = Math.sin(e.angle);
  for (let i = 0; i < steps; i++) {
    const t = (2 * Math.PI * i) / steps;
    const ex = e.rx * Math.cos(t), ey = e.ry * Math.sin(t);
    pts.push({ x: e.cx + ex * c - ey * s, y: e.cy + ex * s + ey * c });
  }
  return pts;
}

/**
 * Smooth closed outline through the tapped points (Catmull-Rom spline),
 * returned as a dense polygon. Catmull-Rom is affine-invariant, so smoothing
 * in normalised coordinates is identical to smoothing in pixels. The SAME
 * polygon is used for drawing and for in/out tests, so what you see is what
 * the statistics use.
 */
export function smoothClosed(pts, steps = 8) {
  if (!Array.isArray(pts) || pts.length < 3) return pts || [];
  const n = pts.length, out = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
    for (let k = 0; k < steps; k++) {
      const t = k / steps, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push({ x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y) });
    }
  }
  return out;
}

/** Is p inside the smoothed area traced through pts? null if the area is undefined. */
export function inArea(p, pts) {
  if (!Array.isArray(pts) || pts.length < 3) return null;
  return pointInPolygon(p, smoothClosed(pts));
}
