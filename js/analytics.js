// Pure filtering + statistics for the Analysis tab (unit-tested in Node).
import { hazardCounts, inGreen } from './holemap.js';
import { bivariateSummary, targetRelative, toPx, toNorm, yardsPerPx, distYds, mean, sd } from './geom.js';
import { lieOf, features } from './holemap.js';

/** filters: {playerIds:[], clubs:[], quality:'all'|'good'|'bad', types:[], roundId, from:'YYYY-MM-DD', to} */
export function filterShots(shots, f = {}) {
  return shots.filter(s => {
    if (f.playerIds?.length && !f.playerIds.includes(s.playerId)) return false;
    if (f.clubs?.length && !f.clubs.includes(s.club)) return false;
    if (f.quality && f.quality !== 'all' && s.quality !== f.quality) return false;
    if (f.types?.length && !f.types.includes(s.shotType)) return false;
    if (f.roundId && s.roundId !== f.roundId) return false;
    const day = localDay(s.createdAt);
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
    return true;
  });
}

export function localDay(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Stats for shots that all sit on ONE image (one hole view).
 * Spatial spread is computed in image pixels (valid for any image), then
 * converted to yards only when the image has a scale calibration.
 * Directional tendencies use each shot's own tee->flag axis.
 */
/** Shot-based GIR: only decidable for a tee shot on a par 3 (green must be reached in par-2 = 1 stroke). */
export function isGIRShot(shot, par, onGreen) {
  if (onGreen == null || par !== 3 || shot.shotType !== 'tee') return null;
  return onGreen;
}

export function holeStats(shots, img, par = null) {
  const valid = shots.filter(s => s.landing && s.imageId === img.id);
  const k = yardsPerPx(img);
  const out = { n: valid.length, k, green: null, gir: null, mean: null, ellipse: null, reason: null, rel: null };
  if (!valid.length) { out.reason = 'No shots match the filters'; return out; }

  const outline = img.green?.outline;
  if (outline?.length >= 3) {
    const hits = valid.filter(s => inGreen(s.landing, img)).length;
    out.green = { hits, n: valid.length, pct: (100 * hits) / valid.length };
    const g = valid.map(s => isGIRShot(s, par, inGreen(s.landing, img))).filter(v => v != null);
    if (g.length) { const gh = g.filter(Boolean).length; out.gir = { hits: gh, n: g.length, pct: (100 * gh) / g.length }; }
  }

  out.hazards = hazardCounts(valid, img);
  const px = valid.map(s => toPx(s.landing, img));
  const bs = bivariateSummary(px);
  out.mean = toNorm(bs.mean, img);
  out.ellipse = bs.prediction;          // in px; caller converts points to norm
  out.reason = bs.reason;

  const rels = valid.map(s => targetRelative(s.landing, s.flag, s.tee, img)).filter(Boolean);
  if (rels.length) {
    // shots within half a pixel of the line count as neither side
    const cnt = f => rels.filter(f).length;
    out.rel = { n: rels.length, left: cnt(r => r.latPx < -0.5), right: cnt(r => r.latPx > 0.5),
      short: cnt(r => r.longPx < -0.5), long: cnt(r => r.longPx > 0.5),
      excluded: valid.length - rels.length, yards: null };
    if (k) {
      const lat = rels.map(r => r.lat), lon = rels.map(r => r.long);
      out.rel.yards = { meanLat: mean(lat), meanLong: mean(lon), sdLat: sd(lat), sdLong: sd(lon),
        meanDist: mean(rels.map(r => Math.hypot(r.lat, r.long))) };
    }
  }
  return out;
}

/** Group shots by a key and return holeStats per group. */
export function groupStats(shots, img, keyFn, par = null) {
  const groups = new Map();
  for (const s of shots) { const k = keyFn(s); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }
  return [...groups.entries()].map(([key, ss]) => ({ key, ...holeStats(ss, img, par) }));
}

/**
 * Target-relative eligibility (across holes). Returns {eligible:[{shot, lat, long}], excluded:{reason: count}}.
 * Requires: tee point, scale-calibrated image, and (when onlyMovedFlags) a manually positioned flag.
 * With all flags, shots without a moved flag are measured to the green centre.
 */
export function targetRelativeSet(shots, imagesById, { onlyMovedFlags = true } = {}) {
  const eligible = [], excluded = {};
  const ex = r => { excluded[r] = (excluded[r] || 0) + 1; };
  for (const s of shots) {
    const img = imagesById.get(s.imageId);
    if (onlyMovedFlags && !s.flagManual) { ex('Flag not moved (default green centre)'); continue; }
    if (!img) { ex('Hole image missing'); continue; }
    if (!s.tee) { ex('No tee marked on hole image'); continue; }
    if (!yardsPerPx(img)) { ex('Hole image has no scale calibration'); continue; }
    const r = targetRelative(s.landing, s.flag, s.tee, img);
    if (!r) { ex('Invalid coordinates'); continue; }
    eligible.push({ shot: s, lat: r.lat, long: r.long });
  }
  return { eligible, excluded };
}

export function relSummary(points) {
  // x = lateral (right +), y = long (past +). Units: yards.
  return bivariateSummary(points.map(p => ({ x: p.lat, y: p.long })));
}

/**
 * Carry distance per club: straight-line yards from the shot's tee point to where it finished.
 * Needs a tee point and a scale-calibrated image. Clubs come back in clubOrder, unknown clubs last.
 * Returns {clubs:[{club, n, values, mean, sd, min, max, meanLat, onGreen:{hits,n,pct}|null, hazard:{hits,n,pct}|null}], excluded}
 */
export function clubDistances(shots, imagesById, clubOrder = []) {
  const by = new Map(); let excluded = 0;
  for (const s of shots) {
    const img = imagesById.get(s.imageId);
    const d = img && s.tee && s.landing ? distYds(s.tee, s.landing, img) : null;
    if (d == null || !s.club) { excluded++; continue; }
    if (!by.has(s.club)) by.set(s.club, []);
    const rel = s.flag ? targetRelative(s.landing, s.flag, s.tee, img) : null;
    const lie = lieOf(s.landing, img);
    by.get(s.club).push({ d, lat: rel ? rel.lat : null, green: img.green?.outline?.length >= 3 ? lie === 'green' : null,
      hazard: features(img).some(f => f.type === 'water' || f.type === 'bunker') ? (lie === 'water' || lie === 'bunker') : null });
  }
  const rank = c => { const i = clubOrder.indexOf(c); return i < 0 ? 1e6 : i; };
  const pct = arr => { const v = arr.filter(x => x != null); if (!v.length) return null; const hits = v.filter(Boolean).length; return { hits, n: v.length, pct: (100 * hits) / v.length }; };
  const clubs = [...by.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || String(a[0]).localeCompare(String(b[0]))).map(([club, es]) => {
    const values = es.map(e => e.d), lats = es.map(e => e.lat).filter(v => v != null);
    return { club, n: es.length, values, mean: mean(values), sd: es.length >= 2 ? sd(values) : null,
      min: Math.min(...values), max: Math.max(...values), meanLat: lats.length ? mean(lats) : null,
      onGreen: pct(es.map(e => e.green)), hazard: pct(es.map(e => e.hazard)) };
  });
  return { clubs, excluded };
}

/**
 * Per-round scoring trend for one player, oldest first. Rounds with no strokes for the player are skipped.
 * toPar uses only holes with strokes. puttsPerHole uses holes with putts. girPct uses holes with strokes and putts.
 */
export function roundTrends(rounds, holesById, scores, playerId) {
  const out = [];
  for (const r of [...rounds].sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))) {
    const sc = scores.filter(s => s.roundId === r.id && s.playerId === playerId);
    let strokes = 0, par = 0, holes = 0, putts = 0, puttHoles = 0, gir = 0, girHoles = 0;
    for (const s of sc) {
      const hole = holesById.get(s.holeId); if (!hole) continue;
      if (s.strokes != null) { strokes += s.strokes; par += hole.par || 0; holes++; }
      if (s.putts != null) { putts += s.putts; puttHoles++; }
      if (s.strokes != null && s.putts != null && hole.par) { girHoles++; if (s.strokes - s.putts <= hole.par - 2) gir++; }
    }
    if (!holes) continue;
    out.push({ roundId: r.id, date: localDay(r.startedAt), holes, strokes, toPar: strokes - par,
      puttsPerHole: puttHoles ? putts / puttHoles : null, girPct: girHoles ? (100 * gir) / girHoles : null, girHoles });
  }
  return out;
}
