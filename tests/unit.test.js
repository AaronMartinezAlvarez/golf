import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../js/geom.js';
import { filterShots, holeStats, targetRelativeSet, relSummary } from '../js/analytics.js';
import { buildShotsCSV, CSV_COLUMNS } from '../js/backup.js';
import { scoreTotals, teeSets, holeYards, imageTee, roundTeeSet, teeLabel, teeTextColor } from '../js/model.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
// 1000x2000 image, 0.1 yd per px, tee at bottom, flag straight up the screen
const img = { id: 'img1', width: 1000, height: 2000, tee: { x: 0.5, y: 0.9 }, green: { center: { x: 0.5, y: 0.2 }, outline: [{ x: 0.4, y: 0.15 }, { x: 0.6, y: 0.15 }, { x: 0.6, y: 0.25 }, { x: 0.4, y: 0.25 }] },
  scale: { yardsPerPx: 0.1, toScaleConfirmed: true } };

test('distances need confirmed scale', () => {
  near(G.distYds(img.tee, img.green.center, img), 140); // 1400 px * 0.1
  assert.equal(G.distYds(img.tee, img.green.center, { ...img, scale: null }), null);
  assert.equal(G.distYds(img.tee, img.green.center, { ...img, scale: { yardsPerPx: 0.1, toScaleConfirmed: false } }), null);
});

test('computeScale uses pixel distance (aspect ratio aware)', () => {
  near(G.computeScale({ x: 0.5, y: 0.9 }, { x: 0.5, y: 0.2 }, 140, img), 0.1);
  assert.equal(G.computeScale({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, 100, img), null);
});

test('target-relative axes: right/left and long/short', () => {
  // flag up-screen; landing 10 px right (screen x+) and 20 px past the flag (screen y-)
  const r = G.targetRelative({ x: 0.51, y: 0.19 }, img.green.center, img.tee, img);
  near(r.latPx, 10); near(r.longPx, 20); near(r.lat, 1); near(r.long, 2);
  const l = G.targetRelative({ x: 0.49, y: 0.21 }, img.green.center, img.tee, img);
  assert.ok(l.lat < 0 && l.long < 0);
  // rotated hole: tee on left, flag to the right -> "right of line" is screen-down
  const img2 = { ...img, width: 2000, height: 1000 };
  const r2 = G.targetRelative({ x: 0.8, y: 0.55 }, { x: 0.8, y: 0.5 }, { x: 0.1, y: 0.5 }, img2);
  near(r2.latPx, 50); near(r2.longPx, 0);
  assert.equal(G.targetRelative({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, img), null);
  assert.equal(G.targetRelative({ x: NaN, y: 0.5 }, img.green.center, img.tee, img), null);
  assert.equal(G.targetRelative({ x: 2.5, y: 0.5 }, img.green.center, img.tee, img), null);
});

test('point in polygon', () => {
  assert.equal(G.pointInPolygon({ x: 0.5, y: 0.2 }, img.green.outline), true);
  assert.equal(G.pointInPolygon({ x: 0.7, y: 0.2 }, img.green.outline), false);
  assert.equal(G.pointInPolygon({ x: 0.5, y: 0.2 }, []), null);
});

test('F(2,k) quantile closed form matches tables', () => {
  near(G.fQuantile2(10, 0.95), 4.1028, 1e-3);   // F(2,10) 95% = 4.10
  near(G.fQuantile2(30, 0.95), 3.3158, 1e-3);   // F(2,30) 95% = 3.32
});

test('bivariate summary: small n, degenerate, normal', () => {
  assert.equal(G.bivariateSummary([]).reason, 'No shots');
  const s1 = G.bivariateSummary([{ x: 1, y: 2 }]);
  assert.deepEqual(s1.mean, { x: 1, y: 2 }); assert.equal(s1.prediction, null);
  const s4 = G.bivariateSummary([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }, { x: 1, y: -1 }]);
  assert.equal(s4.prediction, null); assert.match(s4.reason, /at least 5/);
  const line = G.bivariateSummary([0, 1, 2, 3, 4, 5].map(i => ({ x: i, y: 2 * i })));
  assert.equal(line.prediction, null); assert.match(line.reason, /line/);
  // axis-aligned: var x = 4x var y -> rx = 2 ry, angle 0
  const pts = [];
  for (const [a, b] of [[-2, 0], [2, 0], [0, -1], [0, 1], [-2, 0], [2, 0], [0, -1], [0, 1]]) pts.push({ x: 10 + a, y: 5 + b });
  const s = G.bivariateSummary(pts);
  near(s.mean.x, 10); near(s.mean.y, 5);
  near(s.prediction.rx / s.prediction.ry, 2, 1e-9);
  near(Math.abs(Math.sin(s.prediction.angle)), 0, 1e-9);
  assert.ok(s.meanCI.rx < s.prediction.rx);
  // prediction ellipse radius factor for n=8: sqrt(2*7*9/(8*6)*F(2,6))*sd
  const k = Math.sqrt((2 * 7 * 9) / (8 * 6) * G.fQuantile2(6, 0.95));
  near(s.prediction.rx, k * s.sdX, 1e-9);
});

test('ellipse orientation for correlated data', () => {
  const pts = [];
  for (let i = -5; i <= 5; i++) { pts.push({ x: i, y: i + 0.5 }); pts.push({ x: i, y: i - 0.5 }); }
  const s = G.bivariateSummary(pts);
  near(s.prediction.angle, Math.PI / 4, 0.05);
});

const mkShot = (o) => ({ id: o.id, courseId: 'c', holeId: 'h1', roundId: o.roundId || 'r1', imageId: 'img1', playerId: o.p || 'aaron',
  club: o.club || 'P', shotType: o.type || 'tee', quality: o.q || 'good', landing: o.l, flag: o.flag || img.green.center,
  flagManual: !!o.fm, tee: img.tee, source: 'manual', createdAt: o.t || '2026-06-01T10:00:00.000Z', notes: o.notes || '' });

const shots = [
  mkShot({ id: 's1', l: { x: 0.5, y: 0.2 }, club: 'P' }),
  mkShot({ id: 's2', l: { x: 0.55, y: 0.3 }, club: 'P', q: 'bad' }),
  mkShot({ id: 's3', l: { x: 0.45, y: 0.18 }, club: '9', p: 'john' }),
  mkShot({ id: 's4', l: { x: 0.52, y: 0.22 }, club: '9', type: 'approach', t: '2026-07-15T10:00:00.000Z', roundId: 'r2' }),
];

test('filters', () => {
  assert.deepEqual(filterShots(shots, {}).map(s => s.id), ['s1', 's2', 's3', 's4']);
  assert.deepEqual(filterShots(shots, { playerIds: ['john'] }).map(s => s.id), ['s3']);
  assert.deepEqual(filterShots(shots, { clubs: ['P'] }).map(s => s.id), ['s1', 's2']);
  assert.deepEqual(filterShots(shots, { quality: 'bad' }).map(s => s.id), ['s2']);
  assert.deepEqual(filterShots(shots, { quality: 'good', types: ['tee'] }).map(s => s.id), ['s1', 's3']);
  assert.deepEqual(filterShots(shots, { roundId: 'r2' }).map(s => s.id), ['s4']);
  assert.deepEqual(filterShots(shots, { from: '2026-07-01' }).map(s => s.id), ['s4']);
  assert.deepEqual(filterShots(shots, { to: '2026-06-30' }).map(s => s.id), ['s1', 's2', 's3']);
  assert.deepEqual(filterShots([], { clubs: ['P'] }), []);
});

test('hole stats use only the filtered shots', () => {
  const st = holeStats(filterShots(shots, { clubs: ['P'] }), img);
  assert.equal(st.n, 2);
  assert.deepEqual(st.green, { hits: 1, n: 2, pct: 50 });
  near(st.mean.x, 0.525); near(st.mean.y, 0.25);
  assert.equal(st.rel.right, 1); assert.equal(st.rel.left, 0); // s1 is exactly on the line -> neither side
  assert.equal(st.rel.short, 1); assert.equal(st.rel.long, 0);
  near(st.rel.yards.meanLat, 2.5); // (0 + 5)/2 yards: 50 px * .1
  near(st.rel.yards.meanLong, -10); // s1 0, s2 -200px*0.1=-20 -> mean -10
  assert.equal(st.ellipse, null); // n=2
  const empty = holeStats([], img);
  assert.equal(empty.n, 0); assert.match(empty.reason, /No shots/);
  const noScale = holeStats(shots, { ...img, scale: null });
  assert.equal(noScale.rel.yards, null); assert.equal(noScale.k, null);
});

test('target-relative eligibility excludes default flags and uncalibrated images', () => {
  const imgs = new Map([['img1', img], ['img2', { ...img, id: 'img2', scale: null }]]);
  const set = [
    mkShot({ id: 'a', l: { x: 0.52, y: 0.19 }, fm: true, flag: { x: 0.5, y: 0.2 } }),
    mkShot({ id: 'b', l: { x: 0.52, y: 0.19 }, fm: false }),
    { ...mkShot({ id: 'c', l: { x: 0.52, y: 0.19 }, fm: true }), imageId: 'img2' },
    { ...mkShot({ id: 'd', l: { x: 0.52, y: 0.19 }, fm: true }), tee: null },
    { ...mkShot({ id: 'e', l: { x: 0.52, y: 0.19 }, fm: true }), imageId: 'missing' },
  ];
  const r = targetRelativeSet(set, imgs);
  assert.deepEqual(r.eligible.map(e => e.shot.id), ['a']);
  near(r.eligible[0].lat, 2); near(r.eligible[0].long, 2);
  assert.equal(Object.values(r.excluded).reduce((a, b) => a + b, 0), 4);
  const sm = relSummary(r.eligible);
  assert.equal(sm.n, 1); assert.equal(sm.prediction, null);
  // "All" mode keeps the default-flag shot (measured to the green centre)
  const all = targetRelativeSet(set, imgs, { onlyMovedFlags: false });
  assert.deepEqual(all.eligible.map(e => e.shot.id), ['a', 'b']);
  assert.equal(Object.values(all.excluded).reduce((a, b) => a + b, 0), 3);
});

test('points a little outside the image are valid (big misses), far outside are not', () => {
  assert.ok(G.isValidNorm({ x: -0.4, y: 1.3 }));
  assert.ok(!G.isValidNorm({ x: -1.5, y: 0.5 }));
  near(G.distYds({ x: 0.5, y: 0.9 }, { x: 0.5, y: -0.1 }, img), 200);
});

test('score totals ignore holes without strokes and do not depend on shots', () => {
  const holes = [{ id: 'h1', par: 3 }, { id: 'h2', par: 3 }, { id: 'h3', par: 4 }];
  const scores = [{ holeId: 'h1', playerId: 'a', strokes: 4, putts: 2 }, { holeId: 'h2', playerId: 'a', strokes: 2, putts: 1 }, { holeId: 'h3', playerId: 'a', strokes: null, putts: 1 }];
  assert.deepEqual(scoreTotals(holes, scores, 'a'), { strokes: 6, par: 6, toPar: 0, putts: 4, holesPlayed: 2, gir: 1, girHoles: 2 });
  assert.deepEqual(scoreTotals(holes, scores, 'b'), { strokes: 0, par: 0, toPar: 0, putts: 0, holesPlayed: 0, gir: 0, girHoles: 0 });
});

test('CSV export: header, escaping, uncalibrated values blank + flagged', () => {
  const csv = buildShotsCSV({ shots: [{ ...shots[0], notes: 'windy, "gusty"' }], courses: [{ id: 'c', name: 'Exec, Par 3' }],
    holes: [{ id: 'h1', number: 4, par: 3, distanceYds: 125 }], players: [{ id: 'aaron', name: 'Aaron' }], images: [{ ...img, scale: null }] });
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.ok(lines[1].includes('"Exec, Par 3"'));
  assert.ok(lines[1].includes('"windy, ""gusty"""'));
  assert.ok(lines[1].includes('uncalibrated'));
  const csv2 = buildShotsCSV({ shots: [shots[1]], courses: [], holes: [], players: [], images: [img] });
  const row = csv2.trim().split('\r\n')[1].split(',');
  const col = n => row[CSV_COLUMNS.indexOf(n)];
  assert.equal(col('scale_status'), 'scale_calibrated');
  assert.equal(col('lateral_yds_right_pos'), '5');
  assert.equal(col('long_yds_past_pos'), '-20');
  assert.equal(col('on_green'), '0');
});

import { isGIRShot } from '../js/analytics.js';
import { girFromScore } from '../js/model.js';
test('GIR: par-3 tee shots from position, any par from score', () => {
  assert.equal(isGIRShot({ shotType: 'tee' }, 3, true), true);
  assert.equal(isGIRShot({ shotType: 'tee' }, 3, false), false);
  assert.equal(isGIRShot({ shotType: 'tee' }, 4, true), null);
  assert.equal(isGIRShot({ shotType: 'chip' }, 3, true), null);
  assert.equal(isGIRShot({ shotType: 'tee' }, 3, null), null);
  assert.equal(girFromScore({ strokes: 3, putts: 2 }, 3), true);   // on in 1
  assert.equal(girFromScore({ strokes: 4, putts: 2 }, 3), false);  // on in 2
  assert.equal(girFromScore({ strokes: 1, putts: 0 }, 3), true);   // ace
  assert.equal(girFromScore({ strokes: 4, putts: 2 }, 4), true);   // par 4 on in 2
  assert.equal(girFromScore({ strokes: 4, putts: null }, 3), null);
  const st = holeStats(shots, img, 3);
  assert.deepEqual(st.gir, { hits: 2, n: 3, pct: 200 / 3 }); // s4 is an approach -> excluded
  assert.equal(holeStats(shots, img, 4).gir, null);
  const t = scoreTotals([{ id: 'h1', par: 3 }, { id: 'h2', par: 3 }], [{ holeId: 'h1', playerId: 'a', strokes: 3, putts: 2 }, { holeId: 'h2', playerId: 'a', strokes: 4, putts: null }], 'a');
  assert.equal(t.gir, 1); assert.equal(t.girHoles, 1);
});

import { smoothClosed, inArea } from '../js/geom.js';
import { lieOf, hazardCounts, effectiveStyle, mapShapes } from '../js/holemap.js';
test('smoothed areas, lie and hazard counts', () => {
  const sq = [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.2 }, { x: 0.4, y: 0.4 }, { x: 0.2, y: 0.4 }];
  const sm = smoothClosed(sq);
  assert.equal(sm.length, 32);
  // spline passes through the tapped points
  for (const p of sq) assert.ok(sm.some(q => Math.abs(q.x - p.x) < 1e-12 && Math.abs(q.y - p.y) < 1e-12));
  assert.equal(inArea({ x: 0.3, y: 0.3 }, sq), true);
  assert.equal(inArea({ x: 0.5, y: 0.3 }, sq), false);
  assert.equal(inArea({ x: 0.3, y: 0.3 }, [{ x: 0, y: 0 }]), null);
  const im = { ...img, features: [
    { type: 'fairway', pts: [{ x: 0.4, y: 0.3 }, { x: 0.6, y: 0.3 }, { x: 0.6, y: 0.85 }, { x: 0.4, y: 0.85 }] },
    { type: 'bunker', pts: [{ x: 0.62, y: 0.15 }, { x: 0.7, y: 0.15 }, { x: 0.7, y: 0.25 }, { x: 0.62, y: 0.25 }] },
    { type: 'water', pts: [{ x: 0.1, y: 0.4 }, { x: 0.3, y: 0.4 }, { x: 0.3, y: 0.6 }, { x: 0.1, y: 0.6 }] },
  ] };
  assert.equal(lieOf({ x: 0.5, y: 0.2 }, im), 'green');
  assert.equal(lieOf({ x: 0.66, y: 0.2 }, im), 'bunker');
  assert.equal(lieOf({ x: 0.2, y: 0.5 }, im), 'water');
  assert.equal(lieOf({ x: 0.5, y: 0.5 }, im), 'fairway');
  assert.equal(lieOf({ x: 0.9, y: 0.9 }, im), 'rough');
  assert.equal(lieOf({ x: 0.9, y: 0.9 }, img), null); // nothing traced except green -> unknown off green
  const hz = hazardCounts([{ landing: { x: 0.66, y: 0.2 } }, { landing: { x: 0.5, y: 0.2 } }], im);
  assert.deepEqual(hz.bunker, { hits: 1, n: 2, pct: 50 });
  assert.equal(hz.water.hits, 0);
  assert.equal(hazardCounts([], img).bunker, null);
  assert.equal(effectiveStyle('map', { green: { outline: [] } }), 'photo');
  assert.equal(effectiveStyle(undefined, im), 'map');
  assert.ok(mapShapes(im, 'map').some(s => s.cls === 'f-water'));
});

test('tee sets: defaults, per-player choice, yards and positions with fallbacks', () => {
  assert.deepEqual(teeSets({}).map(t => t.id), ['default']);
  const course = { teeSets: [{ id: 'white', name: 'White', color: '#f8fafc' }, { id: 'red', name: 'Red', color: '#dc2626' }] };
  const hole = { distanceYds: 127, tees: { white: { yards: 127 }, red: { yards: 91 } } };
  assert.equal(holeYards(hole, 'red'), 91);
  assert.equal(holeYards(hole, 'blue'), 127);                 // unknown set falls back to distance
  assert.equal(holeYards({ distanceYds: 80 }, 'red'), 80);
  const im = { tee: { x: 0.5, y: 0.9 }, tees: { red: { x: 0.4, y: 0.7 } } };
  assert.deepEqual(imageTee(im, 'red'), { x: 0.4, y: 0.7 });
  assert.deepEqual(imageTee(im, 'white'), { x: 0.5, y: 0.9 });   // falls back to the main tee
  const round = { teeSetId: 'white', playerTees: { p2: 'red', p3: 'gone' } };
  assert.equal(roundTeeSet(round, 'p1', course), 'white');
  assert.equal(roundTeeSet(round, 'p2', course), 'red');
  assert.equal(roundTeeSet(round, 'p3', course), 'white');     // removed set -> round default
  assert.equal(roundTeeSet({}, 'p1', course), 'white');
  assert.equal(teeLabel({ name: 'red' }), 'R');
  assert.equal(teeTextColor('#f8fafc'), '#000'); assert.equal(teeTextColor('#dc2626'), '#fff');
});

test('CSV export includes the tee set name', () => {
  const course = { id: 'c1', name: 'C', teeSets: [{ id: 'white', name: 'White' }, { id: 'red', name: 'Red' }] };
  const base = { courseId: 'c1', holeId: 'h1', imageId: 'img1', playerId: 'p', club: '9', shotType: 'tee', quality: 'good', landing: { x: 0.5, y: 0.2 }, flag: { x: 0.5, y: 0.2 }, tee: { x: 0.5, y: 0.9 } };
  const csv = buildShotsCSV({ shots: [{ ...base, id: 'a', createdAt: '2026-01-01T00:00:00Z', teeSetId: 'red', teeManual: true }, { ...base, id: 'b', createdAt: '2026-01-02T00:00:00Z' }],
    courses: [course], holes: [{ id: 'h1', number: 1, par: 3 }], players: [{ id: 'p', name: 'A' }], images: [img] });
  const rows = csv.trim().split('\r\n').map(r => r.split(','));
  const i = rows[0].indexOf('tee_set'), j = rows[0].indexOf('tee_manual');
  assert.equal(rows[1][i], 'Red'); assert.equal(rows[1][j], '1');
  assert.equal(rows[2][i], 'White'); assert.equal(rows[2][j], '0');   // older shots count as the first set
});

import fs from 'node:fs';
import * as GEO from '../js/geo.js';
test('geo: OpenStreetMap frame maps GPS to the image and back', () => {
  const fx = JSON.parse(fs.readFileSync(new URL('./fixture-geo.json', import.meta.url)));
  const img = { width: fx.width, height: fx.height, geo: fx.geo };
  const n = GEO.lonLatToNorm(img, fx.greenLonLat.lon, fx.greenLonLat.lat);
  near(n.x, fx.greenCenter.x, 1e-4); near(n.y, fx.greenCenter.y, 1e-4);   // matches the Python build
  const back = GEO.normToLonLat(img, n);
  near(back.lon, fx.greenLonLat.lon, 1e-9); near(back.lat, fx.greenLonLat.lat, 1e-9);
  // 14 px per metre: 10 m north-ish moves the point by about 140 px in the image
  const m = GEO.lonLatToNorm(img, fx.greenLonLat.lon, fx.greenLonLat.lat + 10 / 111195);
  near(Math.hypot((m.x - n.x) * img.width, (m.y - n.y) * img.height), 140, 0.5);
});

test('geo: two-point calibration (tee and green) reproduces both points and distances', () => {
  const img = { width: 1000, height: 2000 };
  const tee = { lon: -116.45, lat: 33.81, x: 0.5, y: 0.9 };
  const green = { lon: -116.45, lat: 33.81 + 100 / 111195, x: 0.5, y: 0.2 };   // 100 m north, straight up the image
  img.geo = GEO.makeTwoPointGeo(tee, green);
  const a = GEO.lonLatToNorm(img, tee.lon, tee.lat), b = GEO.lonLatToNorm(img, green.lon, green.lat);
  near(a.x, 0.5, 1e-9); near(a.y, 0.9, 1e-9); near(b.x, 0.5, 1e-9); near(b.y, 0.2, 1e-9);
  near(GEO.pxPerMeter(img), 14, 1e-3);                                          // 1400 px / 100 m
  // a point 10 m east must land to the right (x larger), not mirrored
  const e = GEO.lonLatToNorm(img, tee.lon + 10 / (111195 * Math.cos(33.81 * Math.PI / 180)), tee.lat);
  assert.ok(e.x > 0.5); near(e.y, 0.9, 1e-6);
  const r = GEO.normToLonLat(img, { x: 0.3, y: 0.4 }); const rr = GEO.lonLatToNorm(img, r.lon, r.lat);
  near(rr.x, 0.3, 1e-9); near(rr.y, 0.4, 1e-9);
});

test('geo: hole suggestion needs repeated fixes, never repeats a dismissed hole, ignores poor GPS', () => {
  const tees = [{ holeId: 'h1', number: 1, lon: -116.45, lat: 33.81 }, { holeId: 'h2', number: 2, lon: -116.45, lat: 33.81 + 200 / 111195 }];
  const s = new GEO.HoleSuggester({ need: 3, minMs: 6000 });
  const at2 = { lon: -116.45, lat: 33.81 + 203 / 111195, accuracy: 6 };
  assert.equal(s.update(tees, at2, 'h1', 0), null);
  assert.equal(s.update(tees, at2, 'h1', 3000), null);
  assert.equal(s.update(tees, at2, 'h1', 7000).holeId, 'h2');          // 3 fixes over 7 s
  assert.equal(s.update(tees, at2, 'h2', 8000), null);                   // already on hole 2
  s.dismiss('h2');
  assert.equal(s.update(tees, at2, 'h1', 9000), null);                   // dismissed stays quiet
  const away = { lon: -116.45, lat: 33.81 + 100 / 111195, accuracy: 6 };
  s.update(tees, away, 'h1', 10000);                                     // walked away: dismissal forgotten
  for (const t of [11000, 14000, 18000]) s.update(tees, at2, 'h1', t);
  assert.equal(s.update(tees, at2, 'h1', 19000)?.holeId, 'h2');
  const s2 = new GEO.HoleSuggester();
  for (const t of [0, 5000, 10000, 15000]) assert.equal(s2.update(tees, { ...at2, accuracy: 80 }, 'h1', t), null);   // poor GPS
  const avg = GEO.averageFixes([{ lat: 1, lon: 2, accuracy: 5 }, { lat: 1.00001, lon: 2, accuracy: 5 }]);
  near(avg.lat, 1.000005, 1e-12);
});

import { clubDistances, roundTrends } from '../js/analytics.js';
test('clubDistances: tee-to-landing yards per club in club order', () => {
  const imgs = new Map([[img.id, img]]);
  const mk = (club, y, x = 0.5) => ({ imageId: img.id, club, tee: img.tee, flag: img.green.center, landing: { x, y } });
  // tee y=0.9 -> 0.2 is 1400px = 140 yd; 0.3 = 120 yd
  const r = clubDistances([mk('7', 0.2), mk('7', 0.3, 0.52), mk('P', 0.4), { imageId: img.id, club: '9', landing: { x: 0.5, y: 0.5 } }], imgs, ['P', '9', '7']);
  assert.deepEqual(r.clubs.map(c => c.club), ['P', '7']);
  assert.equal(r.excluded, 1);
  const c7 = r.clubs[1];
  assert.equal(c7.n, 2); near(c7.max, 140); near(c7.min, Math.hypot(20, 1200) * 0.1); assert.ok(c7.sd > 0);
  assert.equal(c7.onGreen.hits, 1); assert.equal(c7.onGreen.n, 2);
  assert.ok(c7.meanLat > 0); // one shot right of the line
  assert.equal(c7.hazard, null); // no bunkers/water traced
  assert.equal(r.clubs[0].sd, null);
  assert.equal(clubDistances([mk('7', 0.2)], new Map([[img.id, { ...img, scale: null }]])).clubs.length, 0);
});

test('roundTrends: to-par, putts per hole and GIR per round, oldest first', () => {
  const holes = new Map([['h1', { id: 'h1', par: 3 }], ['h2', { id: 'h2', par: 3 }]]);
  const rounds = [{ id: 'r2', startedAt: '2026-12-10T10:00:00' }, { id: 'r1', startedAt: '2026-12-01T10:00:00' }, { id: 'r3', startedAt: '2026-12-12T10:00:00' }];
  const scores = [
    { roundId: 'r1', holeId: 'h1', playerId: 'a', strokes: 3, putts: 2 }, { roundId: 'r1', holeId: 'h2', playerId: 'a', strokes: 5, putts: 2 },
    { roundId: 'r2', holeId: 'h1', playerId: 'a', strokes: 4, putts: null }, { roundId: 'r2', holeId: 'h1', playerId: 'b', strokes: 2, putts: 1 },
    { roundId: 'r3', holeId: 'h1', playerId: 'b', strokes: 3, putts: 2 }];
  const t = roundTrends(rounds, holes, scores, 'a');
  assert.deepEqual(t.map(x => x.roundId), ['r1', 'r2']);
  assert.equal(t[0].toPar, 2); assert.equal(t[0].puttsPerHole, 2); assert.equal(t[0].girPct, 50);
  assert.equal(t[1].toPar, 1); assert.equal(t[1].puttsPerHole, null); assert.equal(t[1].girPct, null);
});
