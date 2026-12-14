import { describe, expect, it } from 'vitest';
import type { Effect } from '../core';
import { getScenario } from './catalogue';
import { validateScenario } from './scenario';
function validation(effect: Effect) {
  const original = getScenario('outpost')!;
  return validateScenario({ ...original, ruleset: { timers: [], triggers: [{ id: 'test', when: 'everyTick', conditions: [], effects: [effect], once: true, enabled: true }] } });
}
const region = getScenario('outpost')!.map.entities.find(e => e.kind === 'region')!.id;
const routes = (): Effect => ({ kind: 'spawnUnits', side: 'B', regionId: region, count: 4, routeOptions: [{ watch: region, route: [region] }] });
const bombard = (): Effect => ({ kind: 'bombard', side: 'A', regionIds: [region], dps: 1, warnTicks: 180, ticks: 480 });
describe('campaign pressure authoring validation', () => {
  it('accepts authored bypasses and warned bombardment', () => {
    expect(validation(routes())).toEqual({ ok: true });
    expect(validation(bombard())).toEqual({ ok: true });
  });
  it.each([
    { ...routes(), routeOptions: [] },
    { ...routes(), routeOptions: [{ watch: 'missing', route: [region] }] },
    { ...routes(), routeOptions: [{ watch: region, route: ['missing'] }] },
    { ...routes(), routeOptions: [{ watch: region, route: [] }] },
  ])('rejects an unusable route choice %#', effect => { expect(validation(effect).ok).toBe(false); });
  it.each([
    { regionIds: [] }, { regionIds: ['missing'] }, { dps: 0 }, { dps: -1 }, { dps: Infinity }, { dps: NaN },
    { warnTicks: 0 }, { warnTicks: -1 }, { warnTicks: 1.5 }, { warnTicks: Infinity },
    { ticks: 0 }, { ticks: -1 }, { ticks: 1.5 }, { ticks: Infinity },
  ])('rejects an untelegraphed or invalid bombardment %#', change => { expect(validation({ ...bombard(), ...change }).ok).toBe(false); });
});

describe('paced campaign bombardment difficulty', () => {
  it('reduces warned damage to a stationary soldier on Easy while preserving authored damage on Medium and Hard', async () => {
    const { createMatchSimulation } = await import('../app/match');
    const { scenarioMatchDefinition } = await import('./scenario');
    const original = getScenario('outpost')!;
    const hp = (tier: 'easy' | 'medium' | 'hard', paced: boolean) => {
      const scenario = { ...original, pace: paced ? true as const : undefined,
        forces: { A: { armySize: 0, reinforcementPool: 0 }, B: { armySize: 0, reinforcementPool: 0 } },
        map: { ...original.map, entities: [
          { kind: 'region' as const, id: 'target', shape: 'circle' as const, pos: { x: 100, y: 100 }, radius: 15 },
          { kind: 'unit' as const, id: 'soldier', side: 'A', role: 'combatant' as const, pos: { x: 100, y: 100 } },
        ] },
        ruleset: { timers: [], triggers: [{ id: 'fire', when: 'everyTick' as const, once: true, enabled: true, conditions: [],
          effects: [{ kind: 'bombard' as const, side: 'A', regionIds: ['target'], dps: 1, warnTicks: 60, ticks: 240 }] }] } };
      const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, tier));
      for (let tick = 0; tick < 301; tick++) sim.step(1 / 60);
      return sim.dots[0]!.hp;
    };
    expect(hp('easy', true)).toBeCloseTo(7 - 4 * 0.6, 5);
    expect(hp('medium', true)).toBeCloseTo(7 - 4, 5);
    expect(hp('hard', true)).toBeCloseTo(7 - 4, 5);
    expect(hp('easy', false)).toBeCloseTo(7 - 4, 5);
  });
});


describe('campaign patrol route authoring', () => {
  it.each(['random', 'most'])('rejects the unknown route choice %s', routeChoice => {
    expect(validation({ ...routes(), routeChoice } as unknown as Effect).ok).toBe(false);
  });
  it('rejects a crowd preference without watched route alternatives', () => {
    expect(validation({ kind: 'spawnUnits', side: 'B', regionId: region, count: 4, route: [region], routeChoice: 'most-defended' } as Effect).ok).toBe(false);
  });
});
