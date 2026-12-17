// App shell: router, tab bar, service worker, storage persistence.
import * as M from './model.js';
import { openDB } from './db.js';
import { h, toast } from './ui.js';
import { renderPlay, renderRound } from './views/play.js';
import { renderCourses, renderCourse, renderHole } from './views/courses.js';
import { renderAnalysis } from './views/analysis.js';
import { renderSettings } from './views/settings.js';

export const APP_VERSION = '1.4.0';

const routes = [
  [/^#\/play$/, 'play', (r) => renderPlay(r)],
  [/^#\/round\/(.+)$/, 'play', (r, id) => renderRound(r, id)],
  [/^#\/courses$/, 'courses', (r) => renderCourses(r)],
  [/^#\/course\/(.+)$/, 'courses', (r, id) => renderCourse(r, id)],
  [/^#\/hole\/(.+)$/, 'courses', (r, id) => renderHole(r, id)],
  [/^#\/analysis$/, 'analysis', (r) => renderAnalysis(r)],
  [/^#\/settings$/, 'settings', (r) => renderSettings(r)],
];

export function navigate(hash, force = false) {
  if (location.hash === hash && force) route();
  else location.hash = hash;
}

let routing = 0;
async function route() {
  const my = ++routing;
  const hash = location.hash || '#/play';
  const view = document.getElementById('view');
  document.querySelectorAll('#sheets > *').forEach(x => x.remove());
  for (const [re, tab, fn] of routes) {
    const m = hash.match(re);
    if (!m) continue;
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.tab === tab));
    view.className = hash === '#/play' ? 'view-play' : '';
    const fresh = h('div', { class: 'view-inner' });
    try {
      await fn(fresh, ...m.slice(1).map(decodeURIComponent));
    } catch (e) {
      console.error(e);
      fresh.replaceChildren(h('div', { class: 'page' }, h('h2', {}, 'Something went wrong'), h('p', {}, e.message || String(e)),
        h('p', { class: 'muted' }, 'Your saved data is not affected. Try another tab or reopen the app.')));
    }
    if (my === routing) view.replaceChildren(fresh);
    view.scrollTop = 0;
    return;
  }
  location.replace('#/play');
}

async function boot() {
  try {
    await openDB();
    await M.migrate();
  } catch (e) {
    document.getElementById('view').replaceChildren(h('div', { class: 'page' }, h('h2', {}, 'Storage unavailable'),
      h('p', {}, e.message || String(e)), h('p', { class: 'muted' }, 'Private Browsing blocks storage. Open the app normally from the home screen.')));
    return;
  }
  window.addEventListener('hashchange', route);
  await route();

  // Ask the browser not to evict our data (honoured by some browsers; silently ignored elsewhere)
  if (navigator.storage?.persist) navigator.storage.persisted().then(p => p || navigator.storage.persist()).catch(() => {});

  // Gentle backup reminder
  const s = await M.getSettings();
  const shots = (await M.allShots()).length;
  const days = s.lastBackupAt ? (Date.now() - Date.parse(s.lastBackupAt)) / 864e5 : Infinity;
  if (shots >= 10 && days > 14) setTimeout(() => toast(s.lastBackupAt ? `Last backup ${Math.floor(days)} days ago` : 'You have not made a backup yet', { action: 'Back up', ms: 7000, onAction: () => navigate('#/settings') }), 1500);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller)
            toast('App update ready', { action: 'Update', ms: 20000, onAction: () => w.postMessage('skipWaiting') });
        });
      });
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
    } catch (e) { console.warn('SW registration failed', e); }
  }
}

boot();
