// Full backup (JSON incl. images), restore, and shot-level CSV export.
import * as db from './db.js';
import { DATA_SCHEMA, invalidateCache, getSettings, saveSettings } from './model.js';
import { distYds, targetRelative, pointInPolygon, yardsPerPx } from './geom.js';
import { isGIRShot } from './analytics.js';
import { inGreen, lieOf } from './holemap.js';

export const BACKUP_FORMAT = 'golf-shot-tracker-backup';

function bufToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function base64ToBuf(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export async function buildBackup() {
  const stores = {};
  for (const name of db.STORES) {
    const rows = await db.getAll(name);
    stores[name] = name === 'images' ? rows.map(r => ({ ...r, data: bufToBase64(r.data) })) : rows;
  }
  return { format: BACKUP_FORMAT, schema: DATA_SCHEMA, dbVersion: db.DB_VERSION, exportedAt: new Date().toISOString(), stores };
}

export function summarize(backup) {
  const s = backup.stores || {};
  const n = k => (s[k] || []).length;
  return { courses: n('courses'), holes: n('holes'), images: n('images'), players: n('players'),
    rounds: n('rounds'), shots: n('shots'), scores: n('scores'), exportedAt: backup.exportedAt };
}

export function validateBackup(obj) {
  if (!obj || obj.format !== BACKUP_FORMAT || typeof obj.stores !== 'object') throw new Error('This file is not a Golf Shot Tracker backup.');
  if (obj.schema > DATA_SCHEMA) throw new Error('This backup was made by a newer version of the app. Update the app first.');
  for (const [k, rows] of Object.entries(obj.stores)) {
    if (!db.STORES.includes(k)) throw new Error(`Unknown data section "${k}" in backup.`);
    if (!Array.isArray(rows)) throw new Error(`Backup section "${k}" is damaged.`);
    const key = k === 'settings' ? 'key' : 'id';
    if (rows.some(r => !r || r[key] == null)) throw new Error(`Backup section "${k}" has records without an id.`);
  }
  return true;
}

/** mode: 'replace' wipes current data first; 'merge' adds/overwrites by id. */
export async function restoreBackup(obj, mode = 'replace') {
  validateBackup(obj);
  const ops = [];
  if (mode === 'replace') for (const name of db.STORES) ops.push({ store: name, clear: true });
  for (const name of db.STORES) {
    for (const r of obj.stores[name] || []) {
      if (name === 'settings' && mode === 'merge') continue; // keep this phone's settings
      ops.push({ store: name, put: name === 'images' ? { ...r, data: base64ToBuf(r.data) } : r });
    }
  }
  await db.batch(ops); // single transaction: all or nothing
  invalidateCache();
  await getSettings();
}

export async function shareOrDownload(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return 'shared'; }
    catch (e) { if (e.name === 'AbortError') return 'cancelled'; /* fall through */ }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return 'downloaded';
}

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');

export async function exportBackupFile() {
  const backup = await buildBackup();
  const blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
  const res = await shareOrDownload(blob, `golf-backup-${stamp()}.json`);
  if (res !== 'cancelled') await saveSettings({ lastBackupAt: new Date().toISOString() });
  return { res, size: blob.size, summary: summarize(backup) };
}

// ----------------------------------------------------------------------- CSV
export const CSV_COLUMNS = ['shot_id', 'datetime_utc', 'round_id', 'course', 'hole_number', 'hole_par', 'hole_distance_yds',
  'player', 'club', 'shot_type', 'quality', 'coord_source', 'image_id', 'image_width_px', 'image_height_px',
  'landing_x_norm', 'landing_y_norm', 'flag_x_norm', 'flag_y_norm', 'flag_manual', 'tee_set', 'tee_manual', 'tee_x_norm', 'tee_y_norm',
  'on_green', 'gir', 'lie', 'scale_status', 'yards_per_px', 'tee_to_flag_yds', 'tee_to_landing_yds', 'landing_to_flag_yds',
  'lateral_yds_right_pos', 'long_yds_past_pos', 'gps_lat', 'gps_lon', 'gps_accuracy_m', 'notes'];

function csvCell(v) {
  if (v == null || (typeof v === 'number' && !Number.isFinite(v))) return '';
  const s = typeof v === 'number' ? String(Math.round(v * 10000) / 10000) : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Pure: build CSV text from plain arrays (testable without IndexedDB). */
export function buildShotsCSV({ shots, courses, holes, players, images }) {
  const byId = arr => new Map(arr.map(x => [x.id, x]));
  const C = byId(courses), H = byId(holes), P = byId(players), I = byId(images);
  const rows = [CSV_COLUMNS.join(',')];
  const sorted = [...shots].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const s of sorted) {
    const h = H.get(s.holeId) || {}, img = I.get(s.imageId) || null;
    const k = img ? yardsPerPx(img) : null;
    const rel = img ? targetRelative(s.landing, s.flag, s.tee, img) : null;
    const onGreen = img ? inGreen(s.landing, img) : null;
    const rec = {
      shot_id: s.id, datetime_utc: s.createdAt, round_id: s.roundId, course: C.get(s.courseId)?.name,
      hole_number: h.number, hole_par: h.par, hole_distance_yds: h.distanceYds, player: P.get(s.playerId)?.name,
      club: s.club, shot_type: s.shotType, quality: s.quality, coord_source: s.source, image_id: s.imageId,
      image_width_px: img?.width, image_height_px: img?.height,
      landing_x_norm: s.landing?.x, landing_y_norm: s.landing?.y, flag_x_norm: s.flag?.x, flag_y_norm: s.flag?.y,
      flag_manual: s.flagManual ? 1 : 0,
      tee_set: (() => { const ts = C.get(s.courseId)?.teeSets || []; return (ts.find(t => t.id === s.teeSetId) || (ts.length ? ts[0] : null))?.name ?? null; })(),
      tee_manual: s.teeManual ? 1 : 0, tee_x_norm: s.tee?.x, tee_y_norm: s.tee?.y,
      on_green: onGreen == null ? 'no_green_outline' : onGreen ? 1 : 0,
      lie: img ? lieOf(s.landing, img) : null,
      gir: (() => { const g = isGIRShot(s, h.par, onGreen); return g == null ? '' : g ? 1 : 0; })(),
      scale_status: k == null ? 'uncalibrated' : 'scale_calibrated', yards_per_px: k,
      tee_to_flag_yds: img ? distYds(s.tee, s.flag, img) : null,
      tee_to_landing_yds: img ? distYds(s.tee, s.landing, img) : null,
      landing_to_flag_yds: img ? distYds(s.landing, s.flag, img) : null,
      lateral_yds_right_pos: rel?.lat, long_yds_past_pos: rel?.long,
      gps_lat: s.gps?.lat, gps_lon: s.gps?.lon, gps_accuracy_m: s.gps?.accuracy, notes: s.notes,
    };
    rows.push(CSV_COLUMNS.map(c => csvCell(rec[c])).join(','));
  }
  return rows.join('\r\n') + '\r\n';
}

export async function exportCSVFile() {
  const [shots, courses, holes, players, images] = await Promise.all(
    ['shots', 'courses', 'holes', 'players', 'images'].map(s => db.getAll(s)));
  const csv = buildShotsCSV({ shots, courses, holes, players, images });
  const blob = new Blob(['﻿' + csv], { type: 'text/csv' });
  return { res: await shareOrDownload(blob, `golf-shots-${stamp()}.csv`), count: shots.length };
}

// ------------------------------------------------------------ course sharing
// A course file holds ONE course: holes and their current images (with tee,
// green, traced shapes and scale). No players, rounds, shots or scores.
export const COURSE_FORMAT = 'golf-shot-tracker-course';

export async function buildCourseFile(courseId) {
  const course = await db.get('courses', courseId);
  if (!course) throw new Error('Course not found');
  const holes = (await db.getByIndex('holes', 'courseId', courseId)).filter(h => !h.deleted);
  const imgs = (await Promise.all(holes.filter(h => h.imageId).map(h => db.get('images', h.imageId)))).filter(Boolean);
  return { format: COURSE_FORMAT, schema: DATA_SCHEMA, exportedAt: new Date().toISOString(), course, holes,
    images: imgs.map(i => ({ ...i, data: bufToBase64(i.data) })) };
}

export function validateCourseFile(obj) {
  if (!obj || obj.format !== COURSE_FORMAT || !obj.course?.id || !Array.isArray(obj.holes) || !Array.isArray(obj.images))
    throw new Error('This file is not a shared course from Golf Shot Tracker.');
  if (obj.schema > DATA_SCHEMA) throw new Error('This course was shared from a newer version of the app. Update the app first.');
  if (obj.holes.some(h => h.courseId !== obj.course.id) || obj.images.some(i => i.courseId !== obj.course.id))
    throw new Error('The course file is damaged.');
  return true;
}

/**
 * Import a shared course. Records keep their IDs, so importing an updated
 * version of the same course refreshes it. Images already used by shots on
 * this phone are never removed, and only replaced by a version with the same frame.
 */
export async function importCourseFile(obj) {
  validateCourseFile(obj);
  const existing = await db.get('courses', obj.course.id);
  const ops = [{ store: 'courses', put: { ...obj.course, deleted: false } }];
  for (const h of obj.holes) {
    const mine = await db.get('holes', h.id);
    ops.push({ store: 'holes', put: { ...h, ...(mine ? { createdAt: mine.createdAt } : {}) } });
  }
  // Never replace an image that already has shots on this phone (shot positions are tied to its pixels).
  const usedImgs = new Set((await db.getByIndex('shots', 'courseId', obj.course.id)).map(s => s.imageId));
  for (const i of obj.images) {
    // An image with shots on this phone is only replaced when the new version has the same size
    // and geometry (same frame), e.g. a new satellite picture or moved tees: shot positions stay valid.
    if (usedImgs.has(i.id)) {
      const mine = await db.get('images', i.id);
      const same = mine && mine.width === i.width && mine.height === i.height && JSON.stringify(mine.geo || null) === JSON.stringify(i.geo || null);
      if (!same) continue;
    }
    ops.push({ store: 'images', put: { ...i, data: base64ToBuf(i.data) } });
  }
  // Remove this course's old images that the new version replaced and no shot uses.
  const keep = new Set(obj.images.map(i => i.id));
  for (const old of await db.getByIndex('images', 'courseId', obj.course.id))
    if (!keep.has(old.id) && !usedImgs.has(old.id)) ops.push({ store: 'images', del: old.id });
  await db.batch(ops);
  return { updated: !!existing, holes: obj.holes.length, images: obj.images.length, name: obj.course.name };
}

export async function shareCourseFile(courseId) {
  const obj = await buildCourseFile(courseId);
  const blob = new Blob([JSON.stringify(obj)], { type: 'application/json' });
  const safe = obj.course.name.replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '') || 'course';
  return { res: await shareOrDownload(blob, `course-${safe}.json`), size: blob.size };
}
