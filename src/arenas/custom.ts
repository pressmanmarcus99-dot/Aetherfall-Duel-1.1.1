import { ArenaSpec, Building, Collider, Platform, mk, platformColliders, rectColl, registerArena, unregisterArena } from './spec';

/** Player-made maps (Map Builder). Pure data + conversion so it can be tested without a browser. */
export type PieceType = 'building' | 'house' | 'tower' | 'wall' | 'pillar' | 'tree' | 'rock' | 'crate' | 'mesa' | 'ramp';
export interface CustomPiece { t: PieceType; x: number; z: number; rot: 0 | 1 | 2 | 3 }
export type MapSize = 'small' | 'medium' | 'large' | 'xlarge' | 'huge';
export type MapStyle = 'city' | 'castle' | 'nature' | 'custom';
export interface CustomMap { id: string; name: string; size: MapSize; style: MapStyle; pieces: CustomPiece[]; spawns: { x: number; z: number }[] }

export const PIECE_INFO: Record<PieceType, { label: string; blurb: string }> = {
  building: { label: 'Building', blurb: 'Tall solid block' }, house: { label: 'House', blurb: 'Low solid block' }, tower: { label: 'Tower', blurb: 'Tall round tower' },
  wall: { label: 'Wall', blurb: 'Cover wall (rotate it)' }, pillar: { label: 'Pillar', blurb: 'Stone pillar' }, tree: { label: 'Tree', blurb: 'Tree trunk' },
  rock: { label: 'Boulder', blurb: 'Big rock' }, crate: { label: 'Crate', blurb: 'Low cover' }, mesa: { label: 'Raised plateau', blurb: 'Stand on it, ramp on one side' }, ramp: { label: 'Ramp', blurb: 'Climbable slope' },
};
export const SIZE_RADIUS: Record<MapSize, number> = { small: 12, medium: 17, large: 25, xlarge: 33, huge: 70 };
export const SIZE_CAP: Record<MapSize, number> = { small: 6, medium: 8, large: 10, xlarge: 10, huge: 20 };
const THEMES: Record<MapStyle, ArenaSpec['theme']> = {
  city: { floor: 0x2a2f3c, wall: 0x39506e, sky: 0x1a2040, accent: 0x40f0ff, fog: 0x232a4a }, castle: { floor: 0x7b8a58, wall: 0x8f8a7e, sky: 0x8fb4e0, accent: 0xf0c050, fog: 0xb4c4d4 },
  nature: { floor: 0x4f7a3c, wall: 0x6a6a5a, sky: 0x7fc0e8, accent: 0xb6f070, fog: 0xa0c8b0 }, custom: { floor: 0x4a4658, wall: 0x7a7490, sky: 0x2a2a44, accent: 0xc9a24a, fog: 0x34344e } };
export const MAX_PIECES = 400;

const swap = (rot: number) => rot % 2 === 1;
/** Convert a saved map into a playable arena spec. */
export function customToSpec(m: CustomMap): ArenaSpec {
  const R = SIZE_RADIUS[m.size], colliders: Collider[] = [], blds: Building[] = [], plats: Platform[] = [];
  for (const p of m.pieces) {
    const sw = swap(p.rot);
    switch (p.t) {
      case 'building': case 'house': { const hx = (p.t === 'building' ? 3.5 : 2.5), h = p.t === 'building' ? 10 : 5, b: Building = { x: p.x, z: p.z, hx: sw ? hx * 0.8 : hx, hz: sw ? hx : hx * 0.8, h, c: m.style === 'castle' ? 0x9a8a72 : undefined }; blds.push(b); rectColl(colliders, b); break; }
      case 'tower': colliders.push({ x: p.x, z: p.z, r: 2.2, h: 13 }); break;
      case 'wall': { const hx = sw ? 0.7 : 3, hz = sw ? 3 : 0.7; for (let k = -2; k <= 2; k++) colliders.push({ x: p.x + (sw ? 0 : k * 1.3), z: p.z + (sw ? k * 1.3 : 0), r: 0.9, h: 3.2 }); void hx; void hz; break; }
      case 'pillar': colliders.push({ x: p.x, z: p.z, r: 1.2, h: 6 }); break;
      case 'tree': colliders.push({ x: p.x, z: p.z, r: 0.8, h: 7 }); break;
      case 'rock': colliders.push({ x: p.x, z: p.z, r: 1.8, h: 3 }); break;
      case 'crate': colliders.push({ x: p.x, z: p.z, r: 1, h: 1.3 }); break;
      case 'mesa': { plats.push({ k: 'box', x: p.x, z: p.z, hx: 5, hz: 4, y: 2.4 }); const d = p.rot; const off = d === 0 ? [0, 7.4] : d === 2 ? [0, -7.4] : d === 1 ? [8.4, 0] : [-8.4, 0];
        plats.push({ k: 'ramp', x: p.x + off[0], z: p.z + off[1], hx: d % 2 ? 4 : 2.5, hz: d % 2 ? 2.5 : 3.4, y: 0, y1: 2.4, dir: ((d + 2) % 4) as 0 | 1 | 2 | 3 }); break; }
      case 'ramp': plats.push({ k: 'ramp', x: p.x, z: p.z, hx: p.rot % 2 ? 3 : 2, hz: p.rot % 2 ? 2 : 3, y: 0, y1: 2.4, dir: p.rot }); break;
    }
  }
  colliders.push(...platformColliders(plats));
  const base = mk('custom_' + m.id, m.name, m.size, R, colliders, 'Custom map by you.', THEMES[m.style]);
  const spawns = m.spawns.map(s => ({ x: s.x, z: s.z, yaw: Math.atan2(-s.x, -s.z) }));
  return { ...base, maxPlayers: Math.max(2, Math.min(SIZE_CAP[m.size], spawns.length)), spawns: spawns.length >= 2 ? spawns : base.spawns, buildings: blds, platforms: plats, style: m.style === 'custom' ? 'custom' : m.style, custom: true };
}

export function validateMap(m: CustomMap): string[] {
  const e: string[] = [], R = SIZE_RADIUS[m.size];
  if (!m.name.trim()) e.push('Give your map a name.');
  if (m.spawns.length < 2) e.push('Place at least 2 player spawn points.');
  if (m.spawns.length > SIZE_CAP[m.size]) e.push(`A ${m.size} map holds at most ${SIZE_CAP[m.size]} spawn points.`);
  const spec = customToSpec(m);
  if (m.spawns.some(s => Math.hypot(s.x, s.z) > R - 1.2)) e.push('A spawn point is outside the map edge.');
  if (m.spawns.some(s => spec.colliders.some(c => Math.hypot(s.x - c.x, s.z - c.z) < c.r + 0.7))) e.push('A spawn point is inside a solid object.');
  if (m.pieces.length > MAX_PIECES) e.push('Too many pieces.');
  return e;
}

const num = (v: unknown, lo: number, hi: number, d = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const TYPES = Object.keys(PIECE_INFO) as PieceType[], SIZES: MapSize[] = ['small', 'medium', 'large', 'xlarge', 'huge'], STYLES: MapStyle[] = ['city', 'castle', 'nature', 'custom'];
/** Sanitize untrusted data (localStorage or another player's host) into a safe map. */
export function parseMap(raw: unknown): CustomMap | null {
  const o = raw as any; if (!o || typeof o !== 'object') return null;
  const size: MapSize = SIZES.includes(o.size) ? o.size : 'medium', R = SIZE_RADIUS[size], style: MapStyle = STYLES.includes(o.style) ? o.style : 'custom';
  const id = String(o.id ?? '').replace(/[^a-z0-9_]/gi, '').slice(0, 24) || 'map' + Date.now().toString(36);
  const pieces: CustomPiece[] = (Array.isArray(o.pieces) ? o.pieces : []).slice(0, MAX_PIECES).filter((p: any) => p && TYPES.includes(p.t)).map((p: any) => ({ t: p.t as PieceType, x: num(p.x, -R, R), z: num(p.z, -R, R), rot: (Math.floor(num(p.rot, 0, 3)) % 4) as 0 | 1 | 2 | 3 }));
  const spawns = (Array.isArray(o.spawns) ? o.spawns : []).slice(0, 20).map((s: any) => ({ x: num(s?.x, -R, R), z: num(s?.z, -R, R) }));
  return { id, name: String(o.name ?? 'Custom map').replace(/[<>&"]/g, '').slice(0, 24) || 'Custom map', size, style, pieces, spawns };
}

const KEY = 'aetherfall.maps';
export function loadMaps(): CustomMap[] { try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return (Array.isArray(a) ? a : []).map(parseMap).filter((m): m is CustomMap => !!m); } catch { return []; } }
export function saveMaps(list: CustomMap[]) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage unavailable */ } }
/** Maps currently registered (so a multiplayer host can send the data of the map it picked). */
export const customRegistry = new Map<string, CustomMap>();
export function registerCustom(m: CustomMap) { const spec = customToSpec(m); customRegistry.set(spec.id, m); registerArena(spec); return spec; }
export function unregisterCustom(id: string) { customRegistry.delete('custom_' + id); unregisterArena('custom_' + id); }
/** Register every saved map so it appears in the arena list. */
export function registerSavedMaps(list: CustomMap[] = loadMaps()) { for (const m of list) registerCustom(m); }
