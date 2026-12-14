import { expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import { cloneMatchDefinition, DEFAULT_TUNING, MATCH_DEFINITION_VERSION, type MatchDefinition } from '../core/matchdef';
import type { Effect } from '../core/ruleset';
import { LOG_VERSION, MatchLogger, serializeEvents } from '../logging';
import type { LogEvent } from '../logging/events';
import { parseReplay } from './parse';
import { runReplay } from './engine';
it.each([undefined, 'most-defended'] as const)('replays owned pressure routes (%s) and bombardment during warning and damage', (routeChoice) => {
  const choices = [{ watch: 'north', route: ['north'] }, { watch: 'south', route: ['south'] }];
  const aims = ['south'];
  const definition: MatchDefinition = { version: MATCH_DEFINITION_VERSION, seed: 3, modeId: 'mission', sides: [{ id: 'A', color: 'blue' }, { id: 'B', color: 'red' }], participants: [], tuning: { ...DEFAULT_TUNING, armySize: 0, reinforcementPool: 0, regenDelay: 100 },
    map: { version: 1, symmetry: 'none', bounds: { width: 180, height: 100 }, entities: [
        { kind: 'region', id: 'camp', shape: 'circle', pos: { x: 10, y: 50 }, radius: 2 },
        { kind: 'region', id: 'north', shape: 'circle', pos: { x: 100, y: 15 }, radius: 14 },
        { kind: 'region', id: 'south', shape: 'circle', pos: { x: 100, y: 85 }, radius: 14 },
        { kind: 'unit', id: 'one', side: 'A', role: 'combatant', pos: { x: 96, y: 85 } },
        { kind: 'unit', id: 'two', side: 'A', role: 'combatant', pos: { x: 104, y: 85 } },
      ] }, ruleset: { timers: [], triggers: [{ id: 'pressure', when: 'everyTick', conditions: [], once: true, enabled: true, effects: [
            { kind: 'spawnUnits', side: 'B', regionId: 'camp', count: 1, routeOptions: choices, ...(routeChoice ? { routeChoice } : {}) },
            { kind: 'bombard', side: 'A', regionIds: aims, dps: 1, warnTicks: 180, ticks: 240 },
          ] }] } };
  const snapshot = cloneMatchDefinition(definition);
  const sim = createMatchSimulation(snapshot).sim;
  const events: LogEvent[] = [];
  const logger = new MatchLogger(e => events.push(e));
  logger.runStart({ runId: 'pressure', mode: 'solo', difficulty: 'medium', localTeam: 'A', version: LOG_VERSION, wallClock: 0, matchDef: snapshot });
  choices[0]!.watch = 'south';
  choices[0]!.route[0] = 'south';
  aims[0] = 'north';
  const states = new Map<number, unknown>();
  for (let tick = 1; tick <= 360; tick++) {
    sim.step(1 / 60);
    logger.observe(sim, tick);
    if (tick === 120 || tick === 360)
      states.set(tick, { dots: JSON.parse(JSON.stringify(sim.dots)), marks: sim.getBombardments(), lost: sim.getLostCount('A') });
  }
  const patrolY = sim.dots.find(d => d.side === 'B')!.pos.y;
  if (routeChoice === 'most-defended') expect(patrolY).toBeGreaterThan(60);
  else expect(patrolY).toBeLessThan(40);
  expect(sim.dots.filter(d => d.side === 'A')).toHaveLength(2);
  expect(sim.dots.filter(d => d.side === 'A').every(d => d.hp < 5)).toBe(true);
  const replay = parseReplay(serializeEvents(events));
  for (const tick of [120, 360]) {
    const played = runReplay(replay, { maxTicks: tick }).sim;
    expect({ dots: JSON.parse(JSON.stringify(played.dots)), marks: played.getBombardments(), lost: played.getLostCount('A') }).toEqual(states.get(tick));
  }
});
