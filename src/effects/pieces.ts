import * as THREE from 'three';
import type { Piece } from '../combat/world';

/** Visuals for built walls, floors and ramps (all modes). Meshes pop in and are removed when the sim drops the piece. */
export class PieceVisual {
  private root = new THREE.Group(); private meshes = new Map<number, THREE.Mesh>();
  private mat = new THREE.MeshStandardMaterial({ color: 0x8a96b0, roughness: 0.75, metalness: 0.1 });
  private geo = { wall: new THREE.BoxGeometry(4, 3, 0.6), floor: new THREE.BoxGeometry(4, 0.3, 4), ramp: new THREE.BoxGeometry(4, 0.3, Math.hypot(4, 3)) };
  private ghost: THREE.Mesh | null = null; private ghostKind = '';
  private ghostMat = new THREE.MeshBasicMaterial({ color: 0x5ad8ff, transparent: true, opacity: 0.38, depthWrite: false });
  constructor(private scene: THREE.Scene, private world: { pieces: Piece[] }) { scene.add(this.root); }
  private static pose(m: THREE.Mesh, kind: string, x: number, y: number, z: number, dir: number) {
    if (kind === 'wall') { m.position.set(x, y + 1.5, z); m.rotation.set(0, dir % 2 === 0 ? 0 : Math.PI / 2, 0); }
    else if (kind === 'floor') { m.position.set(x, y - 0.15, z); m.rotation.set(0, 0, 0); }
    else { m.position.set(x, y + 1.5 - 0.15, z); m.rotation.order = 'YXZ'; m.rotation.set(-Math.atan2(3, 4), [0, Math.PI / 2, Math.PI, -Math.PI / 2][dir], 0); }
  }
  /** Ghost of the piece you are about to place (cyan = ok, red = not allowed). Pass null to hide. */
  setPreview(t: { kind: 'wall' | 'floor' | 'ramp'; x: number; y: number; z: number; dir: number; ok: boolean } | null) {
    if (!t) { if (this.ghost) this.ghost.visible = false; return; }
    if (!this.ghost || this.ghostKind !== t.kind) { if (this.ghost) this.root.remove(this.ghost); this.ghost = new THREE.Mesh(this.geo[t.kind], this.ghostMat); this.ghostKind = t.kind; this.root.add(this.ghost); }
    this.ghost.visible = true; this.ghostMat.color.setHex(t.ok ? 0x5ad8ff : 0xff4a4a); PieceVisual.pose(this.ghost, t.kind, t.x, t.y, t.z, t.dir);
  }
  update() {
    const live = new Set<number>();
    for (const p of this.world.pieces) {
      live.add(p.id); let m = this.meshes.get(p.id);
      if (!m) {
        m = new THREE.Mesh(this.geo[p.kind], this.mat); m.castShadow = m.receiveShadow = true; m.scale.setScalar(0.2);
        PieceVisual.pose(m, p.kind, p.x, p.y, p.z, p.dir);
        this.root.add(m); this.meshes.set(p.id, m);
      }
      if (m.scale.x < 1) m.scale.setScalar(Math.min(1, m.scale.x + 0.15));
    }
    for (const [id, m] of this.meshes) if (!live.has(id)) { this.root.remove(m); this.meshes.delete(id); }
  }
  dispose() { this.scene.remove(this.root); for (const g of Object.values(this.geo)) g.dispose(); }
}
