import * as THREE from 'three';
import { CombatWorld } from '../combat/world';
import { Fighter, Loadout, defaultLoadout } from '../combat/fighter';
import { Intent, CombatEvent, emptyIntent } from '../combat/types';
import { AIController, Difficulty } from '../ai/ai';
import { COLOSSEUM, ArenaSpec, getArena, makeSpawns } from '../arenas/spec';
import { ArenaVisual, buildColosseum } from '../arenas/colosseum';
import { buildGenericArena } from '../arenas/generic';
import { MapBuilder } from './builder';
import { registerSavedMaps, registerCustom, customRegistry, parseMap } from '../arenas/custom';
import { ModeVisual } from '../effects/modevisual';
import { PieceVisual } from '../effects/pieces';
import { CtfVisual } from '../effects/ctfvisual';
import { FightPressure } from '../ai/pressure';
import { buildSlots, cycleSpectate, normalize, validate } from './match';
import { CameraRig } from '../camera/camera';
import { Character } from '../characters/character';
import { Effects } from '../effects/effects';
import { AudioSystem } from '../audio/audio';
import { KeyboardMouseInput, loadInputSettings } from '../input/input';
import { Action, InputFrame } from '../input/actions';
import { UI, ResultStats } from '../UI/ui';
import { AppState, Quality, loadState, saveState } from './state';
import { EMOTES, SKINS, PStat, emoteIndex, lineup, payout, getSkin } from './cosmetics';
import { TouchInput } from '../input/touch';
import { WEAPON_ORDER, WEAPONS, getWeapon } from '../weapons/definitions';
import { DEFAULT_ARMOR, ARMOR_SLOTS, getArmor } from '../armor/armor';
import { makeRng, yawTo, wrapAngle } from '../core/math';
import { preloadAssets } from '../assets/registry';
import { NetClient, defaultServerUrl, saveServerUrl } from '../net/client';
import { setupBR, setupGiant, setupLucky, getItem } from '../combat/modes';
import { NO_ARMOR } from '../armor/armor';
import { snapMode, applyMode } from '../net/protocol';
import { RemoteInput, SmoothTarget, applyFighter, applyProjectiles, eventFromNet, eventToNet, packIntent, sanitizeLoadout, snapFighter, snapProjectile, snapCtf, applyCtf, snapPieces, applyPieces } from '../net/protocol';
import { lerpAngle } from '../core/math';

interface RosterEntry { n: string; t: number; l: Loadout; k: 'P' | 'B' | 'D' | 'H' | 'G'; g?: number }
type Phase = 'menu' | 'countdown' | 'fight' | 'ending' | 'paused' | 'result';
const STEP = 1 / 60;

export class Game {
  private renderer: THREE.WebGLRenderer; private scene = new THREE.Scene(); private camera: THREE.PerspectiveCamera; private rig: CameraRig;
  private arena: ArenaVisual; private effects = new Effects(); private audio = new AudioSystem(); private input: KeyboardMouseInput; private ui: UI;
  private state: AppState = loadState();
  private world: CombatWorld | null = null; private chars = new Map<number, Character>();
  private player!: Fighter; private enemy: Fighter | null = null; private bots = new Map<number, AIController>(); private remoteFighters = new Map<number, RemoteInput>(); private dummy: Fighter | null = null; private touch: TouchInput; private isTouch = false; private blockDownAt = -9;
  private mode: 'duel' | 'practice' = 'duel'; private phase: Phase = 'menu'; private resumePhase: Phase = 'fight';
  private latched = new Set<Action>(); private frame: InputFrame = { held: new Set(), pressed: new Set(), lookDX: 0, lookDY: 0 };
  private acc = 0; private last = 0; private t = 0; private countdownT = 0; private endT = 0; private bannerT = 0; private respawnT = 0; private dummyT = 3;
  private stats = { damage: 0, hits: 0, parries: 0, dodges: 0, blocks: 0, time: 0, won: false };
  private fpsAvg = 60; private slowT = 0; private canvas: HTMLCanvasElement; private previewKey = ''; private vec = new THREE.Vector3(); private enemyLabel = '';
  private rng = makeRng(Date.now() & 0xffff);
  // ---- multiplayer (host-authoritative; see net/protocol.ts)
  private net: NetClient | null = null; private netRole: 'host' | 'guest' | null = null; private remote = new RemoteInput(); private netEvents: any[] = [];
  private targetOverride = -1; private snapAcc = 0; private guests = new Map<number, { l: Loadout; ri: RemoteInput }>(); private targets: (SmoothTarget | null)[] = [null, null]; private snapAt = 0; private firstSnap = true; private menuOpen = false;

  constructor(private host: HTMLElement) {
    this.canvas = document.createElement('canvas'); this.canvas.id = 'view'; this.canvas.tabIndex = 0; host.appendChild(this.canvas);
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping; this.renderer.toneMappingExposure = 1.05;
    this.camera = new THREE.PerspectiveCamera(66, 1, 0.1, 650);
    registerSavedMaps(); this.arena = buildColosseum(this.scene); this.scene.add(this.effects.group);
    this.rig = new CameraRig(this.camera, COLOSSEUM);
    this.input = new KeyboardMouseInput(this.canvas, loadInputSettings());
    this.touch = new TouchInput(host); this.touch.onPause = () => { if (this.phase === 'countdown' || this.phase === 'fight' || this.phase === 'ending') this.pause(); };
    this.ui = new UI(host, this.state, this.input, this.audio, {
      startMatch: m => this.startMatch(m), openBuilder: () => this.openBuilder(), startNet: () => this.startNet(), resume: () => this.resume(), restart: () => this.restart(), toMenu: () => this.toMenu(),
      settingsChanged: () => this.applySettings(), pickEmote: id => this.pickEmote(id), previewEmote: id => this.previewEmote(id), spectate: d => { this.specDir = d; }, hostGame: u => void this.hostGame(u), joinGame: (u, c) => void this.joinGame(u, c),
    });
    this.input.onPointerLockChange = locked => { if (!locked && !this.isTouch && (this.phase === 'countdown' || this.phase === 'fight' || this.phase === 'ending')) this.pause(); };
    document.addEventListener('pointerlockerror', () => { if (!this.isTouch && (this.phase === 'countdown' || this.phase === 'fight' || this.phase === 'ending')) this.pause(); });
    window.addEventListener('keydown', e => { if (e.code === 'Escape' && (this.phase === 'paused' || this.menuOpen) && this.ui.current === 'pause') this.resume(); });
    window.addEventListener('keydown', e => { if (!this.wheelOpen || !/^(Digit|Numpad)[1-6]$/.test(e.code)) return; const id = this.state.wallet.wheel[+e.code.slice(-1) - 1]; if (id) this.pickEmote(id); });
    window.addEventListener('pointerdown', () => { this.audio.unlock(); this.audio.startMusic(); }, { once: false });
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('keydown', e => { if (this.isTouch && this.state.settings.touch === 'auto' && !e.repeat && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLSelectElement)) { this.kbUsed = true; this.isTouch = false; this.applyTouch(); } });
    window.addEventListener('pointerdown', e => { if (e.pointerType === 'touch' && this.state.settings.touch === 'auto') { this.kbUsed = false; this.isTouch = true; this.applyTouch(); } }, { passive: true });
    this.applySettings(); this.resize();
  }
  private kbUsed = false;
  private applyTouch() {
    const m = this.state.settings.touch; const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    this.isTouch = m === 'on' || (m === 'auto' && !this.kbUsed && (this.isTouch || coarse));
    this.touch.sensitivity = this.input.settings.sensitivity; document.body.classList.toggle('touch-ui', this.isTouch);
    this.touch.setVisible(this.isTouch && (this.phase === 'countdown' || this.phase === 'fight' || this.phase === 'ending') && !this.menuOpen);
  }
  private lockPointer() { if (!this.isTouch) this.input.requestLock(); }

  async start() {
    try { await preloadAssets(); } catch { /* procedural fallbacks remain */ }
    this.toMenu();
    this.last = performance.now(); requestAnimationFrame(t => this.loop(t));
  }

  // ------------------------------------------------------------------ settings / quality
  private applySettings() {
    const s = this.state.settings;
    this.audio.volume = { master: s.master, sfx: s.sfx, music: s.music }; this.audio.applyVolume(); this.applyTouch();
    this.applyQuality(s.quality);
  }
  private applyQuality(q: Quality) {
    const dpr = window.devicePixelRatio || 1;
    this.renderer.setPixelRatio(q === 'low' ? Math.min(dpr, 1) * 0.75 : q === 'balanced' ? Math.min(dpr, 1.25) : Math.min(dpr, 2));
    this.renderer.shadowMap.enabled = q !== 'low'; this.effects.density = q === 'low' ? 0.5 : q === 'balanced' ? 0.8 : 1;
    this.arena.setQuality(q); this.resize();
  }
  private resize() { const w = this.host.clientWidth || window.innerWidth, h = this.host.clientHeight || window.innerHeight; this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); }

  // ------------------------------------------------------------------ match lifecycle
  /** Swap the arena scenery + collision to the chosen map (no-op when it is already loaded). */
  private setArena(id: string): ArenaSpec {
    const spec = getArena(id);
    if (this.arena.spec.id !== spec.id) {
      this.arena.dispose(); this.arena = spec.id === 'colosseum' ? buildColosseum(this.scene) : buildGenericArena(this.scene, spec);
      this.arena.setQuality(this.state.settings.quality); this.rig.arena = spec;
    }
    return spec;
  }
  private pstats = new Map<number, PStat>(); private wheelOpen = false; private emoteReq = 0;
  private ctfVis: CtfVisual | null = null; private pieceVis: PieceVisual | null = null; private modeVis: ModeVisual | null = null; private specId = -1; private pressure = new FightPressure();
  private clearWorld() {
    for (const c of this.chars.values()) c.dispose(); this.chars.clear(); this.effects.clearAll(); this.ctfVis?.dispose(); this.ctfVis = null; this.pieceVis?.dispose(); this.pieceVis = null; this.modeVis?.dispose(); this.modeVis = null; this.world = null; this.bots.clear(); this.remoteFighters.clear(); this.dummy = null; this.enemy = null;
  }
  private enemyLoadout(d: Difficulty): Loadout {
    const pick = () => WEAPON_ORDER[Math.floor(this.rng() * WEAPON_ORDER.length)];
    const main = pick(); let sec = pick(); if (sec === main) sec = WEAPON_ORDER[(WEAPON_ORDER.indexOf(main) + 3) % WEAPON_ORDER.length];
    const tiers: Record<Difficulty, string[]> = { beginner: ['light'], easy: ['light', 'light', 'medium'], normal: ['light', 'medium'], hard: ['medium', 'heavy'], expert: ['medium', 'heavy', 'heavy'], master: ['heavy'] };
    const armor = { ...DEFAULT_ARMOR };
    for (const s of ARMOR_SLOTS) { const t = tiers[d]; armor[s] = `${s}_${t[Math.floor(this.rng() * t.length)]}`; }
    const shield = getWeapon(main).grip === 'one' && this.rng() < 0.35 ? 'kiteshield' : null;
    let ter = pick(); if (ter === main || ter === sec) ter = 'bow';
    return { main, secondary: sec, tertiary: ter, shield, armor };
  }
  private addChar(f: Fighter, accent: number) { const c = new Character(f, accent); this.chars.set(f.id, c); this.scene.add(c.object); return c; }

  private botEntry(t: number, pre = ''): RosterEntry { const l = this.enemyLoadout(this.state.settings.difficulty); l.skin = SKINS[Math.floor(this.rng() * SKINS.length)].id; l.emotes = [EMOTES[Math.floor(this.rng() * EMOTES.length)].id]; return { n: pre + getWeapon(l.main).name, t, l, k: 'B' }; }
  /** Mode-specific roster rules: battle royale starts bare-handed, giant hunt picks one random giant. */
  private finishRoster(r: RosterEntry[]): RosterEntry[] {
    const cfg = this.state.settings.match;
    if (cfg.mode === 'br' || cfg.mode === 'lucky') for (const e of r) e.l = { ...defaultLoadout(), main: 'fists', secondary: 'fists', tertiary: 'fists', shield: null, armor: { ...NO_ARMOR }, skin: e.l.skin, emotes: e.l.emotes };
    if (cfg.mode === 'giant') { const gi = Math.floor(Math.random() * r.length); r.forEach((e, i) => { e.t = i === gi ? 0 : 1; if (i === gi && e.k === 'B') { e.l = { ...e.l, main: ['greatsword', 'warhammer', 'battleaxe', 'spear'].find(id => WEAPONS[id]) ?? 'greatsword' }; e.n = 'Giant'; } }); }
    return r;
  }
  private rosterFor(mode: 'duel' | 'practice'): RosterEntry[] {
    const cfg = this.state.settings.match, r: RosterEntry[] = [];
    if (mode === 'practice') return [{ n: 'You', t: 0, l: JSON.parse(JSON.stringify(this.state.loadout)), k: 'P' }, { n: 'Training Dummy', t: 1, l: { ...defaultLoadout(), main: 'longsword', secondary: 'spear' }, k: 'D' }];
    for (const s of buildSlots({ ...cfg, fillBots: true }, 1))
      r.push(s.human === 0 ? { n: 'You', t: s.team, l: JSON.parse(JSON.stringify(this.state.loadout)), k: 'P' } : this.botEntry(s.team, cfg.mode === 'team' && s.team === 0 ? 'Ally ' : (cfg.mode === 'br' && s.team === 0 ? 'Squad ' : '')));
    return this.finishRoster(r);
  }
  /** Host roster for an online match: every connected guest gets a slot (opposite teams alternate / own slot in FFA), bots fill the rest only if enabled. */
  private netRoster(): RosterEntry[] {
    const cfg = this.state.settings.match, r: RosterEntry[] = [], gids = [...this.guests.keys()].sort((a, b) => a - b);
    for (const s of buildSlots(cfg, 1 + gids.length)) {
      if (s.human === 0) r.push({ n: 'Host', t: s.team, l: JSON.parse(JSON.stringify(this.state.loadout)), k: 'H' });
      else if (s.human !== null) { const gid = gids[s.human - 1]; r.push({ n: 'Player ' + (s.human + 1), t: s.team, l: this.guests.get(gid)!.l, k: 'G', g: gid }); }
      else r.push(this.botEntry(s.team, cfg.mode === 'team' ? (s.team === 0 ? 'Ally ' : 'Foe ') : ''));
    }
    return this.finishRoster(r);
  }

  private startMatch(mode: 'duel' | 'practice', netCfg?: { role: 'host' | 'guest'; roster: RosterEntry[]; arena?: string; you?: number; ctf?: boolean; build?: boolean; aim?: boolean; gm?: string; seed?: number }) {
    this.audio.unlock(); this.audio.startMusic();
    if (!netCfg && this.net) this.dropNet();
    this.mode = mode; this.clearWorld(); this.menuOpen = false; this.targets = []; this.firstSnap = true; this.snapAcc = 0; this.netEvents = []; for (const gg of this.guests.values()) gg.ri.reset(); this.targetOverride = -1;
    const arenaSpec = this.setArena(netCfg ? (netCfg.arena ?? 'colosseum') : this.state.settings.match.arena);
    const seed = netCfg?.seed ?? ((Math.random() * 1e6) | 0), gmCfg = this.state.settings.match.mode, gm = netCfg ? netCfg.gm : (mode !== 'practice' && (gmCfg === 'br' || gmCfg === 'giant' || gmCfg === 'lucky') ? gmCfg : undefined);
    const w = new CombatWorld(arenaSpec, seed); this.world = w; this.gm = gm ?? null; this.gmSeed = seed; this.specId = -1; this.pressure.reset();
    this.ctfVis?.dispose(); this.ctfVis = null;
    if (netCfg ? netCfg.ctf : this.state.settings.match.mode === 'ctf' && mode !== 'practice') { w.enableCtf(); }
    w.buildOn = netCfg ? !!netCfg.build : this.state.settings.match.build && mode !== 'practice'; w.aim = netCfg ? !!netCfg.aim : this.state.settings.match.aim;
    this.pieceVis?.dispose(); this.pieceVis = new PieceVisual(this.scene, w);
    const roster = netCfg ? netCfg.roster : this.rosterFor(mode), diff = this.state.settings.difficulty;
    const spawns = gm === 'lucky' ? roster.map((_, i) => arenaSpec.spawns[i % arenaSpec.spawns.length]) : makeSpawns(arenaSpec, roster.map(e => e.t));
    const me = netCfg ? (netCfg.role === 'host' ? 'H' : 'G') : 'P';
    roster.forEach((e, i) => {
      const f = w.add(e.n, e.t, e.l, 0, spawns[i]);
      if (netCfg?.role === 'guest' ? i === netCfg.you : e.k === me) this.player = f;
      else if (netCfg?.role === 'host' && e.k === 'G' && e.g !== undefined && this.guests.has(e.g)) this.remoteFighters.set(f.id, this.guests.get(e.g)!.ri);
      else if (e.k === 'D') this.dummy = f;
      else if (e.k === 'B' && netCfg?.role !== 'guest') this.bots.set(f.id, new AIController(f, diff, (Math.random() * 1e5) | 0));
    });
    this.pstats.clear(); this.wheelOpen = false; this.ui.setWheel(null); for (const f of w.fighters) this.pstats.set(f.id, { id: f.id, name: f.name, team: f.team, kills: 0, deaths: 0, dmg: 0, chests: 0, won: false });
    if (gm === 'br') setupBR(w, seed); else if (gm === 'lucky') setupLucky(w, seed); else if (gm === 'giant') { const g = w.fighters.find(f => f.team === 0); if (g) setupGiant(w, g.id); }
    this.modeVis = w.mx ? new ModeVisual(this.scene, w) : null; this.buildKind = 0;
    for (const f of w.fighters) this.addChar(f, f.team === this.player.team ? 0x24478f : 0x8a2230);
    this.enemy = this.pickTarget();
    this.rig.lockOn = this.state.settings.autoLock; this.rig.snapBehind(this.player);
    this.stats = { damage: 0, hits: 0, parries: 0, dodges: 0, blocks: 0, time: 0, won: false };
    this.latched.clear(); this.acc = 0; this.countdownT = 1.6; this.phase = 'countdown'; this.bannerT = 0; this.respawnT = 0; this.dummyT = 3;
    this.ui.resetGhost(); this.ui.show('none'); this.ui.banner('READY'); this.ui.setHints(this.hintHtml()); this.applyTouch();
    this.lockPointer();
  }
  /** Nearest living foe (sticky while the current one stays alive and close). */
  private pickTarget(): Fighter | null {
    const w = this.world, p = this.player; if (!w || !p) return null;
    const foes = w.fighters.filter(f => f.team !== p.team && !f.dead);
    if (!foes.length) return this.enemy ?? null;
    const forced = foes.find(f => f.id === this.targetOverride); if (forced) return forced;
    const cur = this.enemy && foes.includes(this.enemy) ? this.enemy : null;
    let best = foes[0], bd = Infinity; for (const f of foes) { const d = Math.hypot(f.pos.x - p.pos.x, f.pos.z - p.pos.z); if (d < bd) { bd = d; best = f; } }
    if (cur && Math.hypot(cur.pos.x - p.pos.x, cur.pos.z - p.pos.z) < bd * 1.6 + 1.5) return cur;
    return best;
  }
  private cycleTarget() {
    const p = this.player, foes = this.world!.fighters.filter(f => f.team !== p.team && !f.dead).sort((a, b) => a.id - b.id); if (foes.length < 2) return;
    const i = foes.findIndex(f => f === this.enemy); this.targetOverride = foes[(i + 1) % foes.length].id; this.enemy = foes[(i + 1) % foes.length]; this.ui.toast(this.enemy.name.toUpperCase());
  }
  private hintHtml() { return '<b>WASD+LMB</b> fwd/back/side attacks · <b>RMB</b> parry (tap just before a hit) · <b>RMB+WASD</b> flips &amp; sidesteps · <b>Ctrl</b> duck · <b>E</b> heavy · <b>V</b> special · <b>Tab</b> lock · <b>R</b> next foe'; }

  private pause() {
    if (this.phase === 'paused' || this.menuOpen) return;
    if (this.wheelOpen) this.toggleWheel(false);
    this.input.releaseLock(); this.ui.netMode = !!this.netRole;
    if (this.netRole) { this.menuOpen = true; this.ui.show('pause'); return; }      // online: the match keeps running behind the menu
    this.resumePhase = this.phase; this.phase = 'paused'; this.ui.show('pause');
  }
  private resume() {
    if (this.menuOpen) { this.menuOpen = false; this.latched.clear(); this.ui.show('none'); this.lockPointer(); return; }
    if (this.phase !== 'paused') return;
    this.phase = this.resumePhase; this.latched.clear(); this.last = performance.now(); this.ui.show('none'); this.lockPointer();
  }
  private toMenu() {
    if (this.net) this.dropNet();
    this.clearWorld(); this.phase = 'menu'; this.menuOpen = false; this.input.releaseLock(); this.ui.banner(''); this.ui.show('menu'); this.buildPreview();
  }
  private finish(won: boolean) {
    this.phase = 'result'; this.menuOpen = false; this.stats.won = won; this.input.releaseLock(); this.ui.banner(''); this.toggleWheel(false);
    const w0 = this.world, p = this.player, winT = won ? p.team : (w0 ? w0.winner() : null);
    const all: PStat[] = [...this.pstats.values()].map(s => ({ ...s, won: winT !== null && s.team === winT }));
    const ln = lineup(all, p.team), me = all.find(s => s.id === p.id), practice = this.mode === 'practice';
    const pay = practice ? payout(undefined, false, false, false) : payout(me, won, !!me && ln.mvp?.id === me.id, this.gm === 'br');
    if (pay.total > 0) { this.state.wallet.coins += pay.total; saveState(this.state); }
    const r: ResultStats = { won, time: this.stats.time, damage: this.stats.damage, hits: this.stats.hits, parries: this.stats.parries, dodges: this.stats.dodges, blocks: this.stats.blocks, mode: this.mode,
      pay, coins: this.state.wallet.coins, mvp: ln.mvp?.name ?? '', mvpIsMe: !!me && ln.mvp?.id === me.id,
      lines: ln.slots.map(sl => ({ name: sl.stat.name, kills: sl.stat.kills, dmg: Math.round(sl.stat.dmg), chests: sl.stat.chests, deaths: sl.stat.deaths, me: sl.stat.id === p.id, mvp: sl.rank === 0 })) };
    if (this.netRole === 'host') this.net?.send({ t: 'result', win: w0 ? w0.winner() : -1, tm: this.stats.time });
    // victory stage: the line-up faces the camera, best player in the middle and nearest to it, everyone doing their victory emote
    const src = w0 ? w0.fighters : []; this.clearWorld(); this.setArena('colosseum');
    const sw = new CombatWorld(COLOSSEUM, 3); this.world = sw; const stagePlayers: Fighter[] = [];
    for (const sl of ln.slots) {
      const o = src.find(f => f.id === sl.stat.id), lo: Loadout = JSON.parse(JSON.stringify(o?.loadout ?? defaultLoadout())), f = sw.add(sl.stat.name, sl.stat.team, lo, 0);
      f.pos.x = sl.x * 1.6; f.pos.z = -sl.depth * 1.0; f.pos.y = 0; f.yaw = 0; f.onGround = true;
      const pool = lo.emotes && lo.emotes.length ? lo.emotes : ['cheer']; f.emote = emoteIndex(pool[Math.floor(Math.random() * pool.length)]) || 2; f.emoteLoop = true;
      this.addChar(f, f.team === p.team ? 0x24478f : 0x8a2230); if (sl.stat.id === p.id) this.player = f; stagePlayers.push(f);
    }
    this.ui.netMode = !!this.netRole; this.ui.show('result', r);
  }
  private stageCamera() { const a = Math.sin(this.t * 0.35) * 0.35; this.camera.position.set(Math.sin(a) * 7.2, 1.5, Math.cos(a) * 7.2); this.camera.lookAt(0, 1.15, -0.6); }
  private toggleWheel(open = !this.wheelOpen) {
    this.wheelOpen = open && !!this.player && !this.player.dead; const w = this.state.wallet;
    this.ui.setWheel(this.wheelOpen ? w.wheel.map(id => ({ id, name: EMOTES.find(e => e.id === id)?.name ?? id })) : null);
  }
  private pickEmote(id: string) { if (!this.wheelOpen) return; this.emoteReq = emoteIndex(id); this.toggleWheel(false); this.latched.clear(); }
  private previewEmote(id: string) { const p = this.player; if (!p || this.phase !== 'menu') return; p.emote = emoteIndex(id); p.emoteLoop = true; }

  /** Menu background: both fighters idle in the arena with the player's current loadout, camera slowly orbiting. */
  /** Solo Map Builder: hides the menu, shows the overhead editor; closing returns to the menu with the new maps in the arena list. */
  private openBuilder() {
    this.audio.unlock(); this.ui.show('none');
    this.builder = new MapBuilder(this.renderer.domElement, this.host, () => { this.builder?.dispose(); this.builder = null; this.latched.clear(); this.ui.show('menu'); this.buildPreview(); });
  }
  private buildPreview() {
    this.clearWorld();
    const w = new CombatWorld(COLOSSEUM, 5); this.world = w;
    const a = w.add('You', 0, JSON.parse(JSON.stringify(this.state.loadout)), 0), b = w.add('Rival', 1, { ...defaultLoadout(), main: 'spear', secondary: 'axe' }, 1);
    a.pos.x = -1.7; a.pos.z = 0; a.yaw = Math.PI / 2; b.pos.x = 1.7; b.pos.z = 0; b.yaw = -Math.PI / 2;
    this.player = a; this.enemy = b; this.addChar(a, 0x24478f); this.addChar(b, 0x8a2230);
    this.previewKey = JSON.stringify(this.state.loadout);
  }

  // ------------------------------------------------------------------ intents
  private playerIntent(): Intent {
    const p = this.player, it = emptyIntent(), h = this.frame.held, pr = this.latched, cy = this.rig.yaw, now = performance.now() / 1000;
    const fx = Math.sin(cy), fz = Math.cos(cy), rx = -Math.cos(cy), rz = Math.sin(cy), an = this.frame.analog;
    const f = an ? an.y : (h.has('forward') ? 1 : 0) - (h.has('back') ? 1 : 0), r = an ? an.x : (h.has('right') ? 1 : 0) - (h.has('left') ? 1 : 0);
    let mx = fx * f + rx * r, mz = fz * f + rz * r; const m = Math.hypot(mx, mz); if (m > 1) { mx /= m; mz /= m; }
    it.move.x = mx; it.move.z = mz;
    const foe = this.enemy && !this.enemy.dead ? this.enemy : null;
    let face = cy;
    if (this.rig.lockOn && foe) face = yawTo(foe.pos.x - p.pos.x, foe.pos.z - p.pos.z);
    else if (m > 0.1 && !h.has('block')) face = Math.atan2(mx, mz);
    const attacking = pr.has('light') || pr.has('heavy') || pr.has('special');
    if (attacking && foe && !this.rig.lockOn && !this.world?.aim) {                    // soft aim assist toward a nearby foe in front of the camera
      const dx = foe.pos.x - p.pos.x, dz = foe.pos.z - p.pos.z, d = Math.hypot(dx, dz), ang = yawTo(dx, dz);
      if (d < 5.5 && Math.abs(wrapAngle(ang - cy)) < 1.0) face = ang; else face = cy;
    }
    it.faceYaw = face; it.sprint = h.has('sprint'); it.blockHeld = h.has('block'); it.crouch = h.has('crouch');
    it.jumpPressed = pr.has('jump'); it.dodgePressed = pr.has('dodge'); it.lightPressed = pr.has('light'); it.heavyPressed = pr.has('heavy'); it.specialPressed = pr.has('special'); it.blockPressed = pr.has('block'); it.interact = pr.has('interact'); it.useItem = pr.has('useItem'); it.emote = this.emoteReq; this.emoteReq = 0; it.build = 0; it.aimPitch = this.state.settings.match.aim ? -this.rig.pitch + 0.28 : 0;
    // RMB + WASD (pressed together) = evasive move (flip / sidestep / roll by direction). RMB alone = block / parry.
    const dirPressed = pr.has('forward') || pr.has('back') || pr.has('left') || pr.has('right');
    if (pr.has('block')) this.blockDownAt = now;
    if (m > 0.25 && (pr.has('block') || (h.has('block') && dirPressed && now - this.blockDownAt < 0.14))) { it.dodgePressed = true; it.blockPressed = false; it.blockHeld = false; }
    if (this.buildKind && this.world?.buildOn && !p.dead) {                       // build preview: RMB / Place puts the previewed piece down instead of blocking
      it.lookYaw = cy; it.lookPitch = this.lookPitch(); it.blockHeld = false; it.blockPressed = false; it.dodgePressed = false;
      if (pr.has('block') || pr.has('place')) it.build = this.buildKind;
    }
    it.switchTo = pr.has('switchMain') ? 1 : pr.has('switchSecondary') ? 2 : pr.has('switchTertiary') ? 3 : pr.has('switchToggle') ? 4 : 0;
    return it;
  }
  /** Camera pitch -> look pitch (positive = up), same mapping manual aim uses. */
  private lookPitch() { return -this.rig.pitch + 0.28; }
  /** Per-frame build mode toggles (B on/off, V wall, N floor, M ramp) and the ghost preview. */
  private buildFrame(w: CombatWorld, p: Fighter) {
    const pr = this.frame.pressed, pv = this.pieceVis;
    if (!w.buildOn || p.dead || this.phase === 'result') { this.buildKind = 0; pv?.setPreview(null); this.ui.setBuildHint(null); return; }
    const pick = (k: 1 | 2 | 3) => { this.buildKind = this.buildKind === k ? 0 : k; };
    if (pr.has('build')) this.buildKind = this.buildKind ? 0 : 1; else if (pr.has('buildWall')) pick(1); else if (pr.has('buildFloor')) pick(2); else if (pr.has('buildRamp')) pick(3);
    if (!this.buildKind) { pv?.setPreview(null); this.ui.setBuildHint(null); return; }
    const kind = (['', 'wall', 'floor', 'ramp'] as const)[this.buildKind] as 'wall' | 'floor' | 'ramp', tg = w.previewBuild(p, kind, this.rig.yaw, this.lookPitch());
    pv?.setPreview(tg);
    this.ui.setBuildHint(`BUILD: ${kind.toUpperCase()}${tg.ok ? '' : ' (not allowed here)'} — ${this.isTouch ? 'Place' : 'Right-click'} to build · ${this.isTouch ? 'Wall/Floor/Ramp' : 'B off · V wall · N floor · M ramp'}`);
  }
  private dummyIntent(dt: number): Intent {
    const it = emptyIntent(), d = this.dummy!, p = this.player;
    it.faceYaw = yawTo(p.pos.x - d.pos.x, p.pos.z - d.pos.z);
    this.dummyT -= dt;
    if (this.dummyT <= 0 && d.action === 'idle') {
      const dist = Math.hypot(p.pos.x - d.pos.x, p.pos.z - d.pos.z);
      if (dist < 3) { it.lightPressed = true; this.dummyT = 3.2; } else this.dummyT = 0.6;
    }
    if (d.health < d.maxHealth * 0.3 && !d.dead) d.health = d.maxHealth;
    return it;
  }

  // ------------------------------------------------------------------ events
  private onEvent(e: CombatEvent) {
    const p = this.player; if (!p) return;
    this.effects.handle(e);
    { const sa = e.attacker !== undefined ? this.pstats.get(e.attacker) : undefined, st = e.target !== undefined ? this.pstats.get(e.target) : undefined;
      if (e.type === 'hit' && sa && st && sa.team !== st.team) sa.dmg += e.dmg ?? 0;
      if (e.type === 'death') { if (st) st.deaths++; if (sa && st && sa.team !== st.team) sa.kills++; }
      if (e.type === 'loot' && sa && typeof e.weaponId === 'string' && (e.weaponId === 'chest' || e.weaponId === 'titanchest')) sa.chests++; }
    const dx = e.pos.x - p.pos.x, dz = e.pos.z - p.pos.z; this.audio.play(e, Math.hypot(dx, dz));
    if ((e.type === 'loot' || e.type === 'item') && e.attacker === p.id && e.weaponId) {
      const id = e.weaponId.startsWith('item:') ? e.weaponId.slice(5) : e.weaponId;
      if (e.type === 'item') this.ui.toast('USED ' + getItem(id).name.toUpperCase()); else if (id.startsWith('chest') || id === 'titanchest') this.ui.toast(id === 'titanchest' ? "TITAN'S MIGHT!" : 'CHEST OPENED'); else this.ui.toast('NEW ITEM: ' + getItem(id).name.toUpperCase());
    }
    if (e.type === 'ctf') {
      const mineT = (id?: number) => { const f = this.world?.fighters.find(q => q.id === id); return f ? f.team === p.team : false; };
      const msg: Record<string, string> = { take: mineT(e.attacker) ? 'Your team took the flag!' : 'Enemy took YOUR flag!', drop: 'Flag dropped', return: 'Flag returned', capture: mineT(e.attacker) ? 'FLAG CAPTURED!' : 'Enemy captured your flag!', jail: e.attacker === p.id ? 'You are in jail — wait for a rescue' : 'A fighter was jailed', free: 'Prisoners freed!' };
      this.ui.toast(msg[e.weaponId ?? ''] ?? '', e.weaponId === 'capture' ? 'big' : '');
    }
    const shake = this.state.settings.shake, mine = e.target === p.id, byMe = e.attacker === p.id;
    switch (e.type) {
      case 'hit': {
        const tc = e.target !== undefined ? this.chars.get(e.target) : undefined; tc?.flash();
        if (mine) { this.rig.addShake((e.heavy ? 0.75 : 0.45) * shake); this.ui.vignette(e.heavy ? 0.8 : 0.5); }
        if (byMe && e.perfect) { this.ui.toast('PERFECT STRIKE!', 'good'); this.rig.addShake(0.9 * shake); }
        if (byMe) { this.stats.hits++; this.stats.damage += e.dmg ?? 0; this.rig.addShake((e.heavy ? 0.3 : 0.12) * shake); }
        break;
      }
      case 'perfect': if (mine) { this.ui.toast(e.weaponId === 'parry' ? 'PERFECT PARRY!' : 'PERFECT EVADE!', 'good'); this.rig.addShake(0.35 * shake); } break;
      case 'block': if (mine) { this.stats.blocks++; this.rig.addShake(0.2 * shake); } break;
      case 'parry': if (mine) { this.stats.parries++; this.ui.toast('PARRY', 'good'); this.rig.addShake(0.3 * shake); } else if (byMe) this.ui.toast('PARRIED', 'bad'); break;
      case 'dodge': if (mine && e.blocked) this.stats.dodges++; break;
      case 'guardbreak': this.ui.toast(mine ? 'GUARD BROKEN' : 'GUARD BREAK', mine ? 'bad' : 'good'); this.rig.addShake(0.4 * shake); break;
      case 'armorbreak': this.ui.toast(mine ? 'ARMOR BROKEN' : 'ENEMY ARMOR BROKEN', mine ? 'bad' : 'good'); this.rig.addShake(0.4 * shake); break;
      case 'death': this.rig.addShake(0.8 * shake); break;
      case 'burst': case 'pulse': case 'wave': case 'dash': if (Math.hypot(dx, dz) < 9) this.rig.addShake(0.22 * shake); break;
      default: break;
    }
  }

  // ------------------------------------------------------------------ main loop
  private loop = (now: number) => {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, Math.max(0.0001, (now - this.last) / 1000)); this.last = now; this.t += dt;
    this.fpsAvg += (1 / dt - this.fpsAvg) * 0.05;
    const kb = this.input.poll(dt), tf = this.isTouch ? this.touch.poll(dt) : null;
    this.frame = tf ? { held: new Set([...kb.held, ...tf.held]), pressed: new Set([...kb.pressed, ...tf.pressed]), lookDX: kb.lookDX + tf.lookDX, lookDY: kb.lookDY + tf.lookDY, analog: tf.analog } : kb;
    this.audio.setIntensity(this.phase === 'fight' ? (this.player && this.player.health < 35 ? 1 : 0.9) : this.phase === 'countdown' ? 0.55 : this.phase === 'ending' ? 0.35 : 0.25);
    for (const a of this.frame.pressed) this.latched.add(a);
    if (this.world?.ctf && !this.ctfVis && this.player) this.ctfVis = new CtfVisual(this.scene, this.world.ctf, this.world.arena.radius, this.player.team);
    if (this.builder) { this.builder.update(dt); this.renderer.render(this.builder.scene, this.builder.camera); this.ui.tick(dt); return; }
    this.arena.update(this.t); this.ctfVis?.update(this.t); this.pieceVis?.update(); this.modeVis?.update(dt); if (this.isTouch) this.touch.setVisible((this.phase === 'countdown' || this.phase === 'fight' || this.phase === 'ending') && !this.menuOpen);
    this.ui.tick(dt);
    const w = this.world;
    if (!w) { this.renderer.render(this.scene, this.camera); return; }

    if (this.phase === 'menu') this.updateMenu(dt);
    else if (this.phase !== 'paused' && this.phase !== 'result') this.updatePlay(dt, w);
    else if (this.phase === 'result') { for (const c of this.chars.values()) c.update(c.fighter, dt); this.effects.update(dt, w, this.trailFn); this.stageCamera(); }
    // frozen on pause: just render

    this.renderer.render(this.scene, this.camera);
    this.adaptQuality(dt);
  };
  private trailFn = (f: Fighter, tip: THREE.Vector3, base: THREE.Vector3) => this.chars.get(f.id)?.weaponPoints(f, tip, base) ?? false;

  private updateMenu(dt: number) {
    if (JSON.stringify(this.state.loadout) !== this.previewKey && (this.ui.current === 'weapons' || this.ui.current === 'armor' || this.ui.current === 'shop')) this.buildPreview();
    if (this.ui.current === 'none') return;
    for (const c of this.chars.values()) c.update(c.fighter, dt);
    if (this.ui.current === 'menu' && this.player?.emote) this.player.emote = 0;
    const a = this.t * 0.18, r = this.ui.current === 'menu' ? 9 : 5.2;
    this.camera.position.set(Math.sin(a) * r, this.ui.current === 'menu' ? 3.4 : 2.0, Math.cos(a) * r); this.camera.lookAt(0, 1.2, 0);
    this.effects.update(dt, this.world!, this.trailFn);
  }

  private updatePlay(dt: number, w: CombatWorld) {
    if (this.netRole === 'guest') return this.updateGuest(dt, w);
    const p = this.player; this.enemy = this.pickTarget(); const foe = this.enemy;
    // phase timers
    if (this.phase === 'countdown') { this.countdownT -= dt; if (this.countdownT <= 0) { this.phase = 'fight'; this.ui.banner('FIGHT'); this.bannerT = 0.9; } }
    else if (this.bannerT > 0) { this.bannerT -= dt; if (this.bannerT <= 0) this.ui.banner(''); }
    if (this.phase === 'fight') this.stats.time += dt;
    if (this.frame.pressed.has('emote') && (this.phase === 'fight' || this.phase === 'countdown') && this.player && !this.player.dead) this.toggleWheel();
    if (this.frame.pressed.has('lockon') && this.phase !== 'countdown') { this.rig.lockOn = !this.rig.lockOn; this.ui.toast(this.rig.lockOn ? 'LOCKED ON' : 'FREE CAMERA'); }
    if (this.frame.pressed.has('nextTarget')) this.cycleTarget();
    if (foe) p.lockTarget = this.rig.lockOn ? foe.id : -1;

    // fixed-step simulation
    this.acc = Math.min(this.acc + dt, 0.25);
    let first = true;
    while (this.acc >= STEP) {
      const intents = new Map<number, Intent>(); const live = this.phase === 'fight';
      for (const f of w.fighters) {
        let it: Intent;
        if (f === p) it = live && !this.menuOpen ? this.playerIntent() : Object.assign(emptyIntent(), { faceYaw: p.yaw });
        else if (this.remoteFighters.has(f.id)) it = live ? this.remoteFighters.get(f.id)!.take() : Object.assign(emptyIntent(), { faceYaw: f.yaw });
        else if (f === this.dummy) it = live ? this.dummyIntent(STEP) : Object.assign(emptyIntent(), { faceYaw: f.yaw });
        else { const bb = this.bots.get(f.id); it = bb && live ? bb.think(w, STEP) : Object.assign(emptyIntent(), { faceYaw: f.yaw }); }
        intents.set(f.id, it);
      }
      w.step(STEP, intents);
      if (live && (this.netRole as string | null) !== 'guest' && this.bots.size) {            // anti-stall: once the human is out, bots must eventually close in on each other
        const dmg = w.events.some(e => e.type === 'hit' && (e.dmg ?? 0) > 0);
        const mode = p.dead && this.mode !== 'practice' ? this.pressure.update(STEP, dmg) : 'normal';
        for (const b of this.bots.values()) b.pressure = mode;
      }
      for (const e of w.events) { if (this.netRole === 'host') this.netEvents.push(eventToNet(e, w)); this.onEvent(e); }
      this.acc -= STEP; if (first) { this.latched.clear(); first = false; }
    }

    // outcome
    if (this.phase === 'fight') {
      const win = w.winner();
      if (this.mode === 'practice' && this.dummy && this.dummy.dead) { this.respawnT += dt; if (this.respawnT > 1.6) this.respawnDummy(w); }
      else if (win !== null && !(this.mode === 'practice' && win === p.team)) { this.phase = 'ending'; this.endT = 1.9; this.ui.banner(win === p.team ? 'VICTORY' : 'DEFEATED'); this.stats.won = win === p.team; }
    } else if (this.phase === 'ending') { this.endT -= dt; if (this.endT <= 0) this.finish(this.stats.won); }

    if (this.netRole === 'host') this.sendSnapshot(dt, w);
    this.playVisuals(dt, w);
  }

  /** Spectating is only active while dead: S/D = next living fighter, W/A = previous (touch: on-screen arrows). */
  private spectateTarget(w: CombatWorld, p: Fighter): Fighter {
    const alive = w.fighters.filter(f => !f.dead && f !== p).map(f => f.id);
    if (this.phase === 'fight' && !this.menuOpen) {
      const pr = this.frame.pressed, dir = this.specDir || (pr.has('back') || pr.has('right') ? 1 : pr.has('forward') || pr.has('left') ? -1 : 0); this.specDir = 0;
      if (dir) this.specId = cycleSpectate(alive, this.specId, dir as 1 | -1);
    }
    if (!alive.includes(this.specId)) { const ally = w.fighters.find(f => f.team === p.team && !f.dead && f !== p); this.specId = ally ? ally.id : (alive[0] ?? -1); }
    return w.fighters.find(f => f.id === this.specId) ?? p;
  }
  private builder: MapBuilder | null = null; private specDir = 0; private buildKind: 0 | 1 | 2 | 3 = 0; gm: string | null = null; gmSeed = 0;
  private playVisuals(dt: number, w: CombatWorld) {
    const p = this.player, foe = this.enemy;
    const vis = w.hitStop > 0 ? 0.05 : 1;
    for (const [id, c0] of this.chars) {                                  // loot can change armor tiers: rebuild that character's model
      const sig = ARMOR_SLOTS.map(sl => c0.fighter.armor[sl].def.id).join();
      if (c0.sig && c0.sig !== sig) { c0.dispose(); const nc = new Character(c0.fighter, c0.accent); nc.sig = sig; this.chars.set(id, nc); this.scene.add(nc.object); }
      else c0.sig = sig;
    }
    for (const c of this.chars.values()) c.update(c.fighter, dt * vis);
    this.effects.update(dt, w, this.trailFn);
    const view = p.dead ? this.spectateTarget(w, p) : p;
    this.rig.update(dt, view, foe && !foe.dead ? foe : null, this.frame.lookDX, this.frame.lookDY);
    // HUD
    const vf = view === p ? foe : w.nearestEnemy(view); this.ui.setHud(view, vf, vf ? vf.name : '', w.fighters, dt, this.fpsAvg, this.state.settings.showFps, view.specialCd);
    const c = w.ctf; this.ui.setCtfStatus(c ? (p.jailed ? 'IN JAIL — a teammate must walk up to the jail to free you' : p.freed ? 'FREED — invulnerable until you reach your side' : c.flags[1 - p.team].carrier === p.id ? 'CARRYING THE FLAG — run to your back wall!' : w.isSafe(p) ? 'Safe on your side' : 'Enemy territory — you can be hit') : null);
    this.buildFrame(w, p);
    this.ui.setCrosshair((!!w.aim || this.buildKind > 0) && this.phase !== 'result' && !p.dead);
    this.modeHud(w, view);
    this.ui.setSpectate(p.dead && this.phase === 'fight' && view !== p ? view.name : null);
  }

  /** Mode-specific HUD: storm timer / alive count (BR), giant health (giant hunt), item slots + countdown (lucky pillars), chest prompts. */
  private modeHud(w: CombatWorld, view: Fighter) {
    const m = w.mx; if (!m) { this.ui.setModeBar(null); this.ui.setPrompt(null); this.ui.setItems(null); return; }
    const alive = w.fighters.filter(f => !f.dead), teamsAlive = new Set(alive.map(f => f.team)).size;
    const near = m.chests.find(c => !c.open && Math.hypot(c.x - view.pos.x, c.z - view.pos.z) < 2.8);
    const nd = m.drops.find(d => Math.hypot(d.x - view.pos.x, d.z - view.pos.z) < 2.8);
    if (!near && nd && !view.dead) { const nm = nd.kind === 'w' ? (WEAPONS[nd.item]?.name ?? nd.item) : (getArmor(nd.item)?.name ?? nd.item); this.ui.setPrompt((this.isTouch ? 'Tap to pick up ' : 'Press G to pick up ') + nm); } else
    this.ui.setPrompt(near && !view.dead ? (this.isTouch ? 'Tap Open' : 'Press G to open') + (near.special ? ' the prize chest' : ' the chest') : null);
    if (m.kind === 'br' && m.storm) {
      const s = m.storm, hold = 40, eta = s.t < hold ? hold - s.t : hold + 20 - s.t, out = Math.hypot(view.pos.x - s.cx, view.pos.z - s.cz) > s.r;
      this.ui.setModeBar(`<div>${alive.length} alive · ${teamsAlive} ${this.state.settings.match.teamSize > 1 ? 'squads' : 'players'}</div><div class="storm">${out ? 'IN THE STORM — run to the circle!' : s.t < hold ? 'Storm shrinks in ' + Math.ceil(eta) + 's' : 'Storm closing — ' + Math.ceil(eta) + 's'}</div>`); this.ui.setItems(null);
    } else if (m.kind === 'giant') {
      const g = w.fighters.find(f => f.id === m.giant), civ = alive.filter(f => f.id !== m.giant).length;
      this.ui.setModeBar(g ? `<div>${g.id === this.player.id ? 'YOU ARE THE GIANT — crush them all' : 'Hunt the GIANT'} · ${civ} civilians left</div><div class="bar2"><i style="width:${Math.max(0, g.health / g.maxHealth * 100).toFixed(1)}%"></i></div>` : null); this.ui.setItems(null);
    } else if (m.kind === 'lucky') {
      this.ui.setModeBar(`<div>${alive.length} left · next item in ${Math.max(0, Math.ceil(m.itemT))}s</div>`);
      this.ui.setItems(view.items.map(id => getItem(id)));
    }
  }
  private respawnDummy(w: CombatWorld) {
    const old = this.dummy!; this.chars.get(old.id)?.dispose(); this.chars.delete(old.id); w.fighters = w.fighters.filter(f => f !== old);
    const nf = w.add('Training Dummy', 1, { ...defaultLoadout(), main: 'longsword', secondary: 'spear' }, 1); this.enemy = nf; this.dummy = nf; this.addChar(nf, 0x8a2230); this.respawnT = 0; this.ui.resetGhost();
  }

  // ================================================================== multiplayer
  private restart() {
    if (this.netRole === 'host') { if (this.guests.size) this.startNetHost(); return; }
    if (this.netRole === 'guest') { this.net?.send({ t: 'rematch', l: this.state.loadout }); this.ui.toast('Waiting for host…'); return; }
    this.startMatch(this.mode);
  }
  private dropNet() { const n = this.net; this.net = null; this.netRole = null; this.guests.clear(); n?.close(); }
  private async openNet(url: string): Promise<NetClient | null> {
    if (this.net) this.dropNet();
    saveServerUrl(url); const n = new NetClient(); this.net = n;
    n.onClose = r => { if (this.net === n) { this.dropNet(); if (this.phase !== 'menu') this.toMenu(); this.ui.setNetStatus(r); } };
    n.onPeerLeft = g => {
      if (this.net !== n) return;
      if (n.role === 'host' && g >= 0) {                                    // a guest left: in a match their fighter becomes a bot, in the lobby the slot is simply freed
        this.guests.delete(g);
        if (this.phase !== 'menu' && this.world) for (const [fid] of [...this.remoteFighters]) { const gg = [...this.guests.values()].some(x => this.remoteFighters.get(fid) === x.ri); if (!gg) { const f = this.world.fighters.find(q => q.id === fid); this.remoteFighters.delete(fid); if (f && !f.dead) this.bots.set(f.id, new AIController(f, this.state.settings.difficulty, (Math.random() * 1e5) | 0)); this.ui.toast('A player left — a bot took over'); } }
        else this.lobbyStatus(n);
        return;
      }
      this.dropNet(); this.toMenu(); this.ui.show('multi'); this.ui.setNetStatus('Host left the match');
    };
    n.onMessage = m => this.onNetMessage(m);
    this.ui.setNetStatus('Connecting…');
    try { await n.connect(url); } catch (e) { this.dropNet(); this.ui.setNetStatus((e as Error).message); return null; }
    return n;
  }
  private lobbyStatus(n: NetClient) { const k = this.guests.size; this.ui.setNetStatus(`Room code  ${n.code}  — ${k} guest${k === 1 ? '' : 's'} connected${k ? '. Press Start Match when ready.' : '; share the code.'}`, n.code); this.ui.setLobbyReady(k > 0); }
  private async hostGame(url: string) {
    const n = await this.openNet(url); if (!n) return;
    n.onStatus = st => { if (st === 'created') { this.netRole = 'host'; this.lobbyStatus(n); } else if (st.startsWith('error:')) this.ui.setNetStatus(st.slice(6)); };
    n.onPeer = () => { this.ui.setNetStatus('Player connected — waiting for their loadout…'); };
    n.create();
  }
  /** Host pressed Start Match in the lobby. */
  private netSeed = 1;
  private startNet() {
    const k = this.guests.size, cfg = this.state.settings.match, v = validate(cfg, 1 + k);
    if (!k) { this.ui.setNetStatus('Wait for at least one player to join'); return; }
    if (!v.ok) { this.ui.setNetStatus(v.error ?? 'Invalid match settings'); return; }
    this.startNetHost();
  }
  private async joinGame(url: string, code: string) {
    if (!/^[A-Za-z2-9]{4}$/.test(code.trim())) { this.ui.setNetStatus('Enter the 4-character room code'); return; }
    const n = await this.openNet(url); if (!n) return;
    n.onStatus = st => { if (st.startsWith('error:')) { this.ui.setNetStatus(st.slice(6)); this.dropNet(); } };
    n.onJoined = () => { this.ui.setNetStatus('Joined — waiting for the host to start…'); this.netRole = 'guest'; n.send({ t: 'hello', l: this.state.loadout }); };
    n.join(code);
  }
  private startNetHost() {
    if (!this.net || !this.guests.size) return;
    this.netRole = 'host'; this.ui.netMode = true;
    this.netSeed = (Math.random() * 1e6) | 0; const roster = this.netRoster(), arena = this.state.settings.match.arena;
    for (const [gid] of this.guests) { const you = roster.findIndex(e => e.g === gid); this.net.send({ t: 'start', roster, arena, you, to: gid, ctf: this.state.settings.match.mode === 'ctf', build: this.state.settings.match.build, aim: this.state.settings.match.aim, gm: SPECIAL_GM(this.state.settings.match.mode), seed: this.netSeed, cm: customRegistry.get(arena) }); }
    this.startMatch('duel', { role: 'host', roster, arena, ctf: this.state.settings.match.mode === 'ctf', build: this.state.settings.match.build, aim: this.state.settings.match.aim, gm: SPECIAL_GM(this.state.settings.match.mode), seed: this.netSeed });
  }
  private onNetMessage(m: any) {
    if (this.net?.role === 'host') {
      const g = typeof m.g === 'number' ? m.g : -1;
      if (m.t === 'hello') { this.guests.set(g, { l: sanitizeLoadout(m.l), ri: new RemoteInput() }); if (this.phase === 'menu') this.lobbyStatus(this.net); }
      else if (m.t === 'rematch') { const gg = this.guests.get(g); if (gg) gg.l = sanitizeLoadout(m.l); }
      else if (m.t === 'in') this.guests.get(g)?.ri.ingest(m);
      return;
    }
    // ---- guest side
    if (m.t === 'start') {
      this.netRole = 'guest'; this.ui.netMode = true;
      if (m.cm) { const cm = parseMap(m.cm); if (cm) registerCustom(cm); }          // host's custom map travels with the start message
      if (!Array.isArray(m.roster) || m.roster.length < 2 || m.roster.length > 20) return;
      const roster: RosterEntry[] = m.roster.map((e: any) => ({ n: String(e.n ?? '?').slice(0, 24), t: Math.max(0, Math.min(19, Math.floor(Number(e.t)) || 0)), l: sanitizeLoadout(e.l), k: e.k === 'G' ? 'G' : e.k === 'H' ? 'H' : 'B' }));
      const you = Math.floor(Number(m.you)); if (!(you >= 0 && you < roster.length) || roster[you].k !== 'G') return;
      this.startMatch('duel', { role: 'guest', roster, you, ctf: !!m.ctf, build: !!m.build, aim: !!m.aim, gm: m.gm === 'br' || m.gm === 'giant' || m.gm === 'lucky' ? m.gm : undefined, seed: Math.floor(Number(m.seed)) || 1, arena: typeof m.arena === 'string' ? m.arena : 'colosseum' });
    } else if (m.t === 'snap' && this.world && this.netRole === 'guest') this.applyGuestSnapshot(m);
    else if (m.t === 'result' && this.netRole === 'guest' && this.phase !== 'result') { this.stats.time = typeof m.tm === 'number' ? m.tm : this.stats.time; this.finish(m.win === this.player.team); }
  }
  private sendSnapshot(dt: number, w: CombatWorld) {
    this.snapAcc += dt; if (this.snapAcc < 1 / 30 || !this.net || w.fighters.length < 2) return; this.snapAcc = 0;
    this.net.send({ t: 'snap', f: w.fighters.map(f => snapFighter(f, !!w.mx)), md: w.mx ? snapMode(w.mx) : undefined, pr: w.projectiles.map(snapProjectile), ev: this.netEvents.splice(0), hs: Math.round(w.hitStop * 1000) / 1000, ph: this.phase, ct: w.ctf ? snapCtf(w.ctf) : undefined, pc: snapPieces(w.pieces), win: w.winner(), tm: Math.round(this.stats.time * 10) / 10 });
  }
  private applyGuestSnapshot(m: any) {
    const w = this.world!; if (!Array.isArray(m.f) || m.f.length !== w.fighters.length) return;
    for (let i = 0; i < w.fighters.length; i++) this.targets[i] = applyFighter(w.fighters[i], m.f[i], this.firstSnap);
    this.firstSnap = false; this.snapAt = performance.now();
    if (w.ctf) applyCtf(w.ctf, m.ct); applyPieces(w, m.pc); if (w.mx) applyMode(w.mx, m.md);
    applyProjectiles(w, Array.isArray(m.pr) ? m.pr : []); w.hitStop = typeof m.hs === 'number' ? m.hs : 0;
    if (Array.isArray(m.ev)) for (const e of m.ev) { const ev = eventFromNet(e, w); if (ev) this.onEvent(ev); }
    this.stats.time = typeof m.tm === 'number' ? m.tm : this.stats.time;
    const ph = m.ph as Phase;
    if (ph !== this.phase && (ph === 'countdown' || ph === 'fight' || ph === 'ending')) {
      this.phase = ph;
      if (ph === 'fight') { this.ui.banner('FIGHT'); this.bannerT = 0.9; } else if (ph === 'countdown') this.ui.banner('READY');
      else if (ph === 'ending') this.ui.banner(m.win === this.player.team ? 'VICTORY' : 'DEFEATED');
    }
  }
  /** Guest frame: no simulation. Send intents, ease fighters toward the latest snapshot, render. */
  private updateGuest(dt: number, w: CombatWorld) {
    const p = this.player; this.enemy = this.pickTarget(); const foe = this.enemy;
    if (this.bannerT > 0) { this.bannerT -= dt; if (this.bannerT <= 0) this.ui.banner(''); }
    if (this.frame.pressed.has('nextTarget')) this.cycleTarget();
    if (this.frame.pressed.has('lockon') && this.phase !== 'countdown') { this.rig.lockOn = !this.rig.lockOn; this.ui.toast(this.rig.lockOn ? 'LOCKED ON' : 'FREE CAMERA'); }
    const live = this.phase === 'fight' && !this.menuOpen;
    const it = live ? this.playerIntent() : Object.assign(emptyIntent(), { faceYaw: p.yaw });
    this.net?.send(packIntent(it)); this.latched.clear();
    const age = Math.min(0.12, (performance.now() - this.snapAt) / 1000), k = 1 - Math.exp(-16 * dt);
    w.fighters.forEach((f, i) => {
      const t = this.targets[i]; if (!t) return;
      f.pos.x += (t.x + t.vx * age - f.pos.x) * k; f.pos.z += (t.z + t.vz * age - f.pos.z) * k; f.yaw = lerpAngle(f.yaw, t.yaw, k);
    });
    if (foe) p.lockTarget = this.rig.lockOn ? foe.id : -1;
    this.playVisuals(dt, w);
  }

  /** Drop quality one notch when the average frame time stays high (Chromebook friendliness). */
  private frameMs = 0; private frameN = 0;
  private adaptQuality(dt: number) {
    if (this.phase !== 'fight' || !this.state.settings.autoQuality) { this.frameMs = 0; this.frameN = 0; return; }
    this.frameMs += dt * 1000; this.frameN++; this.slowT += dt;
    if (this.slowT < 3) return;
    const avg = this.frameMs / Math.max(1, this.frameN); this.slowT = 0; this.frameMs = 0; this.frameN = 0;
    const q = this.state.settings.quality;
    if (avg > 26 && q !== 'low') { const nq: Quality = q === 'high' ? 'balanced' : 'low'; this.state.settings.quality = nq; saveState(this.state); this.applyQuality(nq); this.ui.toast('Quality lowered for performance'); }
  }
}

const SPECIAL_GM = (m: string) => (m === 'br' || m === 'giant' || m === 'lucky' ? m : undefined);
