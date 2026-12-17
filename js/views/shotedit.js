// Bottom sheet for viewing/editing/deleting one shot. Shared by Play and Analysis.
import { h, sheet, chips, segmented, confirmDialog, toast, fmtDate, fmtYd } from '../ui.js';
import * as M from '../model.js';
import { distYds, targetRelative, pointInPolygon } from '../geom.js';
import { isGIRShot } from '../analytics.js';
import { inGreen, lieOf } from '../holemap.js';

/**
 * opts: { shot, img, hole, players, onChanged(shot|null), onMove(shot) }
 * onMove is called when the user wants to drag the marker; the caller handles it.
 */
export async function openShotSheet({ shot, img, hole, players, onChanged, onMove }) {
  const s = await M.getSettings();
  const draft = { ...shot };
  const pName = id => players.find(p => p.id === id)?.name || '(deleted player)';
  const rel = img ? targetRelative(shot.landing, shot.flag, shot.tee, img) : null;
  const onGreen = img ? inGreen(shot.landing, img) : null;
  const lie = img ? lieOf(shot.landing, img) : null;
  const d2flag = img ? distYds(shot.landing, shot.flag, img) : null;

  const info = h('div', { class: 'kv' },
    kv('Date', fmtDate(shot.createdAt, true)),
    kv('Hole', hole ? `${hole.number}${hole.name ? ' · ' + hole.name : ''} (par ${hole.par})` : '—'),
    kv('Position', shot.source === 'gps' ? 'GPS' : 'Tapped on image'),
    lie ? kv('Finished in', lie[0].toUpperCase() + lie.slice(1)) : null,
    kv('Flag used', shot.flag ? (shot.flagManual ? 'Actual flag (moved by you)' : 'Default: green centre') : 'None set'),
    (() => { const g = isGIRShot(shot, hole?.par, onGreen);
      return g != null ? kv('GIR', g ? 'Yes' : 'No') : kv('On green', onGreen == null ? 'No green outline' : onGreen ? 'Yes' : 'No'); })(),
    kv('To flag', d2flag == null ? 'Needs scale calibration' : fmtYd(d2flag)),
    rel?.lat != null ? kv('Miss', `${fmtYd(rel.lat)} ${rel.lat >= 0 ? 'right' : 'left'}, ${fmtYd(rel.long)} ${rel.long >= 0 ? 'long' : 'short'}`) : null,
  );

  const playerChips = chips(players.filter(p => !p.archived || p.id === shot.playerId).map(p => ({ value: p.id, label: p.name, color: p.color })),
    { selected: draft.playerId, onSelect: v => { draft.playerId = v; } });
  const clubs = [...new Set([...s.clubs, ...(draft.club ? [draft.club] : [])])];
  const clubChips = chips(clubs.map(c => ({ value: c, label: c })), { selected: draft.club, onSelect: v => { draft.club = v; }, className: 'clubs' });
  const typeSeg = segmented(M.SHOT_TYPES.map(t => ({ value: t.id, label: t.label.replace(' shot', '') })), draft.shotType, v => { draft.shotType = v; });
  const qSeg = segmented([{ value: 'good', label: 'Good', cls: 'good' }, { value: 'bad', label: 'Bad', cls: 'bad' }], draft.quality, v => { draft.quality = v; });
  const notes = h('textarea', { class: 'input', rows: 2, placeholder: 'Notes (optional)' });
  notes.value = draft.notes || '';

  const body = h('div', { class: 'stack' }, info,
    h('label', { class: 'lbl' }, 'Player'), playerChips,
    h('label', { class: 'lbl' }, 'Club'), clubChips,
    h('label', { class: 'lbl' }, 'Shot type'), typeSeg,
    h('label', { class: 'lbl' }, 'Quality'), qSeg,
    notes,
    h('div', { class: 'row gap' },
      onMove ? h('button', { class: 'btn', onclick: () => { sh.close(); onMove(shot); } }, '✥ Move marker') : null,
      h('button', { class: 'btn danger', onclick: del }, 'Delete')),
    h('button', { class: 'btn primary big', onclick: save }, 'Save changes'));
  const sh = sheet(`Shot · ${pName(shot.playerId)}`, body);

  async function save() {
    draft.notes = notes.value.trim();
    const rec = await M.saveShot(draft);
    sh.close(); toast('Shot updated'); onChanged?.(rec);
  }
  async function del() {
    const ok = await confirmDialog({ title: 'Delete shot?', message: `Delete this ${draft.club || ''} shot by ${pName(shot.playerId)}? You can undo straight afterwards.`, confirmText: 'Delete', danger: true });
    if (!ok) return;
    await M.deleteShot(shot.id);
    sh.close(); onChanged?.(null);
    toast('Shot deleted', { action: 'Undo', ms: 6000, onAction: async () => { await M.saveShot(shot); onChanged?.(shot); toast('Shot restored'); } });
  }
}

function kv(k, v) { return h('div', { class: 'kv-row' }, h('span', {}, k), h('b', {}, v)); }
