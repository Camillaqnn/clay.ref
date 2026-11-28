/* Clay.ref — quadro de referências infinito (PC + Android) */
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const normDeg = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
const MINZ = 0.02, MAXZ = 40, BG = '#1d1d21';

const stage = $('#stage'), world = $('#world'), overlay = $('#overlay');

/* ================= Banco local (IndexedDB) ================= */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('clayref', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('boards', { keyPath: 'id' });
        d.createObjectStore('blobs', { keyPath: 'id' }).createIndex('board', 'board');
      };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  store(name, mode = 'readonly') { return this.db.transaction(name, mode).objectStore(name); },
  req(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  get(s, k) { return this.req(this.store(s).get(k)); },
  put(s, v) { return this.req(this.store(s, 'readwrite').put(v)); },
  del(s, k) { return this.req(this.store(s, 'readwrite').delete(k)); },
  all(s) { return this.req(this.store(s).getAll()); },
  blobsOf(boardId) { return this.req(this.store('blobs').index('board').getAll(boardId)); },
};

/* ================= Estado ================= */
let board = null;               // {id, name, created, updated, view, items: []}
let sel = new Set();            // ids selecionados
const els = new Map();          // itemId -> elemento
const urls = new Map();         // blobId -> objectURL
const view = { x: 0, y: 0, z: 1 };
let undoStack = [], redoStack = [];
let menuPoint = null;           // ponto da tela onde o menu de contexto abriu

const byId = (id) => board.items.find((i) => i.id === id);
const selected = () => board.items.filter((i) => sel.has(i.id));
const toWorld = (p) => ({ x: (p.x - view.x) / view.z, y: (p.y - view.y) / view.z });
const screenCenter = () => ({ x: innerWidth / 2, y: innerHeight / 2 });
const placePoint = () => { const p = menuPoint || screenCenter(); menuPoint = null; return p; };

/* ================= Desfazer ================= */
const snap = () => JSON.stringify(board.items);
function pushUndo(before) {
  undoStack.push(before);
  if (undoStack.length > 150) undoStack.shift();
  redoStack = [];
}
function undo() {
  if (!undoStack.length) return;
  redoStack.push(snap());
  board.items = JSON.parse(undoStack.pop());
  afterChange();
}
function redo() {
  if (!redoStack.length) return;
  undoStack.push(snap());
  board.items = JSON.parse(redoStack.pop());
  afterChange();
}
function mutate(fn) {
  const before = snap();
  fn();
  if (snap() !== before) { pushUndo(before); afterChange(); }
}
function afterChange() {
  for (const id of [...sel]) if (!byId(id)) sel.delete(id);
  render();
  scheduleSave();
}

/* ================= Geometria ================= */
function aabb(it) {
  const hw = (it.w * it.s) / 2, hh = (it.h * it.s) / 2, c = Math.abs(Math.cos(rad(it.r))), s = Math.abs(Math.sin(rad(it.r)));
  const ex = hw * c + hh * s, ey = hw * s + hh * c;
  return { x0: it.x - ex, y0: it.y - ey, x1: it.x + ex, y1: it.y + ey };
}
function bboxOf(list) {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const it of list) {
    const a = aabb(it);
    b.x0 = Math.min(b.x0, a.x0); b.y0 = Math.min(b.y0, a.y0);
    b.x1 = Math.max(b.x1, a.x1); b.y1 = Math.max(b.y1, a.y1);
  }
  return b;
}
function selBox() {
  const list = selected();
  if (!list.length) return null;
  if (list.length === 1) { const it = list[0]; return { cx: it.x, cy: it.y, w: it.w * it.s, h: it.h * it.s, r: it.r }; }
  const b = bboxOf(list);
  return { cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, w: b.x1 - b.x0, h: b.y1 - b.y0, r: 0 };
}
// aplica escala k + rotação d (graus) em torno de (ox,oy) e depois translada (tx,ty)
function applyT(snap0, ox, oy, k, d, tx = 0, ty = 0) {
  const c = Math.cos(rad(d)), s = Math.sin(rad(d));
  for (const s0 of snap0) {
    const it = byId(s0.id);
    if (!it) continue;
    const vx = (s0.x - ox) * k, vy = (s0.y - oy) * k;
    it.x = ox + vx * c - vy * s + tx;
    it.y = oy + vx * s + vy * c + ty;
    it.s = s0.s * k;
    it.r = normDeg(s0.r + d);
  }
}

/* ================= Renderização ================= */
const srcOf = (it) => (it.blob ? urls.get(it.blob) : it.src) || '';
const itemTransform = (it) =>
  `translate(${it.x - it.w / 2}px,${it.y - it.h / 2}px) rotate(${it.r}deg) scale(${it.fx ? -it.s : it.s},${it.s})`;

function render() { renderItems(); renderView(); updateButtons(); }

function renderItems() {
  const seen = new Set();
  let prev = null;
  for (const it of board.items) {
    let el = els.get(it.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'item';
      el.dataset.id = it.id;
      const img = new Image();
      img.draggable = false;
      img.decoding = 'async';
      img.alt = '';
      img.src = srcOf(it);
      el.appendChild(img);
      els.set(it.id, el);
    }
    el.style.width = it.w + 'px';
    el.style.height = it.h + 'px';
    el.style.transform = itemTransform(it);
    el.classList.toggle('gray', !!it.g);
    const want = prev ? prev.nextSibling : world.firstChild;
    if (want !== el) world.insertBefore(el, want);
    prev = el;
    seen.add(it.id);
  }
  for (const [id, el] of els) if (!seen.has(id)) { el.remove(); els.delete(id); }
  $('#empty').hidden = board.items.length > 0;
}

function renderView() {
  world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.z})`;
  const g = 24 * view.z;
  if (g < 7) stage.style.backgroundSize = '0 0';
  else {
    stage.style.backgroundSize = `${g}px ${g}px`;
    stage.style.backgroundPosition = `${view.x}px ${view.y}px`;
  }
  renderOverlay();
}

function boxEl(b, cls) {
  const el = document.createElement('div');
  el.className = cls;
  const W = b.w * view.z, H = b.h * view.z, sx = b.cx * view.z + view.x, sy = b.cy * view.z + view.y;
  el.style.width = W + 'px';
  el.style.height = H + 'px';
  el.style.transform = `translate(${sx - W / 2}px,${sy - H / 2}px) rotate(${b.r}deg)`;
  return el;
}

function renderOverlay() {
  overlay.textContent = '';
  const list = selected();
  if (list.length > 1) for (const it of list) overlay.appendChild(boxEl({ cx: it.x, cy: it.y, w: it.w * it.s, h: it.h * it.s, r: it.r }, 'outline'));
  const b = selBox();
  if (b) {
    const el = boxEl(b, 'selbox');
    for (const h of ['nw', 'ne', 'sw', 'se', 'rot']) {
      const d = document.createElement('div');
      d.className = 'h h-' + h;
      d.dataset.h = h;
      el.appendChild(d);
    }
    overlay.appendChild(el);
  }
  if (g && g.type === 'marquee' && g.rect) {
    const r = g.rect, m = document.createElement('div');
    m.className = 'marquee';
    m.style.width = (r.x1 - r.x0) * view.z + 'px';
    m.style.height = (r.y1 - r.y0) * view.z + 'px';
    m.style.transform = `translate(${r.x0 * view.z + view.x}px,${r.y0 * view.z + view.y}px)`;
    overlay.appendChild(m);
  }
  $('#selbar').hidden = sel.size === 0;
}

function updateButtons() {
  $$('[data-act="undo"]').forEach((b) => (b.disabled = !undoStack.length));
  $$('[data-act="redo"]').forEach((b) => (b.disabled = !redoStack.length));
}

/* ================= Câmera ================= */
function zoomAt(px, py, f) {
  const z = clamp(view.z * f, MINZ, MAXZ);
  const wx = (px - view.x) / view.z, wy = (py - view.y) / view.z;
  view.z = z;
  view.x = px - wx * z;
  view.y = py - wy * z;
  renderView();
  scheduleSave();
}
let animId = 0;
function animateView(t) {
  const from = { ...view }, start = performance.now(), id = ++animId, dur = 260;
  const step = (now) => {
    if (id !== animId) return;
    const k = Math.min(1, (now - start) / dur), e = 1 - Math.pow(1 - k, 3);
    // interpola o zoom de forma logarítmica para ficar suave
    const z = Math.exp(Math.log(from.z) + (Math.log(t.z) - Math.log(from.z)) * e);
    // mantém o centro do mundo interpolado linearmente
    const c0 = { x: (innerWidth / 2 - from.x) / from.z, y: (innerHeight / 2 - from.y) / from.z };
    const c1 = { x: (innerWidth / 2 - t.x) / t.z, y: (innerHeight / 2 - t.y) / t.z };
    const cx = c0.x + (c1.x - c0.x) * e, cy = c0.y + (c1.y - c0.y) * e;
    view.z = z;
    view.x = innerWidth / 2 - cx * z;
    view.y = innerHeight / 2 - cy * z;
    renderView();
    if (k < 1) requestAnimationFrame(step); else scheduleSave();
  };
  requestAnimationFrame(step);
}
function fit(list) {
  list = list || (sel.size ? selected() : board.items);
  if (!list.length) { animateView({ x: innerWidth / 2, y: innerHeight / 2, z: 1 }); return; }
  const b = bboxOf(list);
  const top = 70, bottom = sel.size ? 76 : 20, pad = 24;
  const W = innerWidth - pad * 2, H = innerHeight - top - bottom - pad * 2;
  const z = clamp(Math.min(W / Math.max(1, b.x1 - b.x0), H / Math.max(1, b.y1 - b.y0)), MINZ, MAXZ);
  const cy = top + pad + H / 2;
  animateView({ z, x: innerWidth / 2 - ((b.x0 + b.x1) / 2) * z, y: cy - ((b.y0 + b.y1) / 2) * z });
}

/* ================= Ponteiro (mouse + toque) ================= */
const ptrs = new Map();
let g = null;            // gesto atual
let space = false;
let lastTap = { t: 0, x: 0, y: 0 };
let lpTimer = 0;

function isDoubleTap(p) {
  const now = performance.now();
  const d = now - lastTap.t < 330 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 30;
  lastTap = d ? { t: 0, x: 0, y: 0 } : { t: now, x: p.x, y: p.y };
  return d;
}

stage.addEventListener('contextmenu', (e) => e.preventDefault());

stage.addEventListener('pointerdown', (e) => {
  closeMenu();
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  try { stage.setPointerCapture(e.pointerId); } catch {}
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size === 2) { startPinch(); return; }
  if (ptrs.size > 2) return;

  animId++; // interrompe animação de câmera
  const p = { x: e.clientX, y: e.clientY };
  const touch = e.pointerType !== 'mouse';
  const h = e.target.dataset && e.target.dataset.h;
  const itemEl = e.target.closest && e.target.closest('.item');
  const shift = e.shiftKey || e.ctrlKey || e.metaKey;
  const base = { id: e.pointerId, start: p, moved: false, touch, button: e.button, before: snap(), shift };

  if (e.button === 1 || e.button === 2 || (space && e.button === 0)) {
    if (e.button === 2 && itemEl && !sel.has(itemEl.dataset.id)) { sel = new Set([itemEl.dataset.id]); renderOverlay(); }
    g = { ...base, type: 'pan', v0: { ...view } };
    stage.classList.add('grabbing');
  } else if (h) {
    g = { ...base, type: h === 'rot' ? 'rotate' : 'scale', h, box: selBox(), snap0: selected().map((i) => ({ ...i })) };
  } else if (itemEl) {
    const id = itemEl.dataset.id, wasSel = sel.has(id);
    if (shift) {
      if (wasSel) { sel.delete(id); renderOverlay(); g = { ...base, type: 'none' }; return; }
      sel.add(id);
    } else if (!wasSel) sel = new Set([id]);
    g = { ...base, type: 'move', itemId: id, wasSel, w0: toWorld(p), snap0: selected().map((i) => ({ ...i })) };
    renderOverlay();
  } else if (touch) {
    g = { ...base, type: 'pan', v0: { ...view } };
  } else {
    g = { ...base, type: 'marquee', w0: toWorld(p), keep: shift ? new Set(sel) : new Set() };
    if (!shift && sel.size) { sel.clear(); renderOverlay(); }
  }

  if (touch) {
    clearTimeout(lpTimer);
    lpTimer = setTimeout(() => {
      if (g && !g.moved && ptrs.size === 1) {
        g = { type: 'none' };
        if (navigator.vibrate) navigator.vibrate(12);
        openContextMenu(p);
      }
    }, 520);
  }
});

stage.addEventListener('pointermove', (e) => {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!g) return;
  if (g.type === 'pinch-view' || g.type === 'pinch-items') { doPinch(); return; }
  if (e.pointerId !== g.id) return;
  const p = { x: e.clientX, y: e.clientY };
  if (!g.moved) {
    if (Math.hypot(p.x - g.start.x, p.y - g.start.y) < (g.touch ? 9 : 3)) return;
    g.moved = true;
    clearTimeout(lpTimer);
  }
  switch (g.type) {
    case 'pan':
      view.x = g.v0.x + p.x - g.start.x;
      view.y = g.v0.y + p.y - g.start.y;
      renderView();
      break;
    case 'move': {
      const w = toWorld(p), dx = w.x - g.w0.x, dy = w.y - g.w0.y;
      for (const s of g.snap0) { const it = byId(s.id); it.x = s.x + dx; it.y = s.y + dy; }
      renderItems(); renderOverlay();
      break;
    }
    case 'scale': {
      const b = g.box, sx = g.h.includes('w') ? -1 : 1, sy = g.h.includes('n') ? -1 : 1;
      const c = Math.cos(rad(b.r)), s = Math.sin(rad(b.r));
      const loc = (lx, ly) => ({ x: b.cx + lx * c - ly * s, y: b.cy + lx * s + ly * c });
      const corner = loc((sx * b.w) / 2, (sy * b.h) / 2), anchor = loc((-sx * b.w) / 2, (-sy * b.h) / 2);
      const dx = corner.x - anchor.x, dy = corner.y - anchor.y, L2 = dx * dx + dy * dy || 1;
      const w = toWorld(p);
      const k = Math.max(0.01, ((w.x - anchor.x) * dx + (w.y - anchor.y) * dy) / L2);
      applyT(g.snap0, anchor.x, anchor.y, k, 0);
      renderItems(); renderOverlay();
      break;
    }
    case 'rotate': {
      const b = g.box, w = toWorld(p), w0 = toWorld(g.start);
      let d = deg(Math.atan2(w.y - b.cy, w.x - b.cx) - Math.atan2(w0.y - b.cy, w0.x - b.cx));
      const r0 = g.snap0.length === 1 ? g.snap0[0].r : 0;
      let nr = r0 + d;
      if (e.shiftKey) nr = Math.round(nr / 15) * 15;
      else { const m = Math.round(nr / 90) * 90; if (Math.abs(nr - m) < 4) nr = m; }
      d = nr - r0;
      applyT(g.snap0, b.cx, b.cy, 1, d);
      renderItems(); renderOverlay();
      break;
    }
    case 'marquee': {
      const w = toWorld(p);
      g.rect = { x0: Math.min(g.w0.x, w.x), y0: Math.min(g.w0.y, w.y), x1: Math.max(g.w0.x, w.x), y1: Math.max(g.w0.y, w.y) };
      sel = new Set(g.keep);
      for (const it of board.items) {
        const a = aabb(it);
        if (a.x1 > g.rect.x0 && a.x0 < g.rect.x1 && a.y1 > g.rect.y0 && a.y0 < g.rect.y1) sel.add(it.id);
      }
      renderOverlay();
      break;
    }
  }
});

function endPointer(e) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  clearTimeout(lpTimer);
  stage.classList.remove('grabbing');
  if (!g) return;
  if (g.type === 'pinch-view' || g.type === 'pinch-items' || g.type === 'none') {
    if (g.type !== 'none') commit(g);
    g = ptrs.size ? { type: 'none' } : null;
    if (g === null) renderOverlay();
    return;
  }
  if (e.pointerId !== g.id) return;
  const cur = g;
  g = null;
  const p = { x: e.clientX, y: e.clientY };
  const cancelled = e.type === 'pointercancel';

  if (cur.type === 'pan') {
    if (!cur.moved && !cancelled) {
      if (cur.button === 2) openContextMenu(p);
      else if (cur.touch) {
        if (isDoubleTap(p)) fit(board.items);
        else if (sel.size) { sel.clear(); renderOverlay(); }
      }
    }
    scheduleSave();
  } else if (cur.type === 'move') {
    if (!cur.moved && !cancelled) {
      if (!cur.shift && cur.wasSel && sel.size > 1) { sel = new Set([cur.itemId]); renderOverlay(); }
      if (isDoubleTap(p)) { const it = byId(cur.itemId); if (it) fit([it]); }
    }
  } else if (cur.type === 'marquee') {
    if (!cur.moved && isDoubleTap(p)) fit(board.items);
  }
  commit(cur);
  renderOverlay();
}
stage.addEventListener('pointerup', endPointer);
stage.addEventListener('pointercancel', endPointer);

function commit(cur) {
  if (cur.before && snap() !== cur.before) { pushUndo(cur.before); scheduleSave(); updateButtons(); }
}

function startPinch() {
  clearTimeout(lpTimer);
  const [a, b] = [...ptrs.values()];
  const prev = g;
  const onSel = prev && prev.type === 'move' && sel.size > 0;
  g = {
    type: onSel ? 'pinch-items' : 'pinch-view',
    before: prev && prev.before ? prev.before : snap(),
    a0: { ...a }, b0: { ...b }, v0: { ...view },
    snap0: onSel ? selected().map((i) => ({ ...i })) : null,
  };
  if (!onSel && prev && prev.type === 'move' && prev.snap0) {
    // o primeiro dedo tinha começado a arrastar algo: desfaz esse início
    for (const s of prev.snap0) { const it = byId(s.id); if (it) Object.assign(it, s); }
    renderItems();
  }
}
function doPinch() {
  const [a, b] = [...ptrs.values()];
  if (!a || !b) return;
  const d0 = Math.hypot(g.b0.x - g.a0.x, g.b0.y - g.a0.y) || 1, d1 = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const k = d1 / d0;
  const m0 = { x: (g.a0.x + g.b0.x) / 2, y: (g.a0.y + g.b0.y) / 2 }, m1 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (g.type === 'pinch-view') {
    const z = clamp(g.v0.z * k, MINZ, MAXZ);
    const wx = (m0.x - g.v0.x) / g.v0.z, wy = (m0.y - g.v0.y) / g.v0.z;
    view.z = z; view.x = m1.x - wx * z; view.y = m1.y - wy * z;
    renderView();
  } else {
    let ang = normDeg(deg(Math.atan2(b.y - a.y, b.x - a.x) - Math.atan2(g.b0.y - g.a0.y, g.b0.x - g.a0.x)));
    const dz = 12; // zona morta para não girar sem querer ao redimensionar
    ang = Math.abs(ang) < dz ? 0 : ang - Math.sign(ang) * dz;
    const w0 = toWorld(m0), w1 = toWorld(m1);
    applyT(g.snap0, w0.x, w0.y, k, ang, w1.x - w0.x, w1.y - w0.y);
    renderItems(); renderOverlay();
  }
}

stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
  zoomAt(e.clientX, e.clientY, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0018)));
}, { passive: false });

addEventListener('resize', () => renderOverlay());

/* ================= Adicionar imagens ================= */
function loadImg(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}
async function prepare(blob) {
  const u = URL.createObjectURL(blob);
  try {
    const img = await loadImg(u);
    let w = img.naturalWidth || 512, h = img.naturalHeight || 512;
    const M = 4096;
    if (Math.max(w, h) > M && blob.type !== 'image/gif') {
      const k = M / Math.max(w, h), c = document.createElement('canvas');
      c.width = Math.round(w * k); c.height = Math.round(h * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const out = await new Promise((r) => c.toBlob(r, blob.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.92));
      if (out) { blob = out; w = c.width; h = c.height; }
    }
    return { blob, w, h };
  } finally { URL.revokeObjectURL(u); }
}
async function storeBlob(blob, boardId = board.id) {
  const pr = await prepare(blob), id = uid();
  await DB.put('blobs', { id, board: boardId, blob: pr.blob });
  urls.set(id, URL.createObjectURL(pr.blob));
  return { id: uid(), blob: id, w: pr.w, h: pr.h };
}
let persisted = false;
function askPersist() {
  if (persisted) return;
  persisted = true;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

async function addBlobs(blobs, p) {
  if (!blobs.length) return;
  askPersist();
  const before = snap(), added = [];
  let fail = 0;
  if (blobs.length > 2) toast(`Adicionando ${blobs.length} imagens…`);
  for (const b of blobs) {
    try { added.push(await storeBlob(b)); } catch { fail++; }
  }
  if (fail) toast(fail === 1 ? 'Uma imagem não pôde ser aberta' : `${fail} imagens não puderam ser abertas`);
  if (added.length) placeNew(added, p, before);
}

const findUrls = (t) => (t || '').match(/https?:\/\/[^\s"'<>]+|data:image\/[^\s"'<>]+/g) || [];

async function addUrls(list, p) {
  const before = snap(), added = [];
  for (const u of list.slice(0, 40)) {
    try {
      const r = await fetch(u, { mode: 'cors' });
      if (!r.ok) throw 0;
      const b = await r.blob();
      if (!b.type.startsWith('image/')) throw 0;
      added.push(await storeBlob(b));
    } catch {
      try {
        const img = await loadImg(u);
        added.push({ id: uid(), src: u, w: img.naturalWidth || 512, h: img.naturalHeight || 512 });
      } catch {}
    }
  }
  if (!added.length) { toast('Não consegui carregar a imagem desse link'); return; }
  placeNew(added, p, before);
}

function placeNew(added, p, before) {
  const maxW = (innerWidth * 0.5) / view.z, maxH = (innerHeight * 0.5) / view.z, gap = 16 / view.z;
  const c = toWorld(p);
  for (const a of added) { a.s = Math.min(1 / view.z, maxW / a.w, maxH / a.h); a.r = 0; a.fx = false; a.g = false; }
  if (added.length > 3) {
    for (const a of added) { a.s = Math.min(a.s, (maxH * 0.6) / a.h); a.x = c.x; a.y = c.y; }
    pack(added);
    const b = bboxOf(added), dx = c.x - (b.x0 + b.x1) / 2, dy = c.y - (b.y0 + b.y1) / 2;
    for (const a of added) { a.x += dx; a.y += dy; }
  } else {
    let total = gap * (added.length - 1);
    for (const a of added) total += a.w * a.s;
    let x = c.x - total / 2;
    for (const a of added) { a.x = x + (a.w * a.s) / 2; a.y = c.y; x += a.w * a.s + gap; }
  }
  board.items.push(...added);
  sel = new Set(added.map((a) => a.id));
  pushUndo(before);
  afterChange();
  if (added.length > 3) fit(added);
}

function importDataTransfer(dt, p) {
  const files = [...(dt.files || [])];
  const boardFile = files.find((f) => /\.clayref$/i.test(f.name));
  if (boardFile) return importBoardFile(boardFile);
  let imgs = files.filter((f) => f.type.startsWith('image/'));
  if (!imgs.length && dt.items) {
    for (const it of dt.items) if (it.kind === 'file' && it.type.startsWith('image/')) { const f = it.getAsFile(); if (f) imgs.push(f); }
  }
  if (imgs.length) return addBlobs(imgs, p);
  let list = [];
  const html = dt.getData('text/html');
  if (html) list = [...html.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1].replace(/&amp;/g, '&'));
  if (!list.length) list = findUrls(dt.getData('text/uri-list') || dt.getData('text/plain'));
  if (list.length) return addUrls(list, p);
}

document.addEventListener('paste', (e) => {
  if (isTyping() || !e.clipboardData) return;
  e.preventDefault();
  importDataTransfer(e.clipboardData, placePoint());
});
addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
addEventListener('drop', (e) => {
  e.preventDefault();
  importDataTransfer(e.dataTransfer, { x: e.clientX, y: e.clientY });
});

async function pasteFromClipboard() {
  const p = placePoint();
  try {
    if (navigator.clipboard && navigator.clipboard.read) {
      const items = await navigator.clipboard.read(), blobs = [];
      for (const ci of items) {
        const t = ci.types.find((t) => t.startsWith('image/'));
        if (t) blobs.push(await ci.getType(t));
      }
      if (blobs.length) return addBlobs(blobs, p);
    }
    const txt = await navigator.clipboard.readText();
    const list = findUrls(txt);
    if (list.length) return addUrls(list, p);
    toast('Nenhuma imagem na área de transferência');
  } catch {
    toast('Sem acesso à área de transferência — use Ctrl+V');
  }
}

$('#fileImg').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  addBlobs(files.filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$/i.test(f.name)), placePoint());
});

/* ================= Ações ================= */
function pack(list) {
  if (!list.length) return;
  const start = bboxOf(list);
  const dims = list.map((it) => { const a = aabb(it); return { it, W: a.x1 - a.x0, H: a.y1 - a.y0 }; });
  const avgH = dims.reduce((s, d) => s + d.H, 0) / dims.length, gap = avgH * 0.04;
  const area = dims.reduce((s, d) => s + (d.W + gap) * (d.H + gap), 0);
  const rowW = Math.max(Math.max(...dims.map((d) => d.W)), Math.sqrt(area * (innerWidth / innerHeight)) * 1.05);
  dims.sort((a, b) => b.H - a.H);
  let x = 0, y = 0, rowH = 0;
  for (const d of dims) {
    if (x > 0 && x + d.W > rowW) { x = 0; y += rowH + gap; rowH = 0; }
    d.it.x = start.x0 + x + d.W / 2;
    d.it.y = start.y0 + y + d.H / 2;
    x += d.W + gap;
    rowH = Math.max(rowH, d.H);
  }
}

function needSel() { if (!sel.size) { toast('Selecione uma imagem primeiro'); return false; } return true; }

const A = {
  boards: { label: 'Boards', icon: 'M12 3 2 8l10 5 10-5-10-5zM2 16l10 5 10-5M2 12l10 5 10-5', run: openBoards },
  undo: { label: 'Desfazer', key: 'Ctrl+Z', icon: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-4', run: undo },
  redo: { label: 'Refazer', key: 'Ctrl+Shift+Z', icon: 'M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h4', run: redo },
  fit: { label: 'Enquadrar', key: 'F', icon: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', run: () => fit() },
  add: { label: 'Adicionar imagens', icon: 'M12 5v14M5 12h14', run: () => $('#fileImg').click() },
  paste: { label: 'Colar', key: 'Ctrl+V', icon: 'M9 3h6v3H9zM9 4.5H6.5A1.5 1.5 0 0 0 5 6v13.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H15', run: pasteFromClipboard },
  more: { label: 'Mais opções', icon: 'M5 12h.01M12 12h.01M19 12h.01', run: (btn) => openMoreMenu(btn) },
  arrange: { label: 'Organizar em grade', key: 'P', icon: 'M4 4h7v7H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 13h7v7H4z', run: arrange },
  selectAll: { label: 'Selecionar tudo', key: 'Ctrl+A', icon: 'M4 8V4h4M16 4h4v4M4 16v4h4M20 16v4h-4M9 9h6v6H9z', run: () => { sel = new Set(board.items.map((i) => i.id)); renderOverlay(); } },
  flip: { label: 'Espelhar', key: 'H', icon: 'M12 3v18M9 7 3 17h6zM15 7l6 10h-6z', run: () => needSel() && mutate(() => selected().forEach((i) => (i.fx = !i.fx))) },
  gray: { label: 'Preto e branco', key: 'G', icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18M12 8h5M12 12h7M12 16h5', run: () => { if (!needSel()) return; const on = !selected().every((i) => i.g); mutate(() => selected().forEach((i) => (i.g = on))); } },
  front: { label: 'Trazer para frente', key: ']', icon: 'M8 8h12v12H8zM16 8V4H4v12h4', run: () => needSel() && mutate(() => { const s = selected(); board.items = [...board.items.filter((i) => !sel.has(i.id)), ...s]; }) },
  back: { label: 'Enviar para trás', key: '[', icon: 'M4 4h12v12H4zM20 8v12H8v-4', run: () => needSel() && mutate(() => { const s = selected(); board.items = [...s, ...board.items.filter((i) => !sel.has(i.id))]; }) },
  equalize: { label: 'Igualar altura', icon: 'M6 4v16M18 4v16M3 4h6M3 20h6M15 4h6M15 20h6', run: equalize },
  resetRot: { label: 'Zerar rotação e espelho', icon: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5', run: () => needSel() && mutate(() => selected().forEach((i) => { i.r = 0; i.fx = false; })) },
  duplicate: { label: 'Duplicar', key: 'Ctrl+D', icon: 'M8 8h12v12H8zM16 8V4H4v12h4M14 11v6M11 14h6', run: duplicate },
  copy: { label: 'Copiar imagem', key: 'Ctrl+C', icon: 'M9 3h6v3H9zM9 4.5H6.5A1.5 1.5 0 0 0 5 6v13.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H15M9 14l2 2 4-4', run: copyImage },
  exportPng: { label: 'Exportar PNG', icon: 'M12 4v11M7 10l5 5 5-5M4 20h16', run: exportPng },
  delete: { label: 'Excluir', key: 'Del', danger: true, icon: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3', run: () => needSel() && mutate(() => { board.items = board.items.filter((i) => !sel.has(i.id)); sel.clear(); }) },
  saveFile: { label: 'Salvar arquivo .clayref', key: 'Ctrl+S', icon: 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6', run: saveFile },
  openFile: { label: 'Abrir arquivo .clayref', key: 'Ctrl+O', icon: 'M4 6h6l2 2h8v11H4zM12 11v6M9 14l3-3 3 3', run: () => $('#fileBoard').click() },
  fullscreen: { label: 'Tela cheia', icon: 'M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5', run: toggleFullscreen },
  help: { label: 'Atalhos e gestos', key: '?', icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.2 9.3a3 3 0 0 1 5.7 1c0 2-2.9 2.6-2.9 4M12 17.5h.01', run: () => openDialog('#helpDlg') },
};
const icon = (d) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;

for (const b of $$('[data-act]')) {
  const a = A[b.dataset.act];
  if (!a) continue;
  if (b.dataset.act === 'boards') b.insertAdjacentHTML('afterbegin', icon(a.icon));
  else b.innerHTML = icon(a.icon);
  b.title = a.label + (a.key ? ` (${a.key})` : '');
  b.setAttribute('aria-label', a.label);
  b.addEventListener('click', () => a.run(b));
}
if (!window.ClipboardItem) $$('[data-act="copy"]').forEach((b) => b.remove());

function arrange() {
  const list = sel.size > 1 ? selected() : board.items;
  if (!list.length) return;
  mutate(() => pack(list));
  fit(list);
}
function equalize() {
  if (!needSel()) return;
  const list = selected();
  const target = list.reduce((s, i) => s + i.h * i.s, 0) / list.length;
  mutate(() => list.forEach((i) => (i.s = target / i.h)));
}
function duplicate() {
  if (!needSel()) return;
  mutate(() => {
    const off = 24 / view.z;
    const copies = selected().map((i) => ({ ...i, id: uid(), x: i.x + off, y: i.y + off }));
    board.items.push(...copies);
    sel = new Set(copies.map((c) => c.id));
  });
}
function nudge(dx, dy) {
  if (!sel.size) return;
  mutate(() => selected().forEach((i) => { i.x += dx / view.z; i.y += dy / view.z; }));
}

function imgOf(it) { const el = els.get(it.id); const img = el && el.querySelector('img'); return img && img.complete && img.naturalWidth ? img : null; }

async function copyImage() {
  if (sel.size !== 1) { toast('Selecione uma imagem para copiar'); return; }
  const it = selected()[0], img = imgOf(it);
  if (!img) return;
  try {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toast('Imagem copiada');
  } catch { toast('Não foi possível copiar essa imagem'); }
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const safeName = (s) => (s || 'board').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'board';

async function exportPng() {
  const list = sel.size ? selected() : board.items;
  if (!list.length) { toast('Nada para exportar'); return; }
  const b = bboxOf(list), bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  let f = Math.max(...list.map((i) => 1 / i.s));
  f = Math.min(f, 6000 / Math.max(bw, bh), Math.sqrt(24e6 / (bw * bh)));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bw * f));
  c.height = Math.max(1, Math.round(bh * f));
  const ctx = c.getContext('2d');
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, c.width, c.height);
  const ids = new Set(list.map((i) => i.id));
  for (const it of board.items) {
    if (!ids.has(it.id)) continue;
    const img = imgOf(it);
    if (!img) continue;
    ctx.save();
    ctx.translate((it.x - b.x0) * f, (it.y - b.y0) * f);
    ctx.rotate(rad(it.r));
    ctx.scale((it.fx ? -1 : 1) * it.s * f, it.s * f);
    ctx.filter = it.g ? 'grayscale(1)' : 'none';
    ctx.drawImage(img, -it.w / 2, -it.h / 2, it.w, it.h);
    ctx.restore();
  }
  try {
    const blob = await new Promise((r, j) => { try { c.toBlob(r, 'image/png'); } catch (e) { j(e); } });
    if (!blob) throw 0;
    download(blob, safeName(board.name) + '.png');
  } catch {
    toast('Não foi possível exportar (alguma imagem veio de um link que bloqueia isso)');
  }
}

function blobToDataURL(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
}
async function saveFile() {
  await saveNow();
  toast('Preparando arquivo…');
  const images = {};
  for (const it of board.items) {
    if (it.blob && !images[it.blob]) {
      const rec = await DB.get('blobs', it.blob);
      if (rec) images[it.blob] = await blobToDataURL(rec.blob);
    }
  }
  const data = { app: 'clay.ref', version: 1, name: board.name, view: board.view, items: board.items, images };
  download(new Blob([JSON.stringify(data)], { type: 'application/json' }), safeName(board.name) + '.clayref');
}
async function importBoardFile(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'clay.ref') throw 0;
    await saveNow();
    toast('Importando board…');
    const b = newBoardObj(data.name || 'Importado');
    const map = {};
    for (const [oldId, dataUrl] of Object.entries(data.images || {})) {
      const blob = await (await fetch(dataUrl)).blob();
      const id = uid();
      await DB.put('blobs', { id, board: b.id, blob });
      map[oldId] = id;
    }
    b.items = (data.items || [])
      .map((it) => ({ ...it, id: uid(), blob: it.blob ? map[it.blob] : undefined }))
      .filter((it) => it.blob || it.src);
    await DB.put('boards', b);
    await openBoard(b.id);
    fit(board.items);
    toast(`Board “${b.name}” importado`);
  } catch {
    toast('Arquivo inválido');
  }
}
$('#fileBoard').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) { closeDialogs(); importBoardFile(f); }
});

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => toast('Tela cheia indisponível aqui'));
}

/* ================= Menus ================= */
const menu = $('#menu');
function showMenu(list, x, y, alignRight = false) {
  menu.textContent = '';
  for (const key of list) {
    if (key === '-') { menu.appendChild(document.createElement('hr')); continue; }
    const a = A[key];
    if (!a || (key === 'copy' && !window.ClipboardItem)) continue;
    const b = document.createElement('button');
    b.innerHTML = icon(a.icon) + `<span>${a.label}</span>` + (a.key ? `<kbd>${a.key}</kbd>` : '');
    if (a.danger) b.className = 'danger';
    b.addEventListener('click', () => { closeMenu(false); a.run(b); });
    menu.appendChild(b);
  }
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  if (alignRight) x -= r.width;
  menu.style.left = clamp(x, 8, innerWidth - r.width - 8) + 'px';
  menu.style.top = clamp(y, 8, innerHeight - r.height - 8) + 'px';
}
function closeMenu(resetPoint = true) {
  if (menu.hidden) return;
  menu.hidden = true;
  if (resetPoint) menuPoint = null;
}
function openContextMenu(p) {
  menuPoint = p;
  const list = sel.size
    ? ['flip', 'gray', 'front', 'back', 'equalize', 'resetRot', '-', 'duplicate', 'copy', 'exportPng', '-', 'arrange', 'fit', '-', 'delete']
    : ['add', 'paste', '-', 'fit', 'arrange', 'selectAll', '-', 'exportPng'];
  showMenu(list, p.x, p.y);
}
function openMoreMenu(btn) {
  if (!menu.hidden) { closeMenu(); return; }
  const r = btn.getBoundingClientRect();
  showMenu(['arrange', 'selectAll', '-', 'exportPng', 'saveFile', 'openFile', '-', 'fullscreen', 'help'], r.right, r.bottom + 6, true);
}
document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && !e.target.closest('[data-act="more"]')) closeMenu(); }, true);

/* ================= Diálogos / boards ================= */
function openDialog(s) { closeMenu(); const d = $(s); if (!d.open) d.showModal(); }
function closeDialogs() { $$('dialog[open]').forEach((d) => d.close()); }
for (const d of $$('dialog')) {
  d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
}

const newBoardObj = (name) => ({ id: uid(), name, created: Date.now(), updated: Date.now(), view: null, items: [] });

async function openBoards() {
  await saveNow();
  const list = (await DB.all('boards')).sort((a, b) => b.updated - a.updated);
  const box = $('#boardList');
  box.textContent = '';
  for (const b of list) {
    const row = document.createElement('div');
    row.className = 'board-row' + (b.id === board.id ? ' current' : '');
    const n = b.items.length, date = new Date(b.updated).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
    row.innerHTML = `<button class="open"><span class="name"></span><span class="meta">${n} ${n === 1 ? 'imagem' : 'imagens'} · ${date}</span></button>
      <button class="icon-btn" data-r title="Renomear">${icon('M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4')}</button>
      <button class="icon-btn" data-d title="Excluir">${icon(A.delete.icon)}</button>`;
    $('.name', row).textContent = b.name;
    $('.open', row).addEventListener('click', async () => { closeDialogs(); if (b.id !== board.id) await openBoard(b.id); });
    $('[data-r]', row).addEventListener('click', async () => {
      const name = prompt('Nome do board', b.name);
      if (!name || !name.trim()) return;
      if (b.id === board.id) { board.name = name.trim(); await saveNow(); $('#boardName').textContent = board.name; }
      else { b.name = name.trim(); await DB.put('boards', b); }
      openBoards();
    });
    $('[data-d]', row).addEventListener('click', async () => {
      if (!confirm(`Excluir o board “${b.name}” e todas as imagens dele? Isso não pode ser desfeito.`)) return;
      for (const r of await DB.blobsOf(b.id)) await DB.del('blobs', r.id);
      await DB.del('boards', b.id);
      if (b.id === board.id) {
        board = null;
        const rest = (await DB.all('boards')).sort((a, c) => c.updated - a.updated);
        let next = rest[0];
        if (!next) { next = newBoardObj('Meu board'); await DB.put('boards', next); }
        await openBoard(next.id);
      }
      openBoards();
    });
    box.appendChild(row);
  }
  openDialog('#boardsDlg');
}
$('#newBoard').addEventListener('click', async () => {
  const name = prompt('Nome do novo board', 'Novo board');
  if (name === null) return;
  await saveNow();
  const b = newBoardObj(name.trim() || 'Novo board');
  await DB.put('boards', b);
  closeDialogs();
  await openBoard(b.id);
});
$('#importBoard').addEventListener('click', () => $('#fileBoard').click());

async function openBoard(id) {
  if (board) await saveNow();
  for (const u of urls.values()) URL.revokeObjectURL(u);
  urls.clear();
  els.clear();
  world.textContent = '';
  board = await DB.get('boards', id);
  const used = new Set(board.items.map((i) => i.blob).filter(Boolean));
  for (const r of await DB.blobsOf(id)) {
    if (used.has(r.id)) urls.set(r.id, URL.createObjectURL(r.blob));
    else DB.del('blobs', r.id); // limpa imagens que não são mais usadas
  }
  sel = new Set();
  undoStack = []; redoStack = [];
  try { localStorage.setItem('clayref.last', id); } catch {}
  $('#boardName').textContent = board.name;
  document.title = board.name + ' — Clay.ref';
  if (board.view) Object.assign(view, board.view);
  else Object.assign(view, { x: innerWidth / 2, y: innerHeight / 2, z: 1 });
  render();
  if (!board.view && board.items.length) fit(board.items);
}

/* ================= Salvamento ================= */
let saveT = 0;
function scheduleSave() { clearTimeout(saveT); saveT = setTimeout(saveNow, 400); }
async function saveNow() {
  clearTimeout(saveT);
  if (!board) return;
  board.view = { ...view };
  board.updated = Date.now();
  try { await DB.put('boards', board); } catch { toast('Erro ao salvar — o armazenamento pode estar cheio'); }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });
addEventListener('pagehide', () => saveNow());

/* ================= Teclado ================= */
const isTyping = () => { const a = document.activeElement; return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable); };
addEventListener('keydown', (e) => {
  if (isTyping() || $('dialog[open]')) return;
  const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
  if (e.code === 'Space') { if (!space) { space = true; stage.classList.add('grab'); } e.preventDefault(); return; }
  let handled = true;
  if (mod && k === 'z') e.shiftKey ? redo() : undo();
  else if (mod && k === 'y') redo();
  else if (mod && k === 'a') A.selectAll.run();
  else if (mod && k === 'd') duplicate();
  else if (mod && k === 'c') { if (sel.size === 1 && window.ClipboardItem) copyImage(); else handled = false; }
  else if (mod && k === 's') saveFile();
  else if (mod && k === 'o') $('#fileBoard').click();
  else if (mod) handled = false;
  else if (k === 'delete' || k === 'backspace') A.delete.run();
  else if (k === 'escape') { closeMenu(); sel.clear(); renderOverlay(); }
  else if (k === 'f') fit();
  else if (k === 'h') A.flip.run();
  else if (k === 'g') A.gray.run();
  else if (k === 'p') arrange();
  else if (k === ']') A.front.run();
  else if (k === '[') A.back.run();
  else if (k === '?') A.help.run();
  else if (k === '+' || k === '=') zoomAt(innerWidth / 2, innerHeight / 2, 1.25);
  else if (k === '-') zoomAt(innerWidth / 2, innerHeight / 2, 0.8);
  else if (k === '1') zoomAt(innerWidth / 2, innerHeight / 2, 1 / view.z);
  else if (k.startsWith('arrow')) {
    const d = e.shiftKey ? 10 : 1;
    nudge(k === 'arrowleft' ? -d : k === 'arrowright' ? d : 0, k === 'arrowup' ? -d : k === 'arrowdown' ? d : 0);
  } else handled = false;
  if (handled) e.preventDefault();
});
addEventListener('keyup', (e) => { if (e.code === 'Space') { space = false; stage.classList.remove('grab'); } });
addEventListener('blur', () => { space = false; stage.classList.remove('grab'); });

/* ================= Toast ================= */
let toastT = 0;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ================= Compartilhar (Android) ================= */
async function handleShare() {
  const u = new URL(location.href);
  if (!u.searchParams.has('share')) return;
  history.replaceState(null, '', u.pathname);
  if (!('caches' in window)) return;
  const cache = await caches.open('clayref-share');
  const blobs = [], texts = [];
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    if (res) { if (/\/__shared\/text-/.test(req.url)) texts.push(await res.text()); else blobs.push(await res.blob()); }
    await cache.delete(req);
  }
  if (blobs.length) await addBlobs(blobs, screenCenter());
  const links = texts.flatMap(findUrls);
  if (links.length) await addUrls(links, screenCenter());
}

/* ================= Início ================= */
(async function init() {
  try {
    await DB.open();
  } catch {
    toast('Seu navegador bloqueou o armazenamento local');
    return;
  }
  const boards = await DB.all('boards');
  let last = null;
  try { last = localStorage.getItem('clayref.last'); } catch {}
  let b = boards.find((x) => x.id === last) || boards.sort((a, c) => c.updated - a.updated)[0];
  if (!b) { b = newBoardObj('Meu board'); await DB.put('boards', b); }
  await openBoard(b.id);
  await handleShare();
  // PC: abrir arquivos .clayref com duplo clique (app instalado)
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      for (const h of params.files || []) importBoardFile(await h.getFile());
    });
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
