import { describe, expect, it } from 'vitest';
import { AiController } from './controller';
import type { AiDecisionTrace } from './log';
import { buildBoardView } from './view';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef, soloMatchDefinition } from '../app/setup';
import { getScenario } from '../campaign/catalogue';
import { scenarioMatchDefinition } from '../campaign/scenario';
import { applyMoveOrder } from '../input/order';
import { DIFFICULTIES } from './difficulty';
import { AUTHORED_MODES } from '../core/authored-maps';

// Both paths see the same evolving simulation; only the reference path applies orders.
describe('simulation decisions', () => {
  for (const mode of [...AUTHORED_MODES, 'mission'] as const) for (const difficulty of DIFFICULTIES) {
    it(`preserves ${mode} ${difficulty} orders, traces and retained outputs`, () => {
      const built = soloMatchDefinition(mode === 'mission' ? 'linear-cp' : mode, 1, difficulty);
      if (!built.ok) throw new Error(built.reason);
      const def = mode === 'mission' ? scenarioMatchDefinition(getScenario('castle')!, 1, difficulty) : built.def;
      const { sim } = createMatchSimulation(def);
      const referenceTraces: AiDecisionTrace[] = [];
      const bufferedTraces: AiDecisionTrace[] = [];
      const options = { difficulty, objectivesFor: objectivesForDef(def), skirmish: mode !== 'mission' };
      const reference = new AiController('B', { ...options, onDecision: t => referenceTraces.push(t) });
      const buffered = new AiController('B', { ...options, onDecision: t => bufferedTraces.push(t) });
      const retained: { orders: unknown; intents: unknown; copy: unknown }[] = [];
      for (let tick = 0; tick < 180; tick++) {
        const expected = reference.decide(buildBoardView(sim));
        const orders = buffered.decideSimulation(sim);
        expect(orders).toEqual(expected);
        expect(buffered.intents()).toEqual(reference.intents());
        retained.push({ orders, intents: buffered.intents(), copy: structuredClone({ orders, intents: buffered.intents() }) });
        for (const order of expected) applyMoveOrder(sim.dots, order, sim.navGrid);
        sim.step(1 / 60);
      }
      expect(bufferedTraces).toEqual(referenceTraces);
      for (const output of retained) expect({ orders: output.orders, intents: output.intents }).toEqual(output.copy);
    });
  }

  it('shares cadence when callers alternate snapshots and simulation decisions', () => {
    const built = soloMatchDefinition('linear-cp', 1, 'hard');
    if (!built.ok) throw new Error(built.reason);
    const { sim } = createMatchSimulation(built.def);
    const referenceTimes: number[] = [];
    const bufferedTimes: number[] = [];
    const reference = new AiController('B', { cadence: 3, onDecision: t => referenceTimes.push(t.elapsed) });
    const buffered = new AiController('B', { cadence: 3, onDecision: t => bufferedTimes.push(t.elapsed) });
    for (let tick = 0; tick < 30; tick++) {
      const view = buildBoardView(sim);
      const actual = tick % 2 === 0 ? buffered.decideSimulation(sim) : buffered.decide(view);
      expect(actual).toEqual(reference.decide(view));
      expect(bufferedTimes).toEqual(referenceTimes);
      expect(buffered.intents()).toEqual(reference.intents());
      sim.step(1 / 60);
    }
  });
});
