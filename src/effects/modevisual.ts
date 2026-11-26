import * as THREE from 'three';
import type { CombatWorld } from '../combat/world';

/** Chests (battle royale loot, lucky-pillars prize) and the storm wall. Reads sim state only. */
export class ModeVisual {
  private root = new THREE.Group(); private chests: { lid: THREE.Mesh; body: THREE.Mesh; glow: THREE.Mesh; open: boolean; special: boolean }[] = [];
  private dropVis = new Map<number, THREE.Mesh>(); private storm: THREE.Mesh | null = null; private target: THREE.Mesh | null = null; private t = 0;
  constructor(private scene: THREE.Scene, private w: CombatWorld) {
    scene.add(this.root); const m = w.mx; if (!m) return;
    for (const c of m.chests) {
      const col = c.special ? 0xffc030 : 0x8a5a2a, g = new THREE.Group(); g.position.set(c.x, 0, c.z);
      const s = c.special ? 1.7 : 1;
      const body = new THREE.Mesh(new THREE.BoxGeometry(1.0 * s, 0.6 * s, 0.7 * s), new THREE.MeshStandardMaterial({ color: col, roughness: 0.6, metalness: 0.3 })); body.position.y = 0.3 * s; body.castShadow = true; g.add(body);
      const lid = new THREE.Mesh(new THREE.BoxGeometry(1.04 * s, 0.22 * s, 0.74 * s), new THREE.MeshStandardMaterial({ color: c.special ? 0xffe070 : 0xa87038, roughness: 0.5, metalness: 0.4 })); lid.position.set(0, 0.7 * s, 0); g.add(lid);
      const glow = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.5, 6, 10, 1, true), new THREE.MeshBasicMaterial({ color: c.special ? 0xffd040 : 0x9ad8ff, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide })); glow.position.y = 3; g.add(glow);
      this.root.add(g); this.chests.push({ lid, body, glow, open: false, special: c.special });
    }
    if (m.storm) {
      this.storm = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 90, 72, 1, true), new THREE.MeshBasicMaterial({ color: 0x9a3cff, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false, fog: false }));
      this.storm.position.y = 40; this.root.add(this.storm);
      this.target = new THREE.Mesh(new THREE.RingGeometry(0.985, 1, 96), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, side: THREE.DoubleSide, fog: false }));
      this.target.rotation.x = -Math.PI / 2; this.target.position.y = 0.08; this.root.add(this.target);
    }
  }
  update(dt: number) {
    const m = this.w.mx; if (!m) return; this.t += dt;
    const live = new Set<number>();
    for (const d of m.drops) {
      live.add(d.id); let v = this.dropVis.get(d.id);
      if (!v) { v = new THREE.Mesh(d.kind === 'w' ? new THREE.BoxGeometry(0.2, 0.2, 1.1) : new THREE.DodecahedronGeometry(0.4), new THREE.MeshStandardMaterial({ color: d.kind === 'w' ? 0xd8e0ee : 0x58b0ff, emissive: d.kind === 'w' ? 0x303848 : 0x1a4a88, roughness: 0.4, metalness: 0.6 })); this.root.add(v); this.dropVis.set(d.id, v); }
      v.position.set(d.x, 0.55 + Math.sin(this.t * 2.5 + d.id) * 0.1, d.z); v.rotation.y = this.t * 1.5;
    }
    for (const [id, v] of this.dropVis) if (!live.has(id)) { this.root.remove(v); this.dropVis.delete(id); }
    m.chests.forEach((c, i) => { const v = this.chests[i]; if (!v) return; v.open = c.open; v.lid.rotation.x = c.open ? -1.1 : 0; v.lid.position.z = c.open ? -0.3 : 0; v.glow.visible = !c.open; (v.glow.material as THREE.MeshBasicMaterial).opacity = 0.2 + Math.sin(this.t * 3 + i) * 0.08; });
    if (m.storm && this.storm && this.target) {
      const s = m.storm; this.storm.position.x = s.cx; this.storm.position.z = s.cz; this.storm.scale.set(Math.max(0.1, s.r), 1, Math.max(0.1, s.r));
      (this.storm.material as THREE.MeshBasicMaterial).opacity = 0.26 + Math.sin(this.t * 2) * 0.06;
      this.target.position.x = s.nx; this.target.position.z = s.nz; this.target.scale.set(Math.max(0.1, s.nr), Math.max(0.1, s.nr), 1);
    }
  }
  dispose() { this.scene.remove(this.root); this.root.traverse((o: THREE.Object3D) => { const me = o as THREE.Mesh; me.geometry?.dispose?.(); }); }
}
