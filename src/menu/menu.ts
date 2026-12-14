/**
 * The main-menu data (spec §5.1 entry point): the solo modes on offer and the menu's
 * selection state. It holds no geometry and performs no side effects — the DOM setup
 * form in `app/main.ts` reads it and starts the match.
 */

import { DEFAULT_DIFFICULTY } from '../ai/index';
import type { Difficulty } from '../ai/index';
import type { SkirmishModeId as SoloModeId } from '../core/skirmish-modes';

export { SKIRMISH_MODES as SOLO_MODES } from '../core/skirmish-modes';
export type { SoloModeId };

/**
 * The menu's mutable state: which difficulty and which solo game mode the pickers
 * have selected.
 */
export interface MenuState {
  difficulty: Difficulty;
  modeId: SoloModeId;
}

/**
 * A fresh menu, with the difficulty picker on the default tier and the mode picker on
 * the shipped default (linear control points). Frozen because it is a shared module
 * constant: callers hold it as their initial state, so nothing should mutate it in place.
 */
export const DEFAULT_MENU_STATE: MenuState = Object.freeze({
  difficulty: DEFAULT_DIFFICULTY,
  modeId: 'linear-cp',
});
