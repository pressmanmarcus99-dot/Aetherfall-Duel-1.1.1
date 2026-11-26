import * as THREE from 'three';
import type { ArenaSpec } from './spec';
import type { ArenaVisual } from './colosseum';
import { makeRng } from '../core/math';

/** Procedural visuals for every non-colosseum arena, built straight from the collision spec so what you see is what blocks you. */
export function buildGenericArena(scene: THREE.Scene, spec: ArenaSpec): ArenaVisual {
  const T = spec.theme, R = spec.radius, rng = makeRng(spec.id.length * 977 + R);
  const root = new THREE.Group(); root.name = spec.id; scene.add(root);
  scene.background = new THREE.Color(T.sky); scene.fog = new THREE.Fog(T.fog, R * 1.1, R * 3.2 + 30);

  const sky = new THREE.Mesh(new THREE.SphereGeometry(R * 4 + 80, 24, 12), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(T.sky).multiplyScalar(0.55) }, hor: { value: new THREE.Color(T.fog) } },
    vertexShader: 'varying vec3 vP; void main(){ vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 hor; varying vec3 vP; void main(){ float h=normalize(vP).y; gl_FragColor=vec4(mix(hor,top,smoothstep(0.0,0.7,h)),1.0); }',
  }));
  root.add(sky);

  // floor: speckled canvas texture in the theme colour + accent ring
  const cv = document.createElement('canvas'); cv.width = cv.height = 256; const c = cv.getContext('2d')!;
  const base = new THREE.Color(T.floor); c.fillStyle = `#${base.getHexString()}`; c.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3500; i++) { const v = (rng() - 0.5) * 50; c.fillStyle = `rgba(${v > 0 ? 255 : 0},${v > 0 ? 255 : 0},${v > 0 ? 255 : 0},${Math.abs(v) / 260})`; c.fillRect(rng() * 256, rng() * 256, 1 + rng() * 3, 1 + rng() * 3); }
  const tex = new THREE.CanvasTexture(cv); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(R / 3, R / 3); tex.colorSpace = THREE.SRGBColorSpace;
  const floor = new THREE.Mesh(new THREE.CircleGeometry(spec.void ? 0.01 : R, 72), new THREE.MeshStandardMaterial({ map: tex, roughness: 1 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; root.add(floor);
  const rim = new THREE.Mesh(new THREE.RingGeometry(spec.void ? 0.01 : R - 0.5, spec.void ? 0.02 : R, 72), new THREE.MeshBasicMaterial({ color: T.accent, transparent: true, opacity: 0.5, side: THREE.DoubleSide })); rim.rotation.x = -Math.PI / 2; rim.position.y = 0.02; root.add(rim);
  // outer wall: ring of instanced blocks
  const wallMat = new THREE.MeshStandardMaterial({ color: T.wall, roughness: 0.95 });
  const nW = Math.round(R * 2.4), blocks = new THREE.InstancedMesh(new THREE.BoxGeometry((Math.PI * 2 * (R + 1)) / nW + 0.1, 3.4, 1.6), wallMat, nW); blocks.castShadow = blocks.receiveShadow = true;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < nW; i++) { const a = (i / nW) * Math.PI * 2; q.setFromAxisAngle(up, a + Math.PI / 2); m4.compose(new THREE.Vector3(Math.sin(a) * (R + 1), 1.7 + (rng() - 0.5) * 0.4, Math.cos(a) * (R + 1)), q, new THREE.Vector3(1, 0.85 + rng() * 0.35, 1)); blocks.setMatrixAt(i, m4); }
  if (!spec.void) root.add(blocks);

  // obstacles: tall = pillar/tree, short = wall segment; instanced per kind so draw calls stay tiny
  const tall = spec.colliders.filter(o => o.h >= 3 && !o.b), low = spec.colliders.filter(o => o.h < 3 && !o.b);
  const pillarMat = new THREE.MeshStandardMaterial({ color: spec.id === 'grove' || spec.style === 'nature' ? 0x4a3a2a : T.wall, roughness: 0.9 });
  const pil = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1.1, 1, 10), pillarMat, Math.max(1, tall.length)); pil.castShadow = pil.receiveShadow = true;
  tall.forEach((o, i) => { m4.compose(new THREE.Vector3(o.x, o.h / 2, o.z), q.identity(), new THREE.Vector3(o.r, o.h, o.r)); pil.setMatrixAt(i, m4); }); pil.count = tall.length; root.add(pil);
  const treeLike = spec.id === 'grove' || spec.style === 'nature', trees = spec.style === 'nature' ? tall.filter(o => o.r < 1.3 && o.h >= 6) : tall;
  if (treeLike) { const crown = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 1, 8), new THREE.MeshStandardMaterial({ color: 0x2f5a2a, roughness: 1 }), Math.max(1, trees.length)); crown.count = trees.length; trees.forEach((o, i) => { m4.compose(new THREE.Vector3(o.x, o.h + 1.2, o.z), q.identity(), new THREE.Vector3(o.r * 3.2, 4.2, o.r * 3.2)); crown.setMatrixAt(i, m4); }); crown.castShadow = true; root.add(crown); }
  const lowM = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 8), wallMat, Math.max(1, low.length)); lowM.castShadow = lowM.receiveShadow = true;
  low.forEach((o, i) => { m4.compose(new THREE.Vector3(o.x, o.h / 2, o.z), q.identity(), new THREE.Vector3(o.r, o.h, o.r)); lowM.setMatrixAt(i, m4); }); lowM.count = low.length; root.add(lowM);

  // ---- buildings (city towers / castle keep / village houses), raised platforms, ramps, void pillars
  const bs = spec.buildings ?? [];
  if (bs.length) {
    const wcv = document.createElement('canvas'); wcv.width = wcv.height = 128; const wc = wcv.getContext('2d')!; wc.fillStyle = '#fff'; wc.fillRect(0, 0, 128, 128);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const lit = rng() > 0.45; wc.fillStyle = spec.style === 'city' ? (lit ? '#7fe8ff' : '#506a88') : (lit ? '#2a2018' : '#a9967a'); wc.fillRect(x * 8 + 2, y * 8 + 2, 4, 5); }
    const wtex = new THREE.CanvasTexture(wcv); wtex.wrapS = wtex.wrapT = THREE.RepeatWrapping; wtex.colorSpace = THREE.SRGBColorSpace;
    for (const b of bs) {
      const mat = new THREE.MeshStandardMaterial({ color: b.c ?? T.wall, roughness: 0.85, map: wtex, emissive: spec.style === 'city' ? 0x1a3a50 : 0x000000, emissiveMap: spec.style === 'city' ? wtex : null });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry((b.hx + 0.2) * 2, b.h, (b.hz + 0.2) * 2), mat); mesh.position.set(b.x, b.h / 2, b.z); mesh.castShadow = mesh.receiveShadow = true;
      const uv = mesh.geometry.attributes.uv as THREE.BufferAttribute; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * Math.max(1, b.hx / 2), uv.getY(i) * Math.max(1, b.h / 4)); root.add(mesh);
      if (spec.style === 'castle') { const roof = new THREE.Mesh(new THREE.ConeGeometry(Math.max(b.hx, b.hz) * 1.5, b.h < 10 ? 3.2 : 5, 4), new THREE.MeshStandardMaterial({ color: b.h < 10 ? 0x8a3a2a : 0x4a5a8a, roughness: 0.9 })); roof.rotation.y = Math.PI / 4; roof.position.set(b.x, b.h + (b.h < 10 ? 1.6 : 2.5), b.z); roof.castShadow = true; root.add(roof); }
      else if (spec.style === 'city') { const top = new THREE.Mesh(new THREE.BoxGeometry(b.hx * 2.2, 0.4, b.hz * 2.2), new THREE.MeshBasicMaterial({ color: T.accent })); top.position.set(b.x, b.h + 0.2, b.z); root.add(top); }
    }
  }
  for (const p of spec.platforms ?? []) {
    const pm = new THREE.MeshStandardMaterial({ color: spec.void ? T.floor : T.wall, roughness: 0.8 });
    if (p.k === 'disc') { const m = new THREE.Mesh(new THREE.CylinderGeometry(p.hx, p.hx * 0.5, 18, 32), pm); m.position.set(p.x, p.y - 9, p.z); m.castShadow = m.receiveShadow = true; root.add(m);
      const ring = new THREE.Mesh(new THREE.RingGeometry(p.hx - 0.4, p.hx, 40), new THREE.MeshBasicMaterial({ color: T.accent, side: THREE.DoubleSide })); ring.rotation.x = -Math.PI / 2; ring.position.set(p.x, p.y + 0.03, p.z); root.add(ring); }
    else if (p.k === 'box') { const hgt = Math.max(0.5, p.y); const m = new THREE.Mesh(new THREE.BoxGeometry(p.hx * 2, hgt, p.hz * 2), pm); m.position.set(p.x, p.y - hgt / 2, p.z); m.castShadow = m.receiveShadow = true; root.add(m); }
    else { const y1 = p.y1 ?? p.y, len = (p.dir === 0 || p.dir === 2 ? p.hz : p.hx) * 2, rise = y1 - p.y, geo = new THREE.BoxGeometry(p.dir === 0 || p.dir === 2 ? p.hx * 2 : len, 0.4, p.dir === 0 || p.dir === 2 ? len : p.hz * 2);
      const m = new THREE.Mesh(geo, pm); m.position.set(p.x, p.y + rise / 2, p.z); const ang = Math.atan2(rise, len);
      if (p.dir === 0) m.rotation.x = -ang; else if (p.dir === 2) m.rotation.x = ang; else if (p.dir === 1) m.rotation.z = ang; else m.rotation.z = -ang; m.castShadow = m.receiveShadow = true; root.add(m); }
  }
  if (spec.void) { const n = 1400, pos = new Float32Array(n * 3); for (let i = 0; i < n; i++) { const a = rng() * 6.283, el = Math.asin(rng() * 2 - 1), d = 180; pos[i * 3] = Math.sin(a) * Math.cos(el) * d; pos[i * 3 + 1] = Math.sin(el) * d + 20; pos[i * 3 + 2] = Math.cos(a) * Math.cos(el) * d; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); root.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, fog: false }))); }
  // glowing caps on tall pillars give each arena an identity
  const capMat = new THREE.MeshBasicMaterial({ color: T.accent }); const caps = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 6), capMat, Math.max(1, tall.length));
  tall.forEach((o, i) => { m4.compose(new THREE.Vector3(o.x, o.h + (spec.id === 'grove' ? 5.5 : 0.4), o.z), q.identity(), new THREE.Vector3(0.28, 0.28, 0.28)); caps.setMatrixAt(i, m4); }); caps.count = treeLike ? 0 : tall.length; root.add(caps);

  root.add(new THREE.HemisphereLight(new THREE.Color(T.sky).lerp(new THREE.Color(0xffffff), 0.4).getHex(), T.floor, 0.95));
  const dir = new THREE.DirectionalLight(0xfff0d8, 2.0); dir.position.set(-R * 0.9, R * 1.3, R * 0.6); dir.castShadow = true;
  const sh = dir.shadow.camera; sh.left = -R - 2; sh.right = R + 2; sh.top = R + 2; sh.bottom = -R - 2; sh.near = 1; sh.far = R * 4; dir.shadow.mapSize.set(1024, 1024); dir.shadow.bias = -0.0005; root.add(dir);
  return {
    spec, sun: dir,
    update(t: number) { capMat.color.setHex(T.accent).multiplyScalar(0.8 + Math.sin(t * 2.2) * 0.2); },
    setQuality(qv) { dir.castShadow = qv !== 'low'; dir.shadow.mapSize.set(qv === 'high' ? 2048 : 1024, qv === 'high' ? 2048 : 1024); dir.shadow.map?.dispose(); (dir.shadow as any).map = null; },
    dispose() { scene.remove(root); root.traverse((o: THREE.Object3D) => { const m = o as THREE.Mesh; m.geometry?.dispose?.(); }); },
  };
}
