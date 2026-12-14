/**
 * King of the Hill with satellites (strategy prototype, reachable only through
 * `?procedural=koth-satellites&seed=<n>`): the hill scores at the full rate, each of four
 * small satellites at a quarter of it, and a held satellite is a forward muster — its
 * holder's replacements march in over the map edge beside it instead of from the rear.
 * The hill and posts share a capture clock. A point keeps paying its owner while
 * the owner outnumbers the enemy on it (so winning the hill brawl pays, and a garrison
 * bigger than a raid keeps its post scoring). The first side to the hill target wins;
 * at the buzzer the higher score does.
 */

import { capturePointsOf } from '../core/index';
import type { MapData, Objective, ObjectiveBoard, Ruleset, Side, SideId, Tuning } from '../core/index';
import { kothMode } from './koth';
import type { ModeDefinition } from './mode';

/** A satellite's score as a share of the hill's. */
export const SATELLITE_SCORE = 0.25;
/** The id of the main point; every other capture point on the map is a satellite. */
export const HILL_ID = 'hill';
/** Men counted on a point's clock; more do not hurry it, so extra bodies are free to go elsewhere. */
export const SATELLITE_CAPTURE_CROWD = 4;
const SATELLITE_CAPTURE_SECONDS = 4;
export const SATELLITE_CAPTURE_RATE = 1 / (SATELLITE_CAPTURE_SECONDS * SATELLITE_CAPTURE_CROWD);

const HILL_TAKE = 30;
const HILL_HOLD = 30;
const CONTESTED = 100;
const SATELLITE_TAKE = 10;
const SATELLITE_HOLD = 1;

/**
 * The AI's objectives: the hill is the main goal (the posture brain's front), each satellite
 * a `secondary` goal that the detachment planner, not the main body, goes after.
 */
export function satelliteObjectives(side: SideId, board: ObjectiveBoard): Objective[] {
  return board.points.map((point): Objective => {
    const main = point.id === HILL_ID;
    if (point.owner === side) {
      const contested = point.capturingSide !== null && point.capturingSide !== side;
      const base = main ? HILL_HOLD : SATELLITE_HOLD;
      return { verb: 'hold', targetId: point.id, priority: contested ? base + CONTESTED + point.captureProgress : base, ...(main ? {} : { secondary: true }) };
    }
    const advancing = point.capturingSide === side ? point.captureProgress : 0;
    return { verb: 'take', targetId: point.id, priority: (main ? HILL_TAKE : SATELLITE_TAKE) + advancing, ...(main ? {} : { secondary: true }) };
  });
}

export const kothSatellitesMode: ModeDefinition = {
  id: 'koth-satellites',
  name: 'King of the Hill (satellites)',
  validSideLayouts: [{ sides: 2, perSide: 1 }],
  requiredEntityKinds: ['capturePoint'],
  tuning: { captureRate: SATELLITE_CAPTURE_RATE, captureCrowd: SATELLITE_CAPTURE_CROWD },
  buildRuleset(sides: readonly Side[], map: MapData, tuning: Tuning): Ruleset {
    const ruleset = kothMode.buildRuleset(sides, map, tuning);
    const satellites = capturePointsOf(map).map((p) => p.id).filter((id) => id !== HILL_ID);
    ruleset.scoring = {
      ...ruleset.scoring!,
      contest: 'majority',
      pointWeights: Object.fromEntries(satellites.map((id) => [id, SATELLITE_SCORE])),
    };
    ruleset.musters = { pointIds: satellites };
    return ruleset;
  },
  objectivesFor: satelliteObjectives,
  hooks: kothMode.hooks,
};
