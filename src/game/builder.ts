import * as THREE from 'three';
import { CustomMap, CustomPiece, MapSize, MapStyle, PieceType, PIECE_INFO, SIZE_CAP, SIZE_RADIUS, customToSpec, loadMaps, registerCustom, saveMaps, unregisterCustom, validateMap, MAX_PIECES } from '../arenas/custom';
import { buildGenericArena } from '../arenas/generic';
import type { ArenaVisual } from '../arenas/colosseum';
import { Orbit, screenToGround } from '../arenas/orbit';

const KINDS = Object.keys(PIECE_INFO) as PieceType[];
const blank = (): CustomMap => ({ id: 'm' + Date.now().toString(36), name: 'My Map', size: 'medium', style: 'custom', pieces: [], spawns: [] });

/**
 * Map Builder: solo overhead 3D editor. No character — drag pieces from the palette onto the map (or click a piece, then click the map),
 * drag placed pieces to move them, set spawn points, name + size the map and save it. Saved maps show up in the arena list and are playable.
 */
export class MapBuilder {
  readonly scene = new THREE.Scene(); readonly camera = new THREE.PerspectiveCamera(50, 1.6, 0.1, 900);
  private orbit: Orbit = { tx: 0, tz: 0, yaw: 0.5, pitch: 1.1, dist: 36, fov: 50, aspect: 1.6 };
  private map: CustomMap = blank(); private saved: CustomMap[] = loadMaps();
  private selPiece = -1; private selSpawn = -1; private armed: PieceType | 'spawn' | null = null;
  private visual: ArenaVisual | null = null; private marks = new THREE.Group(); private ring: THREE.Mesh; private ghost: THREE.Mesh;
  private dirty = true; private t = 0; private keys = new Set<string>(); private msg = '';
  private dragType: PieceType | 'spawn' | null = null; private dragMoved = false; private dragX = 0; private dragY = 0;
  private moving = false; private panning = false; private lastX = 0; private lastY = 0;
  private root: HTMLDivElement; private off: (() => void)[] = [];

  constructor(private canvas: HTMLElement, host: HTMLElement, private onClose: () => void) {
    this.scene.add(this.marks);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(1.3, 1.6, 32), new THREE.MeshBasicMaterial({ color: 0xffd060, side: THREE.DoubleSide })); (this.ring as any).rotation.x = -Math.PI / 2; this.ring.visible = false; this.scene.add(this.ring);
    this.ghost = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 0.3, 20), new THREE.MeshBasicMaterial({ color: 0x5ad8ff, transparent: true, opacity: 0.55 })); this.ghost.visible = false; this.scene.add(this.ghost);
    this.root = document.createElement('div'); this.root.className = 'mb'; host.appendChild(this.root); this.render();
    const on = (t: EventTarget, ev: string, fn: (e: any) => void, o?: AddEventListenerOptions) => { t.addEventListener(ev, fn, o); this.off.push(() => t.removeEventListener(ev, fn)); };
    on(canvas, 'pointerdown', e => this.down(e)); on(window, 'pointermove', e => this.move(e)); on(window, 'pointerup', e => this.up(e));
    on(canvas, 'wheel', e => { e.preventDefault(); this.zoom(e.deltaY > 0 ? 1.1 : 0.9); }, { passive: false }); on(canvas, 'contextmenu', e => e.preventDefault());
    on(window, 'keydown', e => this.key(e, true)); on(window, 'keyup', e => this.key(e, false));
    on(this.root, 'pointerdown', e => this.palDown(e)); on(this.root, 'click', e => this.click(e)); on(this.root, 'input', e => this.input(e)); on(this.root, 'change', e => this.input(e));
    this.fit();
  }
  dispose() { for (const f of this.off) f(); this.root.remove(); this.visual?.dispose(); this.visual = null; }

  // ------------------------------------------------------------------ helpers
  private R() { return SIZE_RADIUS[this.map.size]; }
  private fit() { this.orbit.dist = Math.max(22, this.R() * 1.55); this.orbit.tx = 0; this.orbit.tz = 0; }
  private zoom(k: number) { this.orbit.dist = Math.max(10, Math.min(260, this.orbit.dist * k)); }
  private ground(cx: number, cy: number) { const r = this.canvas.getBoundingClientRect(); return screenToGround(this.orbit, ((cx - r.left) / r.width) * 2 - 1, -(((cy - r.top) / r.height) * 2 - 1)); }
  private snap(p: { x: number; z: number }) { const R = this.R() - 0.8, x = Math.round(p.x), z = Math.round(p.z), l = Math.hypot(x, z); return l > R ? { x: Math.round(x / l * R), z: Math.round(z / l * R) } : { x, z }; }
  private say(m: string) { this.msg = m; const e = this.root.querySelector('.mb-msg'); if (e) e.textContent = m; }
  private overCanvas(e: PointerEvent) { return document.elementFromPoint(e.clientX, e.clientY) === this.canvas; }

  // ------------------------------------------------------------------ editing
  private place(type: PieceType | 'spawn', p: { x: number; z: number }) {
    const q = this.snap(p);
    if (type === 'spawn') { if (this.map.spawns.length >= SIZE_CAP[this.map.size]) { this.say(`A ${this.map.size} map holds at most ${SIZE_CAP[this.map.size]} spawns.`); return; } this.map.spawns.push(q); this.selSpawn = this.map.spawns.length - 1; this.selPiece = -1; }
    else { if (this.map.pieces.length >= MAX_PIECES) { this.say('Piece limit reached.'); return; } this.map.pieces.push({ t: type, x: q.x, z: q.z, rot: 0 }); this.selPiece = this.map.pieces.length - 1; this.selSpawn = -1; }
    this.dirty = true; this.refreshInfo();
  }
  private pick(p: { x: number; z: number }) {
    let best = -1, bd = 2.6, kind = 'p' as 'p' | 's';
    this.map.pieces.forEach((q, i) => { const d = Math.hypot(q.x - p.x, q.z - p.z); if (d < bd) { bd = d; best = i; kind = 'p'; } });
    this.map.spawns.forEach((q, i) => { const d = Math.hypot(q.x - p.x, q.z - p.z); if (d < bd) { bd = d; best = i; kind = 's'; } });
    this.selPiece = kind === 'p' ? best : -1; this.selSpawn = kind === 's' ? best : -1; return best >= 0;
  }
  private del() { if (this.selPiece >= 0) this.map.pieces.splice(this.selPiece, 1); else if (this.selSpawn >= 0) this.map.spawns.splice(this.selSpawn, 1); else return; this.selPiece = this.selSpawn = -1; this.dirty = true; this.refreshInfo(); }
  private rotate() { const p = this.map.pieces[this.selPiece]; if (!p) return; p.rot = ((p.rot + 1) % 4) as CustomPiece['rot']; this.dirty = true; }

  // ------------------------------------------------------------------ pointer / keys
  private down(e: PointerEvent) {
    if (e.button === 1 || e.button === 2) { this.panning = true; this.lastX = e.clientX; this.lastY = e.clientY; return; }
    const g = this.ground(e.clientX, e.clientY); this.lastX = e.clientX; this.lastY = e.clientY;
    if (this.armed && g) { this.place(this.armed, g); return; }
    if (g && this.pick(g)) { this.moving = true; this.dirty = true; return; }
    this.selPiece = this.selSpawn = -1; this.panning = true;
  }
  private move(e: PointerEvent) {
    if (this.dragType) { if (Math.hypot(e.clientX - this.dragX, e.clientY - this.dragY) > 6) this.dragMoved = true; }
    const g = this.ground(e.clientX, e.clientY), over = this.overCanvas(e);
    const showT = this.dragType && this.dragMoved ? this.dragType : this.armed;
    if (showT && g && over) { const q = this.snap(g); this.ghost.visible = true; (this.ghost as any).position.set(q.x, 0.2, q.z); (this.ghost.material as THREE.MeshBasicMaterial).color.setHex(showT === 'spawn' ? 0x6aff8a : 0x5ad8ff); } else this.ghost.visible = false;
    if (this.moving && g) { const q = this.snap(g), tgt = this.map.pieces[this.selPiece] ?? this.map.spawns[this.selSpawn]; if (tgt && (tgt.x !== q.x || tgt.z !== q.z)) { tgt.x = q.x; tgt.z = q.z; this.dirty = true; } }
    else if (this.panning) { const a = this.ground(this.lastX, this.lastY), b = g; if (a && b) { this.orbit.tx -= b.x - a.x; this.orbit.tz -= b.z - a.z; } this.lastX = e.clientX; this.lastY = e.clientY; }
  }
  private up(e: PointerEvent) {
    if (this.dragType) {
      const g = this.ground(e.clientX, e.clientY);
      if (this.dragMoved && g && this.overCanvas(e)) this.place(this.dragType, g);
      else if (!this.dragMoved) { this.armed = this.armed === this.dragType ? null : this.dragType; this.say(this.armed ? 'Click the map to place. Esc to stop.' : ''); this.refreshInfo(); }
      this.dragType = null; this.dragMoved = false;
    }
    this.moving = false; this.panning = false; if (!this.armed) this.ghost.visible = false;
  }
  private palDown(e: PointerEvent) { const b = (e.target as HTMLElement).closest('[data-p]') as HTMLElement | null; if (!b) return; this.dragType = b.dataset.p as PieceType | 'spawn'; this.dragMoved = false; this.dragX = e.clientX; this.dragY = e.clientY; e.preventDefault(); }
  private key(e: KeyboardEvent, down: boolean) {
    const tag = (e.target as HTMLElement | null)?.tagName; if (tag === 'INPUT' || tag === 'SELECT') return;
    if (down) this.keys.add(e.code); else this.keys.delete(e.code);
    if (!down) return;
    if (e.code === 'Delete' || e.code === 'Backspace') this.del(); else if (e.code === 'KeyR') this.rotate(); else if (e.code === 'Escape') { this.armed = null; this.selPiece = this.selSpawn = -1; this.ghost.visible = false; this.refreshInfo(); }
  }

  // ------------------------------------------------------------------ panels
  private refreshInfo() { this.root.querySelectorAll('[data-p]').forEach(b => b.classList.toggle('on', (b as HTMLElement).dataset.p === this.armed)); const c = this.root.querySelector('.mb-count'); if (c) c.textContent = `${this.map.pieces.length} pieces · ${this.map.spawns.length}/${SIZE_CAP[this.map.size]} spawns`; }
  private render() {
    const m = this.map, opt = (v: string, l: string, sel: boolean) => `<option value="${v}" ${sel ? 'selected' : ''}>${l}</option>`;
    this.root.innerHTML = `
      <div class="mb-left"><h3>Pieces</h3><div class="tiny">Drag onto the map, or click a piece then click the map.</div>
        ${KINDS.map(k => `<button data-p="${k}" title="${PIECE_INFO[k].blurb}">${PIECE_INFO[k].label}</button>`).join('')}
        <button data-p="spawn" class="sp">⚑ Player spawn</button>
        <div class="row"><button data-a="rotate">Rotate (R)</button><button data-a="delete">Delete</button></div>
        <div class="tiny">Right-drag / drag empty ground: pan · wheel: zoom · Q/E: rotate view · WASD: pan</div>
        <div class="row"><button data-a="zoomin">＋</button><button data-a="zoomout">－</button><button data-a="rotl">⟲</button><button data-a="rotr">⟳</button></div></div>
      <div class="mb-right"><h3>Map</h3>
        <label>Name<input data-f="name" maxlength="24" value="${m.name.replace(/"/g, '&quot;')}"></label>
        <label>Size<select data-f="size">${(['small', 'medium', 'large', 'xlarge', 'huge'] as MapSize[]).map(s => opt(s, `${s === 'xlarge' ? 'very large' : s} (up to ${SIZE_CAP[s]} players)`, m.size === s)).join('')}</select></label>
        <label>Look<select data-f="style">${([['custom', 'Plain'], ['city', 'Futuristic city'], ['castle', 'Medieval'], ['nature', 'Natural']] as [MapStyle, string][]).map(([v, l]) => opt(v, l, m.style === v)).join('')}</select></label>
        <div class="mb-count tiny"></div><div class="mb-msg tiny">${this.msg}</div>
        <div class="row"><button class="big" data-a="save">Save map</button><button data-a="new">New</button></div>
        <h3>Saved maps</h3><div class="mb-list">${this.saved.length ? this.saved.map(s => `<div class="mb-item"><button data-load="${s.id}">${s.name.replace(/</g, '&lt;')} · ${s.size}</button><button data-del="${s.id}" title="Delete">✕</button></div>`).join('') : '<div class="tiny">None yet.</div>'}</div>
        <button data-a="close">← Back to menu</button></div>`;
    this.refreshInfo();
  }
  private click(e: MouseEvent) {
    const t = e.target as HTMLElement, a = t.closest('[data-a]') as HTMLElement | null, ld = t.closest('[data-load]') as HTMLElement | null, dl = t.closest('[data-del]') as HTMLElement | null;
    if (ld) { const s = this.saved.find(x => x.id === ld.dataset.load); if (s) { this.map = JSON.parse(JSON.stringify(s)); this.selPiece = this.selSpawn = -1; this.fit(); this.dirty = true; this.render(); this.say('Loaded.'); } return; }
    if (dl) { const id = dl.dataset.del!; this.saved = this.saved.filter(x => x.id !== id); saveMaps(this.saved); unregisterCustom(id); this.render(); return; }
    switch (a?.dataset.a) {
      case 'rotate': this.rotate(); break; case 'delete': this.del(); break;
      case 'zoomin': this.zoom(0.85); break; case 'zoomout': this.zoom(1.18); break; case 'rotl': this.orbit.yaw -= 0.4; break; case 'rotr': this.orbit.yaw += 0.4; break;
      case 'new': this.map = blank(); this.selPiece = this.selSpawn = -1; this.fit(); this.dirty = true; this.render(); break;
      case 'save': {
        const errs = validateMap(this.map); if (errs.length) { this.say(errs[0]); break; }
        const i = this.saved.findIndex(s => s.id === this.map.id), copy = JSON.parse(JSON.stringify(this.map)) as CustomMap; if (i >= 0) this.saved[i] = copy; else this.saved.push(copy);
        saveMaps(this.saved); registerCustom(copy); this.render(); this.say(`Saved "${copy.name}" — pick it in the Arena list.`); break;
      }
      case 'close': this.onClose(); break;
    }
  }
  private input(e: Event) {
    const el = e.target as HTMLInputElement | HTMLSelectElement, f = el.dataset.f; if (!f) return;
    if (f === 'name') this.map.name = el.value.slice(0, 24);
    else if (f === 'size') { this.map.size = el.value as MapSize; const R = this.R(); for (const p of this.map.pieces) { const l = Math.hypot(p.x, p.z); if (l > R - 0.8) { p.x = Math.round(p.x / l * (R - 0.8)); p.z = Math.round(p.z / l * (R - 0.8)); } } this.map.spawns = this.map.spawns.slice(0, SIZE_CAP[this.map.size]).map(p => { const l = Math.hypot(p.x, p.z); return l > R - 1.2 ? { x: Math.round(p.x / l * (R - 1.2)), z: Math.round(p.z / l * (R - 1.2)) } : p; }); this.fit(); this.dirty = true; this.refreshInfo(); }
    else if (f === 'style') { this.map.style = el.value as MapStyle; this.dirty = true; }
  }

  // ------------------------------------------------------------------ frame
  update(dt: number) {
    this.t += dt; const o = this.orbit, k = dt * o.dist * 0.9, s = Math.sin(o.yaw), c = Math.cos(o.yaw);
    const mv = (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) - (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0), st = (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) - (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
    o.tx += (-s * mv + c * st) * k; o.tz += (-c * mv - s * st) * k;
    if (this.keys.has('KeyQ')) o.yaw -= dt * 1.4; if (this.keys.has('KeyE')) o.yaw += dt * 1.4;
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight; o.aspect = w / h; (this.camera as any).aspect = o.aspect; (this.camera as any).updateProjectionMatrix();
    const p = { x: o.tx + Math.sin(o.yaw) * Math.cos(o.pitch) * o.dist, y: Math.sin(o.pitch) * o.dist, z: o.tz + Math.cos(o.yaw) * Math.cos(o.pitch) * o.dist };
    (this.camera as any).position.set(p.x, p.y, p.z); (this.camera as any).lookAt(o.tx, 0, o.tz);
    if (this.dirty) this.rebuild();
    this.visual?.update(this.t);
    const sp = this.map.pieces[this.selPiece] ?? this.map.spawns[this.selSpawn]; this.ring.visible = !!sp; if (sp) (this.ring as any).position.set(sp.x, 0.12, sp.z);
  }
  private rebuild() {
    this.dirty = false; this.visual?.dispose(); this.visual = buildGenericArena(this.scene, customToSpec(this.map)); (this.scene as any).fog = null;
    while (this.marks.children.length) this.marks.remove(this.marks.children[0]);
    this.map.spawns.forEach((s, i) => {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.7, 2.4, 10), new THREE.MeshBasicMaterial({ color: i === this.selSpawn ? 0xffd060 : 0x6aff8a })); (cone as any).position.set(s.x, 1.2, s.z); this.marks.add(cone);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 6, 6), new THREE.MeshBasicMaterial({ color: 0x6aff8a })); (pole as any).position.set(s.x, 3, s.z); this.marks.add(pole);
    });
    this.refreshInfo();
  }
}
