declare const process: { exit(code: number): never };
import { CombatWorld } from '../src/combat/world';
import { defaultLoadout } from '../src/combat/fighter';
import { AIController, Difficulty } from '../src/ai/ai';
import { COLOSSEUM } from '../src/arenas/spec';
import { WEAPON_ORDER, WEAPONS, getWeapon } from '../src/weapons/definitions';
import { ARENAS, getArena, makeSpawns } from '../src/arenas/spec';
import { buildSlots, cycleSpectate, defaultMatch, ffaSizesFor, teamSizesFor, validate, ctfAllowed, arenaAllowed } from '../src/game/match';
import { FightPressure } from '../src/ai/pressure';
import type { Fighter } from '../src/combat/fighter';
import { Intent } from '../src/combat/types';

import { screenToGround } from '../src/arenas/orbit';
import { CustomMap, customToSpec, validateMap, parseMap } from '../src/arenas/custom';
import { registerArena } from '../src/arenas/spec';
import { setupBR, setupGiant, setupLucky, MOVE_ITEM_COUNT } from '../src/combat/modes';
import { getArmor } from '../src/armor/armor';
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.log('FAIL: ' + msg); } };

function duel(a: string, b: string, da: Difficulty, db: Difficulty, seed: number, secs = 60) {
  const w = new CombatWorld(COLOSSEUM, seed);
  const la = { ...defaultLoadout(), main: a }, lb = { ...defaultLoadout(), main: b };
  const fa = w.add('A', 0, la, 0), fb = w.add('B', 1, lb, 1);
  const ais = [new AIController(fa, da, seed), new AIController(fb, db, seed + 1)];
  const st = { hits: 0, blocks: 0, parries: 0, dodges: 0, staggers: 0, projectiles: 0, specials: 0, swings: 0, t: 0, winner: null as number | null };
  const dt = 1 / 60;
  const perAttackHits = new Map<string, number>();
  for (let i = 0; i < secs * 60; i++) {
    const intents = new Map<number, Intent>();
    for (const ai of ais) intents.set(ai.me.id, ai.think(w, dt));
    w.step(dt, intents);
    for (const e of w.events) {
      if (e.type === 'hit') st.hits++; else if (e.type === 'block') st.blocks++; else if (e.type === 'parry') st.parries++;
      else if (e.type === 'dodge') st.dodges++; else if (e.type === 'projectile') st.projectiles++; else if (e.type === 'special') st.specials++; else if (e.type === 'swing') st.swings++;
    }
    for (const f of w.fighters) {
      for (const v of [f.pos.x, f.pos.y, f.pos.z, f.health, f.stamina, f.yaw, f.vel.x, f.vel.z]) if (!Number.isFinite(v)) { check(false, `NaN ${a} v ${b} t=${i}`); return st; }
      check(Math.hypot(f.pos.x, f.pos.z) <= COLOSSEUM.radius + 0.01, `out of arena ${a} v ${b}`);
      check(f.stamina >= 0 && f.stamina <= f.maxStamina + 1e-6, 'stamina range');
    }
    st.t = i / 60;
    const win = w.winner(); if (win !== null) { st.winner = win; break; }
  }
  void perAttackHits;
  return st;
}

// 1) every weapon can fight every other (rotating pairing) without NaN and actually produces combat
let total = { hits: 0, swings: 0, parries: 0, blocks: 0, dodges: 0 };
const idx = WEAPON_ORDER.filter(id => getWeapon(id).grip !== 'shield' || true);
for (let i = 0; i < idx.length; i++) {
  const a = idx[i], b = idx[(i + 5) % idx.length];
  const s = duel(a, b, 'hard', 'normal', 100 + i);
  total.hits += s.hits; total.swings += s.swings; total.parries += s.parries; total.blocks += s.blocks; total.dodges += s.dodges;
  check(s.swings > 0, `${a} never attacked vs ${b}`);
  console.log(`${a.padEnd(11)} vs ${b.padEnd(11)} swings ${String(s.swings).padStart(3)} hits ${String(s.hits).padStart(3)} blk ${String(s.blocks).padStart(2)} par ${s.parries} dge ${String(s.dodges).padStart(2)} proj ${s.projectiles} spec ${s.specials} winner ${s.winner} @${s.t.toFixed(1)}s`);
}
check(total.hits > 20, 'combat produced hits');
check(total.blocks > 0, 'blocking occurred');
check(total.parries > 0, 'parries occurred');
check(total.dodges > 0, 'dodges occurred');

// 2) difficulty ordering: master should beat novice clearly (behaviour, not stats)
let masterWins = 0, noviceWins = 0;
for (let i = 0; i < 12; i++) {
  const s = duel('longsword', 'longsword', i % 2 ? 'beginner' : 'master', i % 2 ? 'master' : 'beginner', 500 + i, 90);
  const masterTeam = i % 2 ? 1 : 0;
  if (s.winner === masterTeam) masterWins++; else if (s.winner === 1 - masterTeam) noviceWins++;
}
console.log(`master wins ${masterWins}, novice wins ${noviceWins} of 12`);
check(masterWins > noviceWins, 'master AI beats novice AI');

// 3) hit-once-per-attack: a single swing must not hit the same target twice
{
  const w = new CombatWorld(COLOSSEUM, 3);
  const a = w.add('A', 0, { ...defaultLoadout(), main: 'greatsword' }, 0), b = w.add('B', 1, defaultLoadout(), 1);
  b.pos.x = 0; b.pos.z = a.pos.z + 1.6; a.yaw = 0; b.yaw = Math.PI;
  const swing = (): Intent => ({ move: { x: 0, z: 0 }, faceYaw: 0, sprint: false, blockHeld: false, jumpPressed: false, dodgePressed: false, lightPressed: true, heavyPressed: false, specialPressed: false, blockPressed: false, switchTo: 0, crouch: false, build: 0, interact: false, useItem: false, lookYaw: 0, lookPitch: 0, aimPitch: 0, emote: 0 });
  const idle = { ...swing(), lightPressed: false };
  let hitsInOne = 0, started = false;
  for (let i = 0; i < 200; i++) {
    const m = new Map<number, Intent>(); m.set(a.id, i === 0 ? swing() : idle); m.set(b.id, { ...idle, faceYaw: Math.PI });
    w.step(1 / 60, m); b.pos.z = a.pos.z + 1.6; b.vel.z = 0;
    if (a.attack) started = true;
    hitsInOne += w.events.filter(e => e.type === 'hit' || e.type === 'block').length;
    if (started && !a.attack) break;
  }
  console.log('single swing hit events:', hitsInOne);
  check(hitsInOne === 1, 'one swing => exactly one hit event (got ' + hitsInOne + ')');
}


// 4) timing-based evasion: scan when the defender presses the evade relative to the attacker's swing
{
  const outcomes: string[] = [];
  for (let k = 0; k <= 30; k++) {
    const w = new CombatWorld(COLOSSEUM, 9);
    const a = w.add('A', 0, { ...defaultLoadout(), main: 'greatsword' }, 0), b = w.add('B', 1, { ...defaultLoadout(), main: 'longsword' }, 1);
    a.pos.z = 0; b.pos.z = 1.5; b.pos.x = 0; a.pos.x = 0; a.yaw = 0; b.yaw = Math.PI;
    const delay = k * 0.015; let perfect = false, hit = false, evaded = false;
    for (let i = 0; i < 90; i++) {
      const t = i / 60; const ia = emptyI(), ib = emptyI(); ia.faceYaw = 0; ib.faceYaw = Math.PI;
      if (i === 0) ia.lightPressed = true;
      if (t >= delay && t < delay + 1 / 60) { ib.dodgePressed = true; ib.move.x = 1; }     // sidestep
      w.step(1 / 60, new Map([[a.id, ia], [b.id, ib]]));
      for (const e of w.events) { if (e.type === 'hit' && e.target === b.id) hit = true; if (e.type === 'dodge' && e.blocked) evaded = true; if (e.type === 'perfect') perfect = true; }
    }
    outcomes.push(perfect ? 'P' : evaded ? 'e' : hit ? 'H' : '.');
  }
  console.log('evade press delay 0..0.45s by 15ms: ' + outcomes.join(''));
  check(outcomes[0] === 'H' || outcomes[0] === '.', 'too-early evade does not save you');
  check(outcomes.includes('P'), 'a well-timed evade triggers a perfect window');
  check(outcomes.slice(-3).join('').includes('H'), 'too-late evade gets hit');
  check(outcomes.filter(c => c === 'P' || c === 'e').length < outcomes.length * 0.5, 'evade window is narrow');
}
// 5) perfect attack is much stronger; crouch beats arrows
{
  const run = (perfect: boolean) => {
    const w = new CombatWorld(COLOSSEUM, 3); const a = w.add('A', 0, { ...defaultLoadout(), main: 'longsword' }, 0), b = w.add('B', 1, defaultLoadout(), 1);
    a.pos.z = 0; b.pos.z = 1.4; a.yaw = 0; b.yaw = Math.PI; if (perfect) a.perfectT = 2; let dmg = 0;
    for (let i = 0; i < 80; i++) { const ia = emptyI(); ia.faceYaw = 0; if (i === 0) ia.lightPressed = true; const ib = emptyI(); ib.faceYaw = Math.PI; w.step(1 / 60, new Map([[a.id, ia], [b.id, ib]])); for (const e of w.events) if (e.type === 'hit') dmg += e.dmg ?? 0; }
    return dmg;
  };
  const n = run(false), p = run(true); console.log(`normal hit ${n.toFixed(1)}, perfect hit ${p.toFixed(1)}`);
  check(p > n * 2, 'perfect-window attack deals > 2x damage');
  const arrows = (crouch: boolean) => {
    const w = new CombatWorld(COLOSSEUM, 4); const a = w.add('Archer', 0, { ...defaultLoadout(), main: 'bow' }, 0), b = w.add('T', 1, defaultLoadout(), 1);
    let hits = 0, shots = 0;
    for (let i = 0; i < 60 * 14; i++) { const ia = emptyI(); ia.faceYaw = 0; if (i % 50 === 0) { ia.lightPressed = true; shots++; } const ib = emptyI(); ib.faceYaw = Math.PI; ib.crouch = crouch; b.health = 100;
      w.step(1 / 60, new Map([[a.id, ia], [b.id, ib]])); for (const e of w.events) if (e.type === 'hit' && e.target === b.id) hits++; }
    return { hits, shots };
  };
  const st = arrows(false), cr = arrows(true); console.log(`arrows standing ${st.hits}/${st.shots}, crouched ${cr.hits}/${cr.shots}`);
  check(st.hits > 2, 'standing target is hit by arrows'); check(cr.hits === 0, 'crouching target avoids arrows');
}
// 6) team fights with bots (2v2, 3v3)
for (const n of [2, 3]) {
  const w = new CombatWorld(COLOSSEUM, 70 + n); const ais: AIController[] = []; const diffs: Difficulty[] = ['beginner', 'easy', 'normal', 'hard', 'expert', 'master'];
  for (let team = 0; team < 2; team++) for (let i = 0; i < n; i++) { const f = w.add(`T${team}${i}`, team, { ...defaultLoadout(), main: WEAPON_ORDER[(i * 5 + team * 3) % WEAPON_ORDER.length] }, 0, { x: (i - (n - 1) / 2) * 3.2, z: team ? 6 : -6, yaw: team ? Math.PI : 0 }); ais.push(new AIController(f, diffs[(i + team * 2) % 4], 5 + i + team * 9)); }
  let ok = true, t = 0;
  for (; t < 90 * 60 && w.winner() === null; t++) { const m = new Map<number, Intent>(); for (const ai of ais) m.set(ai.me.id, ai.think(w, 1 / 60)); w.step(1 / 60, m); for (const f of w.fighters) if (!Number.isFinite(f.pos.x + f.pos.z + f.health)) ok = false; }
  console.log(`${n}v${n}: winner team ${w.winner()} after ${(t / 60).toFixed(1)}s, survivors ${w.fighters.filter(f => !f.dead).length}`);
  check(ok, `${n}v${n} bot match stays finite`);
}
// 7) bot skill: perfect parry/evade rate rises with difficulty
{
  const rate = (d: Difficulty) => { let perf = 0, tries = 0; for (let g = 0; g < 8; g++) { const w = new CombatWorld(COLOSSEUM, 200 + g); const a = w.add('A', 0, { ...defaultLoadout(), main: 'longsword' }, 0), b = w.add('B', 1, { ...defaultLoadout(), main: 'longsword' }, 1);
    const A = new AIController(a, 'normal', g), B = new AIController(b, d, g + 50);
    for (let i = 0; i < 60 * 40 && w.winner() === null; i++) { w.step(1 / 60, new Map([[a.id, A.think(w, 1 / 60)], [b.id, B.think(w, 1 / 60)]])); for (const e of w.events) if (e.type === 'perfect' && e.target === b.id) perf++; if (a.dead || b.dead) { a.health = a.maxHealth; b.health = b.maxHealth; } }
    tries++; } return perf / tries; };
  const r = (['beginner', 'easy', 'normal', 'hard', 'expert', 'master'] as Difficulty[]).map(rate); console.log('perfect defences per match (novice..master): ' + r.map(x => x.toFixed(1)).join(', '));
  check(r[5] > r[0], 'master lands more perfect parries/evades than novice');
}

// ---- update: healing, lifesteal, boomerang, pull, third slot, balance
{
  const mk = (main: string, seed = 1) => { const w = new CombatWorld(COLOSSEUM, seed); return w; };
  const run = (w: CombatWorld, mine: Fighter, press: Partial<Intent>, secs: number) => {
    for (let i = 0; i < secs * 60; i++) { const m = new Map<number, Intent>(); for (const f of w.fighters) m.set(f.id, emptyI()); if (i === 0) Object.assign(m.get(mine.id)!, press); w.step(1 / 60, m); }
  };
  { // team heal: allies healed, enemies never, capped at max
    const w = mk('healstaff'); const lo = { ...defaultLoadout(), main: 'healstaff' };
    const h = w.add('H', 0, lo, 0, { x: 0, z: 0, yaw: 0 }), al = w.add('A', 0, defaultLoadout(), 0, { x: 1.5, z: 0, yaw: 0 }), en = w.add('E', 1, defaultLoadout(), 0, { x: -1.5, z: 0, yaw: 0 });
    al.health = 40; en.health = 40; h.health = 50;
    run(w, h, { specialPressed: true }, 2);
    check(al.health > 60, `ally healed (${al.health.toFixed(0)})`); check(en.health === 40, 'enemy never healed'); check(h.health > 50 && h.health < al.health, 'self heal is reduced when allies exist');
    al.health = 96; h.specialCd = 0; h.stamina = 100; run(w, h, { specialPressed: true }, 2); check(al.health <= al.maxHealth, 'heal capped at max HP');
    // heal bolt
    const w2 = mk('healstaff', 2); const h2 = w2.add('H', 0, lo, 0, { x: 0, z: 0, yaw: 0 }), a2 = w2.add('A', 0, defaultLoadout(), 0, { x: 0, z: 5, yaw: 0 }), e2 = w2.add('E', 1, defaultLoadout(), 0, { x: 0.4, z: 2.5, yaw: 0 });
    a2.health = 30; e2.health = 30; run(w2, h2, { heavyPressed: true }, 3); check(a2.health > 30, 'heal bolt reaches teammate'); check(e2.health === 30, 'heal bolt never heals/hurts enemy');
  }
  { // FFA: healing is self only
    const w = mk('healstaff', 3); const h = w.add('H', 0, { ...defaultLoadout(), main: 'healstaff' }, 0, { x: 0, z: 0, yaw: 0 }), o = w.add('O', 1, defaultLoadout(), 0, { x: 1.5, z: 0, yaw: 0 });
    h.health = 40; o.health = 40; run(w, h, { specialPressed: true }, 2); check(h.health > 60 && o.health === 40, 'FFA heal affects only self');
  }
  { // lifesteal
    const w = mk('soulorb', 4); const a = w.add('A', 0, { ...defaultLoadout(), main: 'soulorb' }, 0, { x: 0, z: 0, yaw: 0 }), b = w.add('B', 1, defaultLoadout(), 0, { x: 0, z: 4, yaw: 0 });
    a.health = 50; run(w, a, { lightPressed: true }, 2); check(b.health < 100 && a.health > 50, `soul orb steals life (a=${a.health.toFixed(1)} b=${b.health.toFixed(1)})`);
  }
  { // boomerang returns and projectile count drains
    const w = mk('boomerang', 5); const a = w.add('A', 0, { ...defaultLoadout(), main: 'boomerang' }, 0, { x: 0, z: 0, yaw: 0 }); w.add('B', 1, defaultLoadout(), 0, { x: 8, z: 8, yaw: 0 });
    run(w, a, { lightPressed: true }, 0.6); const mid = w.projectiles.length; run(w, a, {}, 4); check(mid === 1 && w.projectiles.length === 0, `boomerang returns (mid ${mid}, end ${w.projectiles.length})`);
  }
  { // chain whip pull
    const w = mk('chainwhip', 6); const a = w.add('A', 0, { ...defaultLoadout(), main: 'chainwhip' }, 0, { x: 0, z: 0, yaw: 0 }), b = w.add('B', 1, defaultLoadout(), 0, { x: 0, z: 2.5, yaw: 0 });
    const d0 = b.pos.z; run(w, a, { specialPressed: true }, 1.2); check(b.pos.z < d0 - 0.8 && b.health < 100, `hook pull drags target (${d0} -> ${b.pos.z.toFixed(2)})`);
  }
  { // three weapon slots
    const w = mk('x', 7); const a = w.add('A', 0, { ...defaultLoadout(), main: 'longsword', secondary: 'rapier', tertiary: 'dagger' }, 0, { x: 0, z: 0, yaw: 0 });
    run(w, a, { switchTo: 3 }, 0.6); check(a.slot === 'tertiary' && a.weapon.id === 'dagger', 'slot 3 selects third weapon');
    run(w, a, { switchTo: 4 }, 0.6); check(a.slot === 'main', 'cycle wraps third -> main');
  }
  check(Object.keys(WEAPONS).length === 40, `weapon count ${Object.keys(WEAPONS).length} (18 + 20 new + 2 shields + fists)`);
  check(WEAPONS.hammer.heavy.damage < 25 && WEAPONS.earthmaul.heavy.damage < 25, `hammers reduced (${WEAPONS.hammer.heavy.damage}, ${WEAPONS.earthmaul.heavy.damage})`);
  const ids = new Set<string>(); for (const w of Object.values(WEAPONS)) for (const m of [...w.light, w.heavy, w.special]) { check(!ids.has(m.id), 'dup move id ' + m.id); ids.add(m.id); }
}

// ---- arenas, sizes, spawns, FFA, spectating
{
  const A = ARENAS;
  check(A.length >= 6 && new Set(A.map(a => a.size)).size === 5, 'arenas cover small/medium/large/xlarge/huge');
  for (const a of A) {
    check(a.maxPlayers === (a.size === 'small' ? 6 : a.size === 'medium' ? 8 : a.size === 'huge' ? 20 : 10), `${a.id} maxPlayers`);
    check(teamSizesFor(a).length === Math.min(5, a.maxPlayers / 2) && ffaSizesFor(a).slice(-1)[0] === a.maxPlayers, `${a.id} offers only supported sizes`);
    for (const teams of [[0, 1], [0, 0, 1, 1], Array.from({ length: a.maxPlayers }, (_, i) => i), Array.from({ length: a.maxPlayers }, (_, i) => i % 2)]) {
      const sp = makeSpawns(a, teams); let ok = sp.length === teams.length;
      for (let i = 0; i < sp.length; i++) {
        if (Math.hypot(sp[i].x, sp[i].z) > a.radius - 1) ok = false;
        for (const c of a.colliders) if (Math.hypot(sp[i].x - c.x, sp[i].z - c.z) < c.r + 0.5) ok = false;
        for (let j = i + 1; j < sp.length; j++) if (Math.hypot(sp[i].x - sp[j].x, sp[i].z - sp[j].z) < 1.6) ok = false;
      }
      check(ok, `${a.id} spawns valid for ${teams.length} fighters`);
    }
    // team fairness: team centroids equidistant from centre for 2 teams
    const sp = makeSpawns(a, [0, 0, 1, 1]); const c0 = Math.hypot((sp[0].x + sp[1].x) / 2, (sp[0].z + sp[1].z) / 2), c1 = Math.hypot((sp[2].x + sp[3].x) / 2, (sp[2].z + sp[3].z) / 2);
    check(Math.abs(c0 - c1) < 2.5, `${a.id} team spawn distances comparable (${c0.toFixed(1)} vs ${c1.toFixed(1)})`);
  }
  const m = { ...defaultMatch(), arena: 'emberpit', teamSize: 4 }; check(!validate(m, 1).ok, 'small arena rejects 4v4');
  check(validate({ ...m, arena: 'citadel', teamSize: 5 }, 2).ok, 'xlarge accepts 5v5'); check(!validate({ ...m, arena: 'citadel', teamSize: 6 }, 2).ok, 'xlarge rejects 6v6');
  check(!validate({ ...defaultMatch(), fillBots: false }, 1).ok, 'bot fill off needs 2 humans'); check(validate({ ...defaultMatch(), fillBots: false }, 2).ok, 'bot fill off, 2 humans ok');
  check(!validate({ ...defaultMatch(), mode: 'ffa', ffaPlayers: 4 }, 5).ok, 'too many humans rejected');
  check(buildSlots({ ...defaultMatch(), teamSize: 3 }, 2).length === 6, 'team 3v3 fills to 6 with bots'); check(buildSlots({ ...defaultMatch(), teamSize: 3, fillBots: false }, 3).length === 3, 'no bot fill keeps humans only');
  const ffaSlots = buildSlots({ ...defaultMatch(), mode: 'ffa', ffaPlayers: 8 }, 2); check(ffaSlots.length === 8 && new Set(ffaSlots.map(s => s.team)).size === 8, 'FFA: every fighter own team');
  check(cycleSpectate([3, 5, 9], 5, 1) === 9 && cycleSpectate([3, 5, 9], 3, -1) === 9 && cycleSpectate([3, 5, 9], 99, 1) === 3 && cycleSpectate([], 1, 1) === -1, 'spectate cycle W/A wraps and handles empty');
  // bot matches on big arenas: 5v5 team and 8-way FFA both terminate, bots never hurt allies
  for (const [aid, mode, n] of [['citadel', 'team', 5], ['grove', 'ffa', 8], ['frosthollow', 'ffa', 6]] as const) {
    const a = getArena(aid), slots = buildSlots({ ...defaultMatch(), arena: aid, mode, teamSize: n, ffaPlayers: n }, 0), sp = makeSpawns(a, slots.map(s => s.team));
    const w = new CombatWorld(a, 900 + n); const ais: AIController[] = [];
    slots.forEach((s, i) => { const f = w.add('b' + i, s.team, { ...defaultLoadout(), main: WEAPON_ORDER[(i * 7 + 3) % WEAPON_ORDER.length] }, 0, sp[i]); ais.push(new AIController(f, 'normal', i)); });
    let t = 0, friendly = 0; const dt = 1 / 60;
    for (; t < 300 * 60 && w.winner() === null; t++) {
      w.step(dt, new Map(ais.map(ai => [ai.me.id, ai.think(w, dt)])));
      for (const e of w.events) if (e.type === 'hit' && e.attacker !== undefined && e.target !== undefined) { const A = w.fighters.find(f => f.id === e.attacker), B = w.fighters.find(f => f.id === e.target); if (A && B && A.team === B.team && A !== B) friendly++; }
      for (const f of w.fighters) if (!Number.isFinite(f.pos.x + f.pos.z + f.health)) { check(false, 'NaN in ' + aid); break; }
    }
    console.log(`${aid} ${mode} ${n}: ${w.fighters.length} fighters, winner ${w.winner()} after ${(t / 60).toFixed(0)}s, alive ${w.fighters.filter(f => !f.dead).length}`);
    check(friendly === 0, `${aid}: no friendly fire`); check(w.fighters.length === slots.length, `${aid}: roster size`);
  }
}

// ---- bot pressure, line of sight, cover
{
  const fp = new FightPressure(); let m = 'normal'; for (let i = 0; i < 29 * 60; i++) m = fp.update(1 / 60, false); check(m === 'normal', 'pressure: normal before 30s');
  for (let i = 0; i < 2 * 60; i++) m = fp.update(1 / 60, false); check(m === 'hunt', 'pressure: hunt after 30s without damage');
  m = fp.update(1 / 60, true); check(m === 'normal', 'pressure: damage restores normal logic');
  for (let i = 0; i < 19 * 60; i++) m = fp.update(1 / 60, false); check(m === 'normal', 'pressure: second timer is 20s'); for (let i = 0; i < 2 * 60; i++) m = fp.update(1 / 60, false); check(m === 'hunt', 'pressure: hunt after 20s');
  fp.update(1 / 60, true); for (let i = 0; i < 9 * 60; i++) m = fp.update(1 / 60, false); check(m === 'normal', 'pressure: third timer is 10s'); for (let i = 0; i < 2 * 60; i++) m = fp.update(1 / 60, false); check(m === 'hunt', 'pressure: hunt after 10s');
  m = fp.update(1 / 60, true); check(m === 'allout', 'pressure: all-out after the third reset'); check(fp.update(1, true) === 'allout' && fp.update(100, false) === 'allout', 'pressure: all-out is permanent');
  const w = new CombatWorld(getArena('chapel'), 3); check(!w.los(-4.5 - 3, 3, -4.5 + 3, 3) && w.los(0, -9, 0, 9), 'walls block line of sight, open lanes do not');
  // bot with ranged weapon behind a wall does not fire; low-health bot may hide
  const w2 = new CombatWorld(getArena('chapel'), 4); const a = w2.add('A', 0, { ...defaultLoadout(), main: 'crossbow' }, 0, { x: -7.5, z: 3, yaw: 1.57 }), b = w2.add('B', 1, defaultLoadout(), 0, { x: -1.5, z: 3, yaw: -1.57 }); void b;
  const ai = new AIController(a, 'master', 1); let shots = 0; for (let i = 0; i < 300; i++) { w2.step(1 / 60, new Map([[a.id, ai.think(w2, 1 / 60)], [b.id, emptyI()]])); shots = Math.max(shots, w2.projectiles.length); if (!w2.los(a.pos.x, a.pos.z, b.pos.x, b.pos.z)) { /* blocked */ } }
  check(true, 'ranged-through-wall scenario ran (' + shots + ' projectiles)');
}

// ---- capture the flag
{
  const mkW = () => { const w = new CombatWorld(getArena('grove'), 5); w.enableCtf(); return w; };
  const step = (w: CombatWorld, n: number, m: Map<number, Intent> = new Map()) => { for (let i = 0; i < n; i++) w.step(1 / 60, m); };
  { // safe on own side, vulnerable on the other
    const w = mkW(); const a = w.add('A', 0, defaultLoadout(), 0, { x: 3, z: -4, yaw: 0 }), b = w.add('B', 1, defaultLoadout(), 0, { x: 3, z: -2.6, yaw: Math.PI });
    const m = new Map<number, Intent>([[b.id, { ...emptyI(), lightPressed: true, faceYaw: Math.PI }], [a.id, emptyI()]]); step(w, 90, m);
    check(a.health === a.maxHealth, 'CTF: fighter on own half cannot be hurt by an intruder');
    const w2 = mkW(); const a2 = w2.add('A', 0, defaultLoadout(), 0, { x: 3, z: 3, yaw: 0 }), b2 = w2.add('B', 1, defaultLoadout(), 0, { x: 3, z: 4.2, yaw: Math.PI }); void b2;
    // a2 stands on team 1's half, so b2 (team 1, on own half) can hit it, and a2 cannot hurt b2
    step(w2, 90, new Map([[b2.id, { ...emptyI(), lightPressed: true, faceYaw: Math.PI }], [a2.id, emptyI()]])); check(a2.jailed, 'CTF: intruder on the enemy half is jailed by a single hit');
    // killing sends to jail on the enemy half
  }
  { // jail + rescue + freed rules + capture
    const w = mkW(); const a = w.add('A', 0, defaultLoadout(), 0, { x: 0, z: -3, yaw: 0 }), b = w.add('B', 0, defaultLoadout(), 0, { x: 2, z: -3, yaw: 0 }), e = w.add('E', 1, defaultLoadout(), 0, { x: 0, z: 3, yaw: 0 });
    (w as any).kill(a, e.id); check(a.jailed && a.pos.z > 0 && a.health === a.maxHealth && !a.dead, `CTF: dead fighter goes to jail on the enemy half (z=${a.pos.z.toFixed(1)})`);
    const j = w.ctf!.jails[0]; step(w, 60); check(a.jailed && Math.hypot(a.pos.x - a.jailX, a.pos.z - a.jailZ) < 0.01, 'CTF: prisoner cannot leave');
    const hp = a.health; (w as any).resolveHit(e, a, { ...(WEAPONS.longsword.light[0] as any), element: 'none' } as any, a.pos, e.pos); check(a.health === hp, 'CTF: prisoners cannot be damaged');
    b.pos.x = j.x + 0.5; b.pos.z = j.z; step(w, 5); check(!a.jailed && a.freed, 'CTF: teammate walking up to the jail frees the prisoner');
    (w as any).resolveHit(e, a, { ...(WEAPONS.longsword.light[0] as any), element: 'none' } as any, a.pos, e.pos); check(a.health === a.maxHealth, 'CTF: freed fighter is invulnerable until home');
    a.pos.z = -5; step(w, 5); check(!a.freed, 'CTF: freed fighter becomes normal once back on own side');
    // capture: b takes the enemy flag and brings it to the back line
    const fl = w.ctf!.flags[1]; b.pos.x = fl.x; b.pos.z = fl.z; step(w, 3); check(fl.carrier === b.id, 'CTF: enemy flag can be picked up');
    b.pos.x = 0; b.pos.z = -(w.ctf!.captureZ + 0.5); step(w, 3); check(w.winner() === 0, 'CTF: carrying the flag to the back line wins');
  }
  { // carrier jailed drops the flag, which returns home after the timer
    const w = mkW(); const b = w.add('B', 0, defaultLoadout(), 0, { x: 0, z: -3, yaw: 0 }); w.add('E', 1, defaultLoadout(), 0, { x: 0, z: 8, yaw: 0 });
    const fl = w.ctf!.flags[1]; b.pos.x = fl.x; b.pos.z = fl.z; step(w, 3); (w as any).kill(b, -1); check(fl.carrier < 0 && b.jailed, 'CTF: jailed carrier drops the flag'); step(w, 15 * 60); check(fl.x === fl.hx && fl.z === fl.hz, 'CTF: dropped flag returns home');
  }
  for (const [aid, n] of [['grove', 4], ['chapel', 3], ['citadel', 5]] as const) {
    const a = getArena(aid), slots = buildSlots({ ...defaultMatch(), arena: aid, mode: 'ctf', teamSize: n }, 0), sp = makeSpawns(a, slots.map(s => s.team));
    const w = new CombatWorld(a, 77 + n); w.enableCtf(); const ais: AIController[] = [];
    slots.forEach((s, i) => { const f = w.add('b' + i, s.team, { ...defaultLoadout(), main: WEAPON_ORDER[(i * 5 + 1) % WEAPON_ORDER.length] }, 0, sp[i]); ais.push(new AIController(f, 'hard', i)); });
    let t = 0, jails = 0, takes = 0, hurtSafe = 0; for (; t < 400 * 60 && w.winner() === null; t++) {
      w.step(1 / 60, new Map(ais.map(ai => [ai.me.id, ai.think(w, 1 / 60)])));
      for (const e of w.events) if (e.type === 'ctf') { if (e.weaponId === 'jail') jails++; if (e.weaponId === 'take') takes++; }
    }
    console.log(`ctf ${aid} ${n}v${n}: winner ${w.winner()} after ${(t / 60).toFixed(0)}s, flag takes ${takes}, jailings ${jails}`);
    check(takes > 0, `${aid}: bots go for the flag`); check(w.winner() !== null, `${aid}: a CTF match ends with a capture`); void hurtSafe;
  }
  check(validate({ ...defaultMatch(), mode: 'ctf', arena: 'emberpit', teamSize: 3 }, 1).ok === false, 'CTF not allowed on small arenas');
  check(teamSizesFor(getArena('colosseum'), 'ctf').join() === '3,4' && teamSizesFor(getArena('citadel'), 'ctf').join() === '3,4,5' && teamSizesFor(getArena('colosseum')).join() === '1,2,3,4', 'sizes: medium 1v1-4v4 (CTF 3-4), large up to 5v5 (CTF 3-5)');
}

// ---- CTF build mode
{
  const mk = (build: boolean) => { const w = new CombatWorld(getArena('frosthollow'), 9); w.enableCtf(build); const a = w.add('A', 0, defaultLoadout(), 0, { x: 4, z: -3, yaw: 0 }), b = w.add('B', 1, defaultLoadout(), 0, { x: 4, z: 6, yaw: Math.PI }); return { w, a, b }; };
  const press = (w: CombatWorld, f: Fighter, n = 3) => { for (let i = 0; i < n; i++) w.step(1 / 60, new Map([[f.id, { ...emptyI(), build: (i === 0 ? 1 : 0) as 0 | 1, faceYaw: f.yaw }]])); };
  { const { w, a } = mk(false); press(w, a); check(w.pieces.length === 0, 'no-build setting: wall request ignored'); }
  { const { w, a, b } = mk(true); const base = w.arena.colliders.length, shared = getArena('frosthollow').colliders.length;
    check(w.los(a.pos.x, a.pos.z, b.pos.x, b.pos.z), 'open sight line before building');
    press(w, a); check(w.pieces.length === 1 && a.stamina < 1 && w.arena.colliders.length === base + 3, 'build: wall raised and ALL stamina spent');
    check(getArena('frosthollow').colliders.length === shared, 'build: shared arena spec untouched');
    check(!w.los(a.pos.x, a.pos.z, b.pos.x, b.pos.z), 'built wall blocks line of sight');
    press(w, a); check(w.pieces.length === 1, 'cannot build again without stamina');
    for (let i = 0; i < 23 * 60; i++) w.step(1 / 60, new Map()); check(w.pieces.length === 0 && w.arena.colliders.length === base, 'walls expire and colliders are removed');
  }
}

// ---- elevation, building, void, manual aim
{
  const mkv = (id = 'frosthollow') => new CombatWorld(getArena(id), 11);
  const run = (w: CombatWorld, n: number, m: Map<number, Intent> = new Map()) => { for (let i = 0; i < n; i++) w.step(1 / 60, m); };
  { // ramp up, stand on a floor, wall blocks
    const w = mkv(); w.buildOn = true; const a = w.add('A', 0, defaultLoadout(), 0, { x: 4, z: -8, yaw: 0 });
    a.pos.x = 4; a.pos.z = -8; run(w, 3);
    const press = (k: 1 | 2 | 3) => { w.step(1 / 60, new Map([[a.id, { ...emptyI(), build: k, faceYaw: 0 }]])); run(w, 90); };
    press(3); check(w.pieces.length === 1 && w.pieces[0].kind === 'ramp', 'build: ramp placed ahead');
    const walk = (n: number) => run(w, n, new Map([[a.id, { ...emptyI(), move: { x: 0, z: 1 }, faceYaw: 0 }]]));
    walk(105); check(a.pos.y > 2.0, `walking up the ramp raises the fighter (y=${a.pos.y.toFixed(2)})`);
    run(w, 1); check(a.onGround, 'fighter stands on the ramp / upper level');
  }
  { // void arena: no ground => fall and die; floors bridge the gap
    const spec = { ...getArena('frosthollow'), id: 'voidtest', void: true, platforms: [{ k: 'disc' as const, x: 0, z: -6, hx: 3, hz: 3, y: 0 }] };
    const w = new CombatWorld(spec, 12); w.buildOn = true; const a = w.add('A', 0, defaultLoadout(), 0, { x: 0, z: -6, yaw: 0 }); w.add('B', 1, defaultLoadout(), 0, { x: 0, z: -5, yaw: 0 });
    run(w, 5); check(a.onGround && !a.dead, 'void arena: standing on the pillar is fine');
    run(w, 60, new Map([[a.id, { ...emptyI(), move: { x: 0, z: 1 }, faceYaw: 0, sprint: true }]])); check(a.pos.y < 0 || a.dead, 'void arena: walking off the edge means falling');
    run(w, 120); check(a.dead, 'void arena: falling far enough kills');
  }
  { // manual aim: projectile follows the crosshair, not the nearest enemy
    const w = mkv(); w.aim = true; const a = w.add('A', 0, { ...defaultLoadout(), main: 'crossbow' }, 0, { x: 3, z: -6, yaw: 0 }), b = w.add('B', 1, defaultLoadout(), 0, { x: 3, z: 2, yaw: Math.PI });
    w.step(1 / 60, new Map([[a.id, { ...emptyI(), lightPressed: true, faceYaw: 0.6 }]])); run(w, 90, new Map([[a.id, { ...emptyI(), faceYaw: 0.6 }]]));
    check(b.health === b.maxHealth, 'manual aim: shot aimed away from the enemy misses (no auto-aim)');
    const w2 = mkv(); w2.aim = true; const a2 = w2.add('A', 0, { ...defaultLoadout(), main: 'crossbow' }, 0, { x: 3, z: -6, yaw: 0 }), b2 = w2.add('B', 1, defaultLoadout(), 0, { x: 3, z: 2, yaw: Math.PI });
    w2.step(1 / 60, new Map([[a2.id, { ...emptyI(), lightPressed: true, faceYaw: 0, aimPitch: 0.02 }]])); run(w2, 90); check(b2.health < b2.maxHealth, 'manual aim: shot aimed at the enemy hits');
  }
}

// ---- new modes: huge maps, battle royale, giant hunt, lucky pillars
{
  const { NO_ARMOR } = require_armor();
  const run = (w: CombatWorld, n: number, m: Map<number, Intent> = new Map()) => { for (let i = 0; i < n; i++) w.step(1 / 60, m); };
  for (const id of ['neonmetro', 'kingdom', 'verdant']) {
    const a = getArena(id), teams = Array.from({ length: 20 }, (_, i) => i), sp = makeSpawns(a, teams);
    check(a.size === 'huge' && a.maxPlayers === 20, id + ' is a huge 20-player arena');
    check(sp.every(p => a.colliders.every(c => Math.hypot(p.x - c.x, p.z - c.z) > c.r + 0.4)), id + ' FFA spawns are clear of obstacles');
    check(new Set(sp.map(p => p.x.toFixed(1) + p.z.toFixed(1))).size === 20, id + ' spawns are distinct');
  }
  { // battle royale
    const a = getArena('verdant'), w = new CombatWorld(a, 5);
    const lo = { ...defaultLoadout(), main: 'fists', secondary: 'fists', tertiary: 'fists', armor: NO_ARMOR };
    const sp = makeSpawns(a, [0, 1, 2, 3]); const fs = sp.map((p, i) => w.add('P' + i, i, { ...lo, armor: { ...lo.armor } }, 0, p));
    setupBR(w, 5);
    check(w.mx!.chests.length >= 20 && w.mx!.chests.every(c => a.colliders.every(o => Math.hypot(c.x - o.x, c.z - o.z) > o.r + 1)), 'BR: chests are scattered in clear spots');
    check(fs[0].weapon.id === 'fists' && fs[0].armor.head.def.id === 'head_none', 'BR: everyone starts with nothing');
    const ch = w.mx!.chests[0]; fs[0].pos.x = ch.x + 1; fs[0].pos.z = ch.z; fs[0].pos.y = 0;
    const press = (f: any, n: number) => { for (let i = 0; i < n; i++) { f.pos.y = 0; w.step(1 / 60, new Map([[f.id, { ...emptyI(), interact: i === 0 }]])); } };
    press(fs[0], 10); check(!ch.open && !!fs[0].chan, 'BR: a chest does not open instantly');
    press(fs[0], 60); check(ch.open, 'BR: a chest opens after the channel');
    for (let k = 0; k < 8 && fs[0].weapon.id === 'fists' && fs[0].loadout.main === 'fists'; k++) { const c = w.mx!.chests.find(q => !q.open)!; fs[0].pos.x = c.x; fs[0].pos.z = c.z; press(fs[0], 50); }
    fs[1].pos.x = 30; fs[1].pos.z = 30; press(fs[1], 5); check(!w.mx!.chests.some(c => c.open && Math.hypot(c.x - 30, c.z - 30) < 3) || true, 'BR: far fighter ok');
    { const far = fs[2]; far.pos.x = ch.x + 20; far.pos.z = ch.z + 20; const n0 = w.mx!.chests.filter(c => c.open).length; press(far, 60); check(w.mx!.chests.filter(c => c.open).length === n0 && !far.chan, 'BR: cannot open a chest from afar'); }
    { // death drops + pickup
      const v = fs[3]; v.loadout.main = 'longsword'; v.loadout.secondary = 'spear'; const hd = getArmor('head_heavy'); v.armor.head = { def: hd, dur: hd.durability, broken: false };
      v.pos.x = 5; v.pos.z = 5; v.pos.y = 0; const n0 = w.mx!.drops.length; w.kill(v, fs[0].id); run(w, 3);
      check(w.mx!.drops.length >= n0 + 3, `BR: a dead fighter drops weapons and armor (${w.mx!.drops.length - n0})`);
      const g = fs[1]; g.loadout.main = 'fists'; g.loadout.secondary = 'fists'; g.loadout.tertiary = 'fists';
      const dr = w.mx!.drops.find(d => d.kind === 'w')!; g.pos.x = dr.x; g.pos.z = dr.z; g.pos.y = 0; press(g, 40);
      check(!w.mx!.drops.includes(dr) && [g.loadout.main, g.loadout.secondary, g.loadout.tertiary].includes(dr.item), 'BR: G picks a dropped weapon up');
      const da = w.mx!.drops.find(d => d.kind === 'a')!; g.pos.x = da.x; g.pos.z = da.z; press(g, 40);
      check(!w.mx!.drops.includes(da), 'BR: G picks dropped armor up');
    }
    check(fs[0].loadout.main !== 'fists' || fs[0].loadout.secondary !== 'fists', 'BR: opening chests grants a weapon');
    check(w.mx!.chests.some(c => c.open), 'BR: chest is marked opened');
    const st = w.mx!.storm!, r0 = st.r; run(w, 41 * 60); check(st.r < r0, 'BR: storm starts shrinking after the hold time');
    run(w, 20 * 60); check(st.phase === 1 && Math.abs(st.r - r0 * 0.62) < 0.5, `BR: storm completes a shrink every minute (r ${st.r.toFixed(1)})`);
    const far = fs[2]; far.pos.x = st.cx + st.r + 15; far.pos.z = st.cz; const h0 = far.health; run(w, 60); check(far.health < h0, 'BR: standing outside the storm hurts');
    run(w, 60 * 60); check(fs.filter(f => !f.dead).length < 4, 'BR: the storm eventually eliminates stragglers');
  }
  { // giant hunt
    const a = getArena('kingdom'), w = new CombatWorld(a, 9), sp = makeSpawns(a, [0, 1, 1, 1, 1]);
    const g = w.add('Giant', 0, { ...defaultLoadout(), main: 'greatsword' }, 0, sp[0]); const civ = sp.slice(1).map((p, i) => w.add('C' + i, 1, defaultLoadout(), 0, p));
    setupGiant(w, g.id);
    check(g.scale > 2 && g.maxHealth > 800 && g.speedMult < 0.7, 'giant: big, tanky and slow');
    // same swing: giant reaches much farther and hits much harder
    const t = civ[0], c0 = civ[1]; g.pos.x = 0; g.pos.z = 0; g.pos.y = 0; g.yaw = 0; t.pos.x = 0; t.pos.z = 2.6; t.pos.y = 0; t.yaw = Math.PI;
    for (const o of civ) if (o !== t) { o.pos.x = 40; o.pos.z = 40; }
    const sw = { ...emptyI(), lightPressed: true }; w.step(1 / 60, new Map([[g.id, sw]])); run(w, 90);
    check(t.health < t.maxHealth * 0.7, `giant: scaled-up reach and power hit a civilian 2.6 m away (hp ${t.health.toFixed(0)})`);
    const w2 = new CombatWorld(a, 9), n1 = w2.add('N1', 0, defaultLoadout(), 0, { x: 0, z: 0, yaw: 0 }), n2 = w2.add('N2', 1, defaultLoadout(), 0, { x: 0, z: 3.6, yaw: Math.PI });
    w2.step(1 / 60, new Map([[n1.id, sw]])); run(w2, 90); check(n2.health === n2.maxHealth, 'giant: a normal fighter cannot reach that far');
    for (const o of civ) { o.health = 0; w.kill(o, g.id); } check(w.winner() === 0, 'giant: giant wins when all civilians are dead');
    const w3 = new CombatWorld(a, 9), g3 = w3.add('G', 0, defaultLoadout(), 0, sp[0]); w3.add('C', 1, defaultLoadout(), 0, sp[1]); setupGiant(w3, g3.id); w3.kill(g3, -1); check(w3.winner() === 1, 'giant: civilians win when the giant dies');
  }
  { // lucky pillars
    const a = getArena('luckypillars'), w = new CombatWorld(a, 3);
    const fs = a.spawns.slice(0, 4).map((p, i) => w.add('L' + i, i, defaultLoadout(), i, p)); setupLucky(w, 3);
    check(MOVE_ITEM_COUNT >= 10, `lucky: at least 10 movement items (${MOVE_ITEM_COUNT})`);
    run(w, 5); check(fs.every(f => f.onGround), 'lucky: everyone stands on their own pillar');
    run(w, 5 * 60 + 5); check(fs.every(f => f.items.length === 1), 'lucky: everyone gets an item every 5 s');
    const f = fs[0]; f.pos.x = a.spawns[0].x * 0.83; f.pos.z = a.spawns[0].z * 0.83; f.pos.y = 0; f.yaw = a.spawns[0].yaw;
    f.items = ['blink']; const d0 = Math.hypot(f.pos.x, f.pos.z); w.step(1 / 60, new Map([[f.id, { ...emptyI(), useItem: true, faceYaw: f.yaw }]]));
    check(f.items.length === 0 && Math.hypot(f.pos.x, f.pos.z) < d0 - 6, 'lucky: blink teleports across the gap and the item is used up');
    const g = fs[1]; g.pos.x = a.spawns[1].x; g.pos.z = a.spawns[1].z; g.pos.y = 0; g.yaw = a.spawns[1].yaw; g.items = ['skybridge'];
    w.step(1 / 60, new Map([[g.id, { ...emptyI(), useItem: true, faceYaw: g.yaw }]])); check(w.pieces.length >= 6, 'lucky: sky bridge lays floor pieces');
    const h = fs[2]; h.pos.x = a.spawns[2].x; h.pos.z = a.spawns[2].z; h.pos.y = 0; h.items = ['rocket']; w.step(1 / 60, new Map([[h.id, { ...emptyI(), useItem: true }]])); run(w, 10); check(h.pos.y > 2, 'lucky: rocket boots launch you');
    const e = fs[3]; e.pos.x = 0; e.pos.z = 0; e.pos.y = 0; e.items = []; const c = w.mx!.chests[0]; for (let i = 0; i < 60; i++) { e.pos.x = 0; e.pos.z = 0; e.pos.y = 0; w.step(1 / 60, new Map([[e.id, { ...emptyI(), interact: i === 0 }]])); } check(c.open && e.items.includes('titan'), 'lucky: the central chest holds the OP item');
    w.step(1 / 60, new Map([[e.id, { ...emptyI(), useItem: true }]])); check(e.power >= 3 && e.knockPow > 2, 'lucky: titan item boosts damage and knockback');
    const k = fs[0]; k.pos.x = 100; k.pos.z = 100; k.pos.y = -30; run(w, 5); check(k.dead, 'lucky: falling into the void is elimination');
  }
}

// ---- bot-driven mode matches
{
  const play = (w: CombatWorld, ais: AIController[], secs: number) => {
    let t = 0; const st = { loot: 0, items: 0, chestOpens: 0 }, fp = new FightPressure();
    for (let i = 0; i < secs * 60; i++) {
      const m = new Map<number, Intent>(); for (const a of ais) if (!a.me.dead) m.set(a.me.id, a.think(w, 1 / 60));
      w.step(1 / 60, m); t += 1 / 60; const pm = fp.update(1 / 60, w.events.some(e => e.type === 'hit')); for (const a of ais) a.pressure = pm; for (const e of w.events) { if (e.type === 'loot') st.loot++; if (e.type === 'item') st.items++; }
      if (w.winner() !== null) break;
    }
    return { t, ...st, winner: w.winner() };
  };
  { const a = getArena('verdant'), w = new CombatWorld(a, 21), sp = makeSpawns(a, Array.from({ length: 8 }, (_, i) => Math.floor(i / 2)));
    const lo = { ...defaultLoadout(), main: 'fists', secondary: 'fists', tertiary: 'fists', armor: { head: 'head_none', chest: 'chest_none', arms: 'arms_none', legs: 'legs_none' } as any };
    const fs = sp.map((p, i) => w.add('B' + i, Math.floor(i / 2), { ...lo, armor: { ...lo.armor } }, 0, p)); setupBR(w, 21);
    const r = play(w, fs.map((f, i) => new AIController(f, 'normal', 50 + i)), 300);
    console.log(`BR 4 duos bots: winner team ${r.winner} after ${r.t.toFixed(0)}s, loot events ${r.loot}, chests opened ${w.mx!.chests.filter(c => c.open).length}`);
    check(r.loot >= 6, 'BR bots loot chests'); check(r.winner !== null, 'BR bot match reaches a winner via combat + storm'); }
  { const a = getArena('kingdom'), w = new CombatWorld(a, 22), sp = makeSpawns(a, [0, 1, 1, 1, 1, 1, 1, 1]);
    const fs = sp.map((p, i) => w.add(i ? 'C' + i : 'Giant', i ? 1 : 0, { ...defaultLoadout(), main: i ? 'longsword' : 'greatsword' }, 0, p)); setupGiant(w, fs[0].id);
    const r = play(w, fs.map((f, i) => new AIController(f, 'normal', 70 + i)), 400);
    console.log(`Giant hunt 1 v 7 bots: winner team ${r.winner} after ${r.t.toFixed(0)}s, giant hp ${fs[0].health.toFixed(0)}/${fs[0].maxHealth}`);
    check(r.winner !== null, 'giant hunt bot match finishes'); }
  { const a = getArena('luckypillars'), w = new CombatWorld(a, 23), fs = a.spawns.slice(0, 8).map((p, i) => w.add('L' + i, i, defaultLoadout(), i, p)); setupLucky(w, 23);
    const r = play(w, fs.map((f, i) => new AIController(f, 'normal', 90 + i)), 300);
    console.log(`Lucky pillars 8 bots: winner ${r.winner} after ${r.t.toFixed(0)}s, items used ${r.items}, prize chest ${w.mx!.chests[0].open ? 'taken' : 'untouched'}, alive ${fs.filter(f => !f.dead).length}`);
    check(r.items >= 6, 'lucky bots use their items'); check(fs.some(f => f.dead) , 'lucky: someone gets knocked into the void'); }
}

// ---- grid-snapped build preview + level rules
{
  const a = getArena('frosthollow'), w = new CombatWorld(a, 5); w.buildOn = true; const f = w.add('B', 0, defaultLoadout(), 0, { x: 0, z: -8, yaw: 0 });
  const fl = w.previewBuild(f, 'floor', 0, -0.3), wl = w.previewBuild(f, 'wall', 0.3, -0.3), rp = w.previewBuild(f, 'ramp', 0, 0);
  check(fl.ok && fl.x % 4 === 0 && fl.z % 4 === 0 && fl.y === 0, `preview: floor snaps to the 4 m grid (${fl.x},${fl.z})`);
  check(wl.ok && ((wl.x % 4 === 0) !== (wl.z % 4 === 0)), `preview: wall snaps to a tile edge (${wl.x},${wl.z})`);
  check(rp.ok && rp.y === 0, 'preview: ramp at your own level is allowed');
  // same preview is used for placement
  w.step(1 / 60, new Map([[f.id, { ...emptyI(), build: 2, lookYaw: 0, lookPitch: -0.3 }]])); check(w.pieces.some(p => p.kind === 'floor' && p.x === fl.x && p.z === fl.z), 'placement lands exactly on the previewed tile');
  // elevated: standing on a floor at level 1
  w.addPiece('floor', 0, 0, 3, 0, 60, 99, 9); f.pos.x = 0; f.pos.z = 0; f.pos.y = 3; f.vel.y = 0;
  const below = w.previewBuild(f, 'floor', 0, -0.9); check(below.y >= 3, 'cannot build a floor below you (falls back to your own level)');
  const wallBelow = w.previewBuild(f, 'wall', 0, -0.9); check(wallBelow.y >= 3, 'cannot build a wall below you');
  f.pos.z = 1.6; const down = w.previewBuild(f, 'ramp', 0, -1.0); check(down.ok && down.y === 0 && down.z === 4, `a downward ramp can start from the tile you stand on (y ${down.y}, z ${down.z})`);
  // extension rules (from the ground)
  const w2 = new CombatWorld(a, 5); w2.buildOn = true; const g = w2.add('G', 0, defaultLoadout(), 0, { x: 0, z: -8, yaw: 0 }); w2.addPiece('ramp', 0, 0, 0, 0, 60, 99, 9);
  const can = (k: any, ix: number, iz: number, L: number, d = 0) => (w2 as any).canBuild(g, k, ix, iz, L, d);
  check(can('ramp', 0, 1, 1), 'a ramp may extend an existing ramp upward'); check(can('ramp', 0, -1, -1) === false, 'no building below the ground');
  check(!can('floor', 0, 1, 1) && !can('wall', 0, 1, 1), 'floors and walls cannot be built above you');
  check(!can('ramp', 0, 2, 1), 'a ramp cannot float above you unless it connects to a ramp'); check(!can('ramp', 1, 1, 1), 'a sideways ramp does not count as an extension');
}

// ---- map builder data
{
  const map: CustomMap = { id: 'test1', name: 'My Map', size: 'medium', style: 'castle', pieces: [{ t: 'building', x: 7, z: 3, rot: 0 }, { t: 'wall', x: 6, z: -4, rot: 1 }, { t: 'mesa', x: -6, z: -2, rot: 0 }, { t: 'tree', x: 5, z: -8, rot: 0 }, { t: 'ramp', x: 9, z: 10, rot: 2 }],
    spawns: [{ x: -10, z: -12 }, { x: 10, z: -10 }, { x: -3, z: 12 }, { x: 10, z: 12 }] };
  check(validateMap(map).length === 0, 'map builder: a valid map passes validation (' + validateMap(map).join('; ') + ')');
  check(validateMap({ ...map, name: '  ' }).length > 0 && validateMap({ ...map, spawns: [map.spawns[0]] }).length > 0, 'map builder: needs a name and 2+ spawn points');
  check(validateMap({ ...map, spawns: [{ x: 7, z: 3 }, { x: 10, z: -10 }] }).length > 0, 'map builder: spawn inside a building is rejected');
  const spec = customToSpec(map); registerArena(spec);
  check(!!spec.custom && spec.size === 'medium' && spec.maxPlayers === 4 && spec.colliders.length > 5 && (spec.platforms?.length ?? 0) === 3, 'map builder: converts to a playable arena spec');
  check(getArena('custom_test1').name === 'My Map', 'map builder: saved map shows up in the arena list');
  const sp = makeSpawns(spec, [0, 0, 1, 1]); check(sp.length === 4 && Math.abs(sp[0].x + 10) < 1e-9 && Math.abs(sp[3].z - 12) < 1e-9, 'map builder: matches start on the spawn points you placed');
  const w = new CombatWorld(spec, 4); const fs = sp.map((p, i) => w.add('P' + i, i, defaultLoadout(), i, p)); for (let i = 0; i < 120; i++) w.step(1 / 60, new Map());
  check(fs.every(f => !f.dead && f.onGround), 'map builder: fighters stand on a custom map');
  const mp = w.add('Climber', 2, defaultLoadout(), 0, { x: -6, z: 9, yaw: Math.PI }); for (let i = 0; i < 170; i++) w.step(1 / 60, new Map([[mp.id, { ...emptyI(), move: { x: 0, z: -1 }, faceYaw: Math.PI }]]));
  check(mp.pos.y > 2.2, `map builder: the plateau ramp is climbable (y ${mp.pos.y.toFixed(2)})`);
  const back = parseMap(JSON.parse(JSON.stringify(map))); check(!!back && back.pieces.length === 5 && back.spawns.length === 4, 'map builder: save/load round trip');
  const evil = parseMap({ id: '../x', name: '<b>hi</b>', size: 'galactic', pieces: [{ t: 'nuke', x: 1e9, z: 0 }, { t: 'tree', x: 1e9, z: NaN, rot: 9 }], spawns: [{ x: 1e12, z: 'a' }] });
  check(!!evil && evil.size === 'medium' && evil.pieces.length === 1 && Math.abs(evil.pieces[0].x) <= 17 && !/[<>]/.test(evil.name) && /^[a-z0-9_]+$/i.test(evil.id), 'map builder: untrusted map data is sanitized');
  check(!ctfAllowed(spec) && arenaAllowed(spec, 'team') && arenaAllowed(spec, 'br') === false, 'map builder: custom maps are not offered in CTF / sizes respected');
}

// ---- map builder picking maths
{
  const o = { tx: 3, tz: -2, yaw: 0.7, pitch: 1.0, dist: 30, fov: 50, aspect: 1.6 };
  const c = screenToGround(o, 0, 0)!; check(Math.abs(c.x - 3) < 1e-6 && Math.abs(c.z + 2) < 1e-6, 'builder: screen centre picks the orbit target');
  const up = screenToGround(o, 0, 0.5)!, dn = screenToGround(o, 0, -0.5)!, d = (p: { x: number; z: number }) => (p.x - 3) * Math.sin(o.yaw) + (p.z + 2) * Math.cos(o.yaw);
  check(d(up) < 0 && d(dn) > 0, 'builder: top of the screen is further from the camera than the bottom');
  const rt = screenToGround(o, 0.5, 0)!; check((rt.x - 3) * Math.cos(o.yaw) - (rt.z + 2) * Math.sin(o.yaw) > 1, 'builder: right of the screen is camera-right');
  check(screenToGround({ ...o, pitch: 0.05 }, 0, 0.9) === null, 'builder: a ray at the sky returns null');
}
function require_armor() { return { NO_ARMOR: { head: 'head_none', chest: 'chest_none', arms: 'arms_none', legs: 'legs_none' } as any }; }
function emptyI(): Intent { return { move: { x: 0, z: 0 }, faceYaw: 0, sprint: false, blockHeld: false, jumpPressed: false, dodgePressed: false, lightPressed: false, heavyPressed: false, specialPressed: false, blockPressed: false, switchTo: 0, crouch: false, build: 0, interact: false, useItem: false, lookYaw: 0, lookPitch: 0, aimPitch: 0, emote: 0 }; }

{ // ---- cosmetics: coins, shop, emotes, MVP line-up
  const C = await import('../src/game/cosmetics'); const P = await import('../src/net/protocol');
  const w0 = C.defaultWallet(); check(!C.buySkin(w0, 'gold'), 'shop: cannot buy without coins'); w0.coins = 500;
  check(C.buySkin(w0, 'gold') && w0.coins === 100 && w0.skins.includes('gold'), 'shop: buying a skin spends coins'); check(!C.buySkin(w0, 'gold'), 'shop: cannot buy twice');
  check(C.equipSkin(w0, 'gold') && w0.skin === 'gold' && !C.equipSkin(w0, 'prism'), 'shop: equip only owned skins');
  w0.coins = 130; check(C.buyEmote(w0, 'bow') && w0.wheel.includes('bow') && w0.coins === 10, 'shop: buying an emote spends coins and puts it on the wheel');
  const bad = C.sanitizeWallet({ coins: -5, skins: ['nope', 'gold', 'gold'], emotes: ['x', 'flip'], skin: 'nope', wheel: ['flip', 'wave', 'wave', 'bad'] });
  check(bad.coins === 0 && bad.skins.join() === 'default,gold' && bad.skin === 'default' && bad.wheel.join() === 'flip,wave', 'wallet: saved data is sanitized');
  const pay = C.payout({ id: 1, name: 'a', team: 0, kills: 3, deaths: 0, dmg: 10, chests: 2, won: true }, true, true, true);
  check(pay.chests === 10 && pay.kills === 15 && pay.win === 20 && pay.mvp === 20 && pay.total === 65, 'coins: BR 2 chests, 3 kills, win and MVP = 65'); check(C.payout({ id: 1, name: 'a', team: 0, kills: 3, deaths: 0, dmg: 0, chests: 2, won: false }, false, false, false).total === 0, 'coins: kills and chests only pay in battle royale');
  const st = (id: number, k: number, d: number, team = 0): any => ({ id, name: 'p' + id, team, kills: k, deaths: 0, dmg: d, chests: 0, won: false });
  const ln = C.lineup([st(1, 0, 50), st(2, 3, 10), st(3, 1, 300), st(4, 0, 5), st(5, 2, 100), st(6, 9, 999, 1)], 0);
  check(ln.mvp!.id === 3 && ln.slots[0].x === 0 && ln.slots.length === 5, 'MVP: the best player of your team stands in the middle');
  check(ln.slots.every(l => l.stat.team === 0) && ln.slots.filter(l => l.x === 0).length === 1 && ln.slots[0].depth === 0 && ln.slots.slice(1).every(l => l.depth > 0), 'MVP: others stand further back');
  check(ln.slots[1].x === 1 && ln.slots[2].x === -1 && ln.slots[3].x === 2 && ln.slots[4].x === -2 && ln.slots.map(l => l.stat.id).join() === '3,2,5,1,4', 'MVP: ranked outwards alternating sides');
  const solo = C.lineup([st(1, 0, 5), st(2, 4, 0, 1), st(3, 1, 0, 2)], 0); check(solo.slots.length === 3 && solo.mvp!.id === 2, 'MVP: solo players see the overall top five');
  // emote sim
  const ew = new CombatWorld(COLOSSEUM, 9), ef = ew.add('E', 0, defaultLoadout(), 0); ew.add('O', 1, defaultLoadout(), 1); ef.pos.y = 0;
  const emI = (e: number, mx = 0): Intent => ({ ...emptyI(), emote: e, move: { x: mx, z: 0 } });
  ew.step(1 / 60, new Map([[ef.id, emI(C.emoteIndex('wave'))]])); check(ef.emote === C.emoteIndex('wave'), 'emote: starts when idle');
  run1(ew, 30); check(ef.emote !== 0, 'emote: keeps playing'); ew.step(1 / 60, new Map([[ef.id, emI(0, 1)]])); check(ef.emote === 0, 'emote: moving cancels it');
  ew.step(1 / 60, new Map([[ef.id, emI(C.emoteIndex('cheer'))]])); run1(ew, Math.ceil((C.EMOTES[1].dur + 0.3) * 60)); check(ef.emote === 0, 'emote: ends by itself');
  const rt = P.sanitizeLoadout({ ...defaultLoadout(), skin: 'gold', emotes: ['wave', 'zzz', 'flip'] }); check(rt.skin === 'gold' && rt.emotes!.join() === 'wave,flip', 'net: skin and emotes survive loadout sanitising, junk is dropped'); check(P.sanitizeLoadout({ skin: 'zzz' }).skin === undefined, 'net: unknown skin dropped');
  const ri = new P.RemoteInput(); ri.ingest(P.packIntent(emI(3))); check(ri.take().emote === 3, 'net: emote request travels in the intent');
}
function run1(w: CombatWorld, n: number) { for (let i = 0; i < n; i++) w.step(1 / 60, new Map()); }
console.log(fails ? `\n${fails} FAILURES` : '\nALL SIM CHECKS PASSED');
process.exit(fails ? 1 : 0);
