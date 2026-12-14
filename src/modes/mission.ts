/**
 * The campaign mission mode. A mission's win/lose rules are authored with its
 * scenario (`src/campaign`) and snapshotted into the `MatchDefinition` directly, so
 * this mode compiles no rules of its own and carries no end-resolver hook. It exists
 * so every launch route (solo, replay) resolves a mission's `modeId` and gives the AI
 * an objective source: the enemy takes and holds the map's capture points.
 */

import { capturePointObjectives } from '../core/index';
import type { Ruleset } from '../core/index';
import type { ModeDefinition } from './mode';

export const missionMode: ModeDefinition = {
  id: 'mission',
  name: 'Mission',
  validSideLayouts: [{ sides: 2, perSide: 1 }],
  requiredEntityKinds: [],
  buildRuleset(): Ruleset {
    return { timers: [], triggers: [] };
  },
  objectivesFor: capturePointObjectives,
};
