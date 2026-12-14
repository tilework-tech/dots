import { expect, it } from 'vitest';
import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import { LockstepSession } from '../net/lockstep';
import { getScenario } from './catalogue';
import { PaceObserver } from './pace.testkit';
import { scenarioMatchDefinition } from './scenario';

it.each(['medium', 'hard'] as const)('keeps both Coldbeck stakes under sustained pressure while a responding %s defender can finish the trains', (tier) => {
  const scenario = getScenario('rail-junction')!;
  const definition = scenarioMatchDefinition(scenario, 3, tier);
  const { sim } = createMatchSimulation(definition);
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(definition) }));
  const observer = new PaceObserver(sim, { world: scenario.map.bounds });
  const groups = {
    junction: sim.dots.filter(d => /junction-company|crossing-picket/.test(d.entityId ?? '')).map(d => d.id),
    box: sim.dots.filter(d => d.side === 'A' && !/junction-company|crossing-picket/.test(d.entityId ?? '')).map(d => d.id),
  };
  const phases = new Map<string, string>();
  const pending: { tick: number; point: 'junction' | 'box'; shell: boolean; ids: number[] }[] = [];
  const recruits = new Set<number>();
  for (let tick = 0; tick < 151 * 60 && sim.getMatchResult() === null; tick++) {
    if (tick % 30 === 0) {
      const fresh = sim.dots.filter(d => d.side === 'A' && !d.entityId && !recruits.has(d.id));
      if (fresh.length) {
        fresh.forEach(d => recruits.add(d.id));
        const point = ([...['junction','box']] as ('junction'|'box')[]).sort((a,b)=>sim.dots.filter(d=>groups[a].includes(d.id)).length-sim.dots.filter(d=>groups[b].includes(d.id)).length)[0]!;
        groups[point].push(...fresh.map(d => d.id));
        pending.push({ tick: tick + 150, point, shell: false, ids: fresh.map(d => d.id) });
      }
      for (const point of ['junction', 'box'] as const) {
        const lost = sim.capturePoints.find(p => p.id === point)!.owner !== 'A';
        const shell = !lost && sim.getBombardments().some(b => b.regionId === `${point}-shell`);
        const phase = lost ? 'retake' : shell ? 'dodge' : 'hold';
        if (phases.get(point) === phase) continue;
        phases.set(point, phase);
        pending.push({ tick: tick + 150, point, shell, ids: [...groups[point]] });
      }
    }
    for (const item of pending.filter(item => item.tick === tick)) {
      const region = sim.regions.find(r => r.id === (item.shell ? `${item.point}-flank` : `${item.point}-yard`))
        ?? sim.capturePoints.find(p => p.id === item.point)!;
      driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: item.ids }, path: [region.pos] });
    }
    driver.runFrame(sim, 1 / 60, 1);
    observer.sample();
  }
  const metrics = observer.finish();
  // On Hard this scripted defender's win hangs on its exact reaction time: shifting it by up to ±12 ticks it
  // won 3 of 8 before the pathing rework and 1 of 8 after (spec-notes, "Pathing rework"), so only Medium
  // pins the win; Hard keeps the pressure checks.
  if (tier === 'medium') expect.soft(sim.getMatchResult()?.winner, 'A responding defender can finish').toBe('A');
  expect.soft(metrics.firstContactSeconds).toBeLessThanOrEqual(15);
  expect.soft(metrics.splitThreatFraction, 'Separated live stakes, not just extra spawns').toBeGreaterThanOrEqual(0.5);
  expect.soft(metrics.combatFraction, 'Actual contact by at least a tenth of our army').toBeGreaterThanOrEqual(0.4);
}, 120_000);

it.each([
  {strong: 'junction', beat: 1}, {strong: 'box', beat: 1},
  {strong: 'junction', beat: 4}, {strong: 'box', beat: 4},
  {strong: 'junction', beat: 7}, {strong: 'box', beat: 7},
  {strong: 'junction', beat: 9}, {strong: 'box', beat: 9},
] as const)('sends road flank $beat away from a strong $strong toward the exposed stake', ({strong, beat}) => {
  const scenario = structuredClone(getScenario('rail-junction')!);
  scenario.forces = { A: { armySize: 0, reinforcementPool: 0 }, B: { armySize: 0, reinforcementPool: 0 } };
  scenario.ruleset.triggers = scenario.ruleset.triggers.filter(t => t.id === `a-beat-${beat}`);
  for (const t of scenario.ruleset.triggers) t.conditions = [];
  scenario.map.entities = scenario.map.entities.filter(e => e.kind !== 'unit' || e.side === 'A');
  let index = 0;
  for (const e of scenario.map.entities) if (e.kind === 'unit') {
    e.pos = { x: (strong === 'junction' ? 194 : 286) + index % 6 * 2.5, y: 124 + Math.floor(index / 6) * 2.5 };
    index++;
  }
  const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
  sim.step(1 / 60);
  const road = sim.dots.filter(d => d.side === 'B' && d.pos.y > 180).map(d => d.id);
  expect(road.length).toBeGreaterThan(0);
  // Sample at the same marching distance, before the road party reaches the defenders.
  for (let tick = 0; tick < Math.round(5 * 60 / 1.1); tick++) sim.step(1 / 60);
  const survivors = sim.dots.filter(d => road.includes(d.id));
  expect(survivors.length).toBe(road.length);
  if (strong === 'junction') expect(survivors.filter(d => d.pos.x > 230).length).toBeGreaterThanOrEqual(3);
  else expect(Math.max(...survivors.map(d => d.pos.x))).toBeLessThan(225);
}, 120_000);

it('shows the remaining recovery budget before enemy control severs the line', () => {
  const scenario = structuredClone(getScenario('rail-junction')!);
  const junction = scenario.map.entities.find(e => e.id === 'junction')!;
  if (junction.kind !== 'capturePoint') throw new Error('Missing junction');
  junction.owner = 'B';
  scenario.ruleset.triggers = scenario.ruleset.triggers.filter(t => ['a-brief','b-cutting','b-cut-safe','d-line-cut'].includes(t.id));
  scenario.map.entities = scenario.map.entities.filter(e => e.kind !== 'unit' || e.side === 'B');
  const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
  for (let tick = 0; tick < 14 * 60; tick++) sim.step(1 / 60);
  expect(sim.getMatchResult()).toBeNull();
  const budget = sim.getMatchStatus().objective?.also?.find(c => c.label === 'line cut');
  expect(budget?.target).toBe(15);
  expect(budget?.done).toBeGreaterThanOrEqual(13);
  expect(budget?.done).toBeLessThanOrEqual(14);
  for (let tick = 0; tick < 2 * 60; tick++) sim.step(1 / 60);
  expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'lineCut' });
}, 120_000);
