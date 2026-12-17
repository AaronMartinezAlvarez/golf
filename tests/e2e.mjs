// End-to-end test in headless Chrome with iPhone emulation (touch, 390x844).
// Run: node tests/e2e.mjs   (needs Playwright + Chrome; not shipped with the app)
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
}).listen(8765);

const results = [];
const check = (name, cond, extra = '') => { results.push([cond ? 'PASS' : 'FAIL', name, extra]); console.log(cond ? 'PASS' : 'FAIL', name, extra); };
const errors = [];

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ ...devices['iPhone 13'], acceptDownloads: true });
const page = await ctx.newPage();
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
const URL0 = 'http://localhost:8765/index.html';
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

// --- empty state
await page.waitForTimeout(300);
check('Empty dataset: Play shows setup steps', await page.locator('text=Set up first').count() === 1);
await page.goto(URL0 + '#/analysis'); await page.waitForTimeout(300);
check('Empty dataset: Analysis shows guidance, no crash', await page.locator('text=Create a course').count() === 1);

// --- players
await page.goto(URL0 + '#/settings'); await page.waitForTimeout(300);
await clickText('+ Add player');
await page.fill('.sheet input.input', 'Aaron');
await clickText('Save', '.sheet button');
await page.waitForTimeout(300);
await clickText('+ Add player');
await page.fill('.sheet input.input', 'John');
await clickText('Save', '.sheet button');
await page.waitForTimeout(300);
let players = await dump('players');
const settings0 = (await dump('settings'))[0];
const aaron = players.find(p => p.name === 'Aaron'), john = players.find(p => p.name === 'John');
check('4. Players created', players.length === 2 && aaron && john && aaron.color !== john.color);
check('Main player defaults to first player', settings0.mainPlayerId === aaron.id);

// --- course
await page.goto(URL0 + '#/courses'); await page.waitForTimeout(300);
await clickText('+ New course');
await page.fill('.sheet input.input', 'Test Exec');
await page.locator('.sheet .step-btn[aria-label=minus]').first().click(); // 9 -> 8
for (let i = 0; i < 5; i++) await page.locator('.sheet .step-btn[aria-label=minus]').first().click(); // -> 3
await clickText('Create course', '.sheet button');
await page.waitForTimeout(500);
const courses = await dump('courses'); let holes = await dump('holes');
check('1. Course created with chosen hole count', courses.length === 1 && holes.length === 3, `holes=${holes.length}`);

// --- multi-hole import: crop hole 2 and 3 from a 3-hole image
const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('button', { hasText: 'Import holes from one image' }).click()]);
await fc.setFiles('/tmp/e2e/multi.png');
await page.waitForSelector('.cropper');
await page.waitForTimeout(500);
// drag handles: set rect around middle third via direct drag
const dragNorm = async (from, to) => {
  const pts = await page.evaluate(([a, b]) => { const mv = window.__lastMapView; const r = mv.el.getBoundingClientRect(); const A = mv.normToScreen(a), B = mv.normToScreen(b); return [{ x: r.left + A.x, y: r.top + A.y }, { x: r.left + B.x, y: r.top + B.y }]; }, [from, to]);
  await page.mouse.move(pts[0].x, pts[0].y); await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(pts[0].x + (pts[1].x - pts[0].x) * i / 8, pts[0].y + (pts[1].y - pts[0].y) * i / 8);
  await page.mouse.up(); await page.waitForTimeout(100);
};
await page.selectOption('.cropper select', { index: 1 }); // hole 2
await dragNorm({ x: 0.08, y: 0.08 }, { x: 0.3334, y: 0 });
await dragNorm({ x: 0.92, y: 0.92 }, { x: 0.6666, y: 1 });
await clickText('Crop & assign', '.cropper button');
await page.waitForTimeout(800);
await clickText('Done', '.cropper button');
await page.waitForTimeout(500);
let images = await dump('images'); holes = await dump('holes');
const h2 = holes.find(h => h.number === 2);
const img2 = images.find(i => i.id === h2.imageId);
check('Multi-hole image crop assigned to hole 2', !!img2 && Math.abs(img2.width / img2.height - 800 / 1200) < 0.03, img2 ? `${img2.width}x${img2.height}` : 'none');

// --- single hole image upload for hole 1
const h1 = holes.find(h => h.number === 1);
await page.goto(URL0 + `#/hole/${h1.id}`); await page.waitForTimeout(300);
await page.fill('.grid3 input[type=number] >> nth=1', '140'); await page.locator('.grid3 input >> nth=1').dispatchEvent('change');
const [fc2] = await Promise.all([page.waitForEvent('filechooser'), page.locator('button', { hasText: 'Choose hole image' }).click()]);
await fc2.setFiles('/tmp/e2e/hole1.jpg');
await page.waitForSelector('.cropper'); await page.waitForTimeout(400);
await clickText('Whole image', '.cropper button');
await clickText('Use this', '.cropper button');
await page.waitForTimeout(800);
images = await dump('images'); holes = await dump('holes');
const hole1 = holes.find(h => h.number === 1);
check('2. Hole image uploaded', !!hole1.imageId && images.some(i => i.id === hole1.imageId && i.data > 1000));
check('Hole distance saved', hole1.distanceYds === 140);

// configure tee, green, outline, scale
await page.waitForSelector('.setup-map'); await page.waitForTimeout(400);
await mapTap(0.5, 0.905);
await clickText('Green centre', '.chip'); await mapTap(0.5, 0.2);
await clickText('Green edge', '.chip');
for (const [x, y] of [[0.32, 0.2], [0.5, 0.11], [0.68, 0.2], [0.5, 0.29]]) await mapTap(x, y);
await clickText('Scale', '.chip');
await clickText('Use tee → green centre', '.card button');
await page.check('.card input[type=checkbox]');
await clickText('Save scale', '.card button');
await page.waitForTimeout(400);
let im1 = (await dump('images')).find(i => i.id === hole1.imageId);
check('3. Hole configuration saved (tee, green, outline, scale)', !!im1.tee && !!im1.green.center && im1.green.outline.length === 4 && im1.scale?.toScaleConfirmed,
  `scale=${im1.scale?.yardsPerPx?.toFixed(4)}`);
const expectK = 140 / Math.hypot((im1.tee.x - im1.green.center.x) * im1.width, (im1.tee.y - im1.green.center.y) * im1.height);
check('Scale = hole distance / tee-green pixel distance', Math.abs(im1.scale.yardsPerPx - expectK) < 1e-9);

// trace a bunker and a pond
await page.locator('.chip', { hasText: 'Fairway & hazards' }).click(); await page.waitForTimeout(200);
await page.locator('.chip', { hasText: /^Bunker$/ }).click();
for (const [x, y] of [[0.36, 0.31], [0.44, 0.31], [0.44, 0.39], [0.36, 0.39]]) await mapTap(x, y);
await clickText('Finish shape'); await page.waitForTimeout(300);
await page.locator('.chip', { hasText: /^Water$/ }).click();
for (const [x, y] of [[0.1, 0.5], [0.3, 0.5], [0.3, 0.7], [0.1, 0.7]]) await mapTap(x, y);
await clickText('Finish shape'); await page.waitForTimeout(300);
im1 = (await dump('images')).find(i => i.id === hole1.imageId);
check('Traced bunker and water saved on image', im1.features?.length === 2 && im1.features[0].type === 'bunker' && im1.features[1].type === 'water' && im1.features[0].pts.length === 4);
await page.locator('.seg button', { hasText: 'Map' }).click(); await page.waitForTimeout(200);
check('Map preview draws features and hides photo', await page.locator('.setup-map polygon.f-water').count() === 1 && await page.evaluate(() => document.querySelector('.setup-map img').style.opacity === '0'));
await page.screenshot({ path: '/tmp/e2e/mapsetup.png' });

// --- start round
await page.goto(URL0 + '#/play'); await page.waitForTimeout(400);
await page.locator('.chip', { hasText: 'John' }).click();
await clickText('Start round');
await page.waitForSelector('.rec-map'); await page.waitForTimeout(600);
let rounds = await dump('rounds');
check('5. Round started with both players, main first', rounds.length === 1 && rounds[0].playerIds[0] === aaron.id && rounds[0].playerIds.length === 2);
check('Main player selected by default', await page.locator('.rec-controls .chip.big.on', { hasText: 'Aaron' }).count() === 1);
check('Play shows drawn map by default when features exist', await page.locator('.rec-map polygon.f-bunker').count() === 1 && await page.locator('.style-btn', { hasText: 'Map' }).count() === 1);
check('Save disabled before tapping', await page.locator('.save').isDisabled());

// record shot for Aaron (pan should not create a shot)
const box = await page.locator('.rec-map').boundingBox();
await page.mouse.move(box.x + 100, box.y + 200); await page.mouse.down(); await page.mouse.move(box.x + 160, box.y + 260, { steps: 6 }); await page.mouse.up();
await page.waitForTimeout(150);
check('Pan gesture does not place a marker', (await page.locator('.save').textContent()) === 'Tap landing spot');
await page.locator('.rec-head [aria-label="Previous hole"]').count(); // header exists
await page.evaluate(() => window.__lastMapView.resetView());
await mapTap(0.55, 0.18);
await page.locator('.rec-controls .chip.club', { hasText: /^P/ }).click();
await clickText('Save shot');
await page.waitForTimeout(400);
let shots = await dump('shots');
check('6. Manual shot recorded', shots.length === 1 && shots[0].playerId === aaron.id && shots[0].club === 'P' && shots[0].quality === 'good' && shots[0].shotType === 'tee');
check('Landing coordinates stored normalised', Math.abs(shots[0].landing.x - 0.55) < 0.01 && Math.abs(shots[0].landing.y - 0.18) < 0.01, JSON.stringify(shots[0].landing));
check('Default flag = green centre, flagManual false', shots[0].flagManual === false && Math.abs(shots[0].flag.x - 0.5) < 0.01);

// John, different club, bad
await page.locator('.rec-controls .chip.big', { hasText: 'John' }).click(); await page.waitForTimeout(200);
await mapTap(0.40, 0.35);
await page.locator('.rec-controls .chip.club', { hasText: /^8/ }).click();
await page.locator('.rec-controls .seg button', { hasText: 'Bad' }).click();
await clickText('Save shot'); await page.waitForTimeout(400);
shots = await dump('shots');
const js = shots.find(s => s.playerId === john.id);
check('8/9. Other player, club and Bad classification saved', js && js.club === '8' && js.quality === 'bad');

// undo
await mapTap(0.6, 0.6);
await page.locator('.rec-controls .chip.club', { hasText: /^9/ }).click();
await clickText('Save shot'); await page.waitForTimeout(300);
check('Third shot saved', (await dump('shots')).length === 3);
await clickText('Undo', '.toast button'); await page.waitForTimeout(400);
check('Undo removes last shot', (await dump('shots')).length === 2);

// move flag then record a shot
await clickText('⚑ Flag', '.fab');
await mapTap(0.58, 0.16);
await clickText('Done', '.flag-bar button'); await page.waitForTimeout(300);
await page.locator('.rec-controls .chip.big', { hasText: 'Aaron' }).click(); await page.waitForTimeout(200);
check('Club suggestion for main player (P from earlier tee shot on hole)', await page.locator('.rec-controls .chip.club.on', { hasText: /^P/ }).count() === 1);
await mapTap(0.62, 0.2);
await clickText('Save shot'); await page.waitForTimeout(400);
shots = await dump('shots');
const s3 = shots.find(s => s.flagManual);
check('Shot after flag move stores manual flag', s3 && Math.abs(s3.flag.x - 0.58) < 0.01);
check('Earlier shots keep original (default) flag', shots.filter(s => !s.flagManual).every(s => Math.abs(s.flag.x - 0.5) < 0.01));
const rh = await dump('roundHoles');
check('Flag stored per round/hole', rh.length === 1 && rh[0].manual);

// 7. zoom & resize: marker screen position matches normalised coords
const zoomCheck = await page.evaluate(() => {
  const mv = window.__lastMapView;
  mv.zoomBy(3, 100, 200); mv.render();
  const g = [...mv.svg.querySelectorAll('.m-shot')][0];
  const t = g.getAttribute('transform').match(/translate\(([\d.-]+),([\d.-]+)\)/);
  const n = mv.screenToNorm(+t[1], +t[2]);
  return { zoom: mv.zoom, n };
});
check('7. Shot marker stays on its image point after zoom', zoomCheck.zoom > 2.9 && Math.abs(zoomCheck.n.x - 0.55) < 0.01 && Math.abs(zoomCheck.n.y - 0.18) < 0.01, JSON.stringify(zoomCheck));
await page.setViewportSize({ width: 320, height: 568 }); await page.waitForTimeout(400);
const rs = await page.evaluate(() => {
  const mv = window.__lastMapView; mv.render();
  const g = [...mv.svg.querySelectorAll('.m-shot')][0];
  const t = g.getAttribute('transform').match(/translate\(([\d.-]+),([\d.-]+)\)/);
  return mv.screenToNorm(+t[1], +t[2]);
});
check('7. Shot marker stays on its image point after resize (320x568)', Math.abs(rs.x - 0.55) < 0.01 && Math.abs(rs.y - 0.18) < 0.01);
const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
check('20. Small screen: no horizontal overflow', overflow);
const saveVisible = await page.locator('.save').isVisible();
check('20. Small screen: Save button visible', saveVisible);
await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(300);

// edit existing shot via marker tap
await page.evaluate(() => window.__lastMapView.resetView()); await page.waitForTimeout(100);
await mapTap(0.40, 0.35);
await page.waitForSelector('.sheet.open');
await page.locator('.sheet .seg button', { hasText: 'Good' }).click();
await clickText('Save changes', '.sheet button'); await page.waitForTimeout(400);
check('15. Previous shot edited (bad -> good)', (await dump('shots')).find(s => s.playerId === john.id).quality === 'good');

// 13. scores without shots: hole 1 and hole 3
await clickText('Score', '.rec-head button'); await page.waitForSelector('.sheet.open');
const plus = page.locator('.sheet .score-row >> nth=0').locator('[aria-label=plus]');
check('Score sheet suggests par with 2 putts', (await page.locator('.sheet .score-row.suggested .step-val').allTextContents()).join() === '3,2,3,2');
await plus.nth(0).click();   // suggested 3 -> 4 (putts stay 2), saved at once
await page.waitForTimeout(300);
check('Changed score saved immediately; untouched suggestion not yet saved', (await dump('scores')).length === 1);
await page.locator('.sheet button', { hasText: 'Next: hole 2' }).click(); await page.waitForTimeout(600);
check('Next hole advances to hole 2', (await page.locator('.hole-title').textContent()).includes('Hole 2'));
// hole 3 has no image: score still possible
await page.locator('[aria-label="Next hole"]').click(); await page.waitForTimeout(500);
check('Missing image: placeholder shown', await page.locator('.no-img:not(.hidden)').count() === 1);
await clickText('Score', '.rec-head button'); await page.waitForSelector('.sheet.open');
await page.locator('.sheet .score-row >> nth=0').locator('[aria-label=plus]').nth(0).click(); // 3 -> 4
await page.waitForTimeout(300); await closeSheets(); await page.waitForTimeout(300);   // closing does not save John's suggestion
const scores = await dump('scores');
const a1 = scores.find(s => s.playerId === aaron.id && s.holeId === hole1.id);
check('13. Scores/putts recorded independently of shots', a1?.strokes === 4 && a1?.putts === 2 && scores.length === 3 && scores.some(s => s.playerId === john.id && s.strokes === 3 && s.putts === 2), JSON.stringify(scores.map(s => [s.strokes, s.putts])));

// 14/19. persistence + resume after reload
await page.reload(); await page.waitForSelector('.rec-map'); await page.waitForTimeout(600);
check('19. Active round resumes after reopening on the same hole', (await page.locator('.hole-title').textContent()).includes('Hole 3'));
check('14. Data persists after reload', (await dump('shots')).length === 3 && (await dump('scores')).length === 3);

// finish round -> scorecard
await page.locator('[aria-label="Round menu"]').click(); await page.waitForTimeout(300);
await clickText('Finish round', '.sheet button.primary'); await page.waitForTimeout(300);
await clickText('Finish round', '.sheet button.primary'); await page.waitForTimeout(600);
const sc = await page.locator('.scorecard tfoot').textContent();
check('12. Round finished, scorecard totals (Aaron 8 = +2, 4 putts; John E)', sc.includes('8') && sc.includes('+2') && sc.includes('4 putts') && sc.includes('E · 2 putts'), sc.replace(/\s+/g, ' '));

// 10-12 analysis
await page.goto(URL0 + '#/analysis'); await page.waitForTimeout(800);
let markers = await page.locator('.ana-map .m-shot').count();
check('10. Historical shots appear on hole 1', markers === 3, `markers=${markers}`);
await page.locator('.rowscroll .chip', { hasText: /^2$/ }).click(); await page.waitForTimeout(500);
check('10. No shots shown on hole 2', await page.locator('.ana-map .m-shot').count() === 0);
await page.locator('.rowscroll .chip', { hasText: /^1$/ }).click(); await page.waitForTimeout(500);
await page.locator('.filter-bar').click(); await page.waitForSelector('.sheet.open');
await page.locator('.sheet .chip', { hasText: 'John' }).click();
await clickText('Apply', '.sheet button'); await page.waitForTimeout(600);
markers = await page.locator('.ana-map .m-shot').count();
const shotsRow = await page.locator('.kv-row', { hasText: 'Shots' }).first().textContent();
check('11/12. Player filter applies to overlay and stats', markers === 1 && shotsRow.includes('1'), `${markers} ${shotsRow}`);
await page.locator('.filter-bar').click(); await page.waitForSelector('.sheet.open');
await clickText('Reset', '.sheet button'); await page.waitForTimeout(600);
const greenRow = await page.locator('.kv-row', { hasText: 'GIR' }).first().textContent();
check('GIR % computed from outline (par-3 tee shots)', /\d\/3/.test(greenRow), greenRow);
const bunk = await page.locator('.kv-row', { hasText: 'Finished in bunker' }).textContent();
check('Bunker % from traced shape', bunk.includes('1/3'), bunk);
const yd = await page.locator('.kv-row', { hasText: 'Average miss' }).count();
check('Yardage stats shown for calibrated image', yd === 1);
await page.locator('.seg button', { hasText: 'Vs flag' }).click(); await page.waitForTimeout(500);
const elig = await page.locator('.kv-row', { hasText: 'Eligible shots' }).textContent();
check('Target-relative: All includes default-flag shots', elig.includes('3'), elig);
await page.locator('.seg button', { hasText: 'Moved flag only' }).click(); await page.waitForTimeout(500);
const elig2 = await page.locator('.kv-row', { hasText: 'Eligible shots' }).textContent();
check('Target-relative: Moved flag only toggle', elig2.includes('1'), elig2);
const excl = await page.locator('.kv-row', { hasText: 'Excluded' }).textContent();
check('Target-relative: exclusions explained', excl.includes('Flag not moved') && excl.includes('2'), excl);

// 16. exports
await page.goto(URL0 + '#/settings'); await page.waitForTimeout(400);
const [dl] = await Promise.all([page.waitForEvent('download'), clickText('Export full backup')]);
const bpath = '/tmp/e2e/backup.json'; await dl.saveAs(bpath);
const backup = JSON.parse(fs.readFileSync(bpath, 'utf8'));
check('16. Backup exported with all stores', backup.format === 'golf-shot-tracker-backup' && backup.stores.shots.length === 3 && backup.stores.images.length === 2 && backup.stores.scores.length === 3);
const [dl2] = await Promise.all([page.waitForEvent('download'), clickText('Export shots as CSV')]);
const cpath = '/tmp/e2e/shots.csv'; await dl2.saveAs(cpath);
const csv = fs.readFileSync(cpath, 'utf8').replace(/^﻿/, '').trim().split('\r\n');
check('16. CSV exported (header + 3 rows)', csv.length === 4 && csv[0].startsWith('shot_id'), `${csv.length} lines`);

// 17. erase then restore
const before = { img: (await dump('images')).map(i => i.data).sort().join(), shots: (await dump('shots')).length };
await clickText('Erase all data'); await page.fill('.sheet input', 'ERASE');
await clickText('Erase everything', '.sheet button'); await page.waitForTimeout(500);
check('Erase requires typed confirmation and clears data', (await dump('shots')).length === 0 && (await dump('images')).length === 0);
const [fc3] = await Promise.all([page.waitForEvent('filechooser'), clickText('Restore from backup')]);
await fc3.setFiles(bpath); await page.waitForSelector('.sheet.open'); await page.waitForTimeout(300);
await clickText('Replace everything', '.sheet button'); await page.waitForTimeout(300);
await page.fill('.sheet input', 'REPLACE');
await page.locator('.sheet button.danger', { hasText: /^Replace$/ }).click(); await page.waitForTimeout(800);
const after = { img: (await dump('images')).map(i => i.data).sort().join(), shots: (await dump('shots')).length };
check('17. Backup restored (shots, images byte sizes identical)', after.shots === before.shots && after.img === before.img, JSON.stringify(after));
await page.goto(URL0 + '#/analysis'); await page.waitForTimeout(800);
await page.locator('.seg button', { hasText: 'By hole' }).click(); await page.waitForTimeout(600);
check('Restored image displays with shots', await page.locator('.ana-map .m-shot').count() === 3 && await page.evaluate(() => document.querySelector('.ana-map img:not(.ctx)').naturalWidth > 0));
// bad file
await page.goto(URL0 + '#/settings'); await page.waitForTimeout(400);
fs.writeFileSync('/tmp/e2e/bad.json', '{"hello":1}');
const [fc4] = await Promise.all([page.waitForEvent('filechooser'), clickText('Restore from backup')]);
await fc4.setFiles('/tmp/e2e/bad.json'); await page.waitForTimeout(500);
check('Invalid backup file rejected with message', (await page.locator('#toast').textContent()).includes('not a Golf Shot Tracker backup'));



// course sharing: export course only, import on a "fresh phone"
const cid = (await dump('courses'))[0].id;
await page.goto(URL0 + `#/course/${cid}`); await page.waitForTimeout(500);
const [dl5] = await Promise.all([page.waitForEvent('download'), clickText('Share course file')]);
const coursePath = '/tmp/e2e/course.json'; await dl5.saveAs(coursePath);
const cf = JSON.parse(fs.readFileSync(coursePath, 'utf8'));
check('Course file has course set-up only', cf.format === 'golf-shot-tracker-course' && cf.holes.length === 3 && cf.images.length === 2 && !cf.shots && !cf.players && !cf.stores);
await page.goto(URL0 + '#/settings'); await page.waitForTimeout(400);
await clickText('Erase all data'); await page.fill('.sheet input', 'ERASE');
await clickText('Erase everything', '.sheet button'); await page.waitForTimeout(500);
await page.goto(URL0 + '#/courses'); await page.waitForTimeout(400);
const [fc6] = await Promise.all([page.waitForEvent('filechooser'), clickText('Import a shared course')]);
await fc6.setFiles(coursePath); await page.waitForSelector('.sheet.open'); await page.waitForTimeout(300);
await clickText('Import', '.sheet button.primary'); await page.waitForTimeout(800);
const imgsAfter = await dump('images');
check('Imported course: holes, images, traced shapes and scale; no shots or players',
  (await dump('holes')).length === 3 && imgsAfter.length === 2 && imgsAfter.some(i => i.features?.length === 2 && i.scale) && (await dump('shots')).length === 0 && (await dump('players')).length === 0);
const [fc7] = await Promise.all([page.waitForEvent('filechooser'), page.goto(URL0 + '#/courses').then(() => page.waitForTimeout(400)).then(() => clickText('Import a shared course'))]);
await fc7.setFiles(coursePath); await page.waitForSelector('.sheet.open'); await page.waitForTimeout(300);
check('Re-importing the same course offers Update', await page.locator('.sheet h2', { hasText: 'Update course?' }).count() === 1);
await clickText('Update', '.sheet button.primary'); await page.waitForTimeout(800);
check('Update does not duplicate the course', (await dump('courses')).length === 1 && (await dump('holes')).length === 3);

// offline: service worker caches shell
await page.goto(URL0); await page.waitForTimeout(1500);
const swOk = await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return !!r && !!(r.active || r.waiting || r.installing); });
await page.reload(); await page.waitForTimeout(800);
await ctx.setOffline(true);
await page.reload(); await page.waitForTimeout(1200);
const offlineOk = await page.locator('.tab').count() === 4;
await page.goto(URL0 + '#/analysis'); await page.waitForTimeout(800);
const offlineImg = await page.evaluate(() => document.querySelector('.ana-map img:not(.ctx)')?.naturalWidth > 0);
check('Offline: app shell loads from service worker cache', swOk && offlineOk);
check('Offline: hole image and shots display', offlineImg);
await ctx.setOffline(false);

check('No JavaScript errors during run', errors.length === 0, errors.slice(0, 5).join(' | '));
await page.goto(URL0 + '#/analysis'); await page.waitForTimeout(800); await page.screenshot({ path: '/tmp/e2e/analysis.png', fullPage: true });
await page.locator('.seg button', { hasText: 'Vs flag' }).click(); await page.waitForTimeout(500); await page.screenshot({ path: '/tmp/e2e/vsflag.png', fullPage: true });
await browser.close(); server.close();
const fails = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
process.exit(fails.length ? 1 : 0);
