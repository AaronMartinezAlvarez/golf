// Play tab: start/resume rounds, and the shot-recording screen.
import { h, sheet, chips, segmented, stepper, toast, confirmDialog, fmtDate } from '../ui.js';
import * as M from '../model.js';
import { MapView } from '../mapview.js';
import { imageURL } from '../imageproc.js';
import { openShotSheet } from './shotedit.js';
import { mapShapes, effectiveStyle, hasMap } from '../holemap.js';
import { navigate } from '../app.js';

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
    const start = h('button', { class: 'btn primary big', onclick: async () => {
      if (!playerIds.length) return toast('Pick at least one player', { kind: 'warn' });
      const holes = await M.listHoles(courseId);
      if (!holes.length) return toast('This course has no holes yet', { kind: 'warn' });
      // keep main player first, then the order players were picked
      const ordered = players.map(p => p.id).filter(id => playerIds.includes(id));
      if (ordered.includes(s.mainPlayerId)) ordered.splice(ordered.indexOf(s.mainPlayerId), 1), ordered.unshift(s.mainPlayerId);
      await M.startRound({ courseId, playerIds: ordered });
      await M.saveSettings({ lastCourseId: courseId });
      renderPlay(root);
    } }, 'Start round');
    page.append(h('div', { class: 'card stack' }, h('h3', {}, 'New round'),
      courses.length > 1 ? [h('label', { class: 'lbl' }, 'Course'),
        chips(courses.map(c => ({ value: c.id, label: c.name })), { selected: courseId, onSelect: v => { courseId = v; } })]
        : h('p', { class: 'muted' }, courses[0].name),
      h('label', { class: 'lbl' }, 'Players'),
      chips(players.map(p => ({ value: p.id, label: p.name + (p.id === s.mainPlayerId ? ' ★' : ''), color: p.color })),
        { multi: true, selected: playerIds, onSelect: v => { playerIds = v; } }),
      start));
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
  const fabs = h('div', { class: 'fabs' }, styleBtn, flagBtn, h('button', { class: 'fab', 'aria-label': 'Reset zoom', onclick: () => mv.resetView() }, '⤢'));
  const noImg = h('div', { class: 'no-img hidden' });
  mapBox.append(noImg, hint, fabs, flagBar);
  const mv = new MapView(mapBox, { onTap, onSelect, onDragEnd });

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
      class: 'chip big' + (p.id === st.playerId ? ' on' : ''), style: { '--c': p.color },
      onclick: () => { st.playerId = p.id; M.saveSettings({ lastPlayerId: p.id }); chooseClub().then(() => { renderPlayers(); renderClubs(); renderMap(); }); },
    }, h('i', { class: 'dot' }), p.name)));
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
    if (img) {
      const style = effectiveStyle(s.mapStyle, img);
      shapes.push(...mapShapes(img, style));
      mv.setStyle(style);
      styleBtn.textContent = { map: '🗺 Map', photo: '📷 Photo', both: '◐ Both' }[style];
      styleBtn.classList.toggle('hidden', !hasMap(img));
      if (img.tee) items.push({ kind: 'tee', ...img.tee });
      for (const sh of st.shots) {
        if (st.moving && sh.id === st.moving.id) continue;
        const p = allPlayers.find(x => x.id === sh.playerId);
        items.push({ kind: 'shot', id: sh.id, x: sh.landing.x, y: sh.landing.y, color: p?.color, hollow: sh.quality === 'bad', selectable: st.mode === 'record', shot: sh });
      }
      if (st.flag.pos) items.push({ kind: 'flag', id: 'flag', ...st.flag.pos, manual: st.flag.manual, draggable: st.mode === 'flag' });
      if (st.moving) items.push({ kind: 'pending', id: 'moving', ...st.moving.landing, color: allPlayers.find(x => x.id === st.moving.playerId)?.color, draggable: true });
      if (st.pending && st.mode === 'record') items.push({ kind: 'pending', id: 'pending', ...st.pending, color: players.find(p => p.id === st.playerId)?.color, draggable: true });
    }
    mv.setLayers({ shapes, items });
    hint.textContent = !img ? '' : st.mode === 'flag' ? '' : st.moving ? '' : st.pending ? 'Drag to adjust, then Save' :
      st.flag.pos && !st.flag.manual ? 'Tap where ball finished · flag at green centre' : 'Tap where the ball finished';
    hint.classList.toggle('hidden', !hint.textContent);
    flagBtn.classList.toggle('on', st.flag.manual);
    flagBtn.classList.toggle('hidden', !img || !(img.green?.center || st.flag.pos));
  }

  async function loadHole() {
    const hl = hole();
    round.currentHoleId = hl.id;
    M.saveRound(round);
    st.pending = null; st.mode = 'record'; st.moving = null;
    flagBar.classList.add('hidden'); controls.classList.remove('hidden'); moveBar.classList.add('hidden');
    title.replaceChildren(h('b', {}, `Hole ${hl.number}`), h('span', {}, ` · Par ${hl.par}${hl.distanceYds ? ' · ' + hl.distanceYds + ' yd' : ''}`));
    st.img = hl.imageId ? await M.getImage(hl.imageId) : null;
    st.flag = await M.effectiveFlag(round.id, hl.id, st.img);
    st.shots = (await M.shotsForRound(round.id)).filter(x => x.holeId === hl.id && x.imageId === st.img?.id);
    noImg.classList.toggle('hidden', !!st.img);
    mv.img.classList.toggle('hidden', !st.img);
    if (st.img) await mv.setImage(imageURL(st.img), st.img.width, st.img.height);
    else noImg.replaceChildren(h('p', {}, `No image for hole ${hl.number} yet.`), h('p', { class: 'muted' }, 'You can still enter scores. Add an image under Courses.'),
      h('a', { class: 'btn small', href: `#/hole/${hl.id}` }, 'Set up this hole'));
    await chooseClub();
    renderPlayers(); renderClubs(); renderMap();
  }

  function goHole(i) {
    if (i < 0 || i >= holes.length) return;
    if (st.pending && !confirm('Discard the unsaved shot marker?')) return;
    st.holeIdx = i; loadHole();
  }

  function onTap(n) {
    if (!st.img) return;
    if (st.mode === 'flag') { st.flag = { pos: n, manual: true }; persistFlag(); renderMap(); return; }
    if (st.mode !== 'record') return;
    st.pending = n; renderMap(); updateSave();
  }
  function onSelect(item) {
    if (item.kind === 'shot' && st.mode === 'record') {
      openShotSheet({ shot: item.shot, img: st.img, hole: hole(), players: allPlayers, onChanged: reloadShots, onMove: startMove });
    }
  }
  function onDragEnd(item) {
    if (item.id === 'pending') { st.pending = { x: item.x, y: item.y }; updateSave(); }
    else if (item.id === 'flag') { st.flag = { pos: { x: item.x, y: item.y }, manual: true }; persistFlag(); renderMap(); }
    else if (item.id === 'moving') st.moving.landing = { x: item.x, y: item.y };
  }

  async function persistFlag() { await M.setRoundFlag(round.id, hole().id, st.img.id, st.flag.manual ? st.flag.pos : null); }
  function toggleFlagMode() {
    st.mode = st.mode === 'flag' ? 'record' : 'flag';
    flagBar.classList.toggle('hidden', st.mode !== 'flag');
    controls.classList.toggle('hidden', st.mode === 'flag');
    renderMap();
    if (st.mode === 'record') toast(st.flag.manual ? 'Flag set for this hole in this round' : 'Using green centre as flag');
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
      club: st.club, shotType: st.shotType, quality: st.quality, landing: st.pending, source: 'manual', gps: null,
      flag: st.flag.pos, flagManual: st.flag.manual, tee: st.img.tee || null, notes: '',
    });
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
    const rows = players.map(p => {
      const sc = scores.find(x => x.holeId === hl.id && x.playerId === p.id) || {};
      const cur = { strokes: sc.strokes ?? null, putts: sc.putts ?? null };
      const save = () => M.saveScore({ roundId: round.id, holeId: hl.id, playerId: p.id, ...cur });
      return h('div', { class: 'score-row' }, h('div', { class: 'score-name' }, h('i', { class: 'dot', style: { '--c': p.color } }), p.name),
        h('div', { class: 'score-cols' },
          h('div', {}, h('small', {}, 'Strokes'), stepper(cur.strokes, { min: 1, max: 15, startAt: hl.par, onChange: v => { cur.strokes = v; save(); } })),
          h('div', {}, h('small', {}, 'Putts'), stepper(cur.putts, { min: 0, max: 10, startAt: 0, onChange: v => { cur.putts = v; save(); } }))));
    });
    const last = st.holeIdx === holes.length - 1;
    const body = h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'Scores save automatically. Tap + once to start at par.'), ...rows,
      h('button', { class: 'btn primary big', onclick: () => { sh.close(); if (!last) goHole(st.holeIdx + 1); else finish(); } },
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
      h('button', { class: 'btn big', onclick: async () => { sh.close(); await M.saveSettings({ activeRoundId: null }); navigate('#/play', true); } }, 'Pause round (resume later)'),
      h('button', { class: 'btn primary big', onclick: () => { sh.close(); finish(); } }, 'Finish round')));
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
