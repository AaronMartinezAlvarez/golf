// Settings tab: players, clubs, backup/restore, CSV export, storage info.
import { h, sheet, toast, confirmDialog, fmtDate } from '../ui.js';
import * as M from '../model.js';
import * as B from '../backup.js';
import * as db from '../db.js';
import { APP_VERSION } from '../app.js';

export async function renderSettings(root) {
  const [s, players] = await Promise.all([M.getSettings(), M.listPlayers({ includeArchived: true })]);
  const page = h('div', { class: 'page' }, h('h1', {}, 'Settings'));
  root.replaceChildren(page);

  // players
  page.append(h('h2', {}, 'Players'));
  const list = h('div', { class: 'list' });
  for (const p of players) list.append(h('button', { class: 'list-item' + (p.archived ? ' archived' : ''), onclick: () => editPlayer(p) },
    h('div', { class: 'row gap center' }, h('i', { class: 'dot big', style: { '--c': p.color } }), h('b', {}, p.name),
      p.id === s.mainPlayerId ? h('span', { class: 'badge' }, 'Main player') : null, p.archived ? h('span', { class: 'badge' }, 'Archived') : null), h('span', {}, '›')));
  page.append(list, h('button', { class: 'btn primary', onclick: () => editPlayer(null) }, '+ Add player'),
    h('p', { class: 'muted small' }, 'The main player (you, on this phone) is selected automatically and gets club suggestions.'));

  function editPlayer(p) {
    const isNew = !p;
    p = p ? { ...p } : { name: '', color: M.PLAYER_COLORS[players.length % M.PLAYER_COLORS.length], notes: '' };
    const name = h('input', { class: 'input', value: p.name, placeholder: 'Name', autocapitalize: 'words' });
    const notes = h('textarea', { class: 'input', rows: 2, placeholder: 'Notes (optional)' }); notes.value = p.notes || '';
    const sw = h('div', { class: 'swatches' });
    const drawSw = () => sw.replaceChildren(...M.PLAYER_COLORS.map(c => h('button', { class: 'swatch' + (c === p.color ? ' on' : ''), style: { background: c }, 'aria-label': c, onclick: () => { p.color = c; drawSw(); } })));
    drawSw();
    const main = h('input', { type: 'checkbox', checked: isNew ? !s.mainPlayerId : p.id === s.mainPlayerId });
    const sh = sheet(isNew ? 'New player' : 'Edit player', h('div', { class: 'stack' }, name, h('label', { class: 'lbl' }, 'Colour'), sw, notes,
      h('label', { class: 'check' }, main, ' This is me (main player on this phone)'),
      h('button', { class: 'btn primary big', onclick: async () => {
        if (!name.value.trim()) { name.classList.add('bad'); return; }
        const rec = await M.savePlayer({ ...p, name: name.value, notes: notes.value });
        if (main.checked) await M.saveSettings({ mainPlayerId: rec.id });
        else if (s.mainPlayerId === rec.id) await M.saveSettings({ mainPlayerId: null });
        sh.close(); renderSettings(root);
      } }, 'Save'),
      !isNew ? h('button', { class: 'btn', onclick: async () => {
        await M.savePlayer({ ...p, archived: !p.archived }); sh.close(); renderSettings(root);
      } }, p.archived ? 'Restore player' : 'Archive player (hide, keep history)') : null,
      !isNew ? h('button', { class: 'btn danger', onclick: async () => {
        if (await M.playerHasData(p.id)) return toast('This player has rounds or shots. Archive instead so history is kept.', { kind: 'warn', ms: 5000 });
        if (!(await confirmDialog({ title: 'Delete player?', message: `Delete ${p.name}? They have no recorded data.`, confirmText: 'Delete', danger: true }))) return;
        await M.deletePlayer(p.id); sh.close(); renderSettings(root);
      } }, 'Delete player') : null));
    if (isNew) setTimeout(() => name.focus(), 250);
  }

  // clubs
  page.append(h('h2', {}, 'Clubs'), h('div', { class: 'chips' }, s.clubs.map(c => h('span', { class: 'chip static' }, c))),
    h('div', { class: 'row gap' }, h('button', { class: 'btn small', onclick: editClubs }, 'Edit clubs'),
      h('button', { class: 'btn small', onclick: async () => { await M.saveSettings({ clubs: [...M.DEFAULT_CLUBS] }); renderSettings(root); } }, 'Reset to default')));
  function editClubs() {
    const ta = h('textarea', { class: 'input', rows: 12 }); ta.value = s.clubs.join('\n');
    const sh = sheet('Clubs', h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'One club per line, in the order shown during play. Shots already recorded keep their club label.'), ta,
      h('button', { class: 'btn primary big', onclick: async () => {
        const clubs = [...new Set(ta.value.split('\n').map(x => x.trim()).filter(Boolean))];
        if (!clubs.length) return toast('Keep at least one club', { kind: 'warn' });
        await M.saveSettings({ clubs }); sh.close(); renderSettings(root);
      } }, 'Save')));
  }

  // data
  const est = navigator.storage?.estimate ? await navigator.storage.estimate().catch(() => null) : null;
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted().catch(() => null) : null;
  const daysSince = s.lastBackupAt ? Math.floor((Date.now() - Date.parse(s.lastBackupAt)) / 864e5) : null;
  page.append(h('h2', {}, 'Your data'),
    h('div', { class: 'card stack' },
      h('p', {}, h('b', {}, 'Data lives only on this phone, inside this app. '), 'Deleting the app from the home screen, clearing Safari website data, or losing the phone will lose it. Export a backup regularly and keep it in iCloud Drive / Files or email it to yourself.'),
      h('p', { class: 'muted small' }, `Last backup: ${s.lastBackupAt ? fmtDate(s.lastBackupAt, true) + ` (${daysSince} days ago)` : 'never'}`
        + (est ? ` · Using about ${(est.usage / 1048576).toFixed(1)} MB` : '') + (persisted != null ? ` · Persistent storage: ${persisted ? 'yes' : 'not granted'}` : '')),
      h('button', { class: 'btn primary big', onclick: async (e) => {
        e.target.disabled = true; e.target.textContent = 'Preparing backup…';
        try {
          const r = await B.exportBackupFile();
          if (r.res !== 'cancelled') toast(`Backup ready (${(r.size / 1048576).toFixed(1)} MB, ${r.summary.shots} shots). Choose "Save to Files".`, { ms: 6000 });
        } catch (err) { toast('Backup failed: ' + err.message, { kind: 'warn', ms: 6000 }); }
        renderSettings(root);
      } }, 'Export full backup'),
      h('button', { class: 'btn big', onclick: importBackup }, 'Restore from backup…'),
      h('button', { class: 'btn big', onclick: async () => {
        try { const r = await B.exportCSVFile(); if (r.res !== 'cancelled') toast(`CSV with ${r.count} shots ready`); }
        catch (err) { toast('Export failed: ' + err.message, { kind: 'warn' }); }
      } }, 'Export shots as CSV')));

  function importBackup() {
    const fi = h('input', { type: 'file', accept: '.json,application/json', class: 'hidden' });
    document.body.append(fi);
    fi.onchange = async () => {
      const f = fi.files[0]; fi.remove(); if (!f) return;
      let obj;
      try { obj = JSON.parse(await f.text()); B.validateBackup(obj); }
      catch (e) { return toast(e instanceof SyntaxError ? 'That file is not a valid backup (could not read JSON).' : e.message, { kind: 'warn', ms: 6000 }); }
      const sm = B.summarize(obj);
      const go = async mode => {
        const ok = await confirmDialog({ title: mode === 'replace' ? 'Replace all data?' : 'Merge backup?', danger: mode === 'replace', requireText: mode === 'replace' ? 'REPLACE' : null,
          message: mode === 'replace' ? 'Everything currently in the app will be replaced by the backup. If unsure, export a backup of the current data first.'
            : 'Records from the backup are added. Records with the same ID are overwritten by the backup version. This phone\'s settings are kept.',
          confirmText: mode === 'replace' ? 'Replace' : 'Merge' });
        if (!ok) return;
        try { await B.restoreBackup(obj, mode); sh.close(); toast('Backup restored'); renderSettings(root); }
        catch (e) { toast('Restore failed, nothing was changed: ' + e.message, { kind: 'warn', ms: 8000 }); }
      };
      const sh = sheet('Restore backup', h('div', { class: 'stack' },
        h('p', {}, `Backup from ${fmtDate(sm.exportedAt, true)}`),
        h('p', { class: 'muted' }, `${sm.courses} courses · ${sm.holes} holes · ${sm.images} images · ${sm.players} players · ${sm.rounds} rounds · ${sm.shots} shots · ${sm.scores} scores`),
        h('button', { class: 'btn danger big', onclick: () => go('replace') }, 'Replace everything (new phone / full restore)'),
        h('button', { class: 'btn big', onclick: () => go('merge') }, 'Merge into current data')));
    };
    fi.click();
  }

  page.append(h('h2', {}, 'Danger zone'), h('button', { class: 'btn danger', onclick: async () => {
    if (!(await confirmDialog({ title: 'Erase ALL data?', message: 'Deletes every course, image, player, round, shot and score on this phone. This cannot be undone unless you have a backup.', confirmText: 'Erase everything', danger: true, requireText: 'ERASE' }))) return;
    await db.batch(db.STORES.map(store => ({ store, clear: true })));
    M.invalidateCache(); toast('All data erased'); renderSettings(root);
  } }, 'Erase all data'));

  page.append(h('p', { class: 'muted small center-text', style: { marginTop: '2rem' } }, `Golf Shot Tracker v${APP_VERSION} · works offline · no account`));
}
