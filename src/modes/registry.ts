/**
 * The mode registry — a plain id→module map. Adding a mode is one new module plus
 * one line here. The map is the single source of truth for the mode id set; the
 * registry statically imports each mode (no side-effect self-registration), so it
 * is tree-shakeable and has no import-order coupling.
 */

import { capturePointsOf } from '../core/index';
import { attackDefendMode } from './attack-defend';
import { ctfMode } from './ctf';
import { dominationMode } from './domination';
import { escortMode } from './escort';
import { kothMode } from './koth';
import { kothSatellitesMode } from './koth-satellites';
import { linearCpMode } from './linear-cp';
import { missionMode } from './mission';
import type { ModeDefinition } from './mode';

/** Add the shared attrition rule to the on-screen goal of each skirmish. */
function withReserveGuidance(mode: ModeDefinition, goal: string): ModeDefinition {
  return {
    ...mode,
    buildRuleset(sides, map, tuning) {
      const ruleset = mode.buildRuleset(sides, map, tuning);
      const pointIds = mode.id === 'linear-cp' ? capturePointsOf(map).map(p => p.id) : [];
      ruleset.triggers.push({
        id: 'skirmish-guidance', when: 'everyTick', conditions: [], once: true, enabled: true,
        effects: [{ kind: 'setObjective', text: `${goal} You lose if you run out of both troops and reinforcements.`,
          ...(pointIds.length > 0 ? {
            counter: { kind: 'pointsOwned' as const, side: sides[0]!.id, pointIds, label: `Points held by ${sides[0]!.id}` },
            also: [{ kind: 'pointsOwned' as const, side: sides[1]!.id, pointIds, label: `Points held by ${sides[1]!.id}` }],
          } : {}),
        }],
      });
      return ruleset;
    },
  };
}

const MODES = {
  'linear-cp': withReserveGuidance(linearCpMode, 'Capture the points in order and hold them all to win.'),
  koth: withReserveGuidance(kothMode, 'Hold the hill to score 10,000 points before your opponent.'),
  // Strategy prototype: only `?procedural=koth-satellites` reaches it; no menu lists it.
  'koth-satellites': withReserveGuidance(kothSatellitesMode, 'Hold the hill to score 10,000 points first. Each post earns a quarter as much as the hill and lets reinforcements arrive nearby.'),
  domination: withReserveGuidance(dominationMode, 'Capture and hold points to reach 10,000 before your opponent.'),
  'attack-defend': attackDefendMode,
  escort: escortMode,
  ctf: withReserveGuidance(ctfMode, 'Bring the enemy flag to your base 3 times to win.'),
  mission: missionMode,
} as const satisfies Record<string, ModeDefinition>;

/** The set of registered mode ids as a literal union. */
export type ModeId = keyof typeof MODES;

/** Whether `id` names a registered mode — a non-throwing check for validating lobby input. */
export function hasMode(id: string): boolean {
  return (MODES as Record<string, ModeDefinition>)[id] !== undefined;
}

/** Look up a mode by id, throwing loudly on an unknown id (guards the `Record` footgun). */
export function getMode(id: string): ModeDefinition {
  const mode = (MODES as Record<string, ModeDefinition>)[id];
  if (mode === undefined) throw new Error(`Unknown mode id: '${id}'`);
  return mode;
}
