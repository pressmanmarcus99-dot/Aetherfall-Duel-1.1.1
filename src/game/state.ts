import { Loadout, defaultLoadout } from '../combat/fighter';
import { WEAPONS, getWeapon } from '../weapons/definitions';
import { ARMOR_SLOTS, getArmor } from '../armor/armor';
import { defaultMatch, normalize, type MatchConfig } from './match';
import { Wallet, defaultWallet, sanitizeWallet } from './cosmetics';
import { DIFFICULTIES, LEGACY_DIFFICULTY, type Difficulty } from '../ai/ai';

export type Quality = 'low' | 'balanced' | 'high';
export interface GameSettings { difficulty: Difficulty; quality: Quality; autoQuality: boolean; autoLock: boolean; showFps: boolean; teamSize: 1 | 2 | 3; match: MatchConfig; touch: 'auto' | 'on' | 'off'; master: number; sfx: number; music: number; shake: number }
export interface AppState { settings: GameSettings; loadout: Loadout; wallet: Wallet }
/** Keep the loadout's cosmetic fields in step with the wallet (they travel with the loadout into matches and over the network). */
export const syncCosmetics = (st: AppState) => { st.loadout.skin = st.wallet.skin; st.loadout.emotes = [...st.wallet.wheel]; };

const KEY = 'aetherfall.state.v2';
export const defaultSettings = (): GameSettings => ({ difficulty: 'normal', quality: 'balanced', autoQuality: true, autoLock: true, showFps: false, teamSize: 1, match: defaultMatch(), touch: 'auto', master: 0.8, sfx: 0.9, music: 0.5, shake: 1 });

export function loadState(): AppState {
  const st: AppState = { settings: defaultSettings(), loadout: defaultLoadout(), wallet: defaultWallet() }; syncCosmetics(st);
  try {
    const j = JSON.parse(localStorage.getItem(KEY) || 'null'); if (!j) return st;
    Object.assign(st.settings, j.settings ?? {});
    st.settings.difficulty = (LEGACY_DIFFICULTY[st.settings.difficulty as string] ?? st.settings.difficulty) as Difficulty; if (!DIFFICULTIES.includes(st.settings.difficulty)) st.settings.difficulty = 'normal';
    st.settings.match = normalize({ ...defaultMatch(), ...(j.settings?.match ?? { teamSize: st.settings.teamSize }) });
    st.wallet = sanitizeWallet(j.wallet); syncCosmetics(st);
    const l = j.loadout; if (l) {
      if (typeof l.main === 'string' && WEAPONS[l.main]) st.loadout.main = l.main;
      if (typeof l.secondary === 'string' && WEAPONS[l.secondary]) st.loadout.secondary = l.secondary;
      if (typeof l.tertiary === 'string' && WEAPONS[l.tertiary]) st.loadout.tertiary = l.tertiary;
      st.loadout.shield = typeof l.shield === 'string' && WEAPONS[l.shield] ? l.shield : null;
      for (const s of ARMOR_SLOTS) { try { if (l.armor && getArmor(l.armor[s]).slot === s) st.loadout.armor[s] = l.armor[s]; } catch { /* unknown id: keep default */ } }
    }
  } catch { /* corrupt storage: defaults */ }
  void getWeapon;
  return st;
}
export function saveState(st: AppState) { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* ignore */ } }
