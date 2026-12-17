// Domain layer: all reads/writes of app data go through here.
import * as db from './db.js';

export const DATA_SCHEMA = 1; // bump with a migration in migrate() when record shapes change

export const DEFAULT_CLUBS = ['60', '56', '52', 'A', 'P', 'S', '9', '8', '7', '6', '5', '5 Hybrid'];
export const SHOT_TYPES = [
  { id: 'tee', label: 'Tee shot' }, { id: 'approach', label: 'Approach' },
  { id: 'chip', label: 'Chip' }, { id: 'putt', label: 'Putt' }, { id: 'other', label: 'Other' },
];
export const PLAYER_COLORS = ['#e11d48', '#2563eb', '#f59e0b', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#111827'];

export const uid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));
export const now = () => new Date().toISOString();

// ------------------------------------------------------------------ settings
let settingsCache = null;
export async function getSettings() {
  if (settingsCache) return settingsCache;
  let s = await db.get('settings', 'app');
  if (!s) {
    s = { key: 'app', schema: DATA_SCHEMA, mainPlayerId: null, activeRoundId: null,
      clubs: [...DEFAULT_CLUBS], lastBackupAt: null, createdAt: now() };
    await db.put('settings', s);
  }
  settingsCache = s;
  return s;
}
export async function saveSettings(patch) {
  const s = { ...(await getSettings()), ...patch, updatedAt: now() };
  await db.put('settings', s);
  settingsCache = s;
  return s;
}
export function invalidateCache() { settingsCache = null; }

export async function migrate() {
  const s = await getSettings();
  // Future: if (s.schema < 2) { ...transform records...; s.schema = 2 }
  if (s.schema !== DATA_SCHEMA) await saveSettings({ schema: DATA_SCHEMA });
}

// ------------------------------------------------------------------- players
export async function listPlayers({ includeArchived = false } = {}) {
  const all = await db.getAll('players');
  all.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return includeArchived ? all : all.filter(p => !p.archived);
}
export async function savePlayer(p) {
  const rec = { id: p.id || uid(), name: p.name.trim(), color: p.color || PLAYER_COLORS[0],
    notes: p.notes || '', archived: !!p.archived, createdAt: p.createdAt || now(), updatedAt: now() };
  await db.put('players', rec);
  const s = await getSettings();
  if (!s.mainPlayerId) await saveSettings({ mainPlayerId: rec.id });
  return rec;
}
export async function playerHasData(id) {
  const shots = await db.getAll('shots');
  if (shots.some(s => s.playerId === id)) return true;
  const rounds = await db.getAll('rounds');
  return rounds.some(r => r.playerIds.includes(id));
}
export async function deletePlayer(id) {
  if (await playerHasData(id)) throw new Error('This player has recorded rounds. Archive them instead so history is kept.');
  await db.del('players', id);
  const s = await getSettings();
  if (s.mainPlayerId === id) await saveSettings({ mainPlayerId: null });
}

// ------------------------------------------------------------------- courses
export async function listCourses() {
  const all = (await db.getAll('courses')).filter(c => !c.deleted);
  return all.sort((a, b) => a.name.localeCompare(b.name));
}
export const getCourse = id => db.get('courses', id);
export async function createCourse({ name, holeCount, defaultPar = 3 }) {
  const course = { id: uid(), name: name.trim(), createdAt: now(), updatedAt: now() };
  const ops = [{ store: 'courses', put: course }];
  for (let i = 1; i <= holeCount; i++) ops.push({ store: 'holes', put: newHole(course.id, i, defaultPar) });
  await db.batch(ops);
  return course;
}
function newHole(courseId, number, par) {
  return { id: uid(), courseId, number, name: '', par, distanceYds: null, imageId: null,
    createdAt: now(), updatedAt: now() };
}
export async function saveCourse(c) { c.updatedAt = now(); return db.put('courses', c); }
export async function listHoles(courseId) {
  const hs = await db.getByIndex('holes', 'courseId', courseId);
  return hs.filter(h => !h.deleted).sort((a, b) => a.number - b.number);
}
export const getHole = id => db.get('holes', id);
export async function saveHole(h) { h.updatedAt = now(); return db.put('holes', h); }
export async function addHole(courseId) {
  const hs = await listHoles(courseId);
  const h = newHole(courseId, (hs.at(-1)?.number || 0) + 1, 3);
  await db.put('holes', h);
  return h;
}
export async function removeHole(holeId) {
  const shots = await db.getByIndex('shots', 'holeId', holeId);
  const h = await getHole(holeId);
  if (shots.length) { h.deleted = true; await saveHole(h); }   // keep for history
  else await db.del('holes', holeId);
}
export async function courseHasRounds(courseId) {
  return (await db.getByIndex('rounds', 'courseId', courseId)).length > 0;
}
export async function deleteCourse(courseId) {
  if (await courseHasRounds(courseId)) throw new Error('This course has rounds recorded. It cannot be deleted.');
  const holes = await db.getByIndex('holes', 'courseId', courseId);
  const imgs = await db.getByIndex('images', 'courseId', courseId);
  await db.batch([{ store: 'courses', del: courseId },
    ...holes.map(h => ({ store: 'holes', del: h.id })), ...imgs.map(i => ({ store: 'images', del: i.id }))]);
}

// -------------------------------------------------------------------- images
// Image records are immutable in their pixel data: re-cropping creates a new
// record, so shots recorded on an older image never become misaligned.
// Geometry (tee, green, scale) is stored on the image because it is expressed
// in that image's coordinates.
export const getImage = id => db.get('images', id);
export async function createImage({ courseId, holeId, data, mime, width, height, source }) {
  const img = { id: uid(), courseId, holeId, data, mime, width, height, source: source || '',
    tee: null, green: { center: null, outline: [] }, scale: null, createdAt: now(), updatedAt: now() };
  await db.put('images', img);
  return img;
}
export async function saveImage(img) { img.updatedAt = now(); return db.put('images', img); }
export async function assignImageToHole(holeId, img) {
  const h = await getHole(holeId);
  const old = h.imageId ? await getImage(h.imageId) : null;
  if (old) {
    // carry over par-level geometry is NOT safe across images; start fresh.
    const used = (await db.getByIndex('shots', 'holeId', holeId)).some(s => s.imageId === old.id);
    if (!used) await db.del('images', old.id);
  }
  h.imageId = img.id;
  await saveHole(h);
  return h;
}
/** Images of this hole that have shots on them (newest first), plus the current one. */
export async function imagesForHole(hole) {
  const shots = await db.getByIndex('shots', 'holeId', hole.id);
  const ids = new Set(shots.map(s => s.imageId).filter(Boolean));
  if (hole.imageId) ids.add(hole.imageId);
  const imgs = (await Promise.all([...ids].map(getImage))).filter(Boolean);
  return imgs.sort((a, b) => (a.id === hole.imageId ? -1 : b.id === hole.imageId ? 1 : b.createdAt.localeCompare(a.createdAt)));
}

// -------------------------------------------------------------------- rounds
// ------------------------------------------------------------------ tee sets
// course.teeSets: [{id, name, color}]. hole.tees: {setId: {yards, hcp}}.
// image.tees: {setId: {x,y}} (image.tee is kept as the first set's tee for older data).
export const TEE_COLORS = { white: '#f8fafc', red: '#dc2626', blue: '#2563eb', yellow: '#facc15', black: '#111827', gold: '#ca8a04', green: '#16a34a' };
export function teeSets(course) {
  return course?.teeSets?.length ? course.teeSets : [{ id: 'default', name: 'Tee', color: '#ffffff' }];
}
export function teeLabel(set) { return (set?.name || 'T').trim().charAt(0).toUpperCase() || 'T'; }
export function teeTextColor(color) {
  const m = /^#?([0-9a-f]{6})$/i.exec(color || '');
  if (!m) return '#000';
  const n = parseInt(m[1], 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#000' : '#fff';
}
export function teeSetById(course, id) { const sets = teeSets(course); return sets.find(t => t.id === id) || sets[0]; }
export function holeYards(hole, setId) { return hole?.tees?.[setId]?.yards ?? hole?.distanceYds ?? null; }
export function imageTee(img, setId) { return img?.tees?.[setId] || img?.tee || null; }
export function roundTeeSet(round, playerId, course) {
  const sets = teeSets(course);
  const want = round?.playerTees?.[playerId] || round?.teeSetId;
  return sets.some(t => t.id === want) ? want : sets[0].id;
}

export async function startRound({ courseId, playerIds, teeSetId = null, playerTees = {} }) {
  const holes = await listHoles(courseId);
  const r = { id: uid(), courseId, playerIds, teeSetId, playerTees, startedAt: now(), finishedAt: null,
    currentHoleId: holes[0]?.id || null, updatedAt: now() };
  await db.put('rounds', r);
  const s = await getSettings();
  await saveSettings({ activeRoundId: r.id, lastPlayerId: playerIds.includes(s.mainPlayerId) ? s.mainPlayerId : playerIds[0] });
  return r;
}
export const getRound = id => db.get('rounds', id);
export async function saveRound(r) { r.updatedAt = now(); return db.put('rounds', r); }
export async function listRounds() {
  const rs = await db.getAll('rounds');
  return rs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
export async function finishRound(id) {
  const r = await getRound(id);
  r.finishedAt = now();
  await saveRound(r);
  const s = await getSettings();
  if (s.activeRoundId === id) await saveSettings({ activeRoundId: null });
}
export async function deleteRound(id) {
  const shots = await db.getByIndex('shots', 'roundId', id);
  const scores = await db.getByIndex('scores', 'roundId', id);
  const rhs = await db.getByIndex('roundHoles', 'roundId', id);
  await db.batch([{ store: 'rounds', del: id },
    ...shots.map(x => ({ store: 'shots', del: x.id })), ...scores.map(x => ({ store: 'scores', del: x.id })),
    ...rhs.map(x => ({ store: 'roundHoles', del: x.id }))]);
  const s = await getSettings();
  if (s.activeRoundId === id) await saveSettings({ activeRoundId: null });
}

// Flag per round+hole. Default = green centre of the hole's image (manual:false).
export async function getRoundHole(roundId, holeId) {
  return db.get('roundHoles', roundId + ':' + holeId);
}
export async function setRoundFlag(roundId, holeId, imageId, flag) {
  const old = await getRoundHole(roundId, holeId);
  const rec = { ...(old?.imageId === imageId ? old : {}), id: roundId + ':' + holeId, roundId, holeId, imageId, flag, manual: !!flag, updatedAt: now() };
  await db.put('roundHoles', rec);
  return rec;
}
/** Tee position actually used today for a tee set (null = reset to the course default). */
export async function setRoundTee(roundId, holeId, imageId, setId, pos) {
  const old = await getRoundHole(roundId, holeId);
  const base = old?.imageId === imageId ? old : { flag: null, manual: false };
  const tees = { ...(base.tees || {}) };
  if (pos) tees[setId] = pos; else delete tees[setId];
  const rec = { ...base, id: roundId + ':' + holeId, roundId, holeId, imageId, tees, updatedAt: now() };
  await db.put('roundHoles', rec);
  return rec;
}
export async function effectiveTee(roundId, holeId, img, setId) {
  const rh = roundId ? await getRoundHole(roundId, holeId) : null;
  if (rh && rh.imageId === img?.id && rh.tees?.[setId]) return { pos: rh.tees[setId], manual: true };
  return { pos: imageTee(img, setId), manual: false };
}
/** Effective flag for a round/hole on a given image: {pos, manual} or {pos:null}. */
export async function effectiveFlag(roundId, holeId, img) {
  const rh = roundId ? await getRoundHole(roundId, holeId) : null;
  if (rh && rh.flag && rh.imageId === img?.id) return { pos: rh.flag, manual: true };
  return { pos: img?.green?.center || null, manual: false };
}

// --------------------------------------------------------------------- shots
export async function saveShot(shot) {
  const rec = { ...shot, id: shot.id || uid(), createdAt: shot.createdAt || now(), updatedAt: now() };
  await db.put('shots', rec);
  return rec;
}
export const deleteShot = id => db.del('shots', id);
export const getShot = id => db.get('shots', id);
export const shotsForRound = id => db.getByIndex('shots', 'roundId', id);
export const shotsForHole = id => db.getByIndex('shots', 'holeId', id);
export const allShots = () => db.getAll('shots');
export const allScores = () => db.getAll('scores');

/** Main-player club suggestion: most recent tee shot by that player on this hole. */
export async function suggestClub(holeId, playerId) {
  const shots = (await shotsForHole(holeId)).filter(s => s.playerId === playerId && s.shotType === 'tee' && s.club);
  if (!shots.length) return null;
  shots.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return shots[0].club;
}

// -------------------------------------------------------------------- scores
export const scoreId = (roundId, holeId, playerId) => `${roundId}:${holeId}:${playerId}`;
export const scoresForRound = id => db.getByIndex('scores', 'roundId', id);
export async function saveScore({ roundId, holeId, playerId, strokes, putts }) {
  const rec = { id: scoreId(roundId, holeId, playerId), roundId, holeId, playerId,
    strokes: strokes ?? null, putts: putts ?? null, updatedAt: now() };
  if (rec.strokes == null && rec.putts == null) { await db.del('scores', rec.id); return null; }
  await db.put('scores', rec);
  return rec;
}
/** GIR from a score: green reached in (par - 2) strokes or fewer, i.e. strokes - putts <= par - 2. null if strokes or putts missing. */
export function girFromScore(sc, par) {
  if (sc?.strokes == null || sc?.putts == null || !par) return null;
  return sc.strokes - sc.putts <= par - 2;
}
/** Totals for one player in a round. Only holes with strokes count toward to-par. */
export function scoreTotals(holes, scores, playerId) {
  let strokes = 0, par = 0, putts = 0, holesPlayed = 0, gir = 0, girHoles = 0;
  for (const h of holes) {
    const sc = scores.find(s => s.holeId === h.id && s.playerId === playerId);
    if (sc?.strokes != null) { strokes += sc.strokes; par += h.par || 0; holesPlayed++; }
    if (sc?.putts != null) putts += sc.putts;
    const g = girFromScore(sc, h.par);
    if (g != null) { girHoles++; if (g) gir++; }
  }
  return { strokes, par, toPar: strokes - par, putts, holesPlayed, gir, girHoles };
}
