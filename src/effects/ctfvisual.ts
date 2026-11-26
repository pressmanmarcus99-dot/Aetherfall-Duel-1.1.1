import * as THREE from 'three';
import type { CtfState } from '../combat/world';

/** Flags, jails, base zones and the midline for capture-the-flag. Built once per match from the sim's CTF state. */
export class CtfVisual {
  private root = new THREE.Group(); private flags: THREE.Group[] = []; private cloth: THREE.Mesh[] = [];
  constructor(private scene: THREE.Scene, private ctf: CtfState, private radius: number, private myTeam: number) {
    scene.add(this.root);
    const col = (t: number) => (t === myTeam ? 0x4a8cff : 0xff5a4a);
    for (let t = 0; t < 2; t++) {
      const g = new THREE.Group(), pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 3, 6), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
      pole.position.y = 1.5; g.add(pole);
      const cl = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.7, 6, 1), new THREE.MeshBasicMaterial({ color: col(t), side: THREE.DoubleSide })); cl.position.set(0.58, 2.6, 0); g.add(cl); this.cloth.push(cl);
      this.root.add(g); this.flags.push(g);
      const base = new THREE.Mesh(new THREE.CircleGeometry(1.8, 24), new THREE.MeshBasicMaterial({ color: col(t), transparent: true, opacity: 0.25 })); base.rotation.x = -Math.PI / 2; base.position.set(ctf.flags[t].hx, 0.03, ctf.flags[t].hz); this.root.add(base);
      // jail for team t's prisoners: ring of bars
      const j = ctf.jails[t], jg = new THREE.Group(); jg.position.set(j.x, 0, j.z);
      for (let i = 0; i < 10; i++) { const a = i / 10 * Math.PI * 2, bar = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.4, 5), new THREE.MeshStandardMaterial({ color: 0x2a2a30, metalness: 0.7, roughness: 0.4 })); bar.position.set(Math.cos(a) * 1.9, 1.2, Math.sin(a) * 1.9); jg.add(bar); }
      const top = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.05, 5, 24), new THREE.MeshStandardMaterial({ color: col(t) })); top.rotation.x = Math.PI / 2; top.position.y = 2.4; jg.add(top);
      const floor = new THREE.Mesh(new THREE.CircleGeometry(1.9, 24), new THREE.MeshBasicMaterial({ color: col(t), transparent: true, opacity: 0.22 })); floor.rotation.x = -Math.PI / 2; floor.position.y = 0.03; jg.add(floor);
      this.root.add(jg);
    }
    const mid = new THREE.Mesh(new THREE.PlaneGeometry(radius * 2, 0.25), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3 })); mid.rotation.x = -Math.PI / 2; mid.position.y = 0.035; this.root.add(mid);
  }
  update(t: number) {
    this.ctf.flags.forEach((f, i) => { const g = this.flags[i]; g.position.set(f.x, f.carrier >= 0 ? 1.4 : 0, f.z); g.rotation.y = Math.sin(t * 1.5) * 0.3; this.cloth[i].scale.x = 1 + Math.sin(t * 6 + i) * 0.08; });
  }
  dispose() { this.scene.remove(this.root); this.root.traverse((o: THREE.Object3D) => { (o as THREE.Mesh).geometry?.dispose?.(); }); }
}
