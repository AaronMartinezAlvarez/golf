// Analysis tab: historical overlays per hole, filters, stats, target-relative plot.
import { h, sheet, chips, segmented, fmtDate, fmtYd } from '../ui.js';
import * as M from '../model.js';
import { MapView } from '../mapview.js';
import { imageURL, contextURL } from '../imageproc.js';
import { ellipsePoints, toNorm } from '../geom.js';
import { filterShots, holeStats, groupStats, targetRelativeSet, relSummary, clubDistances, roundTrends } from '../analytics.js';
import { stripChart, lineChart } from '../charts.js';
import { openShotSheet } from './shotedit.js';
import { mapShapes, effectiveStyle, hasMap } from '../holemap.js';

// filters persist while the app is open
const F = { playerIds: [], clubs: [], quality: 'all', types: ['tee'], roundId: null, from: '', to: '' };
const V = { tab: 'hole', courseId: null, holeId: null, imageId: null, groupBy: 'club', showEllipse: true, teeSetId: null, relFlags: 'all', compare: false, trendPlayerId: null };

export async function renderAnalysis(root) {
  const [courses, players, s, rounds] = await Promise.all([M.listCourses(), M.listPlayers({ includeArchived: true }), M.getSettings(), M.listRounds()]);
  if (!courses.length) return root.replaceChildren(h('div', { class: 'page' }, h('h1', {}, 'Analysis'), h('p', { class: 'muted' }, 'Create a course and record some shots first.')));
  if (!V.courseId || !courses.some(c => c.id === V.courseId)) V.courseId = s.lastCourseId && courses.some(c => c.id === s.lastCourseId) ? s.lastCourseId : courses[0].id;
  const holes = await M.listHoles(V.courseId);
  if (!V.holeId || !holes.some(x => x.id === V.holeId)) V.holeId = holes[0]?.id;
  const allShots = (await M.allShots()).filter(x => x.courseId === V.courseId);
  const pById = new Map(players.map(p => [p.id, p]));

  const page = h('div', { class: 'page' }, h('h1', {}, 'Analysis'));
  root.replaceChildren(page);
  page.append(segmented([{ value: 'hole', label: 'Hole' }, { value: 'rel', label: 'Vs flag' }, { value: 'clubs', label: 'Clubs' }, { value: 'trends', label: 'Trends' }], V.tab, v => { V.tab = v; renderAnalysis(root); }));
  if (courses.length > 1) page.append(chips(courses.map(c => ({ value: c.id, label: c.name })), { selected: V.courseId, onSelect: v => { V.courseId = v; V.holeId = null; renderAnalysis(root); } }));

  if (V.tab === 'trends') return renderTrendsTab(page, root, players, s, rounds.filter(r => r.courseId === V.courseId), holes);
  const fCount = (F.playerIds.length ? 1 : 0) + (F.clubs.length ? 1 : 0) + (F.quality !== 'all' ? 1 : 0) + (F.roundId ? 1 : 0) + (F.from || F.to ? 1 : 0);
  const summary = [F.playerIds.length ? F.playerIds.map(id => pById.get(id)?.name).join('+') : 'All players',
    F.clubs.length ? F.clubs.join(', ') : 'all clubs', F.quality === 'all' ? 'good+bad' : F.quality + ' only',
    F.types.length ? F.types.join('/') : 'all types', F.roundId ? 'one round' : '', F.from || F.to ? `${F.from || '…'} → ${F.to || '…'}` : ''].filter(Boolean).join(' · ');
  page.append(h('button', { class: 'filter-bar', onclick: () => openFilters(root, players, s, rounds.filter(r => r.courseId === V.courseId)) },
    h('b', {}, `Filters${fCount ? ` (${fCount})` : ''}`), h('span', {}, summary)));

  const shots = filterShots(allShots, F);
  if (V.tab === 'hole') await renderHoleTab(page, root, holes, shots, players, pById);
  else if (V.tab === 'rel') await renderRelTab(page, shots, pById, holes);
  else await renderClubsTab(page, shots, s);
}

function openFilters(root, players, s, rounds) {
  const types = M.SHOT_TYPES.map(t => ({ value: t.id, label: t.label }));
  const from = h('input', { class: 'input', type: 'date', value: F.from });
  const to = h('input', { class: 'input', type: 'date', value: F.to });
  const roundSel = h('select', { class: 'select' }, h('option', { value: '' }, 'All rounds'),
    rounds.map(r => h('option', { value: r.id, selected: r.id === F.roundId }, fmtDate(r.startedAt, true))));
  const draft = { ...F, playerIds: [...F.playerIds], clubs: [...F.clubs], types: [...F.types] };
  const sh = sheet('Filters', h('div', { class: 'stack' },
    h('label', { class: 'lbl' }, 'Players (none selected = all)'),
    chips(players.map(p => ({ value: p.id, label: p.name, color: p.color })), { multi: true, selected: draft.playerIds, onSelect: v => { draft.playerIds = v; } }),
    h('label', { class: 'lbl' }, 'Clubs (none selected = all)'),
    chips(s.clubs.map(c => ({ value: c, label: c })), { multi: true, selected: draft.clubs, onSelect: v => { draft.clubs = v; }, className: 'clubs' }),
    h('label', { class: 'lbl' }, 'Shot quality'),
    segmented([{ value: 'all', label: 'All shots' }, { value: 'good', label: 'Good only', cls: 'good' }, { value: 'bad', label: 'Bad only', cls: 'bad' }], draft.quality, v => { draft.quality = v; }),
    h('label', { class: 'lbl' }, 'Shot types (none selected = all)'),
    chips(types, { multi: true, selected: draft.types, onSelect: v => { draft.types = v; } }),
    h('label', { class: 'lbl' }, 'Round'), roundSel,
    h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', {}, 'From'), from), h('label', { class: 'field' }, h('span', {}, 'To'), to)),
    h('div', { class: 'row gap' },
      h('button', { class: 'btn', onclick: () => { Object.assign(F, { playerIds: [], clubs: [], quality: 'all', types: ['tee'], roundId: null, from: '', to: '' }); sh.close(); renderAnalysis(root); } }, 'Reset'),
      h('button', { class: 'btn primary grow', onclick: () => {
        Object.assign(F, draft, { roundId: roundSel.value || null, from: from.value, to: to.value }); sh.close(); renderAnalysis(root);
      } }, 'Apply'))));
}

async function renderHoleTab(page, root, holes, shots, players, pById) {
  if (!holes.length) return page.append(h('p', {}, 'This course has no holes.'));
  page.append(h('div', { class: 'rowscroll' }, holes.map(x => h('button', { class: 'chip' + (x.id === V.holeId ? ' on' : ''), onclick: () => { V.holeId = x.id; V.imageId = null; renderAnalysis(root); } }, `${x.number}`))));
  const hole = holes.find(x => x.id === V.holeId);
  const imgs = await M.imagesForHole(hole);
  if (!imgs.length) return page.append(h('div', { class: 'card' }, `Hole ${hole.number} has no image yet.`));
  if (!V.imageId || !imgs.some(i => i.id === V.imageId)) V.imageId = imgs[0].id;
  const img = imgs.find(i => i.id === V.imageId);
  const tcourse = await M.getCourse(hole.courseId), tsets = tcourse?.teeSets || [];
  if (V.teeSetId && !tsets.some(t => t.id === V.teeSetId)) V.teeSetId = null;
  const shotSet = x => (tsets.some(t => t.id === x.teeSetId) ? x.teeSetId : tsets[0]?.id);
  const holeShots = shots.filter(x => x.holeId === hole.id && (!V.teeSetId || shotSet(x) === V.teeSetId));
  const onImg = holeShots.filter(x => x.imageId === img.id);
  const otherImg = holeShots.length - onImg.length;

  const ydTxt = tsets.length > 1 ? tsets.map(t => M.holeYards(hole, t.id) ? `${t.name} ${M.holeYards(hole, t.id)}` : null).filter(Boolean).join(' · ') : hole.distanceYds;
  page.append(h('div', { class: 'hole-sum' }, h('b', {}, `Hole ${hole.number}`), ` · Par ${hole.par}${ydTxt ? ' · ' + ydTxt + ' yd' : ''}`));
  if (tsets.length > 1) page.append(h('div', { class: 'row gap wrap' }, h('span', { class: 'muted small' }, 'Tees:'),
    [{ id: null, name: 'All' }, ...tsets].map(t => h('button', { class: 'chip' + (V.teeSetId === t.id ? ' on' : ''),
      onclick: () => { V.teeSetId = t.id; renderAnalysis(root); } }, t.color ? h('i', { class: 'dot', style: { '--c': t.color } }) : null, t.name))));
  if (imgs.length > 1) page.append(h('div', { class: 'row gap wrap' }, h('span', { class: 'muted small' }, 'Image:'),
    imgs.map((i, n) => h('button', { class: 'chip' + (i.id === img.id ? ' on' : ''), onclick: () => { V.imageId = i.id; renderAnalysis(root); } }, i.id === hole.imageId ? 'Current' : `Earlier ${n}`))));
  if (otherImg) page.append(h('p', { class: 'note' }, `${otherImg} matching shot(s) were recorded on a different image of this hole. Switch image above to see them.`));

  const st = holeStats(onImg, img, hole.par);
  const mapBox = h('div', { class: 'ana-map' });
  page.append(mapBox);
  const mv = new MapView(mapBox, { minZoom: 0.35, onSelect: it => {
    if (it.shot) openShotSheet({ shot: it.shot, img, hole, players, onChanged: () => renderAnalysis(root) });
  } });
  mv.setContext(contextURL(img), img.context);
  await mv.setImage(imageURL(img), img.width, img.height);
  const items = [], shapes = [];
  const s = await M.getSettings();
  const style = effectiveStyle(s.mapStyle, img);
  shapes.push(...mapShapes(img, style));
  mv.setStyle(style);
  const inShots = [...new Set(onImg.map(s => s.playerId))].map(id => pById.get(id)).filter(Boolean);
  const compare = V.compare && inShots.length >= 2;
  const perPlayer = compare ? inShots.map(p => ({ p, st: holeStats(onImg.filter(x => x.playerId === p.id), img, hole.par) })) : [];
  if (compare) {
    if (V.showEllipse) for (const { p, st: ps } of perPlayer) if (ps.ellipse) shapes.push({ type: 'poly', cls: 'ellipse pl', color: p.color, pts: ellipsePoints(ps.ellipse).map(q => toNorm(q, img)) });
  } else if (V.showEllipse && st.ellipse) shapes.push({ type: 'poly', cls: 'ellipse', pts: ellipsePoints(st.ellipse).map(p => toNorm(p, img)) });
  if (tsets.length > 1) for (const t of tsets) { const p = M.imageTee(img, t.id); if (p && (img.tees?.[t.id] || t === tsets[0])) items.push({ kind: 'tee', ...p, color: t.color, textColor: M.teeTextColor(t.color), label: M.teeLabel(t) }); }
  else if (img.tee) items.push({ kind: 'tee', ...img.tee });
  if (img.green?.center) items.push({ kind: 'green', ...img.green.center });
  for (const s of onImg) items.push({ kind: 'shot', x: s.landing.x, y: s.landing.y, color: pById.get(s.playerId)?.color, hollow: s.quality === 'bad', selectable: true, shot: s, small: onImg.length > 40 });
  if (compare) { for (const { p, st: ps } of perPlayer) if (ps.mean && ps.n >= 2) items.push({ kind: 'mean', ...ps.mean, color: p.color }); }
  else if (st.mean && st.n >= 2) items.push({ kind: 'mean', ...st.mean });
  mv.setLayers({ shapes, items });
  mv.fitPoints(onImg.map(s => s.landing));

  // legend
  page.append(h('div', { class: 'legend' }, inShots.map(p => h('span', {}, h('i', { class: 'dot', style: { '--c': p.color } }), p.name)),
    h('span', {}, '● good  ⊗ bad'), st.n >= 2 ? h('span', {}, '◆ average') : null,
    hasMap(img) ? h('button', { class: 'btn small', onclick: async () => {
      const order = ['map', 'photo', 'both'];
      await M.saveSettings({ mapStyle: order[(order.indexOf(style) + 1) % 3] }); renderAnalysis(root);
    } }, { map: '🗺 Map', photo: '📷 Photo', both: '◐ Both' }[style]) : null,
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: V.showEllipse, onchange: e => { V.showEllipse = e.target.checked; renderAnalysis(root); } }), ' ellipse'),
    inShots.length >= 2 ? h('label', { class: 'check' }, h('input', { type: 'checkbox', class: 'cmp', checked: V.compare, onchange: e => { V.compare = e.target.checked; renderAnalysis(root); } }), ' compare players') : null));
  if (compare) page.append(h('p', { class: 'muted small' }, 'Compare players: each player gets their own average (◆ in their colour) and ellipse. An ellipse needs at least 5 shots from that player. ' +
    perPlayer.filter(x => !x.st.ellipse).map(x => `${x.p.name}: no ellipse (${x.st.n} shot${x.st.n === 1 ? '' : 's'})`).join(' · ')));

  page.append(statsCard(st, img));
  if (st.n) {
    page.append(segmented([{ value: 'club', label: 'By club' }, { value: 'player', label: 'By player' }], V.groupBy, v => { V.groupBy = v; renderAnalysis(root); }));
    const groups = groupStats(onImg, img, V.groupBy === 'club' ? s => s.club : s => s.playerId, hole.par);
    page.append(groupTable(groups, st.k, key => V.groupBy === 'club' ? key : pById.get(key)?.name || '?'));
  }
}

function statsCard(st, img) {
  if (!st.n) return h('div', { class: 'card' }, 'No shots match the filters on this hole.');
  const rows = [];
  rows.push(['Shots', st.n]);
  const pc = g => `${g.hits}/${g.n} (${g.pct.toFixed(0)}%)`;
  if (!st.green) rows.push(['GIR', 'Draw the green edge in Courses']);
  else {
    if (st.gir) rows.push(['GIR (tee shot on green)', pc(st.gir)]);
    if (!st.gir || st.gir.n !== st.n) rows.push(['Finished on green (all shown shots)', pc(st.green)]);
  }
  if (st.hazards?.bunker) rows.push(['Finished in bunker', pc(st.hazards.bunker)]);
  if (st.hazards?.water) rows.push(['Finished in water', pc(st.hazards.water)]);
  if (st.rel) {
    const r = st.rel;
    rows.push(['Left / right of flag line', `${r.left} / ${r.right}`]);
    rows.push(['Short / past flag', `${r.short} / ${r.long}`]);
    if (r.yards) {
      rows.push(['Average miss', `${fmtYd(r.yards.meanLat)} ${r.yards.meanLat >= 0 ? 'right' : 'left'}, ${fmtYd(r.yards.meanLong)} ${r.yards.meanLong >= 0 ? 'long' : 'short'}`]);
      rows.push(['Average distance from flag', fmtYd(r.yards.meanDist)]);
      if (st.n >= 2) rows.push(['Spread (SD) left-right / short-long', `${fmtYd(r.yards.sdLat)} / ${fmtYd(r.yards.sdLong)}`]);
    } else rows.push(['Yardages', 'Not available: this image has no scale calibration']);
    if (r.excluded) rows.push(['Not in direction stats', `${r.excluded} (no tee or flag on image)`]);
  } else rows.push(['Direction', 'Mark the tee and green centre on this hole to get left/right and short/long']);
  return h('div', { class: 'card' }, h('div', { class: 'kv' }, rows.map(([k, v]) => h('div', { class: 'kv-row' }, h('span', {}, k), h('b', {}, v)))),
    h('p', { class: 'muted small' }, ellipseNote(st.reason)),
    h('p', { class: 'muted small' }, 'GIR counts a par-3 tee shot whose recorded spot is inside the green edge you drew, so tap where the ball finished. On par 4/5 holes GIR comes from your scores (strokes − putts) on the scorecard. Directions are measured along each shot\'s own tee-to-flag line.'));
}

function ellipseNote(reason) {
  return reason ? `Ellipse not shown: ${reason}.`
    : 'Dashed ellipse: 95% prediction region, the area where about 95% of your shots are expected to finish if the pattern continues (assumes roughly bell-shaped scatter). It describes shot-to-shot spread, not the uncertainty of the average. Treat it as rough below ~15 shots.';
}

function groupTable(groups, k, label) {
  groups.sort((a, b) => b.n - a.n);
  return h('div', { class: 'tablewrap' }, h('table', { class: 'stats' },
    h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'n'), h('th', {}, 'GIR'), h('th', {}, k ? 'L/R yd' : 'L / R'), h('th', {}, k ? 'Short/long yd' : 'S / L'), k ? h('th', {}, 'SD L-R / S-L') : null)),
    h('tbody', {}, groups.map(g => h('tr', {}, h('td', {}, label(g.key)), h('td', {}, g.n),
      h('td', {}, g.gir ? `${g.gir.pct.toFixed(0)}%` : g.green ? `${g.green.pct.toFixed(0)}% on` : '—'),
      h('td', {}, g.rel ? (g.rel.yards ? signed(g.rel.yards.meanLat, 'R', 'L') : `${g.rel.left}/${g.rel.right}`) : '—'),
      h('td', {}, g.rel ? (g.rel.yards ? signed(g.rel.yards.meanLong, 'long', 'short') : `${g.rel.short}/${g.rel.long}`) : '—'),
      k ? h('td', {}, g.rel?.yards && g.n >= 2 ? `${g.rel.yards.sdLat.toFixed(1)} / ${g.rel.yards.sdLong.toFixed(1)}` : '—') : null)))));
}
const signed = (v, pos, neg) => `${Math.abs(v).toFixed(1)} ${v >= 0 ? pos : neg}`;

// ------------------------------------------------------ target-relative tab
async function renderRelTab(page, shots, pById, holes) {
  const imgIds = [...new Set(shots.map(s => s.imageId).filter(Boolean))];
  const imgs = new Map((await Promise.all(imgIds.map(M.getImage))).filter(Boolean).map(i => [i.id, i]));
  const { eligible, excluded } = targetRelativeSet(shots, imgs, { onlyMovedFlags: V.relFlags === 'moved' });
  page.append(h('div', { class: 'row gap center' }, h('span', { class: 'muted small' }, 'Shots:'),
    segmented([{ value: 'all', label: 'All' }, { value: 'moved', label: 'Moved flag only' }], V.relFlags, v => { V.relFlags = v; renderAnalysis(page.parentElement); })));
  page.append(h('p', { class: 'muted small' }, 'Every shot is drawn relative to its own flag (centre), using that hole\'s tee-to-flag direction, so shots from different holes can be combined. Up = past the flag, right = right of the line as seen from the tee. Needs a tee point and a scale on the hole. ' +
    (V.relFlags === 'all' ? 'All: where you did not move the flag, the green centre is used, so short/long is less exact.' : 'Moved flag only: just shots where you set the real pin position.')));
  const sm = relSummary(eligible);
  const relPlayers = [...new Set(eligible.map(e => e.shot.playerId))].map(id => pById.get(id)).filter(Boolean);
  const compare = V.compare && relPlayers.length >= 2;
  if (relPlayers.length >= 2) page.append(h('label', { class: 'check' }, h('input', { type: 'checkbox', class: 'cmp', checked: V.compare, onchange: e => { V.compare = e.target.checked; renderAnalysis(page.parentElement); } }), ' compare players'));
  const per = compare ? relPlayers.map(p => ({ p, sm: relSummary(eligible.filter(e => e.shot.playerId === p.id)) })) : null;
  page.append(scatter(eligible, sm, pById, per));
  if (relPlayers.length) page.append(h('div', { class: 'legend' }, relPlayers.map(p => h('span', {}, h('i', { class: 'dot', style: { '--c': p.color } }), p.name)),
    h('span', {}, '● good  ○ bad'), sm.n >= 2 ? h('span', {}, compare ? '◆ each player\'s average' : '◆ average') : null));
  if (per) page.append(h('div', { class: 'tablewrap' }, h('table', { class: 'stats' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Player'), h('th', {}, 'n'), h('th', {}, 'Avg L/R yd'), h('th', {}, 'Avg short/long yd'), h('th', {}, 'SD L-R / S-L'))),
    h('tbody', {}, per.map(({ p, sm: q }) => h('tr', {}, h('td', {}, h('i', { class: 'dot', style: { '--c': p.color } }), ' ', p.name), h('td', {}, q.n),
      h('td', {}, q.mean ? signed(q.mean.x, 'R', 'L') : '—'), h('td', {}, q.mean ? signed(q.mean.y, 'long', 'short') : '—'),
      h('td', {}, q.n >= 2 ? `${q.sdX.toFixed(1)} / ${q.sdY.toFixed(1)}` : '—')))))));
  const rows = [['Eligible shots', eligible.length]];
  if (sm.mean) {
    rows.push(['Average miss', `${signed(sm.mean.x, 'right', 'left')} yd, ${signed(sm.mean.y, 'long', 'short')} yd`]);
    if (sm.n >= 2) rows.push(['Spread (SD) left-right / short-long', `${sm.sdX.toFixed(1)} / ${sm.sdY.toFixed(1)} yd`]);
    if (sm.meanCI) rows.push(['95% range for the true average (L-R)', `${signedRange(sm.mean.x, sm.sdX, sm.n)}`]);
  }
  for (const [reason, n] of Object.entries(excluded)) rows.push([`Excluded: ${reason}`, n]);
  page.append(h('div', { class: 'card' }, h('div', { class: 'kv' }, rows.map(([k, v]) => h('div', { class: 'kv-row' }, h('span', {}, k), h('b', {}, v)))),
    h('p', { class: 'muted small' }, sm.prediction ? 'Dashed ellipse: 95% prediction region for individual shots. Solid small ellipse: 95% confidence region for the average position.' : (sm.reason ? `Ellipse not shown: ${sm.reason}.` : ''))));
  if (eligible.length) {
    const byClub = new Map();
    for (const e of eligible) { if (!byClub.has(e.shot.club)) byClub.set(e.shot.club, []); byClub.get(e.shot.club).push(e); }
    page.append(h('div', { class: 'tablewrap' }, h('table', { class: 'stats' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Club'), h('th', {}, 'n'), h('th', {}, 'Avg L/R'), h('th', {}, 'Avg short/long'), h('th', {}, 'SD L-R / S-L'))),
      h('tbody', {}, [...byClub.entries()].sort((a, b) => b[1].length - a[1].length).map(([club, es]) => {
        const s = relSummary(es);
        return h('tr', {}, h('td', {}, club), h('td', {}, s.n), h('td', {}, signed(s.mean.x, 'R', 'L')), h('td', {}, signed(s.mean.y, 'long', 'short')),
          h('td', {}, s.n >= 2 ? `${s.sdX.toFixed(1)} / ${s.sdY.toFixed(1)}` : '—'));
      })))));
  }
}

// t-based CI for the lateral mean only (approximate t quantiles)
function signedRange(m, sdv, n) {
  if (n < 2) return '—';
  const t = [0, 12.71, 4.30, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23, 2.20, 2.18, 2.16, 2.14, 2.13, 2.12, 2.11, 2.10, 2.09, 2.09][n - 1] || 2.0;
  const half = (t * sdv) / Math.sqrt(n);
  const f = v => `${Math.abs(v).toFixed(1)}${v >= 0 ? 'R' : 'L'}`;
  return `${f(m - half)} to ${f(m + half)} yd`;
}

function scatter(points, sm, pById, per = null) {
  const W = 320, C = W / 2;
  let R = 10;
  for (const p of points) R = Math.max(R, Math.abs(p.lat), Math.abs(p.long));
  for (const q of (per ? per.map(x => x.sm) : [sm])) if (q.prediction) R = Math.max(R, q.prediction.rx + Math.hypot(q.mean.x, q.mean.y));
  R = Math.ceil((R * 1.1) / 5) * 5;
  const k = (C - 14) / R;
  const X = x => C + x * k, Y = y => C - y * k;           // up = long
  const step = R > 40 ? 10 : 5;
  const parts = [`<rect x="0" y="0" width="${W}" height="${W}" class="bg"/>`];
  for (let r = step; r <= R; r += step) parts.push(`<circle cx="${C}" cy="${C}" r="${r * k}" class="ring"/><text x="${C + 3}" y="${C - r * k - 2}" class="ring-l">${r}</text>`);
  parts.push(`<line x1="0" y1="${C}" x2="${W}" y2="${C}" class="axis"/><line x1="${C}" y1="0" x2="${C}" y2="${W}" class="axis"/>`);
  parts.push(`<text x="${C}" y="12" class="lab" text-anchor="middle">LONG</text><text x="${C}" y="${W - 4}" class="lab" text-anchor="middle">SHORT</text>`);
  parts.push(`<text x="4" y="${C - 4}" class="lab">LEFT</text><text x="${W - 4}" y="${C - 4}" class="lab" text-anchor="end">RIGHT</text>`);
  const poly = e => ellipsePoints(e).map(p => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ');
  if (per) { for (const { p, sm: q } of per) if (q.prediction) parts.push(`<polygon points="${poly(q.prediction)}" class="ell pl" style="stroke:${p.color}"/>`); }
  else {
    if (sm.prediction) parts.push(`<polygon points="${poly(sm.prediction)}" class="ell"/>`);
    if (sm.meanCI) parts.push(`<polygon points="${poly(sm.meanCI)}" class="ell-ci"/>`);
  }
  for (const p of points) {
    const col = pById.get(p.shot.playerId)?.color || '#333';
    parts.push(p.shot.quality === 'bad'
      ? `<circle cx="${X(p.lat)}" cy="${Y(p.long)}" r="5" fill="#fff" stroke="${col}" stroke-width="2.5"/>`
      : `<circle cx="${X(p.lat)}" cy="${Y(p.long)}" r="5" fill="${col}" stroke="#fff" stroke-width="1.5"/>`);
  }
  parts.push(`<g transform="translate(${C},${C})" class="flag0"><line x1="0" y1="0" x2="0" y2="-18"/><path d="M0,-18 L11,-14 L0,-10Z"/></g>`);
  if (per) { for (const { p, sm: q } of per) if (q.mean && q.n >= 2) parts.push(`<path transform="translate(${X(q.mean.x)},${Y(q.mean.y)})" d="M0,-8 L8,0 L0,8 L-8,0Z" class="meanm" style="fill:${p.color};stroke:#fff"/>`); }
  else if (sm.mean && sm.n >= 2) parts.push(`<path transform="translate(${X(sm.mean.x)},${Y(sm.mean.y)})" d="M0,-8 L8,0 L0,8 L-8,0Z" class="meanm"/>`);
  parts.push(`<text x="${W - 4}" y="${W - 4}" class="lab" text-anchor="end">rings: yd</text>`);
  const wrap = h('div', { class: 'scatter' });
  wrap.innerHTML = `<svg viewBox="0 0 ${W} ${W}" role="img" aria-label="Target-relative shot plot">${parts.join('')}</svg>`;
  return wrap;
}

// ------------------------------------------------------------- clubs tab
async function renderClubsTab(page, shots, s) {
  const imgIds = [...new Set(shots.map(x => x.imageId).filter(Boolean))];
  const imgs = new Map((await Promise.all(imgIds.map(M.getImage))).filter(Boolean).map(i => [i.id, i]));
  const { clubs, excluded } = clubDistances(shots, imgs, s.clubs || M.DEFAULT_CLUBS);
  page.append(h('p', { class: 'muted small' }, 'Distance = straight line from the tee point to where the ball finished (carry plus roll), in yards. Uses the filters above (tee shots by default). Needs a tee point and a scale on the hole picture.'));
  if (!clubs.length) return page.append(h('div', { class: 'card' }, 'No shots with a measurable distance match the filters.'));
  page.append(stripChart(clubs.map(c => ({ label: c.club, values: c.values, mean: c.mean })), { title: 'Distance by club (yd)', unit: 'yd' }));
  const pc = g => g ? `${g.pct.toFixed(0)}%` : '—';
  page.append(h('div', { class: 'tablewrap' }, h('table', { class: 'stats clubs-t' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Club'), h('th', {}, 'n'), h('th', {}, 'Avg yd'), h('th', {}, 'SD'), h('th', {}, 'Min–max'), h('th', {}, 'Avg L/R'), h('th', {}, 'On green'), h('th', {}, 'Bunker/water'))),
    h('tbody', {}, clubs.map(c => h('tr', {}, h('td', {}, c.club), h('td', {}, c.n), h('td', {}, c.mean.toFixed(0)),
      h('td', {}, c.sd == null ? '—' : c.sd.toFixed(1)), h('td', {}, `${c.min.toFixed(0)}–${c.max.toFixed(0)}`),
      h('td', {}, c.meanLat == null ? '—' : signed(c.meanLat, 'R', 'L')), h('td', {}, pc(c.onGreen)), h('td', {}, pc(c.hazard))))))));
  page.append(h('p', { class: 'muted small' }, `On green and Bunker/water need those areas drawn on the hole; "—" means not traced. ${excluded ? `${excluded} shot(s) left out (no tee point, no scale or no club).` : ''} Treat averages from fewer than about 5 shots as rough.`));
}

// ------------------------------------------------------------- trends tab
async function renderTrendsTab(page, root, players, s, rounds, holes) {
  const scores = await M.allScores();
  const holesById = new Map(holes.map(x => [x.id, x]));
  const roundIds = new Set(rounds.map(r => r.id));
  const withScores = players.filter(p => scores.some(x => x.playerId === p.id && roundIds.has(x.roundId) && x.strokes != null));
  if (!withScores.length) return page.append(h('div', { class: 'card' }, 'No scores entered on this course yet. Trends come from the scorecard (strokes and putts), not from shot marks.'));
  if (!withScores.some(p => p.id === V.trendPlayerId)) V.trendPlayerId = withScores.some(p => p.id === s.mainPlayerId) ? s.mainPlayerId : withScores[0].id;
  if (withScores.length > 1) page.append(chips(withScores.map(p => ({ value: p.id, label: p.name, color: p.color })), { selected: V.trendPlayerId, onSelect: v => { V.trendPlayerId = v; renderAnalysis(root); } }));
  const t = roundTrends(rounds, holesById, scores, V.trendPlayerId);
  page.append(h('p', { class: 'muted small' }, 'One point per round on this course, from the scorecard. To par counts only the holes with strokes entered, so a partial round is compared with par for the holes played. GIR needs both strokes and putts.'));
  const lab = r => r.date.slice(5).replace('-', '/');
  const sgn = v => v > 0 ? `+${v}` : `${v}`;
  page.append(lineChart(t.map(r => ({ label: lab(r), y: r.toPar })), { title: 'Score to par', fmt: sgn, zero: true, integer: true }));
  page.append(lineChart(t.map(r => ({ label: lab(r), y: r.puttsPerHole })), { title: 'Putts per hole', fmt: v => v.toFixed(2) }));
  page.append(lineChart(t.map(r => ({ label: lab(r), y: r.girPct })), { title: 'Greens in regulation (%)', fmt: v => `${v.toFixed(0)}%`, min: 0, max: 100 }));
  page.append(h('div', { class: 'tablewrap' }, h('table', { class: 'stats trends-t' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Holes'), h('th', {}, 'Strokes'), h('th', {}, 'To par'), h('th', {}, 'Putts/hole'), h('th', {}, 'GIR'))),
    h('tbody', {}, [...t].reverse().map(r => h('tr', {}, h('td', {}, r.date), h('td', {}, r.holes), h('td', {}, r.strokes), h('td', {}, sgn(r.toPar)),
      h('td', {}, r.puttsPerHole == null ? '—' : r.puttsPerHole.toFixed(2)), h('td', {}, r.girPct == null ? '—' : `${r.girPct.toFixed(0)}% (${r.girHoles})`)))))));
}
