// Courses tab: course list, course detail, hole setup, image crop/rotate import.
import { h, sheet, toast, confirmDialog, stepper, segmented } from '../ui.js';
import * as M from '../model.js';
import { MapView } from '../mapview.js';
import { imageURL, loadImageFromBlob, toCanvas, rotateCanvas, cropCanvas, encodeCanvas } from '../imageproc.js';
import { computeScale, distYds, yardsPerPx } from '../geom.js';
import { navigate } from '../app.js';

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
    h('button', { class: 'btn primary big', onclick: newCourse }, '+ New course')));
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
      img?.green?.outline?.length >= 3 ? 'outline' : null, img && yardsPerPx(img) ? 'scale' : null].filter(Boolean);
    return h('a', { class: 'list-item hole-item', href: `#/hole/${hl.id}` },
      img ? h('img', { class: 'thumb', src: imageURL(img), alt: '' }) : h('div', { class: 'thumb empty' }, '?'),
      h('div', { class: 'grow' }, h('b', {}, `Hole ${hl.number}${hl.name ? ' · ' + hl.name : ''}`),
        h('div', { class: 'muted' }, `Par ${hl.par}${hl.distanceYds ? ' · ' + hl.distanceYds + ' yd' : ''}`),
        h('div', { class: 'tags' }, ['image', 'tee', 'green', 'outline', 'scale'].map(t => h('span', { class: 'tag' + (flags.includes(t) ? ' ok' : '') }, t)))),
      h('span', {}, '›'));
  }));
  const nameIn = h('input', { class: 'input', value: course.name, onchange: async e => { course.name = e.target.value.trim() || course.name; await M.saveCourse(course); toast('Saved'); } });
  root.replaceChildren(h('div', { class: 'page' },
    h('a', { class: 'back', href: '#/courses' }, '‹ Courses'),
    h('label', { class: 'lbl' }, 'Course name'), nameIn,
    h('div', { class: 'card stack' }, h('b', {}, 'Add hole images'),
      h('p', { class: 'muted' }, 'Open a hole below to add its picture, or import several holes from one big image (e.g. a scorecard or course map screenshot). For a PDF, take a screenshot of the page on your iPhone first.'),
      h('button', { class: 'btn', onclick: () => importMulti(course, holes) }, 'Import holes from one image')),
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

// ---------------------------------------------------------------- hole setup
export async function renderHole(root, holeId) {
  const hole = await M.getHole(holeId);
  if (!hole) return root.replaceChildren(h('div', { class: 'page' }, 'Hole not found.'));
  let img = hole.imageId ? await M.getImage(hole.imageId) : null;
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
    num('Distance (yd)', hole.distanceYds, async v => { hole.distanceYds = parseFloat(v) > 0 ? parseFloat(v) : null; await M.saveHole(hole); }),
    h('label', { class: 'field' }, h('span', {}, 'Name'), h('input', { class: 'input', value: hole.name || '', placeholder: 'optional', onchange: async e => { hole.name = e.target.value.trim(); await M.saveHole(hole); } })));

  const page = h('div', { class: 'page' },
    h('a', { class: 'back', href: `#/course/${hole.courseId}` }, '‹ Course'),
    h('h1', {}, `Hole ${hole.number}`), fields, fileIn);
  root.replaceChildren(page);

  if (!img) {
    page.append(h('div', { class: 'card stack' }, h('p', {}, 'No image yet.'),
      h('button', { class: 'btn primary big', onclick: () => fileIn.click() }, 'Choose hole image'),
      h('p', { class: 'muted' }, 'Tip: a satellite screenshot (e.g. Google Maps, satellite view, north-up) allows real yardages after a quick scale step. A scorecard drawing works for tracking but not for distances.')));
    return;
  }

  const modeSeg = segmented([{ value: 'tee', label: 'Tee' }, { value: 'green', label: 'Green centre' }, { value: 'outline', label: 'Green edge' }, { value: 'scale', label: 'Scale' }], mode, v => { mode = v; render(); });
  const help = h('p', { class: 'help' });
  const mapBox = h('div', { class: 'setup-map' });
  const tools = h('div', { class: 'row gap wrap' });
  const scaleBox = h('div', { class: 'card stack hidden' });
  page.append(modeSeg, help, mapBox, tools, scaleBox,
    h('div', { class: 'row gap', style: { marginTop: '1rem' } }, h('button', { class: 'btn', onclick: () => fileIn.click() }, 'Replace image')));
  const mv = new MapView(mapBox, { onTap, onDragEnd });
  await mv.setImage(imageURL(img), img.width, img.height);

  async function persist() { await M.saveImage(img); }

  function onTap(n) {
    if (mode === 'tee') img.tee = n;
    else if (mode === 'green') img.green.center = n;
    else if (mode === 'outline') img.green.outline = [...(img.green.outline || []), n];
    else if (mode === 'scale') { if (!scaleA) scaleA = n; else if (!scaleB) scaleB = n; else return; }
    if (mode !== 'scale') persist();
    render();
  }
  function onDragEnd(it) {
    if (it.id === 'tee') img.tee = { x: it.x, y: it.y };
    else if (it.id === 'green') img.green.center = { x: it.x, y: it.y };
    else if (it.id?.startsWith('v')) img.green.outline[+it.id.slice(1)] = { x: it.x, y: it.y };
    else if (it.id === 'A') scaleA = { x: it.x, y: it.y };
    else if (it.id === 'B') scaleB = { x: it.x, y: it.y };
    if (mode !== 'scale') persist();
    render();
  }

  function render() {
    const items = [], shapes = [];
    const ol = img.green.outline || [];
    if (ol.length >= 2) shapes.push({ type: ol.length >= 3 ? 'poly' : 'line', pts: ol, cls: 'green-outline' + (mode === 'outline' ? ' editing' : '') });
    if (mode === 'outline') ol.forEach((p, i) => items.push({ kind: 'vertex', id: 'v' + i, ...p, draggable: true }));
    if (img.tee) items.push({ kind: mode === 'tee' ? 'handle' : 'tee', id: 'tee', label: 'Tee', ...img.tee, draggable: mode === 'tee' });
    if (img.green.center) items.push({ kind: mode === 'green' ? 'handle' : 'green', id: 'green', label: 'Green', ...img.green.center, draggable: mode === 'green' });
    if (mode === 'scale') {
      if (scaleA && scaleB) shapes.push({ type: 'line', pts: [scaleA, scaleB], cls: 'scale-line' });
      if (scaleA) items.push({ kind: 'handle', id: 'A', label: 'A', ...scaleA, draggable: true });
      if (scaleB) items.push({ kind: 'handle', id: 'B', label: 'B', ...scaleB, draggable: true });
    }
    mv.setLayers({ shapes, items });

    help.textContent = {
      tee: 'Tap where the tee is. Drag to adjust.',
      green: 'Tap the middle of the green. This is the default flag position.',
      outline: 'Tap around the edge of the green, point by point (6–12 points is plenty). Drag points to adjust.',
      scale: 'Only for to-scale overhead images (satellite screenshots). Put A and B on two points a known distance apart, then enter that distance.',
    }[mode];
    tools.replaceChildren();
    if (mode === 'outline') tools.append(
      h('button', { class: 'btn small', onclick: () => { img.green.outline.pop(); persist(); render(); } }, 'Undo point'),
      h('button', { class: 'btn small', onclick: async () => { if (await confirmDialog({ title: 'Clear green edge?', message: 'Remove all outline points?', confirmText: 'Clear', danger: true })) { img.green.outline = []; persist(); render(); } } }, 'Clear'),
      h('span', { class: 'muted' }, `${ol.length} points`));
    scaleBox.classList.toggle('hidden', mode !== 'scale');
    if (mode === 'scale') renderScale();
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
