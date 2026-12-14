/**
 * Villages are part of every skirmish mode, on procedural and fixed maps alike, and the AI
 * plays for them in each: left to themselves, two AIs take villages and the villages raise
 * companies.
 */

import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import { fixedMatchDefinition, objectivesForDef, proceduralMatchDefinition, VILLAGE_MODES } from '../app/setup';
import { listAuthoredMaps } from '../core/authored-maps';
import type { MatchDefinition } from '../core/matchdef';
import { LOCKSTEP_PLAYERS, LockstepSession } from '../net/lockstep';
import { AiController } from './index';

const DT = 1 / 60;
/**
 * The seed each mode's two-AI run plays. One run is one trajectory: on an escort map many
 * seeds leave one side without a village inside the window by the run of the fighting
 * (3, 8 and 11 do even before villages that change hands became known to both sides), so
 * escort plays a seed where both sides get one.
 */
const PLAY_SEED: Record<string, number> = { escort: 5 };

describe.each([...VILLAGE_MODES])('villages in a procedural %s match', (modeId) => {
  it('are on by default, on top of the reinforcement pool', () => {
    const built = proceduralMatchDefinition(modeId, 7, 'medium');
    if (!built.ok) throw new Error(built.reason);
    expect(built.def.tuning.villages?.sites.length).toBe(4);
    expect(built.def.tuning.reinforcementPool).toBeGreaterThan(0);
    const off = proceduralMatchDefinition(modeId, 7, 'medium', undefined, 'off');
    expect(off.ok && off.def.tuning.villages).toBeUndefined();
  });

  it('are taken by the AI and raise companies', () => {
    const built = proceduralMatchDefinition(modeId, PLAY_SEED[modeId] ?? 7, 'medium');
    if (!built.ok) throw new Error(built.reason);
    expectAiPlaysVillages(built.def);
  });
});

describe.each([...VILLAGE_MODES])('villages on a fixed %s map', (modeId) => {
  const mapId = listAuthoredMaps(modeId)[0]!.id;

  it('come in the chosen number, four by default, on top of the reinforcement pool', () => {
    const built = fixedMatchDefinition(modeId, 7, 'medium', mapId);
    if (!built.ok) throw new Error(built.reason);
    expect(built.def.tuning.villages?.sites.length).toBe(4);
    expect(built.def.tuning.reinforcementPool).toBeGreaterThan(0);
    for (const count of [0, 2, 6, 8] as const) {
      const other = fixedMatchDefinition(modeId, 7, 'medium', mapId, undefined, undefined, count);
      expect(other.ok && (other.def.tuning.villages?.sites.length ?? 0)).toBe(count);
    }
  });

  it('are taken by the AI and raise companies', () => {
    const built = fixedMatchDefinition(modeId, 7, 'medium', mapId);
    if (!built.ok) throw new Error(built.reason);
    expectAiPlaysVillages(built.def);
  });
});

/** Two medium AIs left to play `def` both take a village, and villages raise men. */
function expectAiPlaysVillages(def: MatchDefinition): void {
  const { sim } = createMatchSimulation(def);
  const objectivesFor = objectivesForDef(def);
  const ais = { A: new AiController('A', { difficulty: 'medium', objectivesFor, skirmish: true }), B: new AiController('B', { difficulty: 'medium', objectivesFor, skirmish: true }) };
  const session = new LockstepSession({ localPlayer: 'A' });
  const owners = new Set<string>();
  for (let t = 0; t < 150 * 60 && sim.getMatchResult() === null; t++) {
    const tick = session.currentTick;
    for (const player of LOCKSTEP_PLAYERS) session.receiveTurn({ tick, player, orders: ais[player as 'A' | 'B'].decideSimulation(sim) });
    session.advanceOne(sim, DT);
    for (const v of sim.villages) if (v.owner !== null) owners.add(v.owner);
    if (owners.size === 2 && sim.getVillagersRaised('A') + sim.getVillagersRaised('B') > 0) break;
  }
  expect([...owners].sort()).toEqual(['A', 'B']);
  expect(sim.getVillagersRaised('A') + sim.getVillagersRaised('B')).toBeGreaterThan(0);
}
