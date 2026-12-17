// End-to-end test for White/Red tee sets (imports the real course file).
// Run: node tests/e2e-tees.mjs path/to/course.json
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
}).listen(8766);

const results = [];
const check = (name, cond, extra = '') => { results.push([cond ? 'PASS' : 'FAIL', name, extra]); console.log(cond ? 'PASS' : 'FAIL', name, extra); };
const errors = [];

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ ...devices['iPhone 13'], acceptDownloads: true });
const page = await ctx.newPage();
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
const URL0 = 'http://localhost:8766/index.html';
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
// players
await page.evaluate(async () => {
  const M = await import('./js/model.js');
  await M.savePlayer({ name: 'Aaron', color: '#2563eb' }); await M.savePlayer({ name: 'Kim', color: '#16a34a' });
});
// import the older (v1.3) course file first if given, then upgrade to the new one
const importFile = async (f, btn) => {
  await page.goto(URL0 + '#/courses'); await page.waitForTimeout(400);
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), clickText('Import a shared course')]);
  await fc.setFiles(f); await page.waitForSelector('.sheet.open'); await page.waitForTimeout(300);
  await clickText(btn, '.sheet button.primary'); await page.waitForTimeout(1500);
};
if (process.argv[3]) {
  await importFile(process.argv[3], 'Import');
  await importFile(COURSE, 'Update');
  check('Upgrading the course replaces the old images (no leftovers)', (await dump('images')).length === 18 && (await dump('courses')).length === 1);
  await page.goto(URL0 + '#/courses'); await page.waitForTimeout(400); await clickText('Outdoor', 'a'); await page.waitForTimeout(800);
} else { await importFile(COURSE, 'Import'); }
const course = (await dump('courses'))[0];
check('Course imported with White and Red tee sets', course.teeSets?.map(t => t.name).join() === 'White,Red');
check('Course page lists both yardages', await page.locator('.hole-item', { hasText: 'White 127 · Red 91' }).count() === 1);
// hole 4 editor shows per-set yards and tee chips
const holes = await dump('holes'); const h4 = holes.find(h => h.number === 4);
await page.goto(URL0 + '#/hole/' + h4.id); await page.waitForTimeout(800);
check('Hole editor: yards per tee set', await page.locator('label.field', { hasText: 'Red (yd)' }).locator('input').inputValue() === '91');
const imgs = await dump('images'); const im4 = imgs.find(i => i.id === h4.imageId);
await page.locator('.chips .chip', { hasText: 'Red' }).first().click(); await page.waitForTimeout(200);
await mapTap(im4.tees.red.x + 0.01, im4.tees.red.y);
const im4b = (await dump('images')).find(i => i.id === h4.imageId);
check('Hole editor: tapping in Red mode moves only the Red tee', Math.abs(im4b.tees.red.x - im4.tees.red.x - 0.01) < 0.002 && im4b.tees.white.x === im4.tees.white.x && im4b.tee.x === im4.tee.x);
// start round on Red
await page.goto(URL0 + '#/play'); await page.waitForTimeout(500);
await page.locator('.chip', { hasText: 'Kim' }).click();
await page.locator('.chip', { hasText: 'Red' }).click();
await clickText('Start round'); await page.waitForSelector('.rec-map'); await page.waitForTimeout(800);
const round = (await dump('rounds'))[0];
check('Round stores the chosen tee set', round.teeSetId === 'red');
check('Header shows Red yardage for hole 1', await page.locator('.hole-title', { hasText: '87 yd' }).count() === 1 && await page.locator('.hole-title .tee-badge', { hasText: 'R' }).count() === 1);
// go to hole 4
await clickText('›', '.rec-head button[aria-label="Next hole"]'); await page.waitForTimeout(400);
await clickText('›', '.rec-head button[aria-label="Next hole"]'); await page.waitForTimeout(400);
await clickText('›', '.rec-head button[aria-label="Next hole"]'); await page.waitForTimeout(800);
check('Hole 4 header shows 91 yd Red', await page.locator('.hole-title', { hasText: '91 yd' }).count() === 1);
check('Red tee marker shown', await page.locator('.rec-map .m-tee text', { hasText: 'R' }).count() === 1);
// Kim on White via the round menu
await page.locator('[aria-label="Round menu"]').click(); await page.waitForTimeout(500);
await clickText('Tees', '.sheet button'); await page.waitForTimeout(500);
await page.locator('.sheet.open .stack', { hasText: 'Kim' }).last().locator('.chip', { hasText: 'White' }).click();
await clickText('Save', '.sheet.open button.primary'); await page.waitForTimeout(600);
check('Per-player tee saved', (await dump('rounds'))[0].playerTees[(await dump('players')).find(p => p.name === 'Kim').id] === 'white');
check('Other player\'s tee shown dimmed', await page.locator('.rec-map .m-tee.dim').count() === 1);
// move today's Red tee
await clickText('T Tee', '.fab'); await page.waitForTimeout(200);
const moved = { x: im4b.tees.red.x - 0.03, y: im4b.tees.red.y + 0.02 };
await mapTap(moved.x, moved.y);
await clickText('Done', '.tee-bar button'); await page.waitForTimeout(400);
const rh = (await dump('roundHoles')).find(r => r.holeId === h4.id);
check('Moved tee stored for this round only', rh && Math.abs(rh.tees.red.x - moved.x) < 0.003 && !rh.flag);
const im4c = (await dump('images')).find(i => i.id === h4.imageId);
check('Course tee unchanged', im4c.tees.red.x === im4b.tees.red.x);
// shot by Aaron (Red) uses moved tee; shot by Kim (White) uses white course tee
await mapTap(0.5, 0.2); await page.locator('.rec-controls .chip.club', { hasText: /^9/ }).click(); await clickText('Save shot'); await page.waitForTimeout(400);
await page.locator('.rec-controls .chip.big', { hasText: 'Kim' }).click(); await page.waitForTimeout(400);
check('Header follows selected player (White 127)', await page.locator('.hole-title', { hasText: '127 yd' }).count() === 1 && await page.locator('.hole-title .tee-badge', { hasText: 'W' }).count() === 1);
await mapTap(0.42, 0.32); await page.locator('.rec-controls .chip.club', { hasText: /^8/ }).click(); await clickText('Save shot'); await page.waitForTimeout(400);
// distances while marking, and a big miss outside the picture
await page.evaluate(() => { const mv = window.__lastMapView; mv.zoomBy(0.4); });
await page.waitForTimeout(300);
await mapTap(-0.25, 0.5);
const hintTxt = await page.locator('.map-hint').textContent();
check('Distances shown while marking', /\d+ yd from tee · \d+ yd to flag/.test(hintTxt), hintTxt);
check('Can zoom out below fit', await page.evaluate(() => window.__lastMapView.zoom < 0.9));
await page.locator('.rec-controls .chip.club', { hasText: /^7/ }).click(); await clickText('Save shot'); await page.waitForTimeout(400);
const shots = await dump('shots');
check('Shot outside the picture saved', shots.some(s => s.club === '7' && s.landing.x < -0.2));
const sa = shots.find(s => s.club === '9'), sk = shots.find(s => s.club === '8');
check('Red shot snapshots the moved tee', sa?.teeSetId === 'red' && sa.teeManual === true && Math.abs(sa.tee.x - moved.x) < 0.003);
check('White shot snapshots the white course tee', sk?.teeSetId === 'white' && sk.teeManual === false && sk.tee.x === im4c.tees.white.x);
// flag move keeps the moved tee
await clickText('⚑ Flag', '.fab'); await mapTap(0.5, 0.18); await clickText('Done', '.flag-bar button'); await page.waitForTimeout(300);
const rh2 = (await dump('roundHoles')).find(r => r.holeId === h4.id);
check('Moving the flag keeps today\'s tee', rh2.flag && rh2.tees?.red);
// reset tee
await page.locator('.rec-controls .chip.big', { hasText: 'Aaron' }).click(); await page.waitForTimeout(300);
await clickText('T Tee', '.fab'); await clickText('Course tee', '.tee-bar button'); await clickText('Done', '.tee-bar button'); await page.waitForTimeout(300);
const rh3 = (await dump('roundHoles')).find(r => r.holeId === h4.id);
check('Course tee button resets today\'s tee', !rh3.tees?.red && rh3.flag);
await page.screenshot({ path: '/tmp/e2e/tees-play.png' });
// analysis tee filter
await page.goto(URL0 + '#/analysis'); await page.waitForTimeout(800);
await page.locator('.rowscroll .chip', { hasText: /^4$/ }).click(); await page.waitForTimeout(600);
const nAll = await page.locator('.ana-map .m-shot').count();
await page.locator('.chip', { hasText: 'Red' }).first().click(); await page.waitForTimeout(600);
const nRed = await page.locator('.ana-map .m-shot').count();
check('Analysis tee filter', nAll === 3 && nRed === 1, `all=${nAll} red=${nRed}`);
await page.locator('.chip', { hasText: 'All' }).first().click(); await page.waitForTimeout(600);
const vis = await page.evaluate(() => { const r = document.querySelector('.ana-map').getBoundingClientRect(); return [...document.querySelectorAll('.ana-map .m-shot')].every(g => { const b = g.getBoundingClientRect(); return b.left >= r.left - 1 && b.right <= r.right + 1 && b.top >= r.top - 1 && b.bottom <= r.bottom + 1; }); });
check('Analysis zooms out so a miss outside the picture is visible', vis);
await page.screenshot({ path: '/tmp/e2e/tees-analysis.png', fullPage: true });
// Play start screen scrolls (rounds list)
await page.evaluate(async () => { const M = await import('./js/model.js'); await M.saveSettings({ activeRoundId: null }); });
await page.goto(URL0 + '#/play'); await page.waitForTimeout(600);
const ov = await page.evaluate(() => { const v = document.getElementById('view'); return { cls: v.className, ov: getComputedStyle(v).overflowY }; });
check('Play start screen can scroll to rounds', !ov.cls.includes('view-play') && ov.ov !== 'hidden' && await page.locator('.list-item', { hasText: 'In progress' }).count() === 1, JSON.stringify(ov));
// optional: update to a course file whose pictures changed (same frames), e.g. satellite backgrounds
if (process.argv[4]) {
  const nShots = (await dump('shots')).length;
  await importFile(process.argv[4], 'Update');
  const imgs = await dump('images'); const h4i = imgs.find(i => i.id === h4.imageId);
  check('Course update replaces pictures of holes that have shots (same frame)', h4i.mime === 'image/jpeg' && !!h4i.context?.data && (await dump('shots')).length === nShots && imgs.length === 18, `${h4i.mime} ${imgs.length}`);
  await page.evaluate(async () => { const M = await import('./js/model.js'); const r = (await M.listRounds())[0]; await M.saveSettings({ activeRoundId: r.id }); });
  await page.goto(URL0 + '#/play'); await page.waitForSelector('.rec-map'); await page.waitForTimeout(1200);
  await page.locator('.style-btn').click(); await page.waitForTimeout(400);   // map -> photo
  const ctxOk = await page.evaluate(() => { const c = document.querySelector('.rec-map img.ctx'); return !!c && !c.hidden && c.naturalWidth > 0 && getComputedStyle(c).opacity === '1'; });
  check('Surroundings picture shown behind the hole in photo view', ctxOk);
  await page.evaluate(() => window.__lastMapView.zoomBy(0.4)); await page.waitForTimeout(400);
  await page.screenshot({ path: '/tmp/e2e/sat-play.png' });
  await page.locator('.style-btn').click(); await page.waitForTimeout(400);   // photo -> both
  await page.screenshot({ path: '/tmp/e2e/sat-both.png' });
}
check('No JavaScript errors during run', errors.length === 0, errors.slice(0, 5).join(' | '));
await browser.close(); server.close();
const fails = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
process.exit(fails.length ? 1 : 0);
