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
const EMBED = (() => { try { return window.self !== window.top; } catch { return true; } })();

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
const previews = new Map();     // blobId -> objectURL da versão leve (até 1024 px)
const PREV = 1024;
const view = { x: 0, y: 0, z: 1 };
let undoStack = [], redoStack = [];
let menuPoint = null;           // ponto da tela onde o menu de contexto abriu
let multi = false;              // modo "selecionar várias" (toque soma à seleção)
let crop = null;                // recorte em andamento: {id, rect:{x,y,w,h} em px da imagem}
let editingId = null;           // nota de texto em edição
let picking = false;            // conta-gotas ativo
let clip = null;                // itens copiados (para colar em qualquer board)
try { clip = JSON.parse(localStorage.getItem('clayref.clip') || 'null'); } catch {}

const byId = (id) => board.items.find((i) => i.id === id);
const selected = () => board.items.filter((i) => sel.has(i.id));
const toWorld = (p) => ({ x: (p.x - view.x) / view.z, y: (p.y - view.y) / view.z });
const screenCenter = () => ({ x: innerWidth / 2, y: innerHeight / 2 });
const placePoint = () => { const p = menuPoint || screenCenter(); menuPoint = null; return p; };

/* ================= Grupos e bloqueio ================= */
// it.gid: id do grupo (itens com o mesmo gid são selecionados e movidos juntos)
// it.lk: item bloqueado (não é selecionado nem movido no board)
let lockTarget = null;          // item bloqueado sob o clique direito / dedo
const isLocked = (it) => !!(it && it.lk);
function groupOf(id) {
  const it = byId(id);
  if (!it || !it.gid) return [id];
  return board.items.filter((i) => i.gid === it.gid && !i.lk).map((i) => i.id);
}
function withGroups(ids) {
  const out = new Set();
  for (const id of ids) for (const m of groupOf(id)) out.add(m);
  return out;
}
function oneGroup() {
  const l = selected();
  return l.length > 1 && !!l[0].gid && l.every((i) => i.gid === l[0].gid);
}
// cópias ganham grupos novos (não entram no grupo do original)
function remapGroups(list) {
  const m = {};
  for (const i of list) if (i.gid) i.gid = m[i.gid] || (m[i.gid] = uid());
}
function groupSel() {
  if (ro()) { roToast(); return; }
  if (sel.size < 2) { toast('Selecione dois ou mais itens para agrupar'); return; }
  if (oneGroup()) { toast('Esses itens já estão agrupados'); return; }
  const gid = uid();
  mutate(() => selected().forEach((i) => { i.gid = gid; }));
  toast('Itens agrupados — agora eles se movem juntos');
}
function ungroupSel() {
  if (ro()) { roToast(); return; }
  const l = selected().filter((i) => i.gid);
  if (!l.length) { toast('Nada agrupado na seleção'); return; }
  mutate(() => l.forEach((i) => { delete i.gid; }));
  toast('Grupo desfeito');
}
function lockSel() {
  if (ro()) { roToast(); return; }
  if (!needSel()) return;
  const n = sel.size;
  mutate(() => { selected().forEach((i) => { i.lk = true; }); sel.clear(); });
  toast(`${n === 1 ? 'Item bloqueado' : n + ' itens bloqueados'}. Para desbloquear, clique com o botão direito ou segure o dedo nele.`, { label: 'Desfazer', run: undo });
}
function unlockTarget() {
  const it = lockTarget && byId(lockTarget);
  lockTarget = null;
  if (!it) return;
  const ids = it.gid ? board.items.filter((i) => i.gid === it.gid).map((i) => i.id) : [it.id];
  mutate(() => { ids.forEach((id) => { delete byId(id).lk; }); sel = new Set(ids); });
}
function unlockAll() {
  const l = board.items.filter((i) => i.lk);
  if (!l.length) { toast('Nenhum item bloqueado'); return; }
  mutate(() => { l.forEach((i) => { delete i.lk; }); sel = new Set(l.map((i) => i.id)); });
  toast(l.length === 1 ? '1 item desbloqueado' : `${l.length} itens desbloqueados`);
}
// item sob o ponteiro; itens bloqueados são atravessados até o que estiver por baixo
function hitAt(e) {
  const t = e.target.closest && e.target.closest('.item');
  if (!t) return { el: null, lockedId: null };
  const it = byId(t.dataset.id);
  if (!isLocked(it)) return { el: t, lockedId: null };
  for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
    if (!el.classList || !el.classList.contains('item')) continue;
    const o = byId(el.dataset.id);
    if (o && !o.lk) return { el, lockedId: it.id };
  }
  return { el: null, lockedId: it.id };
}

/* ================= Desfazer ================= */
const snap = () => JSON.stringify(board.items);
function pushUndo(before) {
  undoStack.push(before);
  if (undoStack.length > 150) undoStack.shift();
  redoStack = [];
}
function undo() {
  if (ro()) return;
  crop = null;
  if (!undoStack.length) { render(); return; }
  redoStack.push(snap());
  board.items = JSON.parse(undoStack.pop());
  afterChange();
}
function redo() {
  if (ro()) return;
  crop = null;
  if (!redoStack.length) { render(); return; }
  undoStack.push(snap());
  board.items = JSON.parse(redoStack.pop());
  afterChange();
}
const roToast = () => toast('Este board é só para visualização');
function mutate(fn) {
  if (ro()) { roToast(); return; }
  const before = snap();
  fn();
  if (snap() !== before) { pushUndo(before); afterChange(); }
}
function afterChange() {
  for (const id of [...sel]) if (!byId(id) || byId(id).lk) sel.delete(id);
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
  `translate(${it.x - it.w / 2}px,${it.y - it.h / 2}px) rotate(${it.r}deg) scale(${it.fx ? -it.s : it.s},${it.fy ? -it.s : it.s})`;
const isNote = (it) => it.type === 'text';
const NOTE_FONT = 24, NOTE_PAD = 10;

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
      if (isNote(it)) {
        el.classList.add('note');
        const t = document.createElement('div');
        t.className = 'note-text';
        el.appendChild(t);
      } else {
        const img = new Image();
        img.draggable = false;
        img.decoding = 'async';
        img.alt = '';
        el.appendChild(img);
      }
      els.set(it.id, el);
    }
    el.style.opacity = it.o != null ? it.o : '';
    el.classList.toggle('locked', !!it.lk);
    if (isNote(it)) {
      const want = prev ? prev.nextSibling : world.firstChild;
      if (want !== el) world.insertBefore(el, want);
      prev = el;
      // a altura da nota acompanha o texto
      const t = el.firstChild;
      if (editingId !== it.id && t.textContent !== it.text) t.textContent = it.text;
      el.style.width = it.w + 'px';
      el.style.height = 'auto';
      const mh = el.offsetHeight;
      if (mh && Math.abs(mh - it.h) > 0.5) it.h = mh;
      el.style.transform = itemTransform(it);
      seen.add(it.id);
      continue;
    }
    // durante o recorte a imagem aparece inteira
    const d = crop && crop.id === it.id ? cropDisplay(it) : it;
    const n = natOf(d), img = el.firstChild;
    el.style.width = d.w + 'px';
    el.style.height = d.h + 'px';
    el.style.transform = itemTransform(d);
    img.style.left = -n.cx + 'px';
    img.style.top = -n.cy + 'px';
    img.style.width = n.nw + 'px';
    img.style.height = n.nh + 'px';
    applySrc(it, img);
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
  scheduleSrc();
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
  if (crop) {
    const it = byId(crop.id);
    if (it) {
      const el = boxEl(cropBox(it, crop.rect), 'cropbox');
      for (const h of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
        const d = document.createElement('div');
        d.className = 'h ch-' + h;
        d.dataset.ch = h;
        el.appendChild(d);
      }
      overlay.appendChild(el);
    }
    $('#selbar').hidden = true;
    $('#cropbar').hidden = false;
    return;
  }
  $('#cropbar').hidden = true;
  const list = selected();
  if (list.length > 1) for (const it of list) overlay.appendChild(boxEl({ cx: it.x, cy: it.y, w: it.w * it.s, h: it.h * it.s, r: it.r }, 'outline'));
  // moldura tracejada de cada grupo quando a seleção tem mais coisas além dele
  const gids = new Map();
  for (const it of list) if (it.gid) { if (!gids.has(it.gid)) gids.set(it.gid, []); gids.get(it.gid).push(it); }
  for (const members of gids.values()) {
    if (members.length === list.length) continue;
    const gb = bboxOf(members), pad = 4 / view.z;
    overlay.appendChild(boxEl({ cx: (gb.x0 + gb.x1) / 2, cy: (gb.y0 + gb.y1) / 2, w: gb.x1 - gb.x0 + pad * 2, h: gb.y1 - gb.y0 + pad * 2, r: 0 }, 'groupbox'));
  }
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
  if (g && (g.type === 'move' || g.type === 'scale') && g.guides) {
    if (g.guides.x != null) {
      const l = document.createElement('div');
      l.className = 'guide gx';
      l.style.transform = `translateX(${g.guides.x * view.z + view.x}px)`;
      overlay.appendChild(l);
    }
    if (g.guides.y != null) {
      const l = document.createElement('div');
      l.className = 'guide gy';
      l.style.transform = `translateY(${g.guides.y * view.z + view.y}px)`;
      overlay.appendChild(l);
    }
  }
  // selo nas imagens que só estão vinculadas a um site
  for (const it of board.items) {
    if (!isLinked(it)) continue;
    const a = aabb(it), bd = document.createElement('div');
    bd.className = 'link-badge';
    bd.title = 'Imagem vinculada a um site: some sem internet e não entra no PNG';
    bd.innerHTML = icon(LINK_ICON);
    bd.style.transform = `translate(${a.x0 * view.z + view.x + 6}px,${a.y0 * view.z + view.y + 6}px)`;
    overlay.appendChild(bd);
  }
  // selo de cadeado nos itens bloqueados
  for (const it of board.items) {
    if (!it.lk) continue;
    const a = aabb(it), bd = document.createElement('div');
    bd.className = 'link-badge lock-badge';
    bd.innerHTML = icon('M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3');
    bd.style.transform = `translate(${a.x1 * view.z + view.x - 30}px,${a.y0 * view.z + view.y + 6}px)`;
    overlay.appendChild(bd);
  }
  $('#selbar').hidden = sel.size === 0 && !multi;
  $$('[data-act="multi"]').forEach((b) => b.classList.toggle('on', multi));
  const grouped = oneGroup();
  $$('[data-act="groupToggle"]').forEach((b) => {
    b.classList.toggle('on', grouped);
    b.title = grouped ? 'Desagrupar (Ctrl+Shift+G)' : 'Agrupar (Ctrl+G)';
    b.setAttribute('aria-label', grouped ? 'Desagrupar' : 'Agrupar');
  });
}
const LINK_ICON = 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1';

/* ================= Recorte ================= */
const natOf = (it) => ({ nw: it.nw || it.w, nh: it.nh || it.h, cx: it.cx || 0, cy: it.cy || 0 });
// item mostrado com a imagem inteira (centro no centro da imagem original)
function cropDisplay(it) {
  const n = natOf(it), f = it.fx ? -1 : 1, fv = it.fy ? -1 : 1;
  const lx = f * it.s * (n.nw / 2 - (n.cx + it.w / 2)), ly = fv * it.s * (n.nh / 2 - (n.cy + it.h / 2));
  const c = Math.cos(rad(it.r)), s = Math.sin(rad(it.r));
  return { ...it, x: it.x + lx * c - ly * s, y: it.y + lx * s + ly * c, w: n.nw, h: n.nh, nw: n.nw, nh: n.nh, cx: 0, cy: 0 };
}
// retângulo em px da imagem -> caixa no mundo
function cropBox(it, r) {
  const full = cropDisplay(it), f = it.fx ? -1 : 1, fv = it.fy ? -1 : 1;
  const lx = f * it.s * (r.x + r.w / 2 - full.w / 2), ly = fv * it.s * (r.y + r.h / 2 - full.h / 2);
  const c = Math.cos(rad(it.r)), s = Math.sin(rad(it.r));
  return { cx: full.x + lx * c - ly * s, cy: full.y + lx * s + ly * c, w: r.w * it.s, h: r.h * it.s, r: it.r };
}
// ponto do mundo -> px da imagem original
function toImage(it, wp) {
  const full = cropDisplay(it), dx = wp.x - full.x, dy = wp.y - full.y;
  const c = Math.cos(rad(-it.r)), s = Math.sin(rad(-it.r));
  let lx = (dx * c - dy * s) / it.s;
  let ly = (dx * s + dy * c) / it.s;
  if (it.fx) lx = -lx;
  if (it.fy) ly = -ly;
  return { x: lx + full.w / 2, y: ly + full.h / 2 };
}
function startCrop() {
  if (ro()) return;
  if (sel.size !== 1 || isNote(selected()[0])) { toast('Selecione uma imagem para recortar'); return; }
  const it = selected()[0], n = natOf(it);
  crop = { id: it.id, rect: { x: n.cx, y: n.cy, w: it.w, h: it.h } };
  closeMenu();
  render();
}
function endCrop(apply) {
  if (!crop) return;
  const it = byId(crop.id), r = crop.rect;
  crop = null;
  if (apply && it) {
    const n = natOf(it), b = cropBox(it, r);
    mutate(() => Object.assign(it, { nw: n.nw, nh: n.nh, cx: r.x, cy: r.y, w: r.w, h: r.h, x: b.cx, y: b.cy }));
  }
  render();
}
function resetCrop() {
  if (!crop) return;
  const n = natOf(byId(crop.id));
  crop.rect = { x: 0, y: 0, w: n.nw, h: n.nh };
  renderOverlay();
}

function toggleMulti() {
  multi = !multi;
  toast(multi ? 'Selecionar várias: toque nas imagens ou arraste no vazio' : 'Seleção múltipla desligada');
  renderOverlay();
}

/* ================= Notas de texto ================= */
function addNote() {
  if (ro()) { roToast(); return; }
  const c = toWorld(placePoint());
  const it = { id: uid(), type: 'text', text: 'Texto', w: 320, h: NOTE_FONT * 1.3 + NOTE_PAD * 2, s: 1 / view.z, r: 0, fx: false, fy: false, g: false, x: c.x, y: c.y };
  mutate(() => { board.items.push(it); sel = new Set([it.id]); });
  editNote(it.id, true);
}
function editNote(id, selectAll = false) {
  if (ro()) return;
  finishNote();
  const el = els.get(id), it = byId(id);
  if (!el || !it || !isNote(it)) return;
  editingId = id;
  const t = el.firstChild;
  t.contentEditable = 'true';
  t.focus();
  const r = document.createRange();
  r.selectNodeContents(t);
  if (!selectAll) r.collapse(false);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
  t.oninput = () => { renderItems(); renderOverlay(); };
  t.onblur = () => finishNote();
  t.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); t.blur(); } };
}
function finishNote() {
  if (!editingId) return;
  const id = editingId, el = els.get(id), it = byId(id);
  editingId = null;
  if (!el || !it) return;
  const t = el.firstChild;
  t.contentEditable = 'false';
  t.oninput = t.onblur = t.onkeydown = null;
  const text = t.innerText.replace(/\s+$/, '');
  if (!text.trim()) mutate(() => { board.items = board.items.filter((i) => i.id !== id); sel.delete(id); });
  else if (text !== it.text) mutate(() => { it.text = text; });
  else render();
}
function drawNote(ctx, it) {
  ctx.fillStyle = getComputedStyle(stage).getPropertyValue('--note').trim() || '#ecebe8';
  ctx.font = `500 ${NOTE_FONT}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.textBaseline = 'top';
  const maxW = it.w - NOTE_PAD * 2, lh = NOTE_FONT * 1.3, x = -it.w / 2 + NOTE_PAD;
  let y = -it.h / 2 + NOTE_PAD;
  for (const para of it.text.split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      const test = line + word;
      if (line.trim() && ctx.measureText(test).width > maxW) { ctx.fillText(line.trimEnd(), x, y); y += lh; line = word.trimStart(); }
      else line = test;
    }
    ctx.fillText(line, x, y);
    y += lh;
  }
}

/* ================= Conta-gotas ================= */
let recentColors = [];
try { recentColors = JSON.parse(localStorage.getItem('clayref.colors') || '[]'); } catch {}
function setPicking(on) {
  picking = on;
  stage.classList.toggle('picking', on);
  if (on) { closeMenu(); toast('Toque no ponto da imagem para pegar a cor'); }
}
async function pickColor(it, wp) {
  if (isLinked(it)) { toast('Não dá para ler a cor de uma imagem vinculada a um site'); return; }
  const img = await fullImg(it);
  if (!img) return;
  const ip = toImage(it, wp), n = natOf(it);
  const x = Math.floor(clamp(ip.x, 0, n.nw - 1)), y = Math.floor(clamp(ip.y, 0, n.nh - 1));
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, x, y, 1, 1, 0, 0, 1, 1);
    let [r, gr, b] = ctx.getImageData(0, 0, 1, 1).data;
    if (it.g) { const l = Math.round(0.2126 * r + 0.7152 * gr + 0.0722 * b); r = gr = b = l; }
    const hex = '#' + [r, gr, b].map((v) => v.toString(16).padStart(2, '0')).join('');
    recentColors = [hex, ...recentColors.filter((c2) => c2 !== hex)].slice(0, 8);
    try { localStorage.setItem('clayref.colors', JSON.stringify(recentColors)); } catch {}
    showColor(hex);
  } catch {
    toast('Não dá para ler a cor dessa imagem (ela veio de um link protegido)');
  }
}
function showColor(hex) {
  $('#colorPanel').hidden = false;
  $('#colorSwatch').style.background = hex;
  $('#colorHex').textContent = hex.toUpperCase();
  const v = parseInt(hex.slice(1), 16);
  $('#colorRgb').textContent = `RGB ${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}`;
  const box = $('#colorRecent');
  box.textContent = '';
  for (const c of recentColors) {
    const b = document.createElement('button');
    b.className = 'mini-swatch';
    b.style.background = c;
    b.title = c.toUpperCase();
    b.setAttribute('aria-label', 'Cor ' + c.toUpperCase());
    b.addEventListener('click', () => showColor(c));
    box.appendChild(b);
  }
}
$('#colorCopy').addEventListener('click', () => {
  const hex = $('#colorHex').textContent;
  const fallback = () => {
    const r = document.createRange();
    r.selectNodeContents($('#colorHex'));
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    toast('Código selecionado — copie com Ctrl+C ou segurando o dedo');
  };
  try { navigator.clipboard.writeText(hex).then(() => toast(`${hex} copiado`), fallback); } catch { fallback(); }
});
$('#colorAgain').addEventListener('click', () => setPicking(true));
$('#colorClose').addEventListener('click', () => { $('#colorPanel').hidden = true; });

/* ================= Alinhar, distribuir, opacidade ================= */
function alignSel(mode) {
  const list = selected();
  if (list.length < 2) { toast('Selecione dois ou mais itens'); return; }
  if ((mode === 'dh' || mode === 'dv') && list.length < 3) { toast('Para distribuir, selecione três ou mais itens'); return; }
  const B = bboxOf(list);
  mutate(() => {
    if (mode === 'dh' || mode === 'dv') {
      const hz = mode === 'dh';
      const arr = list.map((it) => ({ it, a: aabb(it) })).sort((p, q) => (hz ? p.a.x0 - q.a.x0 : p.a.y0 - q.a.y0));
      const size = (a) => (hz ? a.x1 - a.x0 : a.y1 - a.y0);
      const gap = ((hz ? B.x1 - B.x0 : B.y1 - B.y0) - arr.reduce((s, o) => s + size(o.a), 0)) / (arr.length - 1);
      let pos = hz ? B.x0 : B.y0;
      for (const o of arr) {
        const d = pos - (hz ? o.a.x0 : o.a.y0);
        if (hz) o.it.x += d; else o.it.y += d;
        pos += size(o.a) + gap;
      }
      return;
    }
    for (const it of list) {
      const a = aabb(it);
      if (mode === 'l') it.x += B.x0 - a.x0;
      else if (mode === 'r') it.x += B.x1 - a.x1;
      else if (mode === 'ch') it.x += (B.x0 + B.x1) / 2 - (a.x0 + a.x1) / 2;
      else if (mode === 't') it.y += B.y0 - a.y0;
      else if (mode === 'b') it.y += B.y1 - a.y1;
      else if (mode === 'cv') it.y += (B.y0 + B.y1) / 2 - (a.y0 + a.y1) / 2;
    }
  });
}
function openAlignMenu() {
  if (sel.size < 2) { toast('Selecione dois ou mais itens'); return; }
  showMenu(['alignL', 'alignCH', 'alignR', 'alignT', 'alignCV', 'alignB', '-', 'distH', 'distV'], parseFloat(menu.style.left) || 20, parseFloat(menu.style.top) || 80);
}
function cycleOpacity() {
  if (!needSel()) return;
  const list = selected(), steps = [1, 0.75, 0.5, 0.25];
  const cur = list[0].o != null ? list[0].o : 1;
  const next = steps[(steps.findIndex((v) => Math.abs(v - cur) < 0.01) + 1) % steps.length];
  mutate(() => list.forEach((i) => { if (next === 1) delete i.o; else i.o = next; }));
  toast(`Opacidade ${Math.round(next * 100)}%`);
}
const imgsSel = () => selected().filter((i) => !isNote(i));
function forImages(fn) {
  const l = imgsSel();
  if (!l.length) { toast('Selecione uma imagem primeiro'); return; }
  mutate(() => l.forEach(fn));
}

/* ================= Copiar e colar itens (entre boards) ================= */
function copyItems(cut = false) {
  if (!sel.size) { toast('Selecione o que quer copiar'); return false; }
  const items = selected().map((i) => ({ ...i }));
  clip = { id: uid(), board: board.id, items };
  try { localStorage.setItem('clayref.clip', JSON.stringify(clip)); } catch {}
  const n = items.length;
  toast(`${n} ${n === 1 ? 'item copiado' : 'itens copiados'} — cole em qualquer board`);
  if (cut) mutate(() => { board.items = board.items.filter((i) => !sel.has(i.id)); sel.clear(); });
  return true;
}
async function pasteItems() {
  if (!clip || !clip.items || !clip.items.length) { toast('Nada copiado ainda'); return; }
  if (ro()) { toast('Este board é só para visualização'); return; }
  const c = toWorld(placePoint()), before = snap(), tgt = board;
  const b = bboxOf(clip.items), dx = c.x - (b.x0 + b.x1) / 2, dy = c.y - (b.y0 + b.y1) / 2;
  const map = {}, added = [];
  if (clip.items.length > 2) toast('Colando…');
  for (const src of clip.items) {
    const it = { ...src, id: uid(), x: src.x + dx, y: src.y + dy };
    const key = it.blob || it.asset;
    try {
      // a mesma imagem colada várias vezes é copiada uma vez só
      if (key && map[key]) { delete it.blob; delete it.asset; delete it.passet; Object.assign(it, map[key]); }
      else {
        await transferItem(it, tgt);
        if (key) map[key] = it.blob ? { blob: it.blob } : it.passet ? { asset: it.asset, passet: it.passet } : { asset: it.asset };
      }
    } catch { continue; }
    added.push(it);
  }
  if (board !== tgt) return;
  if (!added.length) { toast('As imagens copiadas não existem mais'); return; }
  remapGroups(added);
  for (const a of added) delete a.lk;
  board.items.push(...added);
  sel = new Set(added.map((a) => a.id));
  pushUndo(before);
  afterChange();
}
document.addEventListener('copy', (e) => {
  if (isTyping() || !sel.size || crop || !e.clipboardData) return;
  if (copyItems(false)) { e.preventDefault(); e.clipboardData.setData('text/plain', 'clayref:' + clip.id); }
});
document.addEventListener('cut', (e) => {
  if (isTyping() || !sel.size || crop || !e.clipboardData) return;
  if (copyItems(true)) { e.preventDefault(); e.clipboardData.setData('text/plain', 'clayref:' + clip.id); }
});
const isOwnClip = (dt) => { try { return !!(clip && dt && dt.getData('text/plain') === 'clayref:' + clip.id); } catch { return false; } };

/* ================= Fundo do board e miniaturas ================= */
const BGS = [['#1d1d21', 'Grafite'], ['#3a3a40', 'Cinza escuro'], ['#808085', 'Cinza médio'], ['#e9e7e2', 'Papel'], ['#ffffff', 'Branco'], ['#000000', 'Preto']];
const boardBg = () => (board && board.bg) || BG;
function applyBg() {
  const bg = boardBg(), v = parseInt(bg.slice(1), 16);
  const light = (0.2126 * ((v >> 16) & 255) + 0.7152 * ((v >> 8) & 255) + 0.0722 * (v & 255)) / 255 > 0.5;
  stage.style.backgroundColor = bg;
  stage.style.backgroundImage = `radial-gradient(circle, ${light ? 'rgba(0,0,0,.13)' : 'rgba(255,255,255,.07)'} 1px, transparent 1.3px)`;
  stage.style.setProperty('--note', light ? '#1d1d21' : '#ecebe8');
  $('#empty').classList.toggle('on-light', light);
}
function openBgMenu() {
  const x = parseFloat(menu.style.left) || 20, y = parseFloat(menu.style.top) || 80;
  menu.textContent = '';
  for (const [c, name] of BGS) {
    const b = document.createElement('button');
    b.innerHTML = `<span class="swatch-dot" style="background:${c}"></span><span>${name}</span>` + (c === boardBg() ? '<kbd>✓</kbd>' : '');
    b.addEventListener('click', () => { closeMenu(); board.bg = c; applyBg(); scheduleSave(); });
    menu.appendChild(b);
  }
  menu.hidden = false;
  placeMenu(x, y);
}
function makeThumb() {
  if (!board || ro()) return;
  // só refaz a miniatura quando o board mudou (evita gravar à toa na nuvem)
  const ts = JSON.stringify([board.items, board.bg || null]);
  if (board._thumbSig === ts && board.thumb) return;
  try {
    const W = 160, H = 100, c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = boardBg();
    ctx.fillRect(0, 0, W, H);
    const list = board.items;
    if (list.length) {
      const b = bboxOf(list), f = Math.min((W - 8) / Math.max(1, b.x1 - b.x0), (H - 8) / Math.max(1, b.y1 - b.y0));
      const ox = (W - (b.x1 - b.x0) * f) / 2, oy = (H - (b.y1 - b.y0) * f) / 2;
      for (const it of list) {
        ctx.save();
        ctx.translate(ox + (it.x - b.x0) * f, oy + (it.y - b.y0) * f);
        ctx.rotate(rad(it.r));
        ctx.scale((it.fx ? -1 : 1) * it.s * f, (it.fy ? -1 : 1) * it.s * f);
        ctx.globalAlpha = it.o != null ? it.o : 1;
        if (isNote(it)) { ctx.fillStyle = 'rgba(150,150,150,.55)'; ctx.fillRect(-it.w / 2, -it.h / 2, it.w, it.h); }
        else if (isLinked(it)) { ctx.fillStyle = 'rgba(150,150,150,.35)'; ctx.fillRect(-it.w / 2, -it.h / 2, it.w, it.h); }
        else {
          const img = imgOf(it);
          if (img) { const n = natOf(it); ctx.filter = it.g ? 'grayscale(1)' : 'none'; ctx.drawImage(img, n.cx, n.cy, it.w, it.h, -it.w / 2, -it.h / 2, it.w, it.h); }
        }
        ctx.restore();
      }
    }
    // imagens ainda carregando ficariam de fora: tenta de novo depois
    if (list.some((it) => !isNote(it) && !isLinked(it) && !imgOf(it))) return;
    board.thumb = c.toDataURL('image/jpeg', 0.7);
    board._thumbSig = ts;
  } catch { /* imagem de link protegido: fica sem miniatura nova */ }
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
  // clicando dentro da nota em edição: deixa o cursor de texto funcionar
  if (editingId && e.target.closest && e.target.closest('.note-text[contenteditable="true"]')) return;
  closeMenu();
  if (picking) {
    const itemEl = e.target.closest && e.target.closest('.item');
    const it = itemEl && byId(itemEl.dataset.id);
    setPicking(false);
    if (it && !isNote(it)) pickColor(it, toWorld({ x: e.clientX, y: e.clientY }));
    else toast('Toque em um ponto de uma imagem para pegar a cor');
    return;
  }
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  try { stage.setPointerCapture(e.pointerId); } catch {}
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size === 2) { startPinch(); return; }
  if (ptrs.size > 2) return;

  animId++; // interrompe animação de câmera
  const p = { x: e.clientX, y: e.clientY };
  const touch = e.pointerType !== 'mouse';
  const h = e.target.dataset && e.target.dataset.h;
  const hit = hitAt(e), itemEl = hit.el, lockedId = hit.lockedId;
  const shift = e.shiftKey || e.ctrlKey || e.metaKey || multi;
  const base = { id: e.pointerId, start: p, moved: false, touch, button: e.button, before: snap(), shift, lockedId };

  if (crop) {
    const ch = e.target.dataset && e.target.dataset.ch;
    if (e.button === 0 && (ch || e.target.closest('.cropbox'))) {
      const it = byId(crop.id);
      g = { ...base, type: 'crop', ch: ch || 'move', r0: { ...crop.rect }, i0: toImage(it, toWorld(p)) };
    } else {
      g = { ...base, type: 'pan', v0: { ...view } };
    }
    return;
  }

  if (e.button === 1 || e.button === 2 || (space && e.button === 0)) {
    if (e.button === 2 && itemEl && !sel.has(itemEl.dataset.id)) { sel = withGroups([itemEl.dataset.id]); renderOverlay(); }
    if (e.button === 2 && !itemEl && lockedId && sel.size) { sel.clear(); renderOverlay(); }
    g = { ...base, type: 'pan', v0: { ...view } };
    stage.classList.add('grabbing');
  } else if (ro()) {
    // só visualização: qualquer arraste move o board
    g = { ...base, type: 'pan', v0: { ...view } };
  } else if (h) {
    g = { ...base, type: h === 'rot' ? 'rotate' : 'scale', h, box: selBox(), snap0: selected().map((i) => ({ ...i })) };
  } else if (itemEl) {
    const id = itemEl.dataset.id, wasSel = sel.has(id);
    // clicar em um item agrupado pega o grupo todo (Alt + clique pega só o item)
    const alone = e.altKey, members = alone ? [id] : groupOf(id);
    if (shift) {
      if (wasSel) { members.forEach((m) => sel.delete(m)); renderOverlay(); g = { ...base, type: 'none' }; return; }
      members.forEach((m) => sel.add(m));
    } else if (!wasSel || alone) sel = new Set(members);
    g = { ...base, type: 'move', itemId: id, alone, wasSel, w0: toWorld(p), snap0: selected().map((i) => ({ ...i })) };
    renderOverlay();
  } else if (touch && !multi) {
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
        openContextMenu(p, lockedId);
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
      const w = toWorld(p);
      let dx = w.x - g.w0.x, dy = w.y - g.w0.y;
      g.guides = null;
      // encaixe: bordas e centros grudam nos das outras imagens (Alt desliga)
      if (!e.altKey && g.snap0.length) {
        if (!g.others) { g.others = board.items.filter((i) => !sel.has(i.id)).map(aabb); g.b0 = bboxOf(g.snap0); }
        const t = 7 / view.z, b = g.b0;
        const xs = [b.x0 + dx, (b.x0 + b.x1) / 2 + dx, b.x1 + dx], ys = [b.y0 + dy, (b.y0 + b.y1) / 2 + dy, b.y1 + dy];
        let bx = null, by = null;
        for (const o of g.others) {
          const oxs = [o.x0, (o.x0 + o.x1) / 2, o.x1], oys = [o.y0, (o.y0 + o.y1) / 2, o.y1];
          for (const a of xs) for (const c of oxs) { const d = c - a; if (Math.abs(d) < t && (!bx || Math.abs(d) < Math.abs(bx.d))) bx = { d, at: c }; }
          for (const a of ys) for (const c of oys) { const d = c - a; if (Math.abs(d) < t && (!by || Math.abs(d) < Math.abs(by.d))) by = { d, at: c }; }
        }
        if (bx) dx += bx.d;
        if (by) dy += by.d;
        if (bx || by) g.guides = { x: bx ? bx.at : null, y: by ? by.at : null };
      }
      for (const s of g.snap0) { const it = byId(s.id); it.x = s.x + dx; it.y = s.y + dy; }
      renderItems(); renderOverlay();
      break;
    }
    case 'crop': {
      const it = byId(crop.id), n = natOf(it), ip = toImage(it, toWorld(p)), r0 = g.r0;
      const MIN = Math.max(8, Math.min(n.nw, n.nh) * 0.02);
      let x0 = r0.x, y0 = r0.y, x1 = r0.x + r0.w, y1 = r0.y + r0.h;
      if (g.ch === 'move') {
        const ddx = clamp(ip.x - g.i0.x, -x0, n.nw - x1), ddy = clamp(ip.y - g.i0.y, -y0, n.nh - y1);
        x0 += ddx; x1 += ddx; y0 += ddy; y1 += ddy;
      } else {
        // com a imagem espelhada, a alça da esquerda mexe na borda direita da imagem
        const L = it.fx ? 'e' : 'w', R = it.fx ? 'w' : 'e';
        if (g.ch.includes(L)) x0 = clamp(ip.x, 0, x1 - MIN);
        if (g.ch.includes(R)) x1 = clamp(ip.x, x0 + MIN, n.nw);
        const T = it.fy ? 's' : 'n', B = it.fy ? 'n' : 's';
        if (g.ch.includes(T)) y0 = clamp(ip.y, 0, y1 - MIN);
        if (g.ch.includes(B)) y1 = clamp(ip.y, y0 + MIN, n.nh);
      }
      crop.rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      renderOverlay();
      break;
    }
    case 'scale': {
      const b = g.box, sx = g.h.includes('w') ? -1 : 1, sy = g.h.includes('n') ? -1 : 1;
      const c = Math.cos(rad(b.r)), s = Math.sin(rad(b.r));
      const loc = (lx, ly) => ({ x: b.cx + lx * c - ly * s, y: b.cy + lx * s + ly * c });
      const corner = loc((sx * b.w) / 2, (sy * b.h) / 2), anchor = loc((-sx * b.w) / 2, (-sy * b.h) / 2);
      const dx = corner.x - anchor.x, dy = corner.y - anchor.y, L2 = dx * dx + dy * dy || 1;
      const w = toWorld(p);
      let k = Math.max(0.01, ((w.x - anchor.x) * dx + (w.y - anchor.y) * dy) / L2);
      g.guides = null;
      // encaixe: a borda que está sendo puxada gruda nas bordas e centros das outras (Alt desliga)
      const rr = ((b.r % 90) + 90) % 90;
      if (!e.altKey && (rr < 0.5 || rr > 89.5)) {
        if (!g.others) g.others = board.items.filter((i) => !sel.has(i.id)).map(aabb);
        const t = 7 / view.z, mx = anchor.x + dx * k, my = anchor.y + dy * k;
        let best = null;
        for (const o of g.others) {
          if (Math.abs(dx) > 1e-6) for (const X of [o.x0, (o.x0 + o.x1) / 2, o.x1]) {
            const d = Math.abs(X - mx), kk = (X - anchor.x) / dx;
            if (d < t && kk > 0.01 && (!best || d < best.d)) best = { d, k: kk };
          }
          if (Math.abs(dy) > 1e-6) for (const Y of [o.y0, (o.y0 + o.y1) / 2, o.y1]) {
            const d = Math.abs(Y - my), kk = (Y - anchor.y) / dy;
            if (d < t && kk > 0.01 && (!best || d < best.d)) best = { d, k: kk };
          }
        }
        if (best) {
          k = best.k;
          // mostra as guias de tudo que ficou alinhado com a borda puxada
          const fx = anchor.x + dx * k, fy = anchor.y + dy * k, eps = 0.75 / view.z;
          let gx = null, gy = null;
          for (const o of g.others) {
            for (const X of [o.x0, (o.x0 + o.x1) / 2, o.x1]) if (gx == null && Math.abs(X - fx) < eps) gx = X;
            for (const Y of [o.y0, (o.y0 + o.y1) / 2, o.y1]) if (gy == null && Math.abs(Y - fy) < eps) gy = Y;
          }
          g.guides = { x: gx, y: gy };
        }
      }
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
        if (it.lk) continue;
        const a = aabb(it);
        if (a.x1 > g.rect.x0 && a.x0 < g.rect.x1 && a.y1 > g.rect.y0 && a.y0 < g.rect.y1) sel.add(it.id);
      }
      sel = withGroups(sel);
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
    if (!cur.moved && !cancelled && !crop) {
      if (cur.button === 2) openContextMenu(p, cur.lockedId);
      else if (cur.touch || ro()) {
        if (isDoubleTap(p)) fit(board.items);
        else if (sel.size) { sel.clear(); renderOverlay(); }
      }
    }
    scheduleSave();
  } else if (cur.type === 'move') {
    if (!cur.moved && !cancelled) {
      if (!cur.shift && cur.wasSel) {
        const m = cur.alone ? [cur.itemId] : groupOf(cur.itemId);
        if (sel.size > m.length) { sel = new Set(m); renderOverlay(); }
      }
      if (isDoubleTap(p)) { const it = byId(cur.itemId); if (it) isNote(it) ? editNote(it.id) : fit([it]); }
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
    // formatos que a nuvem não aceita (bmp, avif, heic, svg…) viram PNG
    if (!/^image\/(png|jpeg|gif|webp)$/.test(blob.type)) {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      const out = await new Promise((r) => c.toBlob(r, 'image/png'));
      if (out) blob = out;
    }
    const preview = await makePreview(img, w, h, blob.type);
    return { blob, w, h, preview };
  } finally { URL.revokeObjectURL(u); }
}
// versão leve usada quando a imagem aparece pequena na tela (zoom afastado)
async function makePreview(source, w, h, type) {
  if (Math.max(w, h) <= PREV * 1.25 || type === 'image/gif') return null;
  const k = PREV / Math.max(w, h), c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/webp', 0.85));
}
async function storeBlob(blob, boardId = board.id) {
  const pr = await prepare(blob), id = uid();
  if (isCloud(board)) {
    // board na nuvem: a imagem (e a versão leve) vira arquivo do artefato
    const up = await uploadImage(pr.blob, pr.preview);
    const it = { id: uid(), asset: up.asset, w: pr.w, h: pr.h };
    if (up.passet) it.passet = up.passet;
    return it;
  }
  await DB.put('blobs', { id, board: boardId, blob: pr.blob, preview: pr.preview || undefined, noPreview: !pr.preview });
  urls.set(id, URL.createObjectURL(pr.blob));
  if (pr.preview) previews.set(id, URL.createObjectURL(pr.preview));
  return { id: uid(), blob: id, w: pr.w, h: pr.h };
}
// cria as versões leves que faltam (imagens antigas ou importadas), uma por vez
async function genMissingPreviews(boardId, recs) {
  for (const r of recs) {
    if (!board || board.id !== boardId) return;
    try {
      let p = null;
      if (r.blob.type !== 'image/gif') {
        const bmp = await createImageBitmap(r.blob, { imageOrientation: 'from-image' });
        p = await makePreview(bmp, bmp.width, bmp.height, r.blob.type);
        if (bmp.close) bmp.close();
      }
      if (p) { r.preview = p; if (board && board.id === boardId) previews.set(r.id, URL.createObjectURL(p)); }
      r.noPreview = !p;
      await DB.put('blobs', r);
      scheduleSrc();
    } catch {}
    await new Promise((res) => setTimeout(res, 30));
  }
}
// escolhe a versão leve ou a completa conforme o tamanho na tela
const fullUrl = (it) => (it.asset ? '/_blob/' + it.asset : it.blob ? urls.get(it.blob) || '' : it.src || '');
const prevUrl = (it) => (it.passet ? '/_blob/' + it.passet : it.blob ? previews.get(it.blob) : null);
function srcFor(it) {
  const full = fullUrl(it), pv = prevUrl(it);
  if (!pv) return full;
  const n = natOf(it), k = PREV / Math.max(n.nw, n.nh);
  return n.nw * it.s * view.z * (devicePixelRatio || 1) <= n.nw * k * 1.15 ? pv : full;
}
function applySrc(it, img) {
  const want = srcFor(it);
  if (img.dataset.src === want) return;
  img.dataset.src = want;
  if (!img.getAttribute('src') || want === prevUrl(it)) { img.src = want; return; }
  // indo para a versão completa: carrega antes de trocar, para não piscar
  const pre = new Image();
  pre.src = want;
  pre.decode().catch(() => {}).then(() => { if (img.dataset.src === want) img.src = want; });
}
let srcT = 0;
function scheduleSrc() {
  clearTimeout(srcT);
  srcT = setTimeout(() => {
    if (!board) return;
    for (const it of board.items) { if (isNote(it)) continue; const el = els.get(it.id); if (el) applySrc(it, el.firstChild); }
  }, 150);
}
// imagem em resolução completa (para exportar, copiar e pegar cor)
async function fullImg(it) {
  const cur = imgOf(it), full = fullUrl(it);
  if (cur && cur.getAttribute('src') === full) return cur;
  try { return await loadImg(full); } catch { return cur; }
}
let persisted = false;
function askPersist() {
  if (persisted) return;
  persisted = true;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

async function addBlobs(blobs, p) {
  if (!blobs.length) return;
  if (ro()) { roToast(); return; }
  askPersist();
  const before = snap(), added = [];
  let fail = 0, cloudFail = null;
  if (blobs.length > 2 || isCloud(board)) toast(isCloud(board) ? `Enviando ${blobs.length} ${blobs.length === 1 ? 'imagem' : 'imagens'} para a nuvem…` : `Adicionando ${blobs.length} imagens…`);
  for (const b of blobs) {
    try { added.push(await storeBlob(b)); } catch (e) { fail++; if (e && e.code) cloudFail = e; if (e && e.code === 'quota_or_state') break; }
  }
  if (cloudFail) toast(cloudErr(cloudFail));
  else if (fail) toast(fail === 1 ? 'Uma imagem não pôde ser aberta' : `${fail} imagens não puderam ser abertas`);
  if (added.length) placeNew(added, p, before);
}

const findUrls = (t) => (t || '').match(/https?:\/\/[^\s"'<>]+|data:image\/[^\s"'<>]+/g) || [];

async function addUrls(list, p) {
  if (ro()) { roToast(); return; }
  const before = snap(), added = [];
  let linked = 0;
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
        linked++;
      } catch {}
    }
  }
  if (!added.length) { toast('Não consegui carregar a imagem desse link'); return; }
  placeNew(added, p, before);
  if (linked) {
    toast(linked === 1
      ? 'O site não deixou salvar essa imagem: ela ficou só vinculada (some sem internet e não entra no PNG)'
      : `O site não deixou salvar ${linked} imagens: ficaram só vinculadas (somem sem internet e não entram no PNG)`);
  }
}
// tenta de novo baixar imagens vinculadas para dentro do aparelho
async function localizeLinked() {
  const list = selected().filter((i) => isLinked(i) && i.src);
  if (!list.length) return;
  if (ro()) { toast('Este board é só para visualização'); return; }
  let ok = 0;
  const before = snap();
  for (const it of list) {
    try {
      const r = await fetch(it.src, { mode: 'cors' });
      if (!r.ok) throw 0;
      const b = await r.blob();
      if (!b.type.startsWith('image/')) throw 0;
      const st = await storeBlob(b);
      const n = natOf(it), kx = st.w / n.nw, ky = st.h / n.nh;
      if (st.blob) it.blob = st.blob;
      if (st.asset) it.asset = st.asset;
      if (st.passet) it.passet = st.passet;
      Object.assign(it, { nw: st.w, nh: st.h, w: it.w * kx, h: it.h * ky, cx: (it.cx || 0) * kx, cy: (it.cy || 0) * ky, s: it.s / kx });
      delete it.src;
      const el = els.get(it.id);
      if (el) delete el.firstChild.dataset.src;
      ok++;
    } catch {}
  }
  if (ok) { pushUndo(before); afterChange(); }
  toast(ok === list.length ? 'Imagem salva no aparelho'
    : 'O site não permite salvar. Baixe a imagem no seu aparelho e arraste ou cole aqui.');
}

function placeNew(added, p, before) {
  const gap = 16 / view.z;
  const c = toWorld(p);
  // imagens entram no tamanho original (1 px da imagem = 1 unidade do board)
  for (const a of added) { a.s = 1; a.r = 0; a.fx = false; a.g = false; }
  if (added.length > 3) {
    for (const a of added) { a.x = c.x; a.y = c.y; }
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
  // se não couber na tela, afasta a câmera para mostrar tudo (o tamanho das imagens não muda)
  const b = bboxOf(added);
  const fits = b.x0 * view.z + view.x >= 0 && b.x1 * view.z + view.x <= innerWidth && b.y0 * view.z + view.y >= 60 && b.y1 * view.z + view.y <= innerHeight - 70;
  if (!fits) fit(added);
}

function importDataTransfer(dt, p) {
  const files = [...(dt.files || [])];
  const boardFile = files.find((f) => /\.clayref(\.json)?$/i.test(f.name));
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
  if (isOwnClip(e.clipboardData)) { pasteItems(); return; }
  importDataTransfer(e.clipboardData, placePoint());
});
addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
addEventListener('drop', (e) => {
  e.preventDefault();
  importDataTransfer(e.dataTransfer, { x: e.clientX, y: e.clientY });
});

// Área de colar: funciona no celular (segurar o dedo → Colar) e dentro do claude.ai
function openPasteDlg() {
  const z = $('#pasteZone');
  z.textContent = '';
  openDialog('#pasteDlg');
  setTimeout(() => z.focus(), 60);
}
$('#pasteZone').addEventListener('paste', (e) => {
  e.preventDefault();
  e.stopPropagation();
  if (isOwnClip(e.clipboardData)) { closeDialogs(); pasteItems(); return; }
  const r = e.clipboardData ? importDataTransfer(e.clipboardData, placePoint()) : null;
  closeDialogs();
  if (!r) toast('Não encontrei uma imagem para colar');
});
$('#pasteZone').addEventListener('input', () => {
  // alguns teclados inserem a imagem em vez de disparar "paste" com o arquivo
  const z = $('#pasteZone'), img = z.querySelector('img'), src = img && img.src;
  z.textContent = '';
  if (src) { closeDialogs(); addUrls([src], placePoint()); }
});

async function pasteFromClipboard() {
  if (EMBED || !(navigator.clipboard && navigator.clipboard.read)) { openPasteDlg(); return; }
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
    menuPoint = p;
    openPasteDlg();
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

function needSel() { if (!sel.size) { toast('Selecione um item primeiro'); return false; } return true; }

const A = {
  boards: { label: 'Boards', icon: 'M12 3 2 8l10 5 10-5-10-5zM2 16l10 5 10-5M2 12l10 5 10-5', run: openBoards },
  undo: { label: 'Desfazer', key: 'Ctrl+Z', icon: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-4', run: undo },
  redo: { label: 'Refazer', key: 'Ctrl+Shift+Z', icon: 'M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h4', run: redo },
  fit: { label: 'Enquadrar', key: 'F', icon: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', run: () => fit() },
  add: { label: 'Adicionar imagens', icon: 'M12 5v14M5 12h14', run: () => $('#fileImg').click() },
  paste: { label: 'Colar', key: 'Ctrl+V', icon: 'M9 3h6v3H9zM9 4.5H6.5A1.5 1.5 0 0 0 5 6v13.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H15', run: pasteFromClipboard },
  more: { label: 'Mais opções', icon: 'M5 12h.01M12 12h.01M19 12h.01', run: (btn) => openMoreMenu(btn) },
  arrange: { label: 'Organizar em grade', key: 'P', icon: 'M4 4h7v7H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 13h7v7H4z', run: arrange },
  selectAll: { label: 'Selecionar tudo', key: 'Ctrl+A', icon: 'M4 8V4h4M16 4h4v4M4 16v4h4M20 16v4h-4M9 9h6v6H9z', run: () => { sel = new Set(board.items.filter((i) => !i.lk).map((i) => i.id)); renderOverlay(); } },
  group: { label: 'Agrupar', key: 'Ctrl+G', icon: 'M3 3h4v4H3zM17 3h4v4h-4zM3 17h4v4H3zM17 17h4v4h-4zM7 5h10M7 19h10M5 7v10M19 7v10', when: () => sel.size > 1 && !oneGroup(), run: groupSel },
  ungroup: { label: 'Desagrupar', key: 'Ctrl+Shift+G', icon: 'M3 3h8v8H3zM13 13h8v8h-8z', when: () => selected().some((i) => i.gid), run: ungroupSel },
  groupToggle: { label: 'Agrupar', key: 'Ctrl+G', icon: 'M3 3h4v4H3zM17 3h4v4h-4zM3 17h4v4H3zM17 17h4v4h-4zM7 5h10M7 19h10M5 7v10M19 7v10', run: () => (oneGroup() ? ungroupSel() : groupSel()) },
  lock: { label: 'Bloquear no board', key: 'L', icon: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3', run: lockSel },
  unlock: { label: 'Desbloquear', icon: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 7.6-1.8', when: () => !!lockTarget, run: unlockTarget },
  unlockAll: { label: 'Desbloquear tudo', key: 'Shift+L', icon: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 7.6-1.8', when: () => !!board && board.items.some((i) => i.lk), run: unlockAll },
  multi: { label: 'Selecionar várias', icon: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 17l2 2 4-4', run: toggleMulti },
  crop: { label: 'Recortar', key: 'C', icon: 'M6 2v14a2 2 0 0 0 2 2h14M18 22V8a2 2 0 0 0-2-2H2', run: startCrop },
  flip: { label: 'Espelhar', key: 'H', icon: 'M12 3v18M9 7 3 17h6zM15 7l6 10h-6z', run: () => forImages((i) => (i.fx = !i.fx)) },
  flipV: { label: 'Espelhar na vertical', key: 'Shift+H', icon: 'M3 12h18M7 9l10-6v6zM7 15l10 6v-6z', run: () => forImages((i) => (i.fy = !i.fy)) },
  gray: { label: 'Preto e branco', key: 'G', icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18M12 8h5M12 12h7M12 16h5', run: () => { const l = imgsSel(); const on = !l.every((i) => i.g); forImages((i) => (i.g = on)); } },
  opacity: { label: 'Opacidade', key: 'O', icon: 'M12 3a9 9 0 1 0 0 18zM12 3a9 9 0 0 1 0 18', run: cycleOpacity },
  resetSize: { label: 'Tamanho original', key: '0', icon: 'M4 4h16v16H4zM9 9h6v6H9z', run: () => needSel() && mutate(() => selected().forEach((i) => (i.s = 1))) },
  align: { label: 'Alinhar e distribuir', icon: 'M4 4v16M8 7h12M8 12h8M8 17h10', run: openAlignMenu },
  alignL: { label: 'Alinhar à esquerda', icon: 'M4 4v16M8 7h12M8 12h8M8 17h10', run: () => alignSel('l') },
  alignCH: { label: 'Centralizar na horizontal', icon: 'M12 4v16M6 7h12M8 12h8M7 17h10', run: () => alignSel('ch') },
  alignR: { label: 'Alinhar à direita', icon: 'M20 4v16M4 7h12M8 12h8M6 17h10', run: () => alignSel('r') },
  alignT: { label: 'Alinhar no topo', icon: 'M4 4h16M7 8v12M12 8v8M17 8v10', run: () => alignSel('t') },
  alignCV: { label: 'Centralizar na vertical', icon: 'M4 12h16M7 6v12M12 8v8M17 7v10', run: () => alignSel('cv') },
  alignB: { label: 'Alinhar embaixo', icon: 'M4 20h16M7 4v12M12 8v8M17 6v10', run: () => alignSel('b') },
  distH: { label: 'Distribuir na horizontal', icon: 'M4 4v16M20 4v16M10 8h4v8h-4z', run: () => alignSel('dh') },
  distV: { label: 'Distribuir na vertical', icon: 'M4 4h16M4 20h16M8 10h8v4H8z', run: () => alignSel('dv') },
  localize: { label: 'Salvar imagem vinculada no aparelho', icon: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1', when: () => selected().some(isLinked), run: localizeLinked },
  note: { label: 'Adicionar texto', key: 'T', icon: 'M5 7V4h14v3M12 4v16M9 20h6', run: addNote },
  editText: { label: 'Editar texto', icon: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4', when: () => sel.size === 1 && isNote(selected()[0]), run: () => editNote([...sel][0]) },
  eyedropper: { label: 'Conta-gotas (pegar cor)', key: 'I', icon: 'M15 4l5 5-2 2-5-5zM13 6l-8 8v5h5l8-8M3 21l2-2', run: () => setPicking(true) },
  copyItems: { label: 'Copiar itens', key: 'Ctrl+C', icon: 'M8 8h12v12H8zM16 8V4H4v12h4', run: () => copyItems(false) },
  pasteItems: { label: 'Colar itens copiados', key: 'Ctrl+V', icon: 'M9 3h6v3H9zM9 4.5H6.5A1.5 1.5 0 0 0 5 6v13.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H15M9 13h6M12 10v6', when: () => !!(clip && clip.items && clip.items.length), run: pasteItems },
  background: { label: 'Cor do fundo', icon: 'M12 3a9 9 0 1 0 0 18c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.4c2.5 0 4.6-2.1 4.6-4.6C22 6.2 17.5 3 12 3zM7.5 11h.01M10 7h.01M15 7h.01', run: openBgMenu },
  selMore: { label: 'Mais ações', icon: 'M5 12h.01M12 12h.01M19 12h.01', run: (btn) => { if (!menu.hidden) { closeMenu(); return; } const r = btn.getBoundingClientRect(); showMenu(SEL_MENU, r.right, r.top - 8, true, true); } },
  front: { label: 'Trazer para frente', key: ']', icon: 'M8 8h12v12H8zM16 8V4H4v12h4', run: () => needSel() && mutate(() => { const s = selected(); board.items = [...board.items.filter((i) => !sel.has(i.id)), ...s]; }) },
  back: { label: 'Enviar para trás', key: '[', icon: 'M4 4h12v12H4zM20 8v12H8v-4', run: () => needSel() && mutate(() => { const s = selected(); board.items = [...s, ...board.items.filter((i) => !sel.has(i.id))]; }) },
  equalize: { label: 'Igualar altura', icon: 'M6 4v16M18 4v16M3 4h6M3 20h6M15 4h6M15 20h6', run: equalize },
  resetRot: { label: 'Zerar rotação e espelho', icon: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5', run: () => needSel() && mutate(() => selected().forEach((i) => { i.r = 0; i.fx = false; i.fy = false; })) },
  duplicate: { label: 'Duplicar', key: 'Ctrl+D', icon: 'M8 8h12v12H8zM16 8V4H4v12h4M14 11v6M11 14h6', run: duplicate },
  copy: { label: 'Copiar imagem para outros apps', icon: 'M9 3h6v3H9zM9 4.5H6.5A1.5 1.5 0 0 0 5 6v13.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H15M9 14l2 2 4-4', run: copyImage },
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
// Dentro do claude.ai (artefato) não há download, leitura da área de transferência nem cópia de imagem
if (EMBED) {
  document.documentElement.classList.add('embed');
  A.saveFile.hidden = A.copy.hidden = true;
}
if (!window.ClipboardItem) A.copy.hidden = true;
for (const b of $$('[data-act]')) if (A[b.dataset.act] && A[b.dataset.act].hidden) b.remove();

/* caixa de pergunta própria (o claude.ai bloqueia prompt/confirm) */
function ask({ title, text = '', value = null, ok = 'OK', alt = null, danger = false }) {
  return new Promise((res) => {
    const d = $('#askDlg'), inp = $('#askInput'), okB = $('#askOk');
    const isPrompt = value !== null;
    $('#askTitle').textContent = title;
    $('#askText').textContent = text;
    $('#askText').hidden = !text;
    inp.hidden = !isPrompt;
    inp.value = isPrompt ? value : '';
    okB.textContent = ok;
    okB.classList.toggle('danger', danger);
    okB.classList.toggle('primary', !danger);
    let done = false;
    const finish = (v) => { if (done) return; done = true; if (d.open) d.close(); res(v); };
    $('#askForm').onsubmit = (e) => { e.preventDefault(); finish(isPrompt ? inp.value : true); };
    $('#askCancel').onclick = () => finish(isPrompt ? null : false);
    // segunda opção (ex.: Público / Privado)
    const altB = $('#askAlt');
    altB.hidden = !alt;
    altB.textContent = alt || '';
    altB.onclick = () => finish('alt');
    d.onclose = () => finish(isPrompt ? null : false);
    d.showModal();
    if (isPrompt) { inp.focus(); inp.select(); } else okB.focus();
  });
}

function arrange() {
  const list = sel.size > 1 ? selected() : board.items.filter((i) => !i.lk);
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
    remapGroups(copies);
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
  const it = selected()[0], img = !isNote(it) && !isLinked(it) && (await fullImg(it));
  if (!img) { toast('Selecione uma imagem salva no aparelho para copiar'); return; }
  try {
    const c = document.createElement('canvas');
    const n = natOf(it);
    c.width = Math.round(it.w); c.height = Math.round(it.h);
    c.getContext('2d').drawImage(img, n.cx, n.cy, it.w, it.h, 0, 0, it.w, it.h);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toast('Imagem copiada');
  } catch { toast('Não foi possível copiar essa imagem'); }
}

// No claude.ai o download passa pela permissão "downloads" do artefato
let DL = null;
if (EMBED && window.claude && window.claude.use) {
  window.claude.use('downloads').then((d) => { DL = d; if (d) A.saveFile.hidden = false; }).catch(() => {});
}
async function download(blob, name) {
  if (EMBED) {
    if (!DL) return false;
    try {
      await DL.save({ filename: name, data: blob });
      toast('Arquivo salvo');
      return true;
    } catch (e) {
      const code = e && e.code;
      if (code === 'declined') return true;
      if (code === 'host_unavailable') toast('Este app não salva arquivos. Abra o Clay.ref no navegador para salvar.');
      else if (code === 'rate_limited') toast('Aguarde um instante e tente de novo');
      else if (code === 'too_large') toast('Arquivo grande demais para salvar aqui');
      return false;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return true;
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
  ctx.fillStyle = boardBg();
  ctx.fillRect(0, 0, c.width, c.height);
  const ids = new Set(list.map((i) => i.id));
  let skipped = 0;
  if (list.length > 3) toast('Preparando a imagem…');
  for (const it of board.items) {
    if (!ids.has(it.id)) continue;
    // imagens só vinculadas a um site bloqueiam a exportação: ficam de fora
    if (isLinked(it)) { skipped++; continue; }
    const img = isNote(it) ? null : await fullImg(it);
    if (!img && !isNote(it)) continue;
    ctx.save();
    ctx.translate((it.x - b.x0) * f, (it.y - b.y0) * f);
    ctx.rotate(rad(it.r));
    ctx.scale((it.fx ? -1 : 1) * it.s * f, (it.fy ? -1 : 1) * it.s * f);
    ctx.globalAlpha = it.o != null ? it.o : 1;
    if (isNote(it)) { drawNote(ctx, it); ctx.restore(); continue; }
    ctx.filter = it.g ? 'grayscale(1)' : 'none';
    const n = natOf(it);
    ctx.drawImage(img, n.cx, n.cy, it.w, it.h, -it.w / 2, -it.h / 2, it.w, it.h);
    ctx.restore();
  }
  try {
    const blob = await new Promise((r, j) => { try { c.toBlob(r, 'image/png'); } catch (e) { j(e); } });
    if (!blob) throw 0;
    const ok = await download(blob, safeName(board.name) + '.png');
    if (skipped) toast(`${skipped} ${skipped === 1 ? 'imagem vinculada ficou' : 'imagens vinculadas ficaram'} de fora do PNG`);
    if (!ok && EMBED) {
      // sem permissão de download: mostra a imagem para salvar com botão direito / segurar o dedo
      $('#exportImg').src = await blobToDataURL(blob);
      openDialog('#exportDlg');
    }
  } catch {
    toast('Não foi possível exportar a imagem');
  }
}

function blobToDataURL(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
}
async function saveFile() {
  if (EMBED && !DL) { toast('Salvar arquivo não está disponível aqui'); return; }
  await saveNow();
  toast('Preparando arquivo…');
  const images = {};
  for (const it of board.items) {
    const key = it.blob || it.asset;
    if (!key || images[key]) continue;
    let blob = null;
    if (it.blob) { const rec = await DB.get('blobs', it.blob); blob = rec && rec.blob; }
    else { try { blob = await (await fetch('/_blob/' + it.asset)).blob(); } catch {} }
    if (blob) images[key] = await blobToDataURL(blob);
  }
  const data = { app: 'clay.ref', version: 1, name: board.name, bg: board.bg, view: board.view, items: board.items, images };
  download(new Blob([JSON.stringify(data)], { type: 'application/json' }), safeName(board.name) + (EMBED ? '.clayref.json' : '.clayref'));
}
async function importBoardFile(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'clay.ref') throw 0;
    await saveNow();
    toast('Importando board…');
    // quem edita a nuvem importa como privado; os outros, neste aparelho
    const store = CL && CL.canEdit ? 'private' : 'local';
    const b = newBoardObj(data.name || 'Importado', store);
    const map = {};
    for (const [oldId, dataUrl] of Object.entries(data.images || {})) {
      try {
        const blob = dataURLToBlob(dataUrl);
        if (store === 'local') {
          const id = uid();
          await DB.put('blobs', { id, board: b.id, blob });
          map[oldId] = { blob: id };
        } else {
          const pr = await prepare(blob), up = await uploadImage(pr.blob, pr.preview);
          map[oldId] = up.passet ? { asset: up.asset, passet: up.passet } : { asset: up.asset };
        }
      } catch {}
    }
    b.items = (data.items || [])
      .map((it) => {
        const key = it.blob || it.asset, n = { ...it, id: uid() };
        delete n.blob; delete n.asset; delete n.passet;
        if (key) { if (!map[key]) return null; Object.assign(n, map[key]); }
        return n;
      })
      .filter((it) => it && (it.blob || it.asset || it.src || isNote(it)));
    if (typeof data.bg === 'string' && /^#[0-9a-f]{6}$/i.test(data.bg)) b.bg = data.bg;
    await putBoard(b);
    await openBoard(b.id, store);
    fit(board.items);
    toast(store === 'local' ? `Board “${b.name}” importado` : `Board “${b.name}” importado como privado`);
  } catch {
    toast('Arquivo inválido');
  }
}
$('#cropOk').addEventListener('click', () => endCrop(true));
$('#cropCancel').addEventListener('click', () => endCrop(false));
$('#cropReset').addEventListener('click', resetCrop);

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
const SEL_MENU = ['localize', 'editText', 'crop', 'flip', 'flipV', 'gray', 'opacity', '-', 'align', 'front', 'back', 'equalize', 'resetSize', 'resetRot', '-', 'group', 'ungroup', 'lock', '-', 'multi', 'duplicate', 'copyItems', 'copy', 'eyedropper', 'exportPng', '-', 'delete'];
const EMPTY_MENU = ['add', 'paste', 'pasteItems', 'note', '-', 'multi', 'eyedropper', 'background', '-', 'fit', 'arrange', 'selectAll', 'unlockAll', '-', 'exportPng'];
const LOCKED_MENU = ['unlock', 'unlockAll', '-', ...EMPTY_MENU.filter((k) => k !== 'unlockAll')];
// o que aparece nos menus de um board só para visualização
const RO_OK = new Set(['fit', 'exportPng', 'saveFile', 'openFile', 'fullscreen', 'help', 'eyedropper']);
function placeMenu(x, y, alignRight = false, above = false) {
  const r = menu.getBoundingClientRect();
  if (alignRight) x -= r.width;
  if (above) y -= r.height;
  menu.style.left = clamp(x, 8, innerWidth - r.width - 8) + 'px';
  menu.style.top = clamp(y, 8, innerHeight - r.height - 8) + 'px';
}
function showMenu(list, x, y, alignRight = false, above = false) {
  menu.textContent = '';
  for (const key of list) {
    if (key === '-') {
      // sem divisórias repetidas ou no começo
      if (menu.lastChild && menu.lastChild.tagName !== 'HR') menu.appendChild(document.createElement('hr'));
      continue;
    }
    const a = A[key];
    if (!a || a.hidden || (a.when && !a.when())) continue;
    if (ro() && !RO_OK.has(key)) continue;
    const b = document.createElement('button');
    b.innerHTML = icon(a.icon) + `<span>${a.label}</span>` + (a.key ? `<kbd>${a.key}</kbd>` : '');
    if (a.danger) b.className = 'danger';
    b.addEventListener('click', () => { closeMenu(false); a.run(b); });
    menu.appendChild(b);
  }
  if (menu.lastChild && menu.lastChild.tagName === 'HR') menu.lastChild.remove();
  menu.hidden = false;
  placeMenu(x, y, alignRight, above);
}
function closeMenu(resetPoint = true) {
  if (menu.hidden) return;
  menu.hidden = true;
  if (resetPoint) menuPoint = null;
}
function openContextMenu(p, lockedId = null) {
  menuPoint = p;
  lockTarget = !sel.size && lockedId ? lockedId : null;
  showMenu(sel.size ? SEL_MENU : lockTarget ? LOCKED_MENU : EMPTY_MENU, p.x, p.y);
}
function openMoreMenu(btn) {
  if (!menu.hidden) { closeMenu(); return; }
  const r = btn.getBoundingClientRect();
  showMenu(['note', 'pasteItems', 'eyedropper', 'background', '-', 'multi', 'arrange', 'selectAll', 'unlockAll', '-', 'exportPng', 'saveFile', 'openFile', '-', 'fullscreen', 'help'], r.right, r.bottom + 6, true);
}
document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && !e.target.closest('[data-act="more"],[data-act="selMore"]')) closeMenu(); }, true);

/* ================= Diálogos / boards ================= */
function openDialog(s) { closeMenu(); const d = $(s); if (!d.open) d.showModal(); }
function closeDialogs() { $$('dialog[open]').forEach((d) => d.close()); }
for (const d of $$('dialog')) {
  d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
}

const newBoardObj = (name, store = 'local') => ({ id: uid(), name, store, created: Date.now(), updated: Date.now(), view: null, items: [] });

/* ================= Nuvem: boards públicos e privados ================= */
// Públicos: boards/<id>  (todo mundo com acesso ao artefato vê; só quem edita muda)
// Privados: data/users/<id da pessoa>/<id do board>  (só a própria pessoa vê)
// Imagens: arquivos do artefato (assets), guardados pelo id em cada item
const TAB = uid();
let CL = null; // {db, assets, uid, canEdit, isOwner}
const isCloud = (b) => !!b && (b.store === 'public' || b.store === 'private');
const ro = () => isCloud(board) && !(CL && CL.canEdit);
const isLinked = (it) => !isNote(it) && !it.blob && !it.asset;
const CLOUD_ICON = 'M7 18a4 4 0 0 1-.6-7.96A6 6 0 0 1 18 9a4.5 4.5 0 0 1 0 9zM12 11v6M9 14l3-3 3 3';
const GLOBE_ICON = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18';
const LOCK_ICON = 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3';
const EYE_ICON = 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z';

async function initCloud() {
  if (!EMBED || !window.claude || !window.claude.use) return;
  try {
    const [db, user, assets] = await Promise.all(['db', 'user', 'assets'].map((n) => window.claude.use(n).catch(() => null)));
    if (!db) return;
    let id = null, canEdit = false, isOwner = false;
    if (user) {
      try { id = await user.id(); } catch {}
      try { canEdit = !!(await user.canEdit()); } catch {}
      try { isOwner = !!(await user.isOwner()); } catch {}
    }
    CL = { db, assets, uid: id, canEdit: canEdit && !!assets, isOwner };
  } catch { CL = null; }
}
function docRef(b) {
  return b.store === 'public' ? CL.db.doc('boards/' + b.id) : CL.db.doc('data/users/' + CL.uid + '/' + b.id);
}
const sigOf = (b) => JSON.stringify([b.name, b.bg || null, b.items || [], b.deleted || null, b.thumb || null]);
function cloudBody(b) {
  const o = { name: b.name, items: b.items, created: b.created || Date.now(), updated: b.updated || Date.now(), tab: TAB };
  if (b.bg) o.bg = b.bg;
  if (b.thumb) o.thumb = b.thumb;
  if (b.deleted) o.deleted = b.deleted;
  return o;
}
function cloudErr(e) {
  const c = e && e.code;
  if (c === 'quota_or_state' || c === 'quota_exceeded') return 'O espaço do Clay.ref na nuvem acabou. Apague boards ou imagens que não usa.';
  if (c === 'not_granted' || c === 'invalid_argument' || c === 'not_uploader') return 'Você não tem permissão para mudar isso.';
  if (c === 'rate_limited' || c === 'resource_exhausted') return 'Muitas mudanças seguidas. Espere um pouco e tente de novo.';
  if (c === 'too_large') return 'Imagem grande demais para a nuvem (máximo 20 MB).';
  return 'Não consegui falar com a nuvem. Tente de novo.';
}
async function listBoards() {
  const out = (await DB.all('boards')).map((b) => ({ ...b, store: 'local' }));
  if (!CL) return out;
  const grab = async (col, store) => {
    try {
      const s = await CL.db.collection(col).get();
      for (const d of s.docs) if (d.exists) out.push({ ...d.data(), id: d.id, store });
    } catch {}
  };
  await grab('boards', 'public');
  if (CL.uid) await grab('data/users/' + CL.uid, 'private');
  return out;
}
async function loadBoard(id, store = 'local') {
  if (!isCloud({ store })) { const b = await DB.get('boards', id); return b ? { ...b, store: 'local' } : null; }
  if (!CL || (store === 'private' && !CL.uid)) return null;
  const s = await docRef({ id, store }).get();
  if (!s.exists) return null;
  return { ...JSON.parse(JSON.stringify(s.data())), id, store };
}
async function putBoard(b) {
  if (isCloud(b)) await docRef(b).set(cloudBody(b));
  else { const { store, _sig, _thumbSig, ...rest } = b; await DB.put('boards', rest); }
}
async function reencodeJpeg(blob) {
  const u = URL.createObjectURL(blob);
  try {
    const img = await loadImg(u), c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
  } finally { URL.revokeObjectURL(u); }
}
async function uploadImage(blob, preview) {
  if (!CL || !CL.assets) throw { code: 'not_granted' };
  let r;
  try { r = await CL.assets.upload(blob); }
  catch (e) {
    if (e && (e.code === 'too_large' || e.code === 'unsupported_type')) r = await CL.assets.upload(await reencodeJpeg(blob));
    else throw e;
  }
  let passet = null;
  if (preview) { try { passet = (await CL.assets.upload(preview)).id; } catch {} }
  return { asset: r.id, passet };
}
const dataURLToBlob = (u) => {
  const [head, b64] = u.split(',');
  const mime = (head.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
  const bin = atob(b64), arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
};
// leva a imagem de um item para onde o board de destino guarda imagens
async function transferItem(it, target) {
  if (isNote(it) || isLinked(it)) return it;
  const showNow = board && target.id === board.id;
  if (isCloud(target)) {
    if (it.asset) return it;
    const rec = await DB.get('blobs', it.blob);
    if (!rec) throw 0;
    const up = await uploadImage(rec.blob, rec.preview);
    delete it.blob;
    it.asset = up.asset;
    if (up.passet) it.passet = up.passet;
    return it;
  }
  if (it.blob) {
    const rec = await DB.get('blobs', it.blob);
    if (!rec) throw 0;
    if (rec.board === target.id) {
      if (showNow && !urls.has(rec.id)) { urls.set(rec.id, URL.createObjectURL(rec.blob)); if (rec.preview) previews.set(rec.id, URL.createObjectURL(rec.preview)); }
      return it;
    }
    const id = uid();
    await DB.put('blobs', { ...rec, id, board: target.id });
    if (showNow) { urls.set(id, URL.createObjectURL(rec.blob)); if (rec.preview) previews.set(id, URL.createObjectURL(rec.preview)); }
    it.blob = id;
    return it;
  }
  const full = await (await fetch('/_blob/' + it.asset)).blob();
  let pv = null;
  if (it.passet) { try { pv = await (await fetch('/_blob/' + it.passet)).blob(); } catch {} }
  const id = uid();
  await DB.put('blobs', { id, board: target.id, blob: full, preview: pv || undefined, noPreview: !pv });
  if (showNow) { urls.set(id, URL.createObjectURL(full)); if (pv) previews.set(id, URL.createObjectURL(pv)); }
  delete it.asset;
  delete it.passet;
  it.blob = id;
  return it;
}
// muda onde o board fica: deste aparelho para a nuvem, ou entre público e privado
async function moveBoard(b, to) {
  const isCur = board && board.id === b.id && board.store === b.store;
  if (isCur) { finishNote(); makeThumb(); await saveNow(); }
  const src = await loadBoard(b.id, b.store);
  if (!src) return;
  const n = src.items.filter((i) => i.blob).length;
  if (n) toast(`Enviando ${n} ${n === 1 ? 'imagem' : 'imagens'} para a nuvem…`);
  const nb = { ...src, id: b.store === 'local' ? uid() : src.id, store: to, items: [] };
  delete nb.deleted; delete nb._sig; delete nb._thumbSig; delete nb.view;
  let fail = 0;
  for (const it of src.items) {
    try { nb.items.push(await transferItem({ ...it }, nb)); } catch (e) { fail++; if (e && e.code === 'quota_or_state') break; }
  }
  nb.updated = Date.now();
  try { await docRef(nb).set(cloudBody(nb)); } catch (e) { toast(cloudErr(e)); return; }
  if (b.store === 'local') { src.deleted = Date.now(); await putBoard(src); } // a cópia daqui vai para a lixeira deste aparelho
  else { try { await docRef(b).delete(); } catch {} }
  if (isCur) { board = null; await openBoard(nb.id, nb.store); }
  toast(fail ? `${fail} ${fail === 1 ? 'imagem não pôde' : 'imagens não puderam'} ser enviadas` : to === 'public' ? `“${nb.name}” agora é público` : `“${nb.name}” agora é privado`);
}
async function createBoard(store) {
  const title = store === 'public' ? 'Novo board público' : store === 'private' ? 'Novo board privado' : 'Novo board';
  const name = await ask({ title, text: store === 'public' ? 'Todo mundo que tem acesso a este link vai ver.' : store === 'private' ? 'Só você vai ver.' : '', value: 'Novo board', ok: 'Criar' });
  if (name === null) return;
  await saveNow();
  const b = newBoardObj(name.trim() || 'Novo board', store);
  try { await putBoard(b); } catch (e) { toast(cloudErr(e)); return; }
  closeDialogs();
  await openBoard(b.id, store);
}
$('#newBoard').addEventListener('click', () => createBoard('local'));
$('#newPublic').addEventListener('click', () => createBoard('public'));
$('#newPrivate').addEventListener('click', () => createBoard('private'));
$('#importBoard').addEventListener('click', () => $('#fileBoard').click());

function boardThumbInto(el, b) {
  if (typeof b.thumb === 'string' && b.thumb.startsWith('data:image/jpeg;base64,')) {
    const im = new Image(); im.alt = ''; im.src = b.thumb; el.appendChild(im);
  } else el.style.background = b.bg || BG;
}
function boardRow(b) {
  const row = document.createElement('div');
  const cur = board && b.id === board.id && b.store === board.store;
  row.className = 'board-row' + (cur ? ' current' : '');
  const n = (b.items || []).length, date = new Date(b.updated || Date.now()).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
  const editor = b.store === 'local' || (CL && CL.canEdit);
  let actions = '';
  if (editor) {
    if (b.store === 'local' && CL && CL.canEdit) actions += `<button class="icon-btn" data-up title="Enviar para a nuvem">${icon(CLOUD_ICON)}</button>`;
    if (isCloud(b)) actions += `<button class="icon-btn" data-vis title="${b.store === 'public' ? 'Público — tornar privado' : 'Privado — tornar público'}">${icon(b.store === 'public' ? GLOBE_ICON : LOCK_ICON)}</button>`;
    actions += `<button class="icon-btn" data-r title="Renomear">${icon('M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4')}</button>
      <button class="icon-btn" data-d title="Mover para a lixeira">${icon(A.delete.icon)}</button>`;
  }
  row.innerHTML = `<button class="open"><span class="thumb"></span><span class="txt"><span class="name"></span><span class="meta">${n} ${n === 1 ? 'item' : 'itens'} · ${date}</span></span></button>${actions}`;
  $('.name', row).textContent = b.name;
  boardThumbInto($('.thumb', row), b);
  $('.open', row).addEventListener('click', async () => { closeDialogs(); if (!cur) await openBoard(b.id, b.store); });
  const r = $('[data-r]', row);
  if (r) r.addEventListener('click', async () => {
    const name = await ask({ title: 'Renomear board', value: b.name, ok: 'Renomear' });
    if (!name || !name.trim()) return;
    try {
      if (cur) { board.name = name.trim(); await saveNow(); updateBoardLabel(); }
      else { const full = await loadBoard(b.id, b.store); if (full) { full.name = name.trim(); await putBoard(full); } }
    } catch (e) { toast(cloudErr(e)); }
    openBoards();
  });
  const d = $('[data-d]', row);
  if (d) d.addEventListener('click', async () => { await trashBoard(b); trashOpen = true; openBoards(); });
  const up = $('[data-up]', row);
  if (up) up.addEventListener('click', async () => {
    const r2 = await ask({ title: `Enviar “${b.name}” para a nuvem`, text: 'Público: todo mundo que tem acesso a este link vê. Privado: só você vê. Depois de enviado, a cópia deste aparelho vai para a lixeira daqui.', ok: 'Público', alt: 'Privado' });
    if (!r2) return;
    await moveBoard(b, r2 === 'alt' ? 'private' : 'public');
    openBoards();
  });
  const vis = $('[data-vis]', row);
  if (vis) vis.addEventListener('click', async () => {
    const toPub = b.store === 'private';
    const yes = await ask({ title: toPub ? `Tornar “${b.name}” público?` : `Tornar “${b.name}” privado?`, text: toPub ? 'Todo mundo que tem acesso a este link vai poder ver este board.' : 'Só você vai ver este board.', ok: toPub ? 'Tornar público' : 'Tornar privado' });
    if (!yes) return;
    await moveBoard(b, toPub ? 'public' : 'private');
    openBoards();
  });
  return row;
}
async function openBoards() {
  makeThumb();
  await saveNow();
  const all = await listBoards();
  const live = all.filter((b) => !b.deleted).sort((a, b) => (b.updated || 0) - (a.updated || 0));
  const box = $('#boardList');
  box.textContent = '';
  const editor = !!(CL && CL.canEdit);
  const groups = CL
    ? [['public', 'Públicos', 'Todo mundo que tem acesso a este link vê.'], ['private', 'Privados', 'Só você vê.'], ['local', 'Só neste aparelho', 'Ficam só neste navegador. Envie para a nuvem (ícone de nuvem) para outras pessoas e o Claude verem.']]
    : [['local', null, null]];
  for (const [store, title, hint] of groups) {
    const list = live.filter((b) => b.store === store);
    if (title && !list.length && (store === 'local' || !editor)) continue;
    if (title) {
      const h = document.createElement('h3');
      h.className = 'board-group';
      h.innerHTML = icon(store === 'public' ? GLOBE_ICON : store === 'private' ? LOCK_ICON : 'M5 4h14v12H5zM9 20h6M12 16v4');
      h.append(title);
      const p = document.createElement('p');
      p.className = 'mute board-hint';
      p.textContent = list.length ? hint : hint + ' Nenhum board aqui ainda.';
      box.append(h, p);
    }
    for (const b of list) box.appendChild(boardRow(b));
  }
  if (!live.length) { const p = document.createElement('p'); p.className = 'mute board-hint'; p.textContent = 'Nenhum board ainda.'; box.appendChild(p); }
  renderTrash(all.filter((b) => b.deleted && (b.store === 'local' || editor)).sort((a, b) => b.deleted - a.deleted));
  $('#newPublic').hidden = $('#newPrivate').hidden = !editor;
  $('#newBoard').hidden = editor;
  $('#cloudNote').hidden = !(CL && !editor);
  openDialog('#boardsDlg');
}

/* ================= Lixeira de boards ================= */
const TRASH_DAYS = 30;
let trashOpen = false;
async function nextBoard() {
  const live = (await listBoards()).filter((x) => !x.deleted).sort((a, c) => (c.updated || 0) - (a.updated || 0));
  if (live[0]) return live[0];
  const nb = newBoardObj('Meu board', CL && CL.canEdit ? 'private' : 'local');
  try { await putBoard(nb); } catch { nb.store = 'local'; await putBoard(nb); }
  return nb;
}
async function trashBoard(b) {
  const isCur = board && board.id === b.id && board.store === b.store;
  if (isCur) { finishNote(); makeThumb(); await saveNow(); }
  const rec = isCur ? board : await loadBoard(b.id, b.store);
  if (!rec) return;
  rec.deleted = Date.now();
  try { await putBoard(rec); } catch (e) { delete rec.deleted; toast(cloudErr(e)); return; }
  if (isCur) { board = null; const nx = await nextBoard(); await openBoard(nx.id, nx.store); }
  toast(`“${rec.name}” foi para a lixeira`, { label: 'Desfazer', run: () => restoreBoard(b, true) });
}
async function restoreBoard(b, open = false) {
  const rec = await loadBoard(b.id, b.store);
  if (!rec) return;
  delete rec.deleted;
  rec.updated = Date.now();
  try { await putBoard(rec); } catch (e) { toast(cloudErr(e)); return; }
  if (open) await openBoard(b.id, b.store);
  toast(`“${rec.name}” foi restaurado`);
  if ($('#boardsDlg').open) openBoards();
}
async function purgeBoard(b) {
  if (!isCloud(b)) {
    for (const r of await DB.blobsOf(b.id)) await DB.del('blobs', r.id);
    await DB.del('boards', b.id);
    return;
  }
  const rec = await loadBoard(b.id, b.store);
  await docRef(b).delete();
  // apaga da nuvem as imagens que nenhum outro board usa
  if (!rec || !CL.assets) return;
  const used = new Set();
  for (const o of await listBoards()) if (isCloud(o)) for (const it of o.items || []) { if (it.asset) used.add(it.asset); if (it.passet) used.add(it.passet); }
  const mine = new Set();
  for (const it of rec.items || []) { if (it.asset) mine.add(it.asset); if (it.passet) mine.add(it.passet); }
  for (const id of mine) if (!used.has(id)) { try { await CL.assets.delete(id); } catch {} }
}
function renderTrash(trash) {
  const tb = $('#trashBox');
  tb.textContent = '';
  if (!trash.length) return;
  const det = document.createElement('details');
  det.className = 'trash';
  det.open = trashOpen;
  det.addEventListener('toggle', () => { trashOpen = det.open; });
  const sum = document.createElement('summary');
  sum.textContent = `Lixeira (${trash.length})`;
  const hint = document.createElement('p');
  hint.className = 'mute';
  hint.textContent = `Boards apagados ficam aqui por ${TRASH_DAYS} dias e depois são excluídos.`;
  det.append(sum, hint);
  for (const b of trash) {
    const row = document.createElement('div');
    row.className = 'board-row trashed';
    const date = new Date(b.deleted).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
    const left = Math.max(1, TRASH_DAYS - Math.floor((Date.now() - b.deleted) / 864e5));
    const where = b.store === 'public' ? 'Público' : b.store === 'private' ? 'Privado' : 'Neste aparelho';
    row.innerHTML = `<span class="open"><span class="thumb"></span><span class="txt"><span class="name"></span><span class="meta">${where} · apagado em ${date} · some em ${left} ${left === 1 ? 'dia' : 'dias'}</span></span></span>
      <button class="btn small" data-restore>Restaurar</button>
      <button class="icon-btn" data-purge title="Excluir de vez">${icon(A.delete.icon)}</button>`;
    $('.name', row).textContent = b.name;
    boardThumbInto($('.thumb', row), b);
    $('[data-restore]', row).addEventListener('click', () => restoreBoard(b));
    $('[data-purge]', row).addEventListener('click', async () => {
      const yes = await ask({ title: `Excluir “${b.name}” de vez?`, text: 'O board e todas as imagens dele serão apagados para sempre. Isso não pode ser desfeito.', ok: 'Excluir de vez', danger: true });
      if (!yes) return;
      try { await purgeBoard(b); } catch (e) { toast(cloudErr(e)); }
      openBoards();
    });
    det.appendChild(row);
  }
  tb.appendChild(det);
}

/* ================= Abrir board ================= */
let unsubBoard = null;
function updateBoardLabel() {
  if (!board) return;
  $('#boardName').textContent = board.name;
  document.title = board.name + ' — Clay.ref';
  const v = $('#boardVis');
  if (!CL) { v.hidden = true; return; }
  v.hidden = false;
  const kind = ro() ? ['Só visualização', EYE_ICON] : board.store === 'public' ? ['Público', GLOBE_ICON] : board.store === 'private' ? ['Privado', LOCK_ICON] : ['Só neste aparelho', 'M5 4h14v12H5zM9 20h6M12 16v4'];
  v.innerHTML = icon(kind[1]);
  v.title = kind[0];
  v.setAttribute('aria-label', kind[0]);
  $('#roChip').hidden = !ro();
  document.documentElement.classList.toggle('ro', ro());
}
function subscribeBoard() {
  const b = board;
  try {
    unsubBoard = docRef(b).onSnapshot((s) => {
      if (board !== b || !s.exists || s.metadata.hasPendingWrites) return;
      const d = s.data();
      if (d.tab === TAB || sigOf(d) === b._sig) return;
      // edição acontecendo aqui: o próximo salvamento daqui vence
      if (g || editingId || crop || saving || saveT) return;
      const keep = JSON.parse(JSON.stringify(d));
      Object.assign(b, { name: keep.name, bg: keep.bg, thumb: keep.thumb, items: keep.items || [] });
      b._sig = sigOf(b);
      for (const id of [...sel]) if (!byId(id) || byId(id).lk) sel.delete(id);
      updateBoardLabel();
      applyBg();
      render();
    }, () => {});
  } catch {}
}
async function openBoard(id, store = 'local') {
  finishNote();
  setPicking(false);
  if (board) { makeThumb(); await saveNow(); }
  let nb = null;
  try { nb = await loadBoard(id, store); } catch {}
  if (!nb) {
    toast('Não consegui abrir esse board');
    if (board) return;
    const nx = await nextBoard();
    nb = await loadBoard(nx.id, nx.store);
    if (!nb) return;
  }
  if (unsubBoard) { unsubBoard(); unsubBoard = null; }
  for (const u of urls.values()) URL.revokeObjectURL(u);
  for (const u of previews.values()) URL.revokeObjectURL(u);
  urls.clear();
  previews.clear();
  els.clear();
  world.textContent = '';
  board = nb;
  if (!isCloud(board)) {
    const used = new Set(board.items.map((i) => i.blob).filter(Boolean)), missing = [];
    for (const r of await DB.blobsOf(board.id)) {
      if (!used.has(r.id)) { DB.del('blobs', r.id); continue; } // limpa imagens que não são mais usadas
      urls.set(r.id, URL.createObjectURL(r.blob));
      if (r.preview) previews.set(r.id, URL.createObjectURL(r.preview));
      else if (!r.noPreview) missing.push(r);
    }
    if (missing.length) setTimeout(() => genMissingPreviews(board.id, missing), 800);
  } else {
    // a câmera de cada pessoa fica no próprio aparelho
    try { board.view = JSON.parse(localStorage.getItem('clayref.view.' + board.id) || 'null'); } catch { board.view = null; }
    board._sig = sigOf(board);
  }
  sel = new Set();
  undoStack = []; redoStack = [];
  crop = null;
  multi = false;
  try { localStorage.setItem('clayref.last', JSON.stringify({ id: board.id, store: board.store })); } catch {}
  updateBoardLabel();
  if (board.view) Object.assign(view, board.view);
  else Object.assign(view, { x: innerWidth / 2, y: innerHeight / 2, z: 1 });
  applyBg();
  render();
  if (!board.view && board.items.length) fit(board.items);
  if (isCloud(board)) subscribeBoard();
}

/* ================= Salvamento ================= */
let saveT = 0, saving = false, saveAgain = false;
function scheduleSave() { clearTimeout(saveT); saveT = setTimeout(saveNow, 400); }
async function saveNow() {
  clearTimeout(saveT);
  saveT = 0;
  if (!board) return;
  board.view = { ...view };
  if (isCloud(board)) {
    try { localStorage.setItem('clayref.view.' + board.id, JSON.stringify(board.view)); } catch {}
    if (ro()) return;
    const sig = sigOf(board);
    if (sig === board._sig) return;
    if (saving) { saveAgain = true; return; } // uma gravação por vez
    saving = true;
    const b = board;
    b.updated = Date.now();
    try { await docRef(b).set(cloudBody(b)); b._sig = sig; }
    catch (e) { toast(cloudErr(e)); }
    saving = false;
    if (saveAgain) { saveAgain = false; saveNow(); }
    return;
  }
  board.updated = Date.now();
  try { await putBoard(board); } catch { toast('Erro ao salvar — o armazenamento pode estar cheio'); }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) { makeThumb(); saveNow(); } });
addEventListener('pagehide', () => saveNow());

/* ================= Teclado ================= */
const isTyping = () => { const a = document.activeElement; return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable); };
addEventListener('keydown', (e) => {
  if (isTyping() || $('dialog[open]')) return;
  if (crop) {
    if (e.key === 'Enter') { endCrop(true); e.preventDefault(); }
    else if (e.key === 'Escape') { endCrop(false); e.preventDefault(); }
    return;
  }
  const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
  if (e.code === 'Space') { if (!space) { space = true; stage.classList.add('grab'); } e.preventDefault(); return; }
  let handled = true;
  if (mod && k === 'z') e.shiftKey ? redo() : undo();
  else if (mod && k === 'y') redo();
  else if (mod && k === 'a') A.selectAll.run();
  else if (mod && k === 'd') duplicate();
  else if (mod && k === 'g') e.shiftKey ? ungroupSel() : groupSel();
  else if (mod && k === 's') saveFile();
  else if (mod && k === 'o') $('#fileBoard').click();
  else if (mod) handled = false;
  else if (k === 'delete' || k === 'backspace') A.delete.run();
  else if (k === 'escape') { closeMenu(); setPicking(false); sel.clear(); multi = false; renderOverlay(); }
  else if (k === 'c') startCrop();
  else if (k === 'f') fit();
  else if (k === 'h') (e.shiftKey ? A.flipV : A.flip).run();
  else if (k === 't') addNote();
  else if (k === 'i') setPicking(true);
  else if (k === 'o') cycleOpacity();
  else if (k === '0') A.resetSize.run();
  else if (k === 'enter' && sel.size === 1 && isNote(selected()[0])) editNote([...sel][0]);
  else if (k === 'g') A.gray.run();
  else if (k === 'p') arrange();
  else if (k === 'l') e.shiftKey ? unlockAll() : lockSel();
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
function toast(msg, action) {
  const t = $('#toast');
  // com uma janela aberta, o aviso precisa ficar dentro dela para aparecer por cima
  const host = $('dialog[open]') || document.body;
  if (t.parentNode !== host) host.appendChild(t);
  t.textContent = msg;
  if (action) {
    const b = document.createElement('button');
    b.className = 'toast-btn';
    b.textContent = action.label;
    b.addEventListener('click', () => { t.classList.remove('show'); action.run(); });
    t.appendChild(b);
  }
  t.classList.toggle('has-action', !!action);
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), action ? 7000 : msg.length > 70 ? 4500 : 2600);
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
  await initCloud();
  // lixeira: apaga de vez o que passou do prazo
  const all = await listBoards(), now = Date.now();
  for (const x of all) {
    if (x.deleted && now - x.deleted > TRASH_DAYS * 864e5 && (!isCloud(x) || (CL && CL.canEdit))) { try { await purgeBoard(x); } catch {} }
  }
  const boards = all.filter((x) => !x.deleted);
  let last = null;
  try {
    const raw = localStorage.getItem('clayref.last');
    last = raw && raw.startsWith('{') ? JSON.parse(raw) : raw ? { id: raw, store: 'local' } : null;
  } catch {}
  const byRecent = (list) => list.sort((a, c) => (c.updated || 0) - (a.updated || 0))[0];
  let b = (last && boards.find((x) => x.id === last.id && x.store === last.store))
    || byRecent(boards.filter(isCloud)) || byRecent(boards);
  if (!b) { b = newBoardObj('Meu board', CL && CL.canEdit ? 'private' : 'local'); try { await putBoard(b); } catch { b.store = 'local'; await putBoard(b); } }
  await openBoard(b.id, b.store);
  // primeira vez na nuvem: avisa que os boards antigos estão só neste aparelho
  if (CL && CL.canEdit && boards.some((x) => x.store === 'local') && !boards.some(isCloud)) {
    let shown = false;
    try { shown = !!localStorage.getItem('clayref.cloudHint'); localStorage.setItem('clayref.cloudHint', '1'); } catch {}
    if (!shown) toast('Seus boards estão só neste aparelho. Em Boards, use o ícone de nuvem para torná-los públicos ou privados.', { label: 'Abrir Boards', run: openBoards });
  }
  await handleShare();
  // PC: abrir arquivos .clayref com duplo clique (app instalado)
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      for (const h of params.files || []) importBoardFile(await h.getFile());
    });
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:' && !EMBED) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
