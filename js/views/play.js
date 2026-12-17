// Play tab: start/resume rounds, and the shot-recording screen.
import { h, sheet, chips, segmented, stepper, toast, confirmDialog, fmtDate } from '../ui.js';
import * as M from '../model.js';
import { MapView } from '../mapview.js';
import { imageURL, contextURL } from '../imageproc.js';
import { openShotSheet } from './shotedit.js';
import { mapShapes, effectiveStyle, hasMap } from '../holemap.js';
import { navigate } from '../app.js';
import { distYds } from '../geom.js';
import * as GEO from '../geo.js';

// GPS watch lives outside the screen so it can be stopped when you leave Play.
let gpsWatch = null;
function stopGps() { if (gpsWatch != null) navigator.geolocation?.clearWatch(gpsWatch); gpsWatch = null; }
window.addEventListener('hashchange', () => { if (!(location.hash || '#/play').startsWith('#/play')) stopGps(); });

export async function renderPlay(root) {
  const s = await M.getSettings();
  if (s.activeRoundId) {
    const r = await M.getRound(s.activeRoundId);
    if (r && !r.finishedAt) return renderRecorder(root, r);
    await M.saveSettings({ activeRoundId: null });
  }
  return renderStart(root);
}

// ------------------------------------------------------------ start / resume
async function renderStart(root) {
  document.getElementById('view')?.classList.remove('view-play');   // start screen scrolls (rounds list)
  const [courses, players, rounds, s] = await Promise.all([M.listCourses(), M.listPlayers(), M.listRounds(), M.getSettings()]);
  const allCourses = new Map((await M.listCourses()).map(c => [c.id, c]));
  root.replaceChildren(h('div', { class: 'page' }, h('h1', {}, 'Play')));
  const page = root.firstChild;

  if (!players.length || !courses.length) {
    page.append(h('div', { class: 'card' }, h('h3', {}, 'Set up first'),
      h('ol', { class: 'steps' },
        h('li', { class: players.length ? 'done' : '' }, h('a', { href: '#/settings' }, 'Add yourself as a player'), ' (Settings).'),
        h('li', { class: courses.length ? 'done' : '' }, h('a', { href: '#/courses' }, 'Create your course'), ' and add a picture for each hole (Courses).'),
        h('li', {}, 'Come back here and start a round.'))));
  }

  if (players.length && courses.length) {
    let courseId = s.lastCourseId && courses.some(c => c.id === s.lastCourseId) ? s.lastCourseId : courses[0].id;
    let playerIds = s.mainPlayerId && players.some(p => p.id === s.mainPlayerId) ? [s.mainPlayerId] : [players[0].id];
    let teeSetId = null;
    const teeBox = h('div', { class: 'stack' });
    const renderTees = () => {
      const sets = M.teeSets(courses.find(c => c.id === courseId));
      teeSetId = sets.some(t => t.id === teeSetId) ? teeSetId : sets.some(t => t.id === s.lastTeeSetId) ? s.lastTeeSetId : sets[0].id;
      teeBox.replaceChildren(...(sets.length > 1 ? [h('label', { class: 'lbl' }, 'Tees'),
        chips(sets.map(t => ({ value: t.id, label: t.name, color: t.color })), { selected: teeSetId, onSelect: v => { teeSetId = v; } }),
        h('p', { class: 'muted small' }, 'Each player can use different tees: Round menu ☰ › Tees.')] : []));
    };
    renderTees();
    const start = h('button', { class: 'btn primary big', onclick: async () => {
      if (!playerIds.length) return toast('Pick at least one player', { kind: 'warn' });
      const holes = await M.listHoles(courseId);
      if (!holes.length) return toast('This course has no holes yet', { kind: 'warn' });
      // keep main player first, then the order players were picked
      const ordered = players.map(p => p.id).filter(id => playerIds.includes(id));
      if (ordered.includes(s.mainPlayerId)) ordered.splice(ordered.indexOf(s.mainPlayerId), 1), ordered.unshift(s.mainPlayerId);
      await M.startRound({ courseId, playerIds: ordered, teeSetId });
      await M.saveSettings({ lastCourseId: courseId, lastTeeSetId: teeSetId });
      renderPlay(root);
    } }, 'Start round');
    page.append(h('div', { class: 'card stack' }, h('h3', {}, 'New round'),
      courses.length > 1 ? [h('label', { class: 'lbl' }, 'Course'),
        chips(courses.map(c => ({ value: c.id, label: c.name })), { selected: courseId, onSelect: v => { courseId = v; renderTees(); } })]
        : h('p', { class: 'muted' }, courses[0].name),
      h('label', { class: 'lbl' }, 'Players'),
      chips(players.map(p => ({ value: p.id, label: p.name + (p.id === s.mainPlayerId ? ' ★' : ''), color: p.color })),
        { multi: true, selected: playerIds, onSelect: v => { playerIds = v; } }),
      teeBox, start));
  }

  if (rounds.length) {
    page.append(h('h2', {}, 'Rounds'));
    const list = h('div', { class: 'list' });
    const pl = await M.listPlayers({ includeArchived: true });
    for (const r of rounds.slice(0, 50)) {
      const names = r.playerIds.map(id => pl.find(p => p.id === id)?.name || '?').join(', ');
      list.append(h('a', { class: 'list-item', href: `#/round/${r.id}` },
        h('div', {}, h('b', {}, allCourses.get(r.courseId)?.name || 'Course'), h('div', { class: 'muted' }, `${fmtDate(r.startedAt, true)} · ${names}`)),
        h('span', { class: 'badge' + (r.finishedAt ? '' : ' live') }, r.finishedAt ? 'Finished' : 'In progress')));
    }
    page.append(list);
  }
}

// ------------------------------------------------------------- recorder
async function renderRecorder(root, round) {
  document.getElementById('view')?.classList.add('view-play');      // recorder fills the screen
  const s = await M.getSettings();
  const course = await M.getCourse(round.courseId);
  const holes = await M.listHoles(round.courseId);
  const allPlayers = await M.listPlayers({ includeArchived: true });
  const players = round.playerIds.map(id => allPlayers.find(p => p.id === id)).filter(Boolean);
  const st = {
    holeIdx: Math.max(0, holes.findIndex(x => x.id === round.currentHoleId)),
    playerId: round.playerIds.includes(s.lastPlayerId) ? s.lastPlayerId : round.playerIds[0],
    clubByPlayer: { ...(s.lastClubByPlayer || {}) },
    club: null, shotType: 'tee', quality: 'good',
    pending: null, mode: 'record', moving: null, img: null, flag: { pos: null, manual: false }, shots: [],
    teeSet: null, tee: { pos: null, manual: false }, otherTees: [],
    gpsOn: !!s.gpsOn, fix: null, pendingGps: null, pendingGpsMoved: false, suggest: null,
  };

  root.replaceChildren();
  const scr = h('div', { class: 'rec' });
  root.append(scr);

  // header
  const title = h('button', { class: 'hole-title', onclick: openHolePicker });
  const head = h('div', { class: 'rec-head' },
    h('button', { class: 'icon-btn', 'aria-label': 'Round menu', onclick: openMenu }, '☰'),
    h('button', { class: 'icon-btn', 'aria-label': 'Previous hole', onclick: () => goHole(st.holeIdx - 1) }, '‹'),
    title,
    h('button', { class: 'icon-btn', 'aria-label': 'Next hole', onclick: () => goHole(st.holeIdx + 1) }, '›'),
    h('button', { class: 'btn small score-btn', onclick: openScoreSheet }, 'Score'));

  // map
  const mapBox = h('div', { class: 'rec-map' });
  const hint = h('div', { class: 'map-hint' });
  const flagBtn = h('button', { class: 'fab', onclick: toggleFlagMode }, '⚑ Flag');
  const flagBar = h('div', { class: 'flag-bar hidden' },
    h('span', {}, 'Drag the flag or tap where it is today'),
    h('button', { class: 'btn small', onclick: resetFlag }, 'Green centre'),
    h('button', { class: 'btn small primary', onclick: toggleFlagMode }, 'Done'));
  const styleBtn = h('button', { class: 'fab style-btn', 'aria-label': 'Map or photo', onclick: async () => {
    const order = ['map', 'photo', 'both'];
    const cur = effectiveStyle(s.mapStyle, st.img);
    s.mapStyle = order[(order.indexOf(cur) + 1) % 3];
    await M.saveSettings({ mapStyle: s.mapStyle }); renderMap();
  } });
  const teeBtn = h('button', { class: 'fab', onclick: toggleTeeMode }, 'T Tee');
  const teeBarText = h('span', {});
  const teeBar = h('div', { class: 'flag-bar tee-bar hidden' }, teeBarText,
    h('button', { class: 'btn small', onclick: resetTee }, 'Course tee'),
    h('button', { class: 'btn small primary', onclick: toggleTeeMode }, 'Done'));
  const gpsBtn = h('button', { class: 'fab gps', 'aria-label': 'GPS on or off', onclick: toggleGps }, '📍');
  const hereBtn = h('button', { class: 'fab hidden', onclick: useMyLocation }, '📍 Here');
  const banner = h('div', { class: 'gps-banner hidden' });
  const fabs = h('div', { class: 'fabs' }, hereBtn, gpsBtn, styleBtn, teeBtn, flagBtn, h('button', { class: 'fab', 'aria-label': 'Reset zoom', onclick: () => mv.resetView() }, '⤢'));
  const noImg = h('div', { class: 'no-img hidden' });
  mapBox.append(noImg, hint, banner, fabs, flagBar, teeBar);
  const mv = new MapView(mapBox, { onTap, onSelect, onDragEnd, onDrag, minZoom: 0.35, outside: 0.6 });

  // controls
  const playerRow = h('div', { class: 'rowscroll' });
  const clubRow = h('div', { class: 'rowscroll' });
  const typeSel = h('select', { class: 'select', 'aria-label': 'Shot type', onchange: e => { st.shotType = e.target.value; } },
    M.SHOT_TYPES.map(t => h('option', { value: t.id }, t.label)));
  const qSeg = segmented([{ value: 'good', label: 'Good', cls: 'good' }, { value: 'bad', label: 'Bad', cls: 'bad' }], 'good', v => { st.quality = v; });
  const saveBtn = h('button', { class: 'btn primary save', onclick: saveShot });
  const controls = h('div', { class: 'rec-controls' }, playerRow, clubRow, h('div', { class: 'row gap center' }, typeSel, qSeg, saveBtn));
  const moveBar = h('div', { class: 'rec-controls hidden' }, h('p', { class: 'center-text' }, 'Drag the marker to the correct spot.'),
    h('div', { class: 'row gap' }, h('button', { class: 'btn', onclick: cancelMove }, 'Cancel'), h('button', { class: 'btn primary', onclick: saveMove }, 'Save position')));
  scr.append(head, mapBox, controls, moveBar);

  const hole = () => holes[st.holeIdx];

  function renderPlayers() {
    playerRow.replaceChildren(...players.map(p => h('button', {
      class: 'chip big' + (p.id === st.playerId ? ' on' : ''),
      onclick: async () => { st.playerId = p.id; M.saveSettings({ lastPlayerId: p.id }); await chooseClub(); await loadTee(); renderTitle(); renderPlayers(); renderClubs(); renderMap(); },
    }, h('i', { class: 'dot', style: { '--c': p.color } }), p.name)));
  }
  function renderClubs() {
    const clubs = [...new Set([...s.clubs])];
    clubRow.replaceChildren(...clubs.map(c => h('button', {
      class: 'chip club' + (c === st.club ? ' on' : ''),
      onclick: () => { st.club = c; st.clubByPlayer[st.playerId] = c; renderClubs(); updateSave(); },
    }, c, c === st.suggested && st.playerId === s.mainPlayerId ? h('sup', {}, '★') : null)));
    const on = clubRow.querySelector('.on');
    if (on) on.scrollIntoView({ block: 'nearest', inline: 'center' });
    updateSave();
  }
  async function chooseClub() {
    st.suggested = null;
    if (st.playerId === s.mainPlayerId) st.suggested = await M.suggestClub(hole().id, st.playerId);
    st.club = st.suggested || st.clubByPlayer[st.playerId] || null;
  }
  function updateSave() {
    saveBtn.disabled = !st.pending || !st.club;
    saveBtn.textContent = !st.pending ? 'Tap landing spot' : !st.club ? 'Pick a club' : 'Save shot';
  }

  function renderMap() {
    const img = st.img, items = [], shapes = [];
    const me = img ? meNorm() : null;
    if (img) {
      const style = effectiveStyle(s.mapStyle, img);
      shapes.push(...mapShapes(img, style));
      mv.setStyle(style);
      styleBtn.textContent = { map: '🗺 Map', photo: '📷 Photo', both: '◐ Both' }[style];
      styleBtn.classList.toggle('hidden', !hasMap(img));
      for (const o of st.otherTees) if (o.pos) items.push({ kind: 'tee', id: 'tee-' + o.set.id, ...o.pos, dim: true, color: o.set.color, textColor: M.teeTextColor(o.set.color), label: M.teeLabel(o.set) });
      if (st.tee.pos) {
        const set = M.teeSetById(course, st.teeSet);
        items.push({ kind: 'tee', id: 'tee', ...st.tee.pos, manual: st.tee.manual, draggable: st.mode === 'tee', color: set.color, textColor: M.teeTextColor(set.color), label: M.teeLabel(set) });
      }
      for (const sh of st.shots) {
        if (st.moving && sh.id === st.moving.id) continue;
        const p = allPlayers.find(x => x.id === sh.playerId);
        items.push({ kind: 'shot', id: sh.id, x: sh.landing.x, y: sh.landing.y, color: p?.color, hollow: sh.quality === 'bad', selectable: st.mode === 'record', shot: sh });
      }
      if (me) items.push({ kind: 'me', id: 'me', ...me, rPx: st.fix.accuracy * (GEO.pxPerMeter(img) || 0) });
      if (st.flag.pos) items.push({ kind: 'flag', id: 'flag', ...st.flag.pos, manual: st.flag.manual, draggable: st.mode === 'flag' });
      if (st.moving) items.push({ kind: 'pending', id: 'moving', ...st.moving.landing, color: allPlayers.find(x => x.id === st.moving.playerId)?.color, draggable: true });
      if (st.pending && st.mode === 'record') items.push({ kind: 'pending', id: 'pending', ...st.pending, color: players.find(p => p.id === st.playerId)?.color, draggable: true });
    }
    mv.setLayers({ shapes, items });
    const mark = st.moving?.landing || (st.mode === 'record' ? st.pending : null);
    const dist = img && mark ? distText(mark) : '';
    const gpsTxt = gpsText();
    hint.textContent = !img ? '' : st.mode === 'flag' || st.mode === 'tee' ? '' : st.moving ? dist : st.pending ? (dist || 'Drag to adjust, then Save') : gpsTxt ? gpsTxt :
      st.flag.pos && !st.flag.manual ? 'Tap where ball finished · flag at green centre' : 'Tap where the ball finished';
    hint.classList.toggle('hidden', !hint.textContent);
    flagBtn.classList.toggle('on', st.flag.manual);
    flagBtn.classList.toggle('hidden', !img || !(img.green?.center || st.flag.pos));
    teeBtn.classList.toggle('on', st.tee.manual);
    teeBtn.classList.toggle('hidden', !img);
    gpsBtn.classList.toggle('on', st.gpsOn);
    gpsBtn.classList.toggle('hidden', !img || !GEO.hasGeo(img));
    hereBtn.classList.toggle('hidden', !(st.gpsOn && me && st.mode === 'record' && st.fix.accuracy <= 25));
  }

  // ---------------------------------------------------------------- GPS
  function meNorm() {
    if (!st.gpsOn || !st.fix || !st.img || !GEO.hasGeo(st.img)) return null;
    const n = GEO.lonLatToNorm(st.img, st.fix.lon, st.fix.lat);
    return n && n.x > -1 && n.x < 2 && n.y > -1 && n.y < 2 ? n : null;
  }
  function gpsText() {
    if (!meNorm() || !st.flag.pos) return '';
    const f = GEO.normToLonLat(st.img, st.flag.pos);
    const yd = GEO.metersBetween(st.fix, f) / 0.9144;
    return `📍 ${Math.round(yd)} yd to flag (GPS ±${Math.round(st.fix.accuracy / 0.9144)} yd)`;
  }
  function toggleGps() {
    st.gpsOn = !st.gpsOn; M.saveSettings({ gpsOn: st.gpsOn });
    if (st.gpsOn) startGps(); else { stopGps(); st.fix = null; banner.classList.add('hidden'); }
    renderMap();
  }
  function startGps() {
    if (!('geolocation' in navigator)) { toast('This browser has no location access', { kind: 'warn' }); st.gpsOn = false; return; }
    stopGps();
    gpsWatch = navigator.geolocation.watchPosition(onFix, err => {
      if (err.code === 1) {
        toast('Location was not allowed. Turn it on for Safari in iPhone Settings › Privacy & Security › Location Services, then tap 📍 again.', { kind: 'warn', ms: 9000 });
        st.gpsOn = false; M.saveSettings({ gpsOn: false }); stopGps(); renderMap();
      }
    }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 30000 });
  }
  const suggester = new GEO.HoleSuggester();
  let teeList = null;
  async function buildTeeList() {
    const list = [];
    for (const hl of holes) {
      if (!hl.imageId) continue;
      const im = hl.imageId === st.img?.id ? st.img : await M.getImage(hl.imageId);
      if (!GEO.hasGeo(im)) continue;
      const pts = [...M.teeSets(course).map(t => M.imageTee(im, t.id)), im.tee].filter(Boolean);
      for (const p of pts) { const ll = GEO.normToLonLat(im, p); if (ll) list.push({ holeId: hl.id, number: hl.number, ...ll }); }
    }
    return list;
  }
  async function onFix(pos) {
    st.fix = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy, t: pos.timestamp };
    if (!teeList) teeList = await buildTeeList();
    const sug = suggester.update(teeList, st.fix, hole().id);
    if (sug && (!st.suggest || st.suggest.holeId !== sug.holeId)) {
      st.suggest = sug;
      banner.replaceChildren(h('span', {}, `📍 You're at the hole ${sug.number} tee`),
        h('button', { class: 'btn small primary', onclick: () => { const i = holes.findIndex(x => x.id === sug.holeId); banner.classList.add('hidden'); st.suggest = null; if (i >= 0) goHole(i); } }, `Go to hole ${sug.number}`),
        h('button', { class: 'btn small', 'aria-label': 'Not now', onclick: () => { suggester.dismiss(sug.holeId); banner.classList.add('hidden'); st.suggest = null; } }, '×'));
      banner.classList.remove('hidden');
    }
    if (st.mode === 'record' || st.mode === 'move') renderMap();
  }
  function useMyLocation() {
    const n = meNorm();
    if (!n) return;
    st.pending = { x: n.x, y: n.y }; st.pendingGps = { lat: st.fix.lat, lon: st.fix.lon, accuracy: st.fix.accuracy }; st.pendingGpsMoved = false;
    renderMap(); updateSave();
    toast(`Marked at your position (±${Math.round(st.fix.accuracy / 0.9144)} yd). Drag to fine-tune.`);
  }
  window.__playTest = { onFix: p => onFix(p), state: st };   // for automated tests

  // "112 yd from tee · 9 yd to flag" (needs a scale-calibrated image)
  function distText(p) {
    const fromTee = st.tee.pos ? distYds(st.tee.pos, p, st.img) : null;
    const toFlag = st.flag.pos ? distYds(p, st.flag.pos, st.img) : null;
    return [fromTee != null ? `${Math.round(fromTee)} yd from tee` : null, toFlag != null ? `${Math.round(toFlag)} yd to flag` : null].filter(Boolean).join(' · ');
  }

  async function loadHole() {
    const hl = hole();
    round.currentHoleId = hl.id;
    M.saveRound(round);
    st.pending = null; st.pendingGps = null; st.mode = 'record'; st.moving = null;
    // your own hole choice wins: stop suggesting a different nearby hole
    if (suggester.cand && suggester.cand !== hl.id) suggester.dismiss(suggester.cand);
    banner.classList.add('hidden'); st.suggest = null;
    flagBar.classList.add('hidden'); teeBar.classList.add('hidden'); controls.classList.remove('hidden'); moveBar.classList.add('hidden');
    st.img = hl.imageId ? await M.getImage(hl.imageId) : null;
    st.flag = await M.effectiveFlag(round.id, hl.id, st.img);
    await loadTee(); renderTitle();
    st.shots = (await M.shotsForRound(round.id)).filter(x => x.holeId === hl.id && x.imageId === st.img?.id);
    noImg.classList.toggle('hidden', !!st.img);
    mv.img.classList.toggle('hidden', !st.img);
    mv.setContext(st.img ? contextURL(st.img) : null, st.img?.context);
    if (st.img) await mv.setImage(imageURL(st.img), st.img.width, st.img.height);
    else noImg.replaceChildren(h('p', {}, `No image for hole ${hl.number} yet.`), h('p', { class: 'muted' }, 'You can still enter scores. Add an image under Courses.'),
      h('a', { class: 'btn small', href: `#/hole/${hl.id}` }, 'Set up this hole'));
    await chooseClub();
    renderPlayers(); renderClubs(); renderMap();
  }

  function renderTitle() {
    const hl = hole(), yd = M.holeYards(hl, st.teeSet), sets = M.teeSets(course);
    const set = M.teeSetById(course, st.teeSet);
    title.replaceChildren(...[h('b', {}, `Hole ${hl.number}`),
      sets.length > 1 ? h('span', { class: 'tee-badge', title: set.name + ' tees', style: { '--c': set.color, '--t': M.teeTextColor(set.color) } }, M.teeLabel(set)) : null,
      h('span', {}, `${sets.length > 1 ? ' ' : ' · '}Par ${hl.par}${yd ? ' · ' + yd + ' yd' : ''}`)].filter(Boolean));
  }
  // Tee used today by the selected player's tee set, plus dimmed markers for other players' tee sets.
  async function loadTee() {
    const hl = hole();
    st.teeSet = M.roundTeeSet(round, st.playerId, course);
    st.tee = await M.effectiveTee(round.id, hl.id, st.img, st.teeSet);
    const others = [...new Set(round.playerIds.map(id => M.roundTeeSet(round, id, course)))].filter(id => id !== st.teeSet);
    st.otherTees = [];
    for (const id of others) {
      const t = await M.effectiveTee(round.id, hl.id, st.img, id);
      if (t.pos && !(t.pos.x === st.tee.pos?.x && t.pos.y === st.tee.pos?.y)) st.otherTees.push({ set: M.teeSetById(course, id), pos: t.pos });
    }
  }

  function goHole(i) {
    if (i < 0 || i >= holes.length) return;
    if (st.pending && !confirm('Discard the unsaved shot marker?')) return;
    st.holeIdx = i; loadHole();
  }

  function onTap(n) {
    if (!st.img) return;
    if (st.mode === 'flag') { st.flag = { pos: n, manual: true }; persistFlag(); renderMap(); return; }
    if (st.mode === 'tee') { st.tee = { pos: n, manual: true }; persistTee(); renderMap(); return; }
    if (st.mode !== 'record') return;
    st.pending = n; st.pendingGps = null; renderMap(); updateSave();
  }
  function onSelect(item) {
    if (item.kind === 'shot' && st.mode === 'record') {
      openShotSheet({ shot: item.shot, img: st.img, hole: hole(), players: allPlayers, onChanged: reloadShots, onMove: startMove });
    }
  }
  function onDrag(item) {
    if ((item.id === 'pending' || item.id === 'moving') && st.img) { const d = distText(item); if (d) { hint.textContent = d; hint.classList.remove('hidden'); } }
  }
  function onDragEnd(item) {
    if (item.id === 'pending') { st.pending = { x: item.x, y: item.y }; if (st.pendingGps) st.pendingGpsMoved = true; updateSave(); renderMap(); }
    else if (item.id === 'flag') { st.flag = { pos: { x: item.x, y: item.y }, manual: true }; persistFlag(); renderMap(); }
    else if (item.id === 'tee') { st.tee = { pos: { x: item.x, y: item.y }, manual: true }; persistTee(); renderMap(); }
    else if (item.id === 'moving') { st.moving.landing = { x: item.x, y: item.y }; renderMap(); }
  }

  async function persistFlag() { await M.setRoundFlag(round.id, hole().id, st.img.id, st.flag.manual ? st.flag.pos : null); }
  function toggleFlagMode() {
    if (st.mode === 'tee') toggleTeeMode();
    st.mode = st.mode === 'flag' ? 'record' : 'flag';
    flagBar.classList.toggle('hidden', st.mode !== 'flag');
    controls.classList.toggle('hidden', st.mode === 'flag');
    renderMap();
    if (st.mode === 'record') toast(st.flag.manual ? 'Flag set for this hole in this round' : 'Using green centre as flag');
  }
  async function persistTee() { await M.setRoundTee(round.id, hole().id, st.img.id, st.teeSet, st.tee.manual ? st.tee.pos : null); }
  function toggleTeeMode() {
    if (st.mode === 'flag') toggleFlagMode();
    st.mode = st.mode === 'tee' ? 'record' : 'tee';
    st.pending = null;
    const set = M.teeSetById(course, st.teeSet);
    teeBarText.textContent = `Drag the ${M.teeSets(course).length > 1 ? set.name + ' ' : ''}tee or tap where you teed off today`;
    teeBar.classList.toggle('hidden', st.mode !== 'tee');
    controls.classList.toggle('hidden', st.mode === 'tee');
    renderMap(); updateSave();
    if (st.mode === 'record') toast(st.tee.manual ? 'Tee moved for this hole in this round' : st.tee.pos ? 'Using the course tee' : 'No tee marked for this hole');
  }
  async function resetTee() {
    st.tee = { pos: M.imageTee(st.img, st.teeSet), manual: false };
    await persistTee(); renderMap();
  }
  async function resetFlag() {
    st.flag = { pos: st.img.green?.center || null, manual: false };
    await persistFlag(); renderMap();
  }

  async function saveShot() {
    if (!st.pending || !st.club) return;
    const hl = hole();
    const shot = await M.saveShot({
      courseId: round.courseId, holeId: hl.id, roundId: round.id, imageId: st.img.id, playerId: st.playerId,
      club: st.club, shotType: st.shotType, quality: st.quality, landing: st.pending,
      source: st.pendingGps ? (st.pendingGpsMoved ? 'gps-adjusted' : 'gps') : 'manual', gps: st.pendingGps,
      flag: st.flag.pos, flagManual: st.flag.manual, tee: st.tee.pos || null, teeManual: st.tee.manual, teeSetId: st.teeSet, notes: '',
    });
    st.pendingGps = null;
    st.clubByPlayer[st.playerId] = st.club;
    M.saveSettings({ lastClubByPlayer: st.clubByPlayer, lastPlayerId: st.playerId });
    st.shots.push(shot);
    st.pending = null; st.quality = 'good'; qSeg.set('good');
    renderMap(); updateSave();
    const pn = players.find(p => p.id === shot.playerId)?.name;
    toast(`Saved · ${pn} · ${shot.club} · ${shot.quality === 'good' ? 'Good' : 'Bad'}`, { action: 'Undo', ms: 6000, onAction: async () => {
      await M.deleteShot(shot.id); st.shots = st.shots.filter(x => x.id !== shot.id); renderMap(); toast('Shot removed');
    } });
  }

  async function reloadShots() {
    st.shots = (await M.shotsForRound(round.id)).filter(x => x.holeId === hole().id && x.imageId === st.img?.id);
    renderMap();
  }
  function startMove(shot) {
    st.mode = 'move'; st.moving = { ...shot, landing: { ...shot.landing } }; st.pending = null;
    controls.classList.add('hidden'); moveBar.classList.remove('hidden'); renderMap();
  }
  function cancelMove() { st.mode = 'record'; st.moving = null; moveBar.classList.add('hidden'); controls.classList.remove('hidden'); renderMap(); }
  async function saveMove() {
    const old = await M.getShot(st.moving.id);
    await M.saveShot({ ...old, landing: st.moving.landing, source: 'manual' });
    cancelMove(); await reloadShots(); toast('Position updated');
  }

  async function openHolePicker() {
    const scores = await M.scoresForRound(round.id);
    const shots = await M.shotsForRound(round.id);
    const grid = h('div', { class: 'hole-grid' }, holes.map((hl, i) => {
      const n = shots.filter(x => x.holeId === hl.id).length;
      const scored = scores.filter(x => x.holeId === hl.id && x.strokes != null).length;
      return h('button', { class: 'hole-cell' + (i === st.holeIdx ? ' on' : '') + (scored === players.length ? ' done' : ''),
        onclick: () => { sh.close(); goHole(i); } }, h('b', {}, hl.number), h('small', {}, `${n} shot${n === 1 ? '' : 's'}`));
    }));
    const sh = sheet('Go to hole', grid);
  }

  async function openScoreSheet() {
    const hl = hole();
    const scores = await M.scoresForRound(round.id);
    const pending = [];   // suggested scores, saved when you tap Next / Finish (or change them)
    const rows = players.map(p => {
      const sc = scores.find(x => x.holeId === hl.id && x.playerId === p.id);
      // No score yet: suggest a par with a green in regulation (par strokes, 2 putts).
      const suggested = !sc;
      const cur = sc ? { strokes: sc.strokes ?? null, putts: sc.putts ?? null } : { strokes: hl.par, putts: Math.min(2, hl.par) };
      let row;
      const save = () => { row.classList.remove('suggested'); const i = pending.indexOf(save); if (i >= 0) pending.splice(i, 1); return M.saveScore({ roundId: round.id, holeId: hl.id, playerId: p.id, ...cur }); };
      if (suggested) pending.push(save);
      return row = h('div', { class: 'score-row' + (suggested ? ' suggested' : '') }, h('div', { class: 'score-name' }, h('i', { class: 'dot', style: { '--c': p.color } }), p.name, suggested ? h('small', { class: 'sugg-tag' }, ' suggested') : null),
        h('div', { class: 'score-cols' },
          h('div', {}, h('small', {}, 'Strokes'), stepper(cur.strokes, { min: 1, max: 15, startAt: hl.par, onChange: v => { cur.strokes = v; save(); } })),
          h('div', {}, h('small', {}, 'Putts'), stepper(cur.putts, { min: 0, max: 10, startAt: 0, onChange: v => { cur.putts = v; save(); } }))));
    });
    const last = st.holeIdx === holes.length - 1;
    const body = h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'Scores save automatically. Grey = suggested (par, 2 putts): it is saved when you tap the button below.'), ...rows,
      h('button', { class: 'btn primary big', onclick: async () => { for (const f of [...pending]) await f(); sh.close(); if (!last) goHole(st.holeIdx + 1); else finish(); } },
        last ? 'Finish round' : `Next: hole ${holes[st.holeIdx + 1].number} ›`));
    const sh = sheet(`Hole ${hl.number} score · Par ${hl.par}`, body);
  }

  async function finish() {
    const ok = await confirmDialog({ title: 'Finish round?', message: 'Your shots and scores are already saved. You can still edit this round later from the Rounds list.', confirmText: 'Finish round' });
    if (!ok) return;
    await M.finishRound(round.id);
    navigate(`#/round/${round.id}`);
  }

  function openMenu() {
    const sh = sheet('Round', h('div', { class: 'stack' },
      h('p', { class: 'muted' }, `${course?.name || ''} · started ${fmtDate(round.startedAt, true)}`),
      h('button', { class: 'btn big', onclick: () => { sh.close(); navigate(`#/round/${round.id}`); } }, 'Scorecard'),
      h('button', { class: 'btn big', onclick: () => { sh.close(); editPlayers(); } }, 'Add or remove players'),
      M.teeSets(course).length > 1 ? h('button', { class: 'btn big', onclick: () => { sh.close(); editTees(); } }, 'Tees') : null,
      h('button', { class: 'btn big', onclick: async () => { sh.close(); await M.saveSettings({ activeRoundId: null }); navigate('#/play', true); } }, 'Pause round (resume later)'),
      h('button', { class: 'btn primary big', onclick: () => { sh.close(); finish(); } }, 'Finish round')));
  }

  function editTees() {
    const sets = M.teeSets(course);
    const pick = {};
    for (const p of players) pick[p.id] = M.roundTeeSet(round, p.id, course);
    const sh = sheet('Tees in this round', h('div', { class: 'stack' },
      ...players.map(p => h('div', { class: 'stack' }, h('b', {}, p.name),
        chips(sets.map(t => ({ value: t.id, label: t.name, color: t.color })), { selected: pick[p.id], onSelect: v => { pick[p.id] = v; } }))),
      h('p', { class: 'muted small' }, 'Shots already saved keep the tee they were hit from.'),
      h('button', { class: 'btn primary big', onclick: async () => {
        round.playerTees = { ...pick };
        await M.saveRound(round); sh.close();
        await loadTee(); renderTitle(); renderMap();
      } }, 'Save')));
  }

  async function editPlayers() {
    const active = await M.listPlayers();
    let ids = [...round.playerIds];
    const sh = sheet('Players in this round', h('div', { class: 'stack' },
      chips(active.map(p => ({ value: p.id, label: p.name, color: p.color })), { multi: true, selected: ids, onSelect: v => { ids = v; } }),
      h('p', { class: 'muted' }, 'Removing a player here keeps any shots they already have.'),
      h('button', { class: 'btn primary big', onclick: async () => {
        if (!ids.length) return toast('Keep at least one player', { kind: 'warn' });
        round.playerIds = active.map(p => p.id).filter(id => ids.includes(id));
        await M.saveRound(round); sh.close(); renderRecorder(root, round);
      } }, 'Save')));
  }

  await loadHole();
  if (st.gpsOn) startGps();
}

// ------------------------------------------------------------- scorecard
export async function renderRound(root, roundId) {
  const round = await M.getRound(roundId);
  if (!round) { root.replaceChildren(h('div', { class: 'page' }, h('p', {}, 'Round not found.'))); return; }
  const [course, holes, scores, players, shots, s] = await Promise.all([M.getCourse(round.courseId), M.listHoles(round.courseId),
    M.scoresForRound(roundId), M.listPlayers({ includeArchived: true }), M.shotsForRound(roundId), M.getSettings()]);
  const ps = round.playerIds.map(id => players.find(p => p.id === id)).filter(Boolean);
  const table = h('table', { class: 'scorecard' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Hole'), h('th', {}, 'Par'), ps.map(p => h('th', { style: { color: p.color } }, p.name)))),
    h('tbody', {}, holes.map(hl => h('tr', {}, h('td', {}, hl.number), h('td', {}, hl.par), ps.map(p => {
      const sc = scores.find(x => x.holeId === hl.id && x.playerId === p.id);
      if (!sc || sc.strokes == null) return h('td', { class: 'muted' }, '–');
      const d = sc.strokes - hl.par;
      return h('td', { class: d < 0 ? 'under' : d > 0 ? 'over' : '' }, sc.strokes, sc.putts != null ? h('small', {}, ` (${sc.putts})`) : null, M.girFromScore(sc, hl.par) ? h('sup', { class: 'gir' }, '●') : null);
    })))),
    h('tfoot', {}, h('tr', {}, h('th', {}, 'Total'), h('th', {}, ''), ps.map(p => {
      const t = M.scoreTotals(holes, scores, p.id);
      return h('th', {}, t.holesPlayed ? `${t.strokes}` : '–', h('div', { class: 'muted small' },
        t.holesPlayed ? `${t.toPar === 0 ? 'E' : (t.toPar > 0 ? '+' : '') + t.toPar} · ${t.putts} putts` : '',
        t.girHoles ? h('div', {}, `GIR ${t.gir}/${t.girHoles}`) : ''));
    }))));
  const isActive = s.activeRoundId === round.id;
  root.replaceChildren(h('div', { class: 'page' },
    h('a', { class: 'back', href: '#/play' }, '‹ Play'),
    h('h1', {}, course?.name || 'Round'), h('p', { class: 'muted' }, `${fmtDate(round.startedAt, true)} · ${shots.length} shot positions recorded`),
    h('div', { class: 'tablewrap' }, table),
    h('p', { class: 'muted small' }, 'Strokes (putts). ● = GIR (strokes − putts ≤ par − 2; needs putts entered). To-par counts only holes with a score.'),
    h('div', { class: 'stack' },
      h('button', { class: 'btn primary big', onclick: async () => {
        await M.saveSettings({ activeRoundId: round.id });
        if (round.finishedAt) { round.finishedAt = null; await M.saveRound(round); }
        navigate('#/play');
      } }, isActive ? 'Back to round' : round.finishedAt ? 'Reopen round to edit' : 'Resume round'),
      h('button', { class: 'btn danger', onclick: async () => {
        const ok = await confirmDialog({ title: 'Delete round?', message: `This permanently deletes the round, its ${shots.length} shots and all scores. Consider exporting a backup first.`, confirmText: 'Delete round', danger: true, requireText: 'DELETE' });
        if (!ok) return;
        await M.deleteRound(round.id); toast('Round deleted'); navigate('#/play');
      } }, 'Delete round'))));
}
