// Small SVG charts for the Analysis tab. One series, one axis per chart; a table sits beside each.
import { h } from './ui.js';

const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function niceStep(span, target = 5) {
  const raw = span / target, p = 10 ** Math.floor(Math.log10(raw || 1)), f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

// tap or hover on a mark shows its value in the line under the chart
function wrapChart(title, svg, hint) {
  const tip = h('div', { class: 'chart-tip muted' }, hint);
  const box = h('div', { class: 'chart' }, h('h3', {}, title));
  const holder = h('div', {}); holder.innerHTML = svg;
  const show = e => { const t = e.target.closest('[data-tip]'); if (t) { tip.textContent = t.dataset.tip; tip.classList.remove('muted'); } };
  holder.addEventListener('pointerover', show);
  holder.addEventListener('pointerdown', show);
  box.append(holder, tip);
  return box;
}

/** rows: [{label, values:[number], mean}] — a dot per shot, a dark tick at the mean (labelled). */
export function stripChart(rows, { title = '', unit = '' } = {}) {
  const all = rows.flatMap(r => r.values);
  let lo = Math.min(...all), hi = Math.max(...all);
  const step = niceStep(Math.max(hi - lo, 10));
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  if (hi === lo) hi = lo + step;
  const W = 340, L = 90, Rm = 12, rowH = 30, T = 8, H = T + rows.length * rowH + 22;
  const X = v => L + ((v - lo) / (hi - lo)) * (W - L - Rm);
  const p = [];
  for (let v = lo; v <= hi + 1e-9; v += step) p.push(`<line x1="${X(v)}" y1="${T}" x2="${X(v)}" y2="${H - 20}" class="grid"/><text x="${X(v)}" y="${H - 6}" class="ax" text-anchor="middle">${+v.toFixed(1)}</text>`);
  rows.forEach((r, i) => {
    const cy = T + i * rowH + rowH / 2;
    p.push(`<text x="${L - 30}" y="${cy + 4}" class="lbl" text-anchor="end">${esc(r.label)}</text>`);
    r.values.forEach((v, j) => {
      const jitter = r.values.length > 1 ? ((j * 7) % 9 - 4) : 0;   // small fixed vertical offset to separate overlaps
      p.push(`<circle cx="${X(v).toFixed(1)}" cy="${(cy + jitter).toFixed(1)}" r="4.5" class="sdot"/>`);
    });
    const tip = `${r.label}: average ${r.mean.toFixed(0)} ${unit}, ${r.values.length} shot${r.values.length === 1 ? '' : 's'}, range ${Math.min(...r.values).toFixed(0)}–${Math.max(...r.values).toFixed(0)}`;
    p.push(`<line x1="${X(r.mean).toFixed(1)}" y1="${cy - 10}" x2="${X(r.mean).toFixed(1)}" y2="${cy + 10}" class="mtick"/>`);
    p.push(`<text x="${L - 4}" y="${cy + 4}" class="mlab" text-anchor="end">${r.mean.toFixed(0)}</text>`);
    p.push(`<rect x="0" y="${cy - rowH / 2}" width="${W}" height="${rowH}" class="hit" data-tip="${esc(tip)}"/>`);
  });
  const svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${p.join('')}</svg>`;
  return wrapChart(title, svg, 'Each dot is one shot; the dark tick and the number on the left are the average. Tap a row for details.');
}

/** points: [{label, y}] in order; y may be null (gap). opts: {fmt, zero, min, max, integer} */
export function lineChart(points, { title = '', fmt = v => String(v), zero = false, min = null, max = null, integer = false } = {}) {
  const ys = points.map(p => p.y).filter(v => v != null);
  if (!ys.length) return wrapChart(title, '<svg viewBox="0 0 340 40"><text x="170" y="24" class="ax" text-anchor="middle">No data yet</text></svg>', '');
  let lo = min ?? Math.min(...ys, zero ? 0 : Infinity), hi = max ?? Math.max(...ys, zero ? 0 : -Infinity);
  if (hi - lo < (integer ? 2 : 0.5)) { const c = (hi + lo) / 2, half = integer ? 1 : 0.25; lo = min ?? c - half; hi = max ?? c + half; }
  let step = niceStep(hi - lo, 4); if (integer) step = Math.max(1, Math.round(step));
  if (min == null) lo = Math.floor(lo / step) * step;
  if (max == null) hi = Math.ceil(hi / step) * step;
  const W = 340, L = 40, Rm = 14, T = 10, H = 150, B = 24;
  const n = points.length;
  const X = i => n === 1 ? (L + W - Rm) / 2 : L + (i / (n - 1)) * (W - L - Rm);
  const Y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const p = [];
  for (let v = lo; v <= hi + 1e-9; v += step) p.push(`<line x1="${L}" y1="${Y(v)}" x2="${W - Rm}" y2="${Y(v)}" class="grid"/><text x="${L - 6}" y="${Y(v) + 4}" class="ax" text-anchor="end">${esc(fmt(+v.toFixed(2)))}</text>`);
  if (zero && lo < 0 && hi > 0) p.push(`<line x1="${L}" y1="${Y(0)}" x2="${W - Rm}" y2="${Y(0)}" class="zero"/>`);
  const every = Math.max(1, Math.ceil(n / 6));
  points.forEach((q, i) => { if (i % every === 0 || i === n - 1) p.push(`<text x="${X(i)}" y="${H - 6}" class="ax" text-anchor="middle">${esc(q.label)}</text>`); });
  // line segments only between consecutive rounds that both have a value
  let d = '';
  points.forEach((q, i) => { if (q.y == null) return; d += `${d && points[i - 1]?.y != null ? 'L' : 'M'}${X(i).toFixed(1)},${Y(q.y).toFixed(1)}`; });
  if (d) p.push(`<path d="${d}" class="ln"/>`);
  points.forEach((q, i) => {
    if (q.y == null) return;
    p.push(`<circle cx="${X(i).toFixed(1)}" cy="${Y(q.y).toFixed(1)}" r="4.5" class="pt"/>`);
    p.push(`<circle cx="${X(i).toFixed(1)}" cy="${Y(q.y).toFixed(1)}" r="16" class="hit" data-tip="${esc(`${q.label}: ${fmt(q.y)}`)}"/>`);
  });
  const last = [...points].reverse().find(q => q.y != null);
  const li = points.lastIndexOf(last);
  p.push(`<text x="${Math.min(X(li), W - Rm - 2)}" y="${Y(last.y) - 9 < T + 4 ? Y(last.y) + 18 : Y(last.y) - 9}" class="mlab" text-anchor="${n === 1 ? 'middle' : 'end'}">${esc(fmt(last.y))}</text>`);
  const svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${p.join('')}</svg>`;
  return wrapChart(title, svg, 'Tap a point for its value. Latest round is labelled.');
}
