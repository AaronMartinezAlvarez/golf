// Small DOM helpers: element builder, toasts, bottom sheets, confirm dialogs.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);

let toastTimer = null;
export function toast(msg, { action, onAction, ms = 3500, kind = '' } = {}) {
  const host = $('#toast');
  host.replaceChildren(h('div', { class: 'toast ' + kind }, h('span', {}, msg),
    action ? h('button', { class: 'toast-btn', onclick: () => { hide(); onAction?.(); } }, action) : null));
  host.classList.add('show');
  clearTimeout(toastTimer);
  const hide = () => host.classList.remove('show');
  toastTimer = setTimeout(hide, ms);
}

/** Bottom sheet. Returns {close, el}. onClose fires once. */
export function sheet(title, body, { onClose, full = false } = {}) {
  const host = $('#sheets');
  const backdrop = h('div', { class: 'backdrop' });
  const panel = h('div', { class: 'sheet' + (full ? ' full' : ''), role: 'dialog' },
    h('div', { class: 'sheet-head' }, h('h2', {}, title),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => close() }, '✕')),
    h('div', { class: 'sheet-body' }, body));
  let closed = false;
  function close() {
    if (closed) return; closed = true;
    panel.classList.remove('open'); backdrop.classList.remove('open');
    setTimeout(() => { panel.remove(); backdrop.remove(); }, 200);
    onClose?.();
  }
  // ignore the 'ghost click' a touch tap generates just after the sheet opens
  const openedAt = Date.now();
  backdrop.addEventListener('click', () => { if (Date.now() - openedAt > 450) close(); });
  host.append(backdrop, panel);
  requestAnimationFrame(() => { panel.classList.add('open'); backdrop.classList.add('open'); });
  return { close, el: panel };
}

export function confirmDialog({ title, message, confirmText = 'OK', cancelText = 'Cancel', danger = false, requireText = null }) {
  return new Promise(resolve => {
    let done = false;
    const input = requireText ? h('input', { class: 'input', placeholder: `Type ${requireText}`, autocapitalize: 'characters' }) : null;
    const ok = h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => {
      if (requireText && input.value.trim().toUpperCase() !== requireText) { input.classList.add('bad'); return; }
      finish(true);
    } }, confirmText);
    const body = h('div', { class: 'stack' },
      h('p', { class: 'msg' }, message),
      requireText ? h('p', { class: 'muted' }, `To confirm, type ${requireText} below.`) : null, input,
      h('div', { class: 'row gap' }, h('button', { class: 'btn', onclick: () => finish(false) }, cancelText), ok));
    const s = sheet(title, body, { onClose: () => finish(false) });
    function finish(v) { if (done) return; done = true; s.close(); resolve(v); }
  });
}

export function fmtDate(iso, withTime = false) {
  if (!iso) return '';
  const d = new Date(iso);
  const opts = { day: 'numeric', month: 'short', year: 'numeric' };
  if (withTime) Object.assign(opts, { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleString(undefined, opts);
}

export const fmtYd = v => (v == null || !Number.isFinite(v) ? '—' : `${Math.abs(v).toFixed(1)} yd`);

export function chips(items, { selected, onSelect, multi = false, className = '' }) {
  const wrap = h('div', { class: 'chips ' + className });
  const sel = new Set(multi ? selected : [selected]);
  const render = () => {
    wrap.replaceChildren(...items.map(it => h('button', {
      class: 'chip' + (sel.has(it.value) ? ' on' : ''), type: 'button',
      onclick: () => {
        if (multi) { sel.has(it.value) ? sel.delete(it.value) : sel.add(it.value); onSelect?.([...sel]); }
        else { sel.clear(); sel.add(it.value); onSelect?.(it.value); }
        render();
      },
    }, it.color ? h('i', { class: 'dot', style: { '--c': it.color } }) : null, it.label)));
  };
  render();
  wrap.setSelected = v => { sel.clear(); (multi ? v : [v]).forEach(x => sel.add(x)); render(); };
  return wrap;
}

export function segmented(options, value, onChange) {
  const wrap = h('div', { class: 'seg' });
  const render = () => wrap.replaceChildren(...options.map(o => h('button', {
    type: 'button', class: (o.value === value ? 'on ' : '') + (o.cls || ''),
    onclick: () => { value = o.value; render(); onChange(o.value); },
  }, o.label)));
  render();
  wrap.set = v => { value = v; render(); };
  return wrap;
}

export function stepper(value, { min = 0, max = 20, onChange, placeholder = '–', startAt = null }) {
  const out = h('span', { class: 'step-val' });
  const render = () => { out.textContent = value == null ? placeholder : value; };
  const set = v => { value = v; render(); onChange(value); };
  render();
  return h('div', { class: 'stepper' },
    h('button', { type: 'button', class: 'step-btn', 'aria-label': 'minus', onclick: () => {
      if (value == null) return; set(value - 1 < min ? null : value - 1);
    } }, '−'),
    out,
    h('button', { type: 'button', class: 'step-btn', 'aria-label': 'plus', onclick: () => {
      set(value == null ? (startAt ?? min) : Math.min(max, value + 1));
    } }, '+'));
}
