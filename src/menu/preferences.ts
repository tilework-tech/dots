/** Versioned setup preferences. Invalid or old browser data falls back per field. */
import { parseMapSize } from '../core/procedural/size';
import type { MapSize } from '../core/procedural/size';
import type { Difficulty } from '../ai/index';
import type { Theme } from '../core/catalogue';
import { DEFAULT_REINFORCEMENTS, parseReinforcementChoice } from '../core/reinforcements';
import type { ReinforcementChoice } from '../core/reinforcements';
import { DEFAULT_VILLAGE_COUNT, parseVillageCount } from '../core/villages';
import type { VillageCount } from '../core/villages';
import { DEFAULT_MENU_STATE, SOLO_MODES } from './menu';
import type { MenuState, SoloModeId } from './menu';

export const SETUP_STORAGE_KEY = 'dots-match-setup-v1';
/**
 * `difficultyChosen` says the player has a saved difficulty: one picked in a picker or a
 * `?difficulty=` link, or any difficulty stored before this flag existed. Untouched
 * defaults are saved without a difficulty, so they never count as a choice.
 */
export interface SetupPreferences extends MenuState {
  theme: Theme;
  seed: string;
  difficultyChosen: boolean;
  /** The skirmish reinforcements setting, shared by Play vs AI and hosting an online room. */
  reinforcements: ReinforcementChoice;
  /** The skirmish villages setting, shared by Play vs AI and hosting an online room. */
  villages: VillageCount;
  mapSize: MapSize;
}

/** The difficulty a campaign starts on when the player has not chosen one and has won nothing yet. */
export const FIRST_CAMPAIGN_DIFFICULTY: Difficulty = 'easy';

export function parseSetupPreferences(raw: string | null): SetupPreferences {
  const defaults: SetupPreferences = { ...DEFAULT_MENU_STATE, theme: 'freight-yard', seed: '', difficultyChosen: false, reinforcements: DEFAULT_REINFORCEMENTS, villages: DEFAULT_VILLAGE_COUNT, mapSize: 'normal' };
  try {
    const value: unknown = JSON.parse(raw ?? 'null');
    if (!value || typeof value !== 'object') return defaults;
    const v = value as Record<string, unknown>;
    const difficultyChosen = v.difficulty === 'easy' || v.difficulty === 'medium' || v.difficulty === 'hard';
    return {
      modeId: SOLO_MODES.includes(v.modeId as SoloModeId) ? v.modeId as SoloModeId : defaults.modeId,
      difficulty: difficultyChosen ? v.difficulty as Difficulty : defaults.difficulty,
      theme: v.theme === 'harbor' ? 'harbor' : defaults.theme,
      seed: typeof v.seed === 'string' && /^-?\d+$/.test(v.seed) && Number.isInteger(Number(v.seed)) &&
        Number(v.seed) >= -2147483648 && Number(v.seed) <= 2147483647 ? v.seed : '',
      difficultyChosen,
      reinforcements: parseReinforcementChoice(v.reinforcements) ?? defaults.reinforcements,
      mapSize: parseMapSize(v.mapSize),
      villages: parseVillageCount(v.villages) ?? defaults.villages,
    };
  } catch { return defaults; }
}

/** The stored form; the difficulty is written only once the player has chosen one. */
export function serializeSetupPreferences(preferences: SetupPreferences): string {
  const { difficultyChosen, difficulty, ...rest } = preferences;
  return JSON.stringify(difficultyChosen ? { ...rest, difficulty } : rest);
}

/** The player picked `difficulty` (a picker, a `?difficulty=` link, or starting a mission on it). */
export function chooseDifficulty(preferences: SetupPreferences, difficulty: Difficulty): SetupPreferences {
  return { ...preferences, difficulty, difficultyChosen: true };
}

/**
 * The difficulty the campaign screen shows: the player's saved one, else Easy for a
 * first campaign (nothing won yet), else the menu's default.
 */
export function campaignDifficulty(preferences: SetupPreferences, progress: { completed: readonly string[] }): Difficulty {
  if (preferences.difficultyChosen || progress.completed.length > 0) return preferences.difficulty;
  return FIRST_CAMPAIGN_DIFFICULTY;
}
