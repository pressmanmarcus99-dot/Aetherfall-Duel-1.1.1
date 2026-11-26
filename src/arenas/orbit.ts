/** Overhead orbit camera math for the Map Builder (pure, so the picking maths can be tested without a browser). */
export interface Orbit { tx: number; tz: number; yaw: number; pitch: number; dist: number; fov: number; aspect: number }
export const orbitPos = (o: Orbit) => ({ x: o.tx + Math.sin(o.yaw) * Math.cos(o.pitch) * o.dist, y: Math.sin(o.pitch) * o.dist, z: o.tz + Math.cos(o.yaw) * Math.cos(o.pitch) * o.dist });
/** Ground (y = 0) point under a normalized screen position (nx, ny in -1..1, y up), or null when the ray points at the sky. */
export function screenToGround(o: Orbit, nx: number, ny: number): { x: number; z: number } | null {
  const p = orbitPos(o);
  let fx = o.tx - p.x, fy = -p.y, fz = o.tz - p.z; const fl = Math.hypot(fx, fy, fz); fx /= fl; fy /= fl; fz /= fl;
  const rx = Math.cos(o.yaw), rz = -Math.sin(o.yaw);                                  // camera right (horizontal)
  const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy;                          // camera up = right x forward
  const th = Math.tan(o.fov * Math.PI / 360), sx = nx * th * o.aspect, sy = ny * th;
  const dx = fx + rx * sx + ux * sy, dy = fy + uy * sy, dz = fz + rz * sx + uz * sy;
  if (dy >= -1e-6) return null; const t = -p.y / dy; return { x: p.x + dx * t, z: p.z + dz * t };
}
