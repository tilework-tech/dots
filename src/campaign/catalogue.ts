/**
 * The shipped campaign scenarios, in campaign order. `catalogue.test.ts` validates
 * every one, so a broken shipped mission fails the build rather than a match. They
 * are not validated at module load, which would flood-fill every mission map on every
 * page load.
 */

import { brackenScenario } from './bracken';
import { ravensburgScenario } from './ravensburg';
import { castleScenario } from './castle';
import { corranScenario } from './corran';
import { enemyRailheadScenario } from './enemy-railhead';
import { harborScenario } from './harbor';
import { hillfortScenario } from './hillfort';
import { huntScenario } from './hunt';
import { millfordScenario } from './millford';
import { outpostScenario } from './outpost';
import { passScenario } from './pass';
import { outpostRetakeScenario } from './outpost-retake';
import { railJunctionScenario } from './rail-junction';
import { ridgeScenario } from './ridge';
import { ridgeAssaultScenario } from './ridge-assault';
import { saltfenScenario } from './saltfen';
import { thornwoodScenario } from './thornwood';
import { wendleScenario } from './wendle';
import type { Scenario } from './scenario';

const SCENARIOS: readonly Scenario[] = [
  huntScenario,
  outpostScenario,
  ridgeScenario,
  thornwoodScenario,
  brackenScenario,
  wendleScenario,
  railJunctionScenario,
  harborScenario,
  corranScenario,
  passScenario,
  saltfenScenario,
  castleScenario,
  millfordScenario,
  ridgeAssaultScenario,
  outpostRetakeScenario,
  hillfortScenario,
  ravensburgScenario,
  enemyRailheadScenario,
];


/** The campaign's missions, in order, as the menu lists them. */
export function listScenarios(): { id: string; name: string; briefing: string }[] {
  return SCENARIOS.map(({ id, name, briefing }) => ({ id, name, briefing }));
}

/** The scenario with this id, or `undefined` for an unknown id. */
export function getScenario(id: string): Scenario | undefined {
  return SCENARIOS.find((s) => s.id === id);
}
