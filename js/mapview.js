// Zoomable/pannable hole image with an SVG overlay.
//
// The image sits in a CSS-transformed "stage". Overlay graphics are drawn in a
// separate, untransformed SVG in *screen* pixels, recomputed from normalised
// image coordinates on every view change. So markers keep a constant on-screen
// size and are always exactly where their normalised coordinates say, at any
// zoom level or screen size.
//
// Gestures: one-finger drag pans, two-finger pinch zooms, a short tap with
// little movement is a "tap" (never fired after a pan or pinch). Items marked
// draggable can be dragged with one finger.

const SVGNS = 'http://www.w3.org/2000/svg';
const TAP_SLOP = 10;      // px of movement allowed for a tap
const TAP_MS = 600;
const DRAG_R = 26;        // touch radius for draggable markers, px
const SEL_R = 16;         // touch radius for selecting shot markers, px

export class MapView {
  /** minZoom: smallest zoom as a fraction of "fit" (below 1 lets you zoom out past the image).
   *  outside: how far beyond the image edge (fraction of its size) taps and drags are accepted. */
  constructor(container, { onTap, onSelect, onDragEnd, onDrag, onViewChange, minZoom = 1, outside = 0 } = {}) {
    this.minZoom = minZoom; this.outside = outside;
    this.el = container;
    this.el.classList.add('mapview');
    this.stage = document.createElement('div');
    this.stage.className = 'map-stage';
    this.img = document.createElement('img');
    this.img.draggable = false;
    this.img.alt = 'Hole image';
    this.ctxImg = document.createElement('img');   // optional surroundings picture, behind the hole picture
    this.ctxImg.className = 'ctx'; this.ctxImg.alt = ''; this.ctxImg.draggable = false; this.ctxImg.hidden = true;
    this.stage.append(this.ctxImg, this.img);
    this.svg = document.createElementNS(SVGNS, 'svg');
    this.svg.classList.add('map-overlay');
    this.el.append(this.stage, this.svg);
    this.cb = { onTap, onSelect, onDragEnd, onDrag, onViewChange };
    this.layers = { shapes: [], items: [] };
    this.iw = 0; this.ih = 0;
    this.s = 1; this.tx = 0; this.ty = 0; this.fit = 1;
    this.pointers = new Map();
    this.g = null;
    this._raf = 0;
    this._bind();
    this.ro = new ResizeObserver(() => this.resetView());
    window.__lastMapView = this; // handy for automated tests / debugging
    this.ro.observe(this.el);
  }

  async setImage(url, width, height) {
    this.iw = width; this.ih = height;
    this.stage.style.width = width + 'px';
    this.stage.style.height = height + 'px';
    await new Promise((res) => {
      this.img.onload = res; this.img.onerror = res;
      this.img.src = url;
      if (this.img.complete && this.img.naturalWidth) res();
    });
    this.resetView();
  }

  /** Surroundings picture covering the normalised rectangle {x0,y0,x1,y1} of the hole image. */
  setContext(url, r) {
    if (!url || !r) { this.ctxImg.hidden = true; this.ctxImg.removeAttribute('src'); return; }
    Object.assign(this.ctxImg.style, { left: r.x0 * 100 + '%', top: r.y0 * 100 + '%', width: (r.x1 - r.x0) * 100 + '%', height: (r.y1 - r.y0) * 100 + '%' });
    if (this.ctxImg.src !== url) this.ctxImg.src = url;
    this.ctxImg.hidden = false;
  }

  /** shapes: [{type:'poly'|'line'|'ellipse-pts', pts:[{x,y}] (norm), cls}]
   *  items:  [{id, x, y (norm), kind, color, label, draggable, hollow, data}] */
  setLayers({ shapes, items }) {
    if (shapes) this.layers.shapes = shapes;
    if (items) this.layers.items = items;
    this.render();
  }

  resetView() {
    const cw = this.el.clientWidth, ch = this.el.clientHeight;
    if (!this.iw || !cw || !ch) return;
    this.fit = Math.min(cw / this.iw, ch / this.ih);
    this.s = this.fit;
    this.tx = (cw - this.iw * this.s) / 2;
    this.ty = (ch - this.ih * this.s) / 2;
    this._apply();
    if (this._fitPts) this.fitPoints(this._fitPts);
  }

  /** Zoom out (never in) so the whole image plus these norm points are visible. */
  fitPoints(pts) {
    this._fitPts = pts;
    const cw = this.el.clientWidth, ch = this.el.clientHeight;
    if (!this.iw || !cw || !ch) return;
    let x0 = 0, y0 = 0, x1 = 1, y1 = 1;
    for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    if (x0 === 0 && y0 === 0 && x1 === 1 && y1 === 1) return;
    const pad = 0.04;
    x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
    const s = Math.max(this.fit * this.minZoom, Math.min(this.fit, cw / ((x1 - x0) * this.iw), ch / ((y1 - y0) * this.ih)));
    this.s = s;
    this.tx = cw / 2 - ((x0 + x1) / 2) * this.iw * s;
    this.ty = ch / 2 - ((y0 + y1) / 2) * this.ih * s;
    this._apply();
  }

  zoomBy(f, cx = this.el.clientWidth / 2, cy = this.el.clientHeight / 2) {
    const ns = Math.min(this.fit * 10, Math.max(this.fit * this.minZoom, this.s * f));
    this.tx = cx - (cx - this.tx) * (ns / this.s);
    this.ty = cy - (cy - this.ty) * (ns / this.s);
    this.s = ns;
    this._apply();
  }

  /** 'photo' | 'map' | 'both': hides the photo for the drawn map. */
  setStyle(style) { this.img.style.opacity = style === 'map' ? '0' : '1'; this.ctxImg.style.opacity = style === 'map' ? '0' : '1'; this.el.classList.toggle('map-bg', style !== 'photo'); }

  _inside(n) { const o = this.outside; return n.x >= -o && n.x <= 1 + o && n.y >= -o && n.y <= 1 + o; }

  get zoom() { return this.s / (this.fit || 1); }

  normToScreen(p) { return { x: this.tx + p.x * this.iw * this.s, y: this.ty + p.y * this.ih * this.s }; }
  screenToNorm(x, y) { return { x: (x - this.tx) / (this.iw * this.s), y: (y - this.ty) / (this.ih * this.s) }; }

  _clamp() {
    const cw = this.el.clientWidth, ch = this.el.clientHeight;
    const w = this.iw * this.s, hh = this.ih * this.s;
    const m = 60; // keep at least this much image on screen
    this.tx = Math.min(cw - m, Math.max(m - w, this.tx));
    this.ty = Math.min(ch - m, Math.max(m - hh, this.ty));
    if (w <= cw) this.tx = Math.min(Math.max(this.tx, 0), cw - w);
    if (hh <= ch) this.ty = Math.min(Math.max(this.ty, 0), ch - hh);
  }

  _apply() {
    this._clamp();
    this.stage.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.s})`;
    if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; this.render(); });
    this.cb.onViewChange?.(this);
  }

  _local(ev) {
    const r = this.el.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  _hit(pt, onlyDraggable) {
    let best = null, bd = onlyDraggable ? DRAG_R : SEL_R;
    for (const it of this.layers.items) {
      if (onlyDraggable && !it.draggable) continue;
      if (!onlyDraggable && !it.selectable) continue;
      const s = this.normToScreen(it);
      const d = Math.hypot(s.x - pt.x, s.y - pt.y);
      if (d <= bd) { bd = d; best = it; }
    }
    return best;
  }

  _bind() {
    const el = this.el;
    el.addEventListener('pointerdown', (ev) => {
      // buttons and panels floating over the map handle their own taps
      if (ev.target !== el && ev.target !== this.svg && !this.stage.contains(ev.target)) return;
      el.setPointerCapture?.(ev.pointerId);
      const p = this._local(ev);
      this.pointers.set(ev.pointerId, p);
      if (this.pointers.size === 1) {
        const drag = this._hit(p, true);
        this.g = drag ? { mode: 'drag', item: drag, start: p, t: Date.now(), off: (() => { const s = this.normToScreen(drag); return { x: s.x - p.x, y: s.y - p.y }; })() }
          : { mode: 'maybeTap', start: p, t: Date.now(), tx: this.tx, ty: this.ty, multi: false };
      } else if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.g = { mode: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: this.s,
          c0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, tx0: this.tx, ty0: this.ty, multi: true };
      }
      ev.preventDefault();
    });
    el.addEventListener('pointermove', (ev) => {
      if (!this.pointers.has(ev.pointerId) || !this.g) return;
      const p = this._local(ev);
      this.pointers.set(ev.pointerId, p);
      const g = this.g;
      if (g.mode === 'drag') {
        const n = this.screenToNorm(p.x + g.off.x, p.y + g.off.y);
        const o = g.item.kind === 'pending' ? this.outside : 0;
        g.item.x = Math.min(1 + o, Math.max(-o, n.x)); g.item.y = Math.min(1 + o, Math.max(-o, n.y));
        g.moved = true;
        this.render();
        this.cb.onDrag?.(g.item);
      } else if (g.mode === 'maybeTap') {
        if (Math.hypot(p.x - g.start.x, p.y - g.start.y) > TAP_SLOP) g.mode = 'pan';
      }
      if (g.mode === 'pan') {
        this.tx = g.tx + (p.x - g.start.x); this.ty = g.ty + (p.y - g.start.y);
        this._apply();
      } else if (g.mode === 'pinch' && this.pointers.size >= 2) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const ns = Math.min(this.fit * 10, Math.max(this.fit * this.minZoom, g.s0 * d / g.d0));
        // keep the image point under the initial centre under the current centre
        const ix = (g.c0.x - g.tx0) / g.s0, iy = (g.c0.y - g.ty0) / g.s0;
        this.s = ns; this.tx = c.x - ix * ns; this.ty = c.y - iy * ns;
        this._apply();
      }
    });
    const end = (ev) => {
      if (!this.pointers.has(ev.pointerId)) return;
      const p = this._local(ev);
      this.pointers.delete(ev.pointerId);
      const g = this.g;
      if (!g) return;
      if (g.mode === 'pinch') {
        if (this.pointers.size === 1) {
          // continue as pan with the remaining finger, never as a tap
          const rest = [...this.pointers.values()][0];
          this.g = { mode: 'pan', start: rest, tx: this.tx, ty: this.ty, multi: true };
        } else if (this.pointers.size === 0) this.g = null;
        return;
      }
      if (this.pointers.size > 0) return;
      this.g = null;
      if (ev.type === 'pointercancel') return;
      if (g.mode === 'drag') {
        if (g.moved) this.cb.onDragEnd?.(g.item);
        else if (g.item.selectable) this.cb.onSelect?.(g.item);
        else if (Date.now() - g.t < TAP_MS) {
          // a quick tap near a draggable point (e.g. tracing small shapes) still counts as a tap
          const n = this.screenToNorm(p.x, p.y);
          if (this._inside(n)) this.cb.onTap?.(n);
        }
        return;
      }
      if (g.mode === 'maybeTap' && !g.multi && Date.now() - g.t < TAP_MS) {
        const hit = this._hit(p, false);
        if (hit) { this.cb.onSelect?.(hit); return; }
        const n = this.screenToNorm(p.x, p.y);
        if (this._inside(n)) this.cb.onTap?.(n);
      }
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const p = this._local(ev);
      this.zoomBy(ev.deltaY < 0 ? 1.15 : 1 / 1.15, p.x, p.y);
    }, { passive: false });
    // iOS Safari: stop native page pinch-zoom over the map
    el.addEventListener('gesturestart', e => e.preventDefault());
  }

  render() {
    const svg = this.svg;
    svg.setAttribute('width', this.el.clientWidth);
    svg.setAttribute('height', this.el.clientHeight);
    const parts = [];
    const S = p => this.normToScreen(p);
    for (const sh0 of this.layers.shapes) {
      const sh = sh0.type === 'rect' ? { ...sh0, type: 'poly', pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] } : sh0;
      if (!sh.pts?.length) continue;
      const pts = sh.pts.map(S).map(q => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' ');
      const st = sh.color ? ` style="stroke:${sh.color}"` : '';
      if (sh.type === 'line') parts.push(`<polyline class="${sh.cls || ''}"${st} points="${pts}"/>`);
      else parts.push(`<polygon class="${sh.cls || ''}"${st} points="${pts}"/>`);
    }
    for (const it of this.layers.items) {
      const q = S(it);
      const x = q.x.toFixed(1), y = q.y.toFixed(1);
      const col = it.color || '#fff';
      const sel = it.selected ? ' sel' : '';
      switch (it.kind) {
        case 'flag':
          parts.push(`<g class="m-flag${it.manual ? ' manual' : ''}${it.draggable ? ' drag' : ''}" transform="translate(${x},${y})">
            ${it.draggable ? '<circle r="22" class="halo"/>' : ''}
            <line x1="0" y1="0" x2="0" y2="-30"/><path d="M0,-30 L18,-24 L0,-18 Z"/><circle r="3.5"/></g>`);
          break;
        case 'tee':
          parts.push(`<g class="m-tee${it.dim ? ' dim' : ''}${it.manual ? ' manual' : ''}" transform="translate(${x},${y})" style="--c:${it.color || '#fff'};--t:${it.textColor || '#000'}">${it.draggable ? '<circle r="22" class="halo"/>' : ''}<rect x="-8" y="-8" width="16" height="16" rx="3"/><text y="4">${it.label || 'T'}</text></g>`);
          break;
        case 'green':
          parts.push(`<g class="m-green" transform="translate(${x},${y})"><circle r="7"/><path d="M-11,0H11M0,-11V11"/></g>`);
          break;
        case 'me': {   // GPS position with its accuracy circle (rPx = radius in image px)
          const r = Math.max(10, (it.rPx || 0) * this.s);
          parts.push(`<g class="m-me" transform="translate(${x},${y})"><circle r="${r.toFixed(1)}" class="acc"/><circle r="8" class="dotme"/></g>`);
          break;
        }
        case 'mean':
          parts.push(`<g class="m-mean" transform="translate(${x},${y})"${it.color ? ` style="--c:${it.color}"` : ''}><path d="M0,-11 L11,0 L0,11 L-11,0 Z"/><circle r="2.5"/></g>`);
          break;
        case 'pending':
          parts.push(`<g class="m-pending" transform="translate(${x},${y})" style="--c:${col}"><circle r="26" class="halo"/><circle r="11" class="ball"/><circle r="2.5" class="ctr"/></g>`);
          break;
        case 'handle':
          parts.push(`<g class="m-handle" transform="translate(${x},${y})"><circle r="20" class="halo"/><circle r="9"/>${it.label ? `<text y="-16">${it.label}</text>` : ''}</g>`);
          break;
        case 'vertex':
          parts.push(`<circle class="m-vertex" cx="${x}" cy="${y}" r="5"/>`);
          break;
        default: { // shot
          const r = it.small ? 6 : 8;
          if (it.hollow) parts.push(`<g class="m-shot bad${sel}" transform="translate(${x},${y})" style="--c:${col}"><circle r="${r}"/><path d="M-4,-4L4,4M4,-4L-4,4"/></g>`);
          else parts.push(`<g class="m-shot${sel}" transform="translate(${x},${y})" style="--c:${col}"><circle r="${r}"/></g>`);
        }
      }
    }
    svg.innerHTML = parts.join('');
  }

  destroy() { this.ro.disconnect(); }
}
