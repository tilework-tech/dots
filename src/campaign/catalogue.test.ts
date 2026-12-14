import { describe, expect, it } from 'vitest';
import { getScenario, listScenarios } from './catalogue';
import { scenarioMatchDefinition, validateScenario } from './scenario';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { LockstepSession } from '../net/lockstep';
import { PaceObserver } from './pace.testkit';

describe('campaign catalogue', () => {
  it('ships only missions that pass validation', () => {
    const failures = listScenarios()
      .map(({ id }) => ({ id, result: validateScenario(getScenario(id)!) }))
      .filter(({ result }) => !result.ok);
    expect(failures).toEqual([]);
  });
});

// Medium smoke tests cover idle failure, early contact and changing threats.
// Hunt's guided contact is covered by its scripted-lesson mission test; Bracken
// needs an opening deployment. The report retains the larger noisy cohorts.
describe('remade campaign pace', { timeout: 120_000 }, () => {
  // The Hunt's lessons wait for the player with no clock, so its idle check starts when the
  // lessons end: a player who gives no order once the scouts are down still loses within 90 seconds.
  it('hunt defeats a player who gives no order once the scouts are down within 90 seconds', () => {
    const scenario = getScenario('hunt')!;
    const definition = scenarioMatchDefinition(scenario, 3, 'medium');
    const { sim } = createMatchSimulation(definition);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
    driver.runFrame(sim, 1 / 60, 1);
    for (const scout of sim.dots.filter(d => d.entityId?.startsWith('scout-'))) scout.hp = -1000;
    driver.runFrame(sim, 1 / 60, 1);
    const start = sim.getElapsed();
    for (let tick = 0; tick < 91 * 60 && sim.getMatchResult() === null; tick++) driver.runFrame(sim, 1 / 60, 1);
    expect(sim.getMatchResult()?.winner, 'A1 after the lessons: no response').toBe('B');
    expect(sim.getElapsed() - start).toBeLessThanOrEqual(90 + 1e-8);
  });

  it.each(['bracken'])('%s defeats a player who never gives its opening order within 90 seconds', (id) => {
    const scenario = getScenario(id)!;
    const definition = scenarioMatchDefinition(scenario, 3, 'medium');
    const { sim } = createMatchSimulation(definition);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
    for (let tick = 0; tick < 91 * 60 && sim.getMatchResult() === null; tick++) driver.runFrame(sim, 1 / 60, 1);
    expect(sim.getMatchResult()?.winner, 'A1: no opening response').toBe('B');
    expect(sim.getElapsed()).toBeLessThanOrEqual(90 + 1e-8);
  });

  it('Bracken contacts promptly after deployment and keeps changing threats through the raid', () => {
    const scenario = getScenario('bracken')!;
    const definition = scenarioMatchDefinition(scenario, 3, 'medium');
    const { sim } = createMatchSimulation(definition);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
    const observer = new PaceObserver(sim, { world: scenario.map.bounds });
    for (let tick = 0; tick < (scenario.timeLimit + 1) * 60 && sim.getMatchResult() === null; tick++) {
      if (tick === 2 * 60) {
        for (const road of ['north', 'south']) {
          const clearing = sim.regions.find(r => r.id === `${road}-bend` && r.marked)!;
          for (const company of ['band', 'flank']) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: sim.dots.filter(d => d.entityId?.startsWith(`${road}-${company}-`)).map(d => d.id) }, path: [{ x: clearing.pos.x + 2, y: clearing.pos.y + 1 }] });
        }
      }
      driver.runFrame(sim, 1 / 60, 1);
      observer.sample();
    }
    const metrics = observer.finish();
    expect(metrics.firstContactSeconds, 'A6: contact after the opening order').not.toBeNull();
    expect(metrics.firstContactSeconds).toBeLessThanOrEqual(15);
    expect(metrics.maxPromptGapSeconds, 'A7: changing threats').toBeLessThanOrEqual(20);
    expect(sim.getMatchResult()?.winner, 'Parking both ambushes must still lose').toBe('B');
  });

  it.each(['outpost', 'ridge', 'rail-junction', 'thornwood', 'wendle'])('%s engages promptly, keeps changing the threat, and defeats an idle garrison within 90 seconds', (id) => {
    const scenario = getScenario(id)!;
    const definition = scenarioMatchDefinition(scenario, 3, 'medium');
    const { sim } = createMatchSimulation(definition);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
    const observer = new PaceObserver(sim, { world: scenario.map.bounds });
    for (let tick = 0; tick < 60 * 180 && sim.getMatchResult() === null; tick++) {
      driver.runFrame(sim, 1 / 60, 1);
      observer.sample();
    }
    const metrics = observer.finish();
    expect({ result: sim.getMatchResult(), seconds: sim.getElapsed() }).toMatchObject({ result: { winner: 'B' } });
    expect.soft(sim.getElapsed(), 'A1: idle loss deadline').toBeLessThanOrEqual(90 + 1e-8);
    expect.soft(metrics.firstContactSeconds, 'A6: opening contact').not.toBeNull();
    expect.soft(metrics.firstContactSeconds, 'A6: opening contact').toBeLessThanOrEqual(15 + 1e-8);
    expect.soft(metrics.maxPromptGapSeconds, 'A7: changing threats').not.toBeNull();
    expect.soft(metrics.maxPromptGapSeconds, 'A7: changing threats').toBeLessThanOrEqual(20 + 1e-8);
  });
});
