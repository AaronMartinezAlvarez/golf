// End-to-end test for v2.0: GPS (position, Here, hole suggestion, calibration) and Phase 3 analysis.
// Run: node tests/e2e-v2.mjs path/to/course.json
import { chromium, devices } from '/opt/node22/lib/node_modules/playwright/index.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(8767);

const results = [];
const check = (name, cond, extra = '') => { results.push([cond ? 'PASS' : 'FAIL', name, extra]); console.log(cond ? 'PASS' : 'FAIL', name, extra); };
const errors = [];

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ ...devices['iPhone 13'], acceptDownloads: true, permissions: ["geolocation"], geolocation: { latitude: 33.8, longitude: -116.45, accuracy: 5 } });
const page = await ctx.newPage();
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
const URL0 = 'http://localhost:8767/index.html';
await page.goto(URL0);
await page.waitForSelector('.tab');

const dump = (store) => page.evaluate((store) => new Promise((res, rej) => {
  const r = indexedDB.open('golf-tracker');
  r.onsuccess = () => { const q = r.result.transaction(store).objectStore(store).getAll(); q.onsuccess = () => res(q.result.map(x => (store === 'images' ? { ...x, data: x.data.byteLength } : x))); q.onerror = () => rej(q.error); };
}), store);
const mapTap = async (nx, ny) => {
  const p = await page.evaluate(([nx, ny]) => { const mv = window.__lastMapView; mv.el.scrollIntoView({ block: 'nearest' }); const r = mv.el.getBoundingClientRect(); const s = mv.normToScreen({ x: nx, y: ny }); return { x: r.left + s.x, y: r.top + s.y }; }, [nx, ny]);
  await page.touchscreen.tap(p.x, p.y);
  await page.waitForTimeout(120);
};
const clickText = async (text, sel = 'button') => { await page.locator(sel, { hasText: text }).first().click(); await page.waitForTimeout(150); };
const closeSheets = async () => { await page.waitForTimeout(500); await page.evaluate(() => document.querySelectorAll('.backdrop').forEach(b => b.click())); };
const COURSE = process.argv[2];
await page.evaluate(async () => {
  const M = await import('./js/model.js');
  await M.savePlayer({ name: 'Aaron', color: '#e11d48' }); await M.savePlayer({ name: 'Kim', color: '#2563eb' });
});
await page.goto(URL0 + '#/courses'); await page.waitForTimeout(400);
const [fc] = await Promise.all([page.waitForEvent('filechooser'), clickText('Import a shared course')]);
await fc.setFiles(COURSE); await page.waitForSelector('.sheet.open'); await page.waitForTimeout(300);
await clickText('Import', '.sheet button.primary'); await page.waitForTimeout(1500);
const holes = (await dump('holes')).sort((a, b) => a.number - b.number);
// lon/lat of a norm point on a hole's image (computed with the app's own geo module)
const ll = (holeNo, p) => page.evaluate(async ([id, p]) => { const M = await import('./js/model.js'); const G = await import('./js/geo.js'); return G.normToLonLat(await M.getImage(id), p); }, [holes[holeNo - 1].imageId, p]);
const imgOf = async n => (await dump('images')).find(i => i.id === holes[n - 1].imageId);
const setGeo = async (p, acc = 4) => { await ctx.setGeolocation({ latitude: p.lat, longitude: p.lon, accuracy: acc }); await page.waitForTimeout(300); };

// ---- start a round, GPS on
await page.goto(URL0 + '#/play'); await page.waitForTimeout(500);
await page.locator('.chip', { hasText: 'Kim' }).click();
await clickText('Start round'); await page.waitForSelector('.rec-map'); await page.waitForTimeout(800);
const im1 = await imgOf(1);
check('GPS button shown on a hole with geo', await page.locator('.fab.gps:not(.hidden)').count() === 1);
const mid1 = { x: (im1.tee.x + im1.green.center.x) / 2, y: (im1.tee.y + im1.green.center.y) / 2 };
await setGeo(await ll(1, mid1));
await page.locator('.fab.gps').click(); await page.waitForTimeout(1500);
check('Blue "me" dot drawn on the map', await page.locator('.rec-map .m-me').count() === 1);
const hint = await page.locator('.map-hint').first().textContent();
const flagYd = await page.evaluate(async ([id, a, b]) => { const M = await import('./js/model.js'); const g = await import('./js/geom.js'); return g.distYds(a, b, await M.getImage(id)); }, [im1.id, mid1, im1.green.center]);
const m = hint.match(/(\d+) yd to flag/);
check('Hint shows GPS distance to flag (matches picture scale within 3 yd)', m && Math.abs(+m[1] - flagYd) <= 3, `${hint} vs ${flagYd?.toFixed(1)}`);
const meNorm = await page.evaluate(() => { const mv = window.__lastMapView; return mv.layers.items.find(i => i.kind === 'me'); });
check('Me dot sits where GPS says (within 0.01 of picture)', Math.abs(meNorm.x - mid1.x) < 0.01 && Math.abs(meNorm.y - mid1.y) < 0.01, JSON.stringify(meNorm));
check('"Here" button shown with good accuracy', await page.locator('.fab:not(.hidden)', { hasText: 'Here' }).count() === 1);
await page.locator('.fab', { hasText: 'Here' }).click(); await page.waitForTimeout(300);
await page.locator('.rec-controls .chip.club', { hasText: /^9/ }).click(); await clickText('Save shot'); await page.waitForTimeout(500);
let shots = await dump('shots');
check('Shot saved at GPS position with source "gps"', shots.length === 1 && shots[0].source === 'gps' && shots[0].gps?.accuracy === 4 && Math.abs(shots[0].landing.x - mid1.x) < 0.01);
await setGeo(await ll(1, mid1), 40); await page.waitForTimeout(500);
check('"Here" hidden when accuracy is poor (±40 m)', await page.locator('.fab:not(.hidden)', { hasText: 'Here' }).count() === 0);

// ---- hole suggestion: stand on hole 5's tee for > 6 s
const im5 = await imgOf(5);
const tee5 = await ll(5, im5.tee);
for (let i = 0; i < 5; i++) { await setGeo({ lat: tee5.lat + (i % 2) * 1e-6, lon: tee5.lon }, 4); await page.waitForTimeout(1700); }
const ban = page.locator('.gps-banner:not(.hidden)');
check('Banner suggests hole 5 after standing on its tee', await ban.count() === 1 && (await ban.textContent()).includes('hole 5'), await ban.count() ? await ban.textContent() : 'no banner');
check('Hole did not change by itself', (await dump('rounds'))[0].currentHoleId === holes[0].id);
await ban.locator('button', { hasText: 'Go to hole 5' }).click(); await page.waitForTimeout(900);
check('"Go to hole 5" switches hole', await page.locator('.hole-title', { hasText: /Hole 5\b|^5\b/ }).count() >= 1 || (await dump('rounds'))[0].currentHoleId === holes[4].id);
// dismissal: stand on hole 7 tee, dismiss, stays dismissed
const im7 = await imgOf(7); const tee7 = await ll(7, im7.tee);
for (let i = 0; i < 5; i++) { await setGeo({ lat: tee7.lat + (i % 2) * 1e-6, lon: tee7.lon }, 4); await page.waitForTimeout(1700); }
check('Banner suggests hole 7', (await page.locator('.gps-banner:not(.hidden)').textContent()).includes('hole 7'));
await page.locator('.gps-banner button[aria-label="Not now"]').click(); await page.waitForTimeout(200);
for (let i = 0; i < 4; i++) { await setGeo({ lat: tee7.lat + (i % 2) * 1e-6, lon: tee7.lon }, 4); await page.waitForTimeout(1700); }
check('Dismissed suggestion does not come back while still there', await page.locator('.gps-banner:not(.hidden)').count() === 0);
await page.locator('.fab.gps').click(); await page.waitForTimeout(300);
check('GPS off removes the me dot', await page.locator('.rec-map .m-me').count() === 0);

// ---- calibration on a hole without geo (remove hole 18's geo first)
const h18 = holes[17];
await page.evaluate(async id => { const M = await import('./js/model.js'); const im = await M.getImage(id); im.geo = null; await M.saveImage(im); }, h18.imageId);
const im18 = await imgOf(18);
const tee18 = await page.evaluate(async ([p]) => p, [null]); // placeholder
await page.goto(URL0 + '#/hole/' + h18.id); await page.waitForTimeout(900);
await page.locator('.chips .chip', { hasText: 'GPS' }).first().click(); await page.waitForTimeout(300);
check('GPS set-up mode offered on a hole without geo', await page.locator('button', { hasText: 'I am standing on the tee marker' }).count() === 1);
// true positions: use the original course file's geo for this hole
const orig = JSON.parse(fs.readFileSync(COURSE, 'utf8')).images.find(i => i.id === h18.imageId);
const trueLL = p => page.evaluate(async ([img, p]) => { const G = await import('./js/geo.js'); return G.normToLonLat(img, p); }, [{ ...orig, data: null, context: null }, p]);
const tA = await trueLL(im18.tee), tB = await trueLL(im18.green.center);
await setGeo(tA, 5); await clickText('I am standing on the tee marker'); await page.waitForTimeout(8800);
await setGeo(tB, 5); await clickText('I am standing on the green centre'); await page.waitForTimeout(8800);
check('Both spots recorded; GPS tee-to-green shown', await page.locator('p', { hasText: 'Tee to green measured by GPS' }).count() === 1);
await clickText('Save GPS set-up'); await page.waitForTimeout(800);
const g18 = (await dump('images')).find(i => i.id === h18.imageId).geo;
check('Two-point geo saved', g18?.type === 'two-point' && g18.pts.length === 2);
const err = await page.evaluate(async ([id, img0, p]) => { const M = await import('./js/model.js'); const G = await import('./js/geo.js'); const a = G.normToLonLat(await M.getImage(id), p), b = G.normToLonLat(img0, p); return G.metersBetween(a, b); },
  [h18.imageId, { ...orig, data: null, context: null }, { x: 0.3, y: 0.5 }]);
check('Calibrated hole agrees with the original geo (< 2 m at a test point)', err < 2, `${err?.toFixed(2)} m`);

// ---- Phase 3 data: shots for 2 players on holes 1-3, scores for 2 rounds
await page.evaluate(async ([hs]) => {
  const M = await import('./js/model.js');
  const players = await M.listPlayers(); const A = players.find(p => p.name === 'Aaron'), K = players.find(p => p.name === 'Kim');
  const rounds = await M.listRounds(); const r1 = rounds[0];
  const r0 = { ...r1, id: 'r-old', startedAt: '2026-12-01T10:00:00.000Z', finishedAt: '2026-12-01T12:00:00.000Z' }; await M.saveRound(r0);
  let seed = 1; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (const [k, hid] of hs.entries()) {
    const hole = await M.getHole(hid); const img = await M.getImage(hole.imageId);
    for (const [pl, dx, club] of [[A, 0.03, '9'], [K, -0.03, k ? '8' : '7']]) for (let i = 0; i < 6; i++) {
      const g = img.green.center;
      await M.saveShot({ id: M.uid(), roundId: r1.id, courseId: hole.courseId, holeId: hid, imageId: img.id, playerId: pl.id, club, shotType: 'tee', quality: 'good',
        landing: { x: g.x + dx + rnd() * 0.04, y: g.y + rnd() * 0.04 }, tee: img.tee, teeSetId: 'white', flag: g, flagManual: i % 2 === 0, createdAt: M.now() });
    }
    for (const [rid, a, b] of [['r-old', 4, 2], [r1.id, 3, 2]]) { await M.saveScore({ roundId: rid, holeId: hid, playerId: A.id, strokes: a, putts: b }); await M.saveScore({ roundId: rid, holeId: hid, playerId: K.id, strokes: 5, putts: 3 }); }
  }
}, [holes.slice(0, 3).map(x => x.id)]);
await page.goto(URL0 + '#/analysis'); await page.waitForTimeout(1000);
check('Analysis has Hole / Vs flag / Clubs / Trends tabs', (await page.locator('.seg').first().locator('button').allTextContents()).join() === 'Hole,Vs flag,Clubs,Trends');
await page.locator('.rowscroll .chip', { hasText: /^1$/ }).click(); await page.waitForTimeout(800);
check('Compare players toggle offered with 2 players', await page.locator('input.cmp').count() === 1);
check('One average before compare', await page.locator('.ana-map .m-mean').count() === 1);
await page.locator('input.cmp').check(); await page.waitForTimeout(800);
check('Compare: one coloured average per player', await page.locator('.ana-map .m-mean[style]').count() === 2);
check('Compare: one coloured ellipse per player (6 shots each)', await page.locator('.ana-map polygon.ellipse.pl').count() === 2);
await page.screenshot({ path: '/tmp/e2e/v2-compare.png', fullPage: true });
await page.locator('.seg button', { hasText: 'Vs flag' }).click(); await page.waitForTimeout(800);
check('Vs flag: per-player ellipses and table', await page.locator('.scatter polygon.ell.pl').count() === 2 && await page.locator('table.stats tbody tr', { hasText: 'Kim' }).count() >= 1);
await page.screenshot({ path: '/tmp/e2e/v2-vsflag.png', fullPage: true });
await page.locator('.seg button', { hasText: 'Clubs' }).click(); await page.waitForTimeout(800);
const clubRows = await page.locator('table.clubs-t tbody tr td:first-child').allTextContents();
check('Clubs: rows in bag order (9, 8, 7)', clubRows.join() === '9,8,7', clubRows.join());
check('Clubs: strip chart with one dot per shot (37 incl. GPS shot)', await page.locator('.chart circle.sdot').count() === 37, String(await page.locator('.chart circle.sdot').count()));
const r9 = await page.locator('table.clubs-t tbody tr').first().locator('td').allTextContents();
check('Clubs: 9 has n=19 and an on-green %', r9[1] === '19' && /%/.test(r9[6]), r9.join('|'));
await page.locator('.chart .hit').first().dispatchEvent('pointerdown'); await page.waitForTimeout(100);
check('Clubs: tapping a row shows details', (await page.locator('.chart-tip').first().textContent()).includes('average'));
await page.screenshot({ path: '/tmp/e2e/v2-clubs.png', fullPage: true });
await page.locator('.seg button', { hasText: 'Trends' }).click(); await page.waitForTimeout(800);
check('Trends: 3 charts', await page.locator('.chart').count() === 3);
const tr = await page.locator('table.trends-t tbody tr').allTextContents();
check('Trends: Aaron (main player) 2 rounds, latest +0 then +3', tr.length === 2 && tr[0].includes('0') && tr[1].includes('+3'), tr.join(' / '));
await page.locator('.chip', { hasText: 'Kim' }).click(); await page.waitForTimeout(600);
const trK = await page.locator('table.trends-t tbody tr').allTextContents();
check('Trends: player switch shows Kim', trK.length === 2 && trK.every(t => t.includes('+6')), trK.join(' / '));
await page.screenshot({ path: '/tmp/e2e/v2-trends.png', fullPage: true });

check('No JavaScript errors during run', errors.length === 0, errors.slice(0, 5).join(' | '));
await browser.close(); server.close();
const fails = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
process.exit(fails.length ? 1 : 0);
