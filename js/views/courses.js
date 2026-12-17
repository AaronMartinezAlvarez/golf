// Courses tab: course list, course detail, hole setup, image crop/rotate import.
import { h, sheet, toast, confirmDialog, stepper, segmented, chips } from '../ui.js';
import * as M from '../model.js';
import { MapView } from '../mapview.js';
import { imageURL, loadImageFromBlob, toCanvas, rotateCanvas, cropCanvas, encodeCanvas } from '../imageproc.js';
import { computeScale, distYds, yardsPerPx } from '../geom.js';
import { navigate } from '../app.js';
import { shareCourseFile, importCourseFile, validateCourseFile } from '../backup.js';
import { FEATURE_TYPES, mapShapes, features } from '../holemap.js';
import { smoothClosed } from '../geom.js';
import * as GEO from '../geo.js';

export async function renderCourses(root) {
  const courses = await M.listCourses();
  const list = h('div', { class: 'list' });
  for (const c of courses) {
    const holes = await M.listHoles(c.id);
    const withImg = holes.filter(x => x.imageId).length;
    list.append(h('a', { class: 'list-item', href: `#/course/${c.id}` },
      h('div', {}, h('b', {}, c.name), h('div', { class: 'muted' }, `${holes.length} holes · ${withImg} with images`)), h('span', {}, '›')));
  }
  root.replaceChildren(h('div', { class: 'page' }, h('h1', {}, 'Courses'),
    courses.length ? list : h('p', { class: 'muted' }, 'No courses yet.'),
    h('button', { class: 'btn primary big', onclick: newCourse }, '+ New course'),
    h('button', { class: 'btn big', style: { marginTop: '10px' }, onclick: () => importCourse(root) }, 'Import a shared course…'),
    h('p', { class: 'muted small' }, 'A shared course file contains only the course set-up (holes, images, greens, hazards, scale), never players, rounds or shots.')));
}

function importCourse(root) {
  const fi = h('input', { type: 'file', accept: '.json,application/json', class: 'hidden' });
  document.body.append(fi);
  fi.onchange = async () => {
    const f = fi.files[0]; fi.remove(); if (!f) return;
    let obj;
    try { obj = JSON.parse(await f.text()); validateCourseFile(obj); }
    catch (e) { return toast(e instanceof SyntaxError ? 'That file could not be read.' : e.message, { kind: 'warn', ms: 6000 }); }
    const exists = !!(await M.getCourse(obj.course.id));
    const ok = await confirmDialog({ title: exists ? 'Update course?' : 'Import course?',
      message: exists ? `You already have "${obj.course.name}". Replace its set-up with this version? Your rounds and shots are kept.`
        : `Add "${obj.course.name}" with ${obj.holes.length} holes?`, confirmText: exists ? 'Update' : 'Import' });
    if (!ok) return;
    try { const r = await importCourseFile(obj); toast(`${r.name} ${r.updated ? 'updated' : 'imported'}`); navigate(`#/course/${obj.course.id}`); }
    catch (e) { toast('Import failed, nothing was changed: ' + e.message, { kind: 'warn', ms: 6000 }); }
  };
  fi.click();
}

function newCourse() {
  let holes = 9, par = 3;
  const name = h('input', { class: 'input', placeholder: 'Course name', autocapitalize: 'words' });
  const sh = sheet('New course', h('div', { class: 'stack' }, name,
    h('div', { class: 'row between' }, h('span', {}, 'Number of holes'), stepper(holes, { min: 1, max: 36, onChange: v => { holes = v ?? 1; } })),
    h('div', { class: 'row between' }, h('span', {}, 'Default par'), stepper(par, { min: 3, max: 6, onChange: v => { par = v ?? 3; } })),
    h('p', { class: 'muted' }, 'You can change par, distance and add or remove holes afterwards.'),
    h('button', { class: 'btn primary big', onclick: async () => {
      if (!name.value.trim()) { name.classList.add('bad'); return; }
      const c = await M.createCourse({ name: name.value, holeCount: holes, defaultPar: par });
      sh.close(); navigate(`#/course/${c.id}`);
    } }, 'Create course')));
  setTimeout(() => name.focus(), 250);
}

export async function renderCourse(root, courseId) {
  const course = await M.getCourse(courseId);
  if (!course) return root.replaceChildren(h('div', { class: 'page' }, 'Course not found.'));
  const holes = await M.listHoles(courseId);
  const rows = await Promise.all(holes.map(async hl => {
    const img = hl.imageId ? await M.getImage(hl.imageId) : null;
    const flags = [img ? 'image' : null, img?.tee ? 'tee' : null, img?.green?.center ? 'green' : null,
      img?.green?.outline?.length >= 3 ? 'outline' : null, img && features(img).length ? 'map' : null, img && yardsPerPx(img) ? 'scale' : null].filter(Boolean);
    return h('a', { class: 'list-item hole-item', href: `#/hole/${hl.id}` },
      img ? h('img', { class: 'thumb', src: imageURL(img), alt: '' }) : h('div', { class: 'thumb empty' }, '?'),
      h('div', { class: 'grow' }, h('b', {}, `Hole ${hl.number}${hl.name ? ' · ' + hl.name : ''}`),
        h('div', { class: 'muted' }, `Par ${hl.par}${yardsText(course, hl)}`),
        h('div', { class: 'tags' }, ['image', 'tee', 'green', 'outline', 'map', 'scale'].map(t => h('span', { class: 'tag' + (flags.includes(t) ? ' ok' : '') }, t)))),
      h('span', {}, '›'));
  }));
  const nameIn = h('input', { class: 'input', value: course.name, onchange: async e => { course.name = e.target.value.trim() || course.name; await M.saveCourse(course); toast('Saved'); } });
  root.replaceChildren(h('div', { class: 'page' },
    h('a', { class: 'back', href: '#/courses' }, '‹ Courses'),
    h('label', { class: 'lbl' }, 'Course name'), nameIn,
    h('div', { class: 'card stack' }, h('b', {}, 'Add hole images'),
      h('p', { class: 'muted' }, 'Open a hole below to add its picture, or import several holes from one big image (e.g. a scorecard or course map screenshot). For a PDF, take a screenshot of the page on your iPhone first.'),
      h('button', { class: 'btn', onclick: () => importMulti(course, holes) }, 'Import holes from one image')),
    teeSetsCard(root, course),
    h('div', { class: 'card stack' }, h('b', {}, 'Share this course'),
      h('p', { class: 'muted' }, 'Creates a file with the course set-up only (no players, rounds or shots). Send it to a friend; they open the app and tap Courses → Import a shared course.'),
      h('button', { class: 'btn', onclick: async e => {
        e.target.disabled = true;
        try { const r = await shareCourseFile(courseId); if (r.res !== 'cancelled') toast(`Course file ready (${(r.size / 1048576).toFixed(1)} MB)`); }
        catch (err) { toast('Could not create the file: ' + err.message, { kind: 'warn' }); }
        e.target.disabled = false;
      } }, 'Share course file')),
    h('h2', {}, 'Holes'), h('div', { class: 'list' }, rows),
    h('div', { class: 'row gap' },
      h('button', { class: 'btn', onclick: async () => { await M.addHole(courseId); renderCourse(root, courseId); } }, '+ Add hole'),
      holes.length ? h('button', { class: 'btn', onclick: async () => {
        const last = holes.at(-1);
        const ok = await confirmDialog({ title: `Remove hole ${last.number}?`, message: 'If shots exist for this hole they are kept in your history.', confirmText: 'Remove', danger: true });
        if (ok) { await M.removeHole(last.id); renderCourse(root, courseId); }
      } }, '− Remove last hole') : null),
    h('button', { class: 'btn danger', style: { marginTop: '2rem' }, onclick: async () => {
      if (await M.courseHasRounds(courseId)) return toast('This course has rounds recorded, so it cannot be deleted.', { kind: 'warn', ms: 5000 });
      const ok = await confirmDialog({ title: 'Delete course?', message: 'This deletes the course, its holes and images.', confirmText: 'Delete', danger: true, requireText: 'DELETE' });
      if (ok) { await M.deleteCourse(courseId); navigate('#/courses'); }
    } }, 'Delete course')));
}

function yardsText(course, hl) {
  const sets = course.teeSets || [];
  if (sets.length > 1) {
    const parts = sets.map(t => { const y = M.holeYards(hl, t.id); return y ? `${t.name} ${y}` : null; }).filter(Boolean);
    return parts.length ? ' · ' + parts.join(' · ') + ' yd' : '';
  }
  return hl.distanceYds ? ' · ' + hl.distanceYds + ' yd' : '';
}

const colorChips = (sel, onSelect) => chips(Object.entries(M.TEE_COLORS).map(([k, c]) => ({ value: c, label: k[0].toUpperCase() + k.slice(1), color: c })), { selected: sel, onSelect });

function teeSetsCard(root, course) {
  const sets = course.teeSets || [];
  const save = async () => { await M.saveCourse(course); renderCourse(root, course.id); };
  const edit = t => {
    const name = h('input', { class: 'input', value: t.name });
    let color = t.color;
    const sh = sheet('Tee set', h('div', { class: 'stack' }, name, h('label', { class: 'lbl' }, 'Colour'), colorChips(color, v => { color = v; }),
      h('button', { class: 'btn primary big', onclick: async () => { t.name = name.value.trim() || t.name; t.color = color; sh.close(); await save(); } }, 'Save'),
      sets.length > 1 ? h('button', { class: 'btn danger', onclick: async () => {
        const ok = await confirmDialog({ title: `Remove ${t.name} tees?`, message: 'Shots already recorded keep their tee position. Tee positions and yardages for this set are no longer used.', confirmText: 'Remove', danger: true });
        if (!ok) return;
        course.teeSets = sets.filter(x => x !== t); if (course.teeSets.length < 2) course.teeSets = course.teeSets.length ? course.teeSets : null;
        sh.close(); await save();
      } }, 'Remove tee set') : null));
  };
  const add = () => {
    const first = !sets.length;
    const cur = h('input', { class: 'input', value: 'White' }), nw = h('input', { class: 'input', value: first ? 'Red' : '' , placeholder: 'e.g. Red' });
    let color = M.TEE_COLORS.red;
    const sh = sheet('Add tee set', h('div', { class: 'stack' },
      first ? [h('label', { class: 'lbl' }, 'Name of the tees you have set up so far'), cur] : null,
      h('label', { class: 'lbl' }, 'New tees'), nw, colorChips(color, v => { color = v; }),
      h('p', { class: 'muted small' }, 'Then open each hole, pick the new tees under "Tee", and tap where that tee box is. Until you do, the other tee is used.'),
      h('button', { class: 'btn primary big', onclick: async () => {
        if (!nw.value.trim()) { nw.classList.add('bad'); return; }
        const list = first ? [{ id: M.uid(), name: cur.value.trim() || 'Main', color: M.TEE_COLORS.white }] : [...sets];
        list.push({ id: M.uid(), name: nw.value.trim(), color });
        course.teeSets = list; sh.close(); await save();
      } }, 'Add')));
  };
  return h('div', { class: 'card stack' }, h('b', {}, 'Tees'),
    sets.length ? h('div', { class: 'chips' }, sets.map(t => h('button', { class: 'chip', onclick: () => edit(t) }, h('i', { class: 'dot', style: { '--c': t.color } }), t.name)))
      : h('p', { class: 'muted' }, 'One set of tees. Add another (e.g. Red) if you play from different tees.'),
    h('button', { class: 'btn', onclick: add }, '+ Add tee set'));
}

// ---------------------------------------------------------------- hole setup
export async function renderHole(root, holeId) {
  const hole = await M.getHole(holeId);
  if (!hole) return root.replaceChildren(h('div', { class: 'page' }, 'Hole not found.'));
  let img = hole.imageId ? await M.getImage(hole.imageId) : null;
  const course = await M.getCourse(hole.courseId);
  const sets = M.teeSets(course), multiTee = sets.length > 1;
  let teeEdit = sets[0].id;
  const getTee = id => multiTee ? M.imageTee(img, id) : img.tee;
  const setTee = (id, p) => {
    if (multiTee) { img.tees = { ...(img.tees || {}), [id]: p }; if (id === sets[0].id) img.tee = p; }
    else img.tee = p;
  };
  let mode = 'tee';
  let scaleA = null, scaleB = null, draftYards = null, draftConf = null;

  const fileIn = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    const shots = await M.shotsForHole(hole.id);
    if (img && shots.some(s => s.imageId === img.id)) {
      const ok = await confirmDialog({ title: 'Replace image?', message: 'Shots already recorded stay attached to the old image and you can still view them in Analysis. The tee, green and scale need to be set again on the new image.', confirmText: 'Continue' });
      if (!ok) return;
    }
    openCropper(f, { holes: [hole], onDone: () => renderHole(root, holeId) });
  } });

  const num = (label, val, onc, attrs = {}) => h('label', { class: 'field' }, h('span', {}, label),
    h('input', { class: 'input', type: 'number', inputmode: 'numeric', value: val ?? '', ...attrs, onchange: e => onc(e.target.value) }));
  const fields = h('div', { class: 'grid3' },
    num('Par', hole.par, async v => { hole.par = Math.max(1, parseInt(v) || 3); await M.saveHole(hole); }, { min: 1, max: 7 }),
    multiTee ? null : num('Distance (yd)', hole.distanceYds, async v => { hole.distanceYds = parseFloat(v) > 0 ? parseFloat(v) : null; await M.saveHole(hole); }),
    h('label', { class: 'field' }, h('span', {}, 'Name'), h('input', { class: 'input', value: hole.name || '', placeholder: 'optional', onchange: async e => { hole.name = e.target.value.trim(); await M.saveHole(hole); } })));

  const teeYards = multiTee ? h('div', { class: 'grid3' }, sets.map((t, i) => num(`${t.name} (yd)`, M.holeYards(hole, t.id), async v => {
    const y = parseFloat(v) > 0 ? parseFloat(v) : null;
    hole.tees = { ...(hole.tees || {}), [t.id]: { ...(hole.tees?.[t.id] || {}), yards: y } };
    if (i === 0) hole.distanceYds = y;
    await M.saveHole(hole);
  }))) : null;
  const page = h('div', { class: 'page' },
    h('a', { class: 'back', href: `#/course/${hole.courseId}` }, '‹ Course'),
    h('h1', {}, `Hole ${hole.number}`), fields, teeYards, fileIn);
  root.replaceChildren(page);

  if (!img) {
    page.append(h('div', { class: 'card stack' }, h('p', {}, 'No image yet.'),
      h('button', { class: 'btn primary big', onclick: () => fileIn.click() }, 'Choose hole image'),
      h('p', { class: 'muted' }, 'Tip: a satellite screenshot (e.g. Google Maps, satellite view, north-up) allows real yardages after a quick scale step. A scorecard drawing works for tracking but not for distances.')));
    return;
  }

  const modeSeg = chips([{ value: 'tee', label: 'Tee' }, { value: 'green', label: 'Green centre' }, { value: 'outline', label: 'Green edge' },
    { value: 'areas', label: 'Fairway & hazards' }, { value: 'scale', label: 'Scale' },
    ...(img?.geo?.type === 'osm-local' ? [] : [{ value: 'gps', label: 'GPS' }])], { selected: mode, onSelect: v => { mode = v; drawing = null; selFeat = null; render(); } });
  let fType = 'bunker', drawing = null, selFeat = null, preview = 'both';
  img.features = img.features || [];
  const help = h('p', { class: 'help' });
  const mapBox = h('div', { class: 'setup-map' });
  const tools = h('div', { class: 'row gap wrap' });
  const teePick = multiTee ? chips(sets.map(t => ({ value: t.id, label: t.name, color: t.color })), { selected: teeEdit, onSelect: v => { teeEdit = v; render(); } }) : null;
  const scaleBox = h('div', { class: 'card stack hidden' });
  const gpsBox = h('div', { class: 'card stack hidden' });
  let gpsA = null, gpsB = null, gpsBusy = false;
  page.append(modeSeg, ...(teePick ? [teePick] : []), help, mapBox, tools, scaleBox, gpsBox,
    h('div', { class: 'row gap', style: { marginTop: '1rem' } }, h('button', { class: 'btn', onclick: () => fileIn.click() }, 'Replace image')));
  const mv = new MapView(mapBox, { onTap, onDragEnd });
  await mv.setImage(imageURL(img), img.width, img.height);

  async function persist() { await M.saveImage(img); }

  function onTap(n) {
    if (mode === 'tee') setTee(teeEdit, n);
    else if (mode === 'green') img.green.center = n;
    else if (mode === 'outline') img.green.outline = [...(img.green.outline || []), n];
    else if (mode === 'scale') { if (!scaleA) scaleA = n; else if (!scaleB) scaleB = n; else return; }
    else if (mode === 'areas') { if (selFeat) return; drawing = drawing || { type: fType, pts: [] }; drawing.pts.push(n); render(); return; }
    if (mode !== 'scale') persist();
    render();
  }
  function onDragEnd(it) {
    if (it.id === 'tee') setTee(teeEdit, { x: it.x, y: it.y });
    else if (it.id === 'green') img.green.center = { x: it.x, y: it.y };
    else if (it.id?.startsWith('v')) img.green.outline[+it.id.slice(1)] = { x: it.x, y: it.y };
    else if (it.id?.startsWith('d')) drawing.pts[+it.id.slice(1)] = { x: it.x, y: it.y };
    else if (it.id?.startsWith('f')) { selFeat.pts[+it.id.slice(1)] = { x: it.x, y: it.y }; }
    else if (it.id === 'A') scaleA = { x: it.x, y: it.y };
    else if (it.id === 'B') scaleB = { x: it.x, y: it.y };
    if (mode !== 'scale') persist();
    render();
  }

  function render() {
    const items = [], shapes = [];
    const ol = img.green.outline || [];
    const style = mode === 'areas' ? preview : 'photo';
    mv.setStyle(style);
    shapes.push(...mapShapes(img, style, { editing: mode === 'outline' }));
    if (ol.length === 2 || (mode === 'outline' && ol.length >= 3 && style !== 'photo')) shapes.push({ type: ol.length >= 3 ? 'poly' : 'line', pts: ol.length >= 3 ? smoothClosed(ol) : ol, cls: 'green-outline editing' });
    if (mode === 'areas') {
      if (drawing) {
        shapes.push({ type: drawing.pts.length >= 3 ? 'poly' : 'line', pts: drawing.pts.length >= 3 ? smoothClosed(drawing.pts) : drawing.pts, cls: 'f-edit' });
        drawing.pts.forEach((p, i) => items.push({ kind: 'vertex', id: 'd' + i, ...p, draggable: true }));
      }
      if (selFeat) {
        shapes.push({ type: 'poly', pts: smoothClosed(selFeat.pts), cls: 'f-edit' });
        selFeat.pts.forEach((p, i) => items.push({ kind: 'vertex', id: 'f' + i, ...p, draggable: true }));
      }
    }
    if (mode === 'outline') ol.forEach((p, i) => items.push({ kind: 'vertex', id: 'v' + i, ...p, draggable: true }));
    teePick?.classList.toggle('hidden', mode !== 'tee');
    for (const t of sets) {
      const p = getTee(t.id), cur = t.id === teeEdit;
      if (!p || (!cur && multiTee && !img.tees?.[t.id] && t.id !== sets[0].id)) continue;
      if (cur && mode === 'tee') items.push({ kind: 'handle', id: 'tee', label: multiTee ? t.name : 'Tee', ...p, draggable: true });
      else items.push({ kind: 'tee', id: 'tee-' + t.id, ...p, color: multiTee ? t.color : '#fff', textColor: M.teeTextColor(multiTee ? t.color : '#fff'), label: multiTee ? M.teeLabel(t) : 'T', dim: mode === 'tee' });
    }
    if (img.green.center) items.push({ kind: mode === 'green' ? 'handle' : 'green', id: 'green', label: 'Green', ...img.green.center, draggable: mode === 'green' });
    if (mode === 'scale') {
      if (scaleA && scaleB) shapes.push({ type: 'line', pts: [scaleA, scaleB], cls: 'scale-line' });
      if (scaleA) items.push({ kind: 'handle', id: 'A', label: 'A', ...scaleA, draggable: true });
      if (scaleB) items.push({ kind: 'handle', id: 'B', label: 'B', ...scaleB, draggable: true });
    }
    mv.setLayers({ shapes, items });

    help.textContent = {
      tee: multiTee ? 'Pick the tees, then tap the spot you usually tee off from. Drag to adjust.' : 'Tap where the tee is. Drag to adjust.',
      green: 'Tap the middle of the green. This is the default flag position.',
      outline: 'Tap around the edge of the green, point by point (6–12 points is plenty). Drag points to adjust.',
      areas: 'Pick a type, then tap around its edge (5–12 points; the outline is smoothed). Tap Finish shape. Do one shape per bunker or pond.',
      gps: 'Stand on the tee marker, then on the green centre, and record GPS at each.',
      scale: 'Only for to-scale overhead images (satellite screenshots). Put A and B on two points a known distance apart, then enter that distance.',
    }[mode];
    tools.replaceChildren();
    if (mode === 'outline') tools.append(
      h('button', { class: 'btn small', onclick: () => { img.green.outline.pop(); persist(); render(); } }, 'Undo point'),
      h('button', { class: 'btn small', onclick: async () => { if (await confirmDialog({ title: 'Clear green edge?', message: 'Remove all outline points?', confirmText: 'Clear', danger: true })) { img.green.outline = []; persist(); render(); } } }, 'Clear'),
      h('span', { class: 'muted' }, `${ol.length} points`));
    if (mode === 'areas') renderAreaTools();
    scaleBox.classList.toggle('hidden', mode !== 'scale');
    gpsBox.classList.toggle('hidden', mode !== 'gps');
    if (mode === 'gps') renderGps();
    if (mode === 'scale') renderScale();
  }

  function renderAreaTools() {
    const list = features(img).filter(f => !f.ctx);   // shapes around the hole (from the course map) are not edited here
    const count = {};
    tools.append(h('div', { class: 'stack', style: { width: '100%' } },
      selFeat ? h('div', { class: 'row gap' }, h('span', { class: 'grow' }, `Editing ${label(selFeat.type)}: drag its points`),
          h('button', { class: 'btn small danger', onclick: async () => {
            if (!(await confirmDialog({ title: 'Delete shape?', message: `Delete this ${label(selFeat.type).toLowerCase()}?`, confirmText: 'Delete', danger: true }))) return;
            img.features = img.features.filter(f => f !== selFeat); selFeat = null; await persist(); render();
          } }, 'Delete'),
          h('button', { class: 'btn small primary', onclick: async () => { selFeat = null; await persist(); render(); } }, 'Done'))
      : h('div', { class: 'stack' },
        chips(FEATURE_TYPES.map(t => ({ value: t.id, label: t.label })), { selected: drawing?.type || fType, onSelect: v => { fType = v; if (drawing) drawing.type = v; } }),
        h('div', { class: 'row gap' },
          h('button', { class: 'btn small', disabled: !drawing?.pts.length, onclick: () => { drawing.pts.pop(); if (!drawing.pts.length) drawing = null; render(); } }, 'Undo point'),
          h('button', { class: 'btn small', disabled: !drawing, onclick: () => { drawing = null; render(); } }, 'Cancel'),
          h('button', { class: 'btn small primary', disabled: !(drawing?.pts.length >= 3), onclick: async () => {
            img.features.push({ id: M.uid(), type: drawing.type, pts: drawing.pts }); drawing = null; await persist(); render(); toast('Shape saved');
          } }, 'Finish shape'))),
      list.length ? h('div', { class: 'chips' }, h('span', { class: 'muted small' }, 'Tap to edit:'), list.map(f => {
        count[f.type] = (count[f.type] || 0) + 1;
        return h('button', { class: 'chip' + (f === selFeat ? ' on' : ''), onclick: () => { if (drawing) return; selFeat = f; render(); } }, `${label(f.type)} ${count[f.type]}`);
      })) : null,
      h('div', { class: 'row gap center' }, h('span', { class: 'muted small' }, 'Preview:'),
        segmented([{ value: 'both', label: 'Both' }, { value: 'map', label: 'Map' }, { value: 'photo', label: 'Photo' }], preview, v => { preview = v; render(); }))));
  }
  const label = t => FEATURE_TYPES.find(x => x.id === t)?.label || t;

  // GPS calibration: record GPS while standing on the tee marker and on the green centre.
  function collectFix(seconds = 8) {
    return new Promise((resolve, reject) => {
      if (!('geolocation' in navigator)) return reject(new Error('No location access in this browser'));
      const fixes = [];
      const id = navigator.geolocation.watchPosition(p => fixes.push({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }),
        e => { navigator.geolocation.clearWatch(id); reject(new Error(e.code === 1 ? 'Location was not allowed' : 'No GPS signal')); },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
      setTimeout(() => { navigator.geolocation.clearWatch(id); fixes.length ? resolve(GEO.averageFixes(fixes)) : reject(new Error('No GPS signal')); }, seconds * 1000);
    });
  }
  function renderGps() {
    const tee = img.tee, gc = img.green?.center;
    const step = async which => {
      if (gpsBusy) return; gpsBusy = true; renderGps();
      try { const f = await collectFix(); if (which === 'a') gpsA = f; else gpsB = f; toast(`Recorded (±${Math.round(f.accuracy)} m)`); }
      catch (e) { toast(e.message, { kind: 'warn' }); }
      gpsBusy = false; renderGps();
    };
    const sep = gpsA && gpsB ? GEO.metersBetween(gpsA, gpsB) : null;
    gpsBox.replaceChildren(...[
      h('div', {}, h('b', {}, 'Status: '), GEO.hasGeo(img) ? 'GPS positions work on this hole' : 'not set up'),
      h('p', { class: 'muted small' }, 'Lets the app show where you are, measure to the flag and suggest the hole. Do this on the course: stand on each spot and keep still for about 8 seconds.'),
      !tee || !gc ? h('p', {}, 'First mark the Tee and the Green centre on this picture.') : null,
      tee && gc ? h('button', { class: 'btn', disabled: gpsBusy, onclick: () => step('a') }, gpsA ? `1. Tee recorded (±${Math.round(gpsA.accuracy)} m) · redo` : '1. I am standing on the tee marker') : null,
      tee && gc ? h('button', { class: 'btn', disabled: gpsBusy, onclick: () => step('b') }, gpsB ? `2. Green recorded (±${Math.round(gpsB.accuracy)} m) · redo` : '2. I am standing on the green centre') : null,
      gpsBusy ? h('p', { class: 'muted' }, 'Reading GPS… keep still') : null,
      sep != null ? h('p', { class: 'muted small' }, `Tee to green measured by GPS: ${Math.round(sep / 0.9144)} yd.`) : null,
      sep != null && sep < 20 ? h('p', { class: 'note' }, 'The two spots are too close together for a reliable result.') : null,
      sep != null && sep >= 20 ? h('button', { class: 'btn primary', onclick: async () => {
        img.geo = GEO.makeTwoPointGeo({ ...gpsA, ...tee }, { ...gpsB, ...gc });
        if (!yardsPerPx(img) && await confirmDialog({ title: 'Use GPS for distances too?', message: `This hole has no distance scale yet. Use the GPS tee-to-green distance (${Math.round(sep / 0.9144)} yd) as its scale? Only say yes if the picture is a to-scale overhead view (e.g. a satellite screenshot), not a drawing.`, confirmText: 'Use as scale' })) {
          const k = computeScale(tee, gc, sep / 0.9144, img);
          if (k) img.scale = { yardsPerPx: k, yards: sep / 0.9144, a: tee, b: gc, toScaleConfirmed: true, method: 'gps', at: M.now() };
        }
        await persist(); gpsA = gpsB = null; toast('GPS set up for this hole'); render();
      } }, 'Save GPS set-up') : null,
      img.geo ? h('button', { class: 'btn small', onclick: async () => { img.geo = null; await persist(); toast('GPS set-up removed'); render(); } }, 'Remove GPS set-up') : null,
    ].filter(Boolean));
  }

  function renderScale() {
    if (!scaleA && img.scale?.a) { scaleA = img.scale.a; scaleB = img.scale.b; }
    const cur = yardsPerPx(img);
    const yd = h('input', { class: 'input', type: 'number', inputmode: 'decimal', placeholder: 'yards between A and B', value: draftYards ?? img.scale?.yards ?? '', oninput: e => { draftYards = e.target.value; } });
    const conf = h('input', { type: 'checkbox', onchange: e => { draftConf = e.target.checked; } }); conf.checked = draftConf ?? !!img.scale?.toScaleConfirmed;
    scaleBox.replaceChildren(...[
      h('div', {}, h('b', {}, 'Status: '), cur ? `calibrated (${(1 / cur).toFixed(2)} px per yard)` : 'not calibrated: distances are not shown'),
      img.tee && img.green.center && hole.distanceYds ? h('button', { class: 'btn small', onclick: () => {
        scaleA = { ...img.tee }; scaleB = { ...img.green.center }; draftYards = hole.distanceYds; render();
      } }, `Use tee → green centre = ${hole.distanceYds} yd`) : null,
      h('p', { class: 'muted small' }, 'Most accurate: measure a long distance (e.g. tee to green) with Google Maps "Measure distance" on the same satellite view, or use the scorecard yardage if it is measured to the green centre.'),
      yd,
      h('label', { class: 'check' }, conf, ' This image is a to-scale overhead view (not a drawing)'),
      h('div', { class: 'row gap' },
        h('button', { class: 'btn primary', onclick: async () => {
          const y = parseFloat(yd.value);
          if (!conf.checked) return toast('Tick the to-scale box only if the image really is to scale', { kind: 'warn' });
          const k = computeScale(scaleA, scaleB, y, img);
          if (!k) return toast('Place A and B apart and enter a distance', { kind: 'warn' });
          img.scale = { yardsPerPx: k, yards: y, a: scaleA, b: scaleB, toScaleConfirmed: true, method: 'two-point', at: M.now() };
          await persist(); toast('Scale saved'); render();
        } }, 'Save scale'),
        cur ? h('button', { class: 'btn', onclick: async () => { img.scale = null; await persist(); scaleA = scaleB = null; toast('Scale removed'); render(); } }, 'Remove scale') : null),
      cur && img.tee && img.green.center ? h('p', { class: 'muted small' }, `Check: tee → green centre measures ${distYds(img.tee, img.green.center, img).toFixed(0)} yd on this image.`) : null].filter(Boolean));
  }
  render();
}

// ------------------------------------------------------- crop / rotate import
async function importMulti(course, holes) {
  const fi = h('input', { type: 'file', accept: 'image/*', class: 'hidden' });
  document.body.append(fi);
  fi.onchange = () => { const f = fi.files[0]; fi.remove(); if (f) openCropper(f, { holes, multi: true, onDone: () => navigate(location.hash, true) }); };
  fi.click();
}

/** Full-screen crop editor. holes: candidates to assign. multi: stay open for more holes. */
export async function openCropper(file, { holes, multi = false, onDone }) {
  let loaded;
  try { loaded = await loadImageFromBlob(file); } catch (e) { return toast(e.message, { kind: 'warn', ms: 5000 }); }
  let base = toCanvas(loaded.img); URL.revokeObjectURL(loaded.url);
  let quarter = 0, src = base, url = null;
  let rect = { a: { x: 0.08, y: 0.08 }, b: { x: 0.92, y: 0.92 } };
  let targetHole = holes.find(x => !x.imageId) || holes[0];
  const done = new Set();

  const overlay = h('div', { class: 'cropper' });
  const mapBox = h('div', { class: 'crop-map' });
  const holeSel = h('select', { class: 'select', onchange: e => { targetHole = holes.find(x => x.id === e.target.value); } },
    holes.map(x => h('option', { value: x.id, selected: x.id === targetHole.id }, `Hole ${x.number}${x.imageId ? ' (has image)' : ''}`)));
  const status = h('span', { class: 'muted small' });
  overlay.append(
    h('div', { class: 'crop-head' }, h('button', { class: 'btn small', onclick: close }, multi ? 'Done' : 'Cancel'),
      h('b', {}, 'Crop & rotate'),
      h('div', { class: 'row gap' }, h('button', { class: 'icon-btn', 'aria-label': 'Rotate left', onclick: () => rotate(-1) }, '⟲'), h('button', { class: 'icon-btn', 'aria-label': 'Rotate right', onclick: () => rotate(1) }, '⟳'))),
    h('p', { class: 'help' }, 'Drag the two corner handles around one hole. Pinch to zoom. Tip: rotate so the tee is at the bottom.'),
    mapBox,
    h('div', { class: 'crop-foot' },
      multi ? h('div', { class: 'row gap center' }, h('span', {}, 'Assign to'), holeSel, status) : null,
      h('div', { class: 'row gap' },
        h('button', { class: 'btn', onclick: () => { rect = { a: { x: 0, y: 0 }, b: { x: 1, y: 1 } }; draw(); } }, 'Whole image'),
        h('button', { class: 'btn primary grow', onclick: save }, multi ? 'Crop & assign' : 'Use this'))));
  document.body.append(overlay);
  const mv = new MapView(mapBox, { onDragEnd: it => { rect[it.id] = { x: it.x, y: it.y }; draw(); } });

  async function show() {
    if (url) URL.revokeObjectURL(url);
    const blob = await new Promise(r => src.toBlob(r, 'image/jpeg', 0.9));
    url = URL.createObjectURL(blob);
    await mv.setImage(url, src.width, src.height);
    draw();
  }
  function draw() {
    const { a, b } = rect;
    mv.setLayers({ shapes: [{ type: 'poly', cls: 'crop-rect', pts: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }] }],
      items: [{ kind: 'handle', id: 'a', ...a, draggable: true }, { kind: 'handle', id: 'b', ...b, draggable: true }] });
  }
  function rotate(d) { quarter += d; src = rotateCanvas(base, quarter); rect = { a: { x: 0.08, y: 0.08 }, b: { x: 0.92, y: 0.92 } }; show(); }
  async function save() {
    try {
      const out = cropCanvas(src, { x0: rect.a.x, y0: rect.a.y, x1: rect.b.x, y1: rect.b.y });
      const enc = await encodeCanvas(out);
      const hole = targetHole;
      const img = await M.createImage({ courseId: hole.courseId, holeId: hole.id, ...enc, source: file.name || 'upload' });
      await M.assignImageToHole(hole.id, img);
      hole.imageId = img.id;
      done.add(hole.number);
      toast(`Image saved for hole ${hole.number}`);
      if (!multi) return close();
      status.textContent = `Done: ${[...done].sort((x, y) => x - y).join(', ')}`;
      const next = holes.find(x => !x.imageId) ;
      if (next) { targetHole = next; holeSel.value = next.id; }
      [...holeSel.options].forEach(o => { const hh = holes.find(x => x.id === o.value); o.textContent = `Hole ${hh.number}${hh.imageId ? ' (has image)' : ''}`; });
    } catch (e) { toast(e.message, { kind: 'warn', ms: 5000 }); }
  }
  function close() { mv.destroy(); overlay.remove(); if (url) URL.revokeObjectURL(url); onDone?.(); }
  await show();
}
