/**
 * Reinforcements never just appear. In every mission that has
 * `Scenario.arrivals`, each dot that joins mid-match first stands beyond the map edge or at
 * an authored in-world source (`spawnUnits.emerge`), except tally dots that the same effects
 * take off the field at once, and the starting army fielded on the first tick.
 */
import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import type { Effect, Vec2 } from '../core';
import { getScenario, listScenarios } from './catalogue';
import { scenarioMatchDefinition, validateScenario, type Scenario } from './scenario';

type Spawn = Extract<Effect, { kind: 'spawnUnits' }>;
const spawns = (s: Scenario) => s.ruleset.triggers.flatMap((t) => t.effects.filter((e): e is Spawn => e.kind === 'spawnUnits').map((e) => ({ trigger: t, effect: e })));
const regionPos = (s: Scenario, id: string): Vec2 => {
  const e = s.map.entities.find((x) => x.id === id && x.kind === 'region');
  if (e === undefined || !('pos' in e)) throw new Error(`no region ${id}`);
  return e.pos;
};

describe('Scenario.arrivals', () => {
  it('turns the ruleset’s arrivals on in the match it launches, and leaves them off without it', () => {
    const base = getScenario('outpost')!;
    expect(scenarioMatchDefinition({ ...base, arrivals: true }, 3, 'medium').ruleset!.arrivals).toBe('enter');
    const { arrivals: _off, ...without } = { ...base, arrivals: undefined };
    expect(scenarioMatchDefinition(without as Scenario, 3, 'medium').ruleset!.arrivals).toBeUndefined();
  });

  it('a mission naming an unknown entry or source region fails validation', () => {
    const base = getScenario('outpost')!;
    for (const key of ['enter', 'emerge'] as const) {
      const ruleset = structuredClone(base.ruleset);
      const spawn = ruleset.triggers.flatMap((t) => t.effects).find((e): e is Spawn => e.kind === 'spawnUnits')!;
      spawn[key] = 'no-such-door';
      const result = validateScenario({ ...base, ruleset });
      expect(result.ok).toBe(false);
    }
  });
});

const arriving = listScenarios().map((s) => getScenario(s.id)!).filter((s) => s.arrivals === true);

/** A trigger that fires on the match's first tick: what it fields is the starting army. */
const opening = (t: Scenario['ruleset']['triggers'][number]) => t.when === 'everyTick' && t.conditions.length === 0 && t.enabled !== false;

describe('waves fielded in place', () => {
  it.each(listScenarios().map((s) => s.id))('%s: only tallies its own effects evacuate, and the starting army fielded on the first tick', (id) => {
    const scenario = getScenario(id)!;
    const compiled = scenarioMatchDefinition({ ...scenario, arrivals: true }, 3, 'medium').ruleset!;
    for (const trigger of compiled.triggers) {
      for (const effect of trigger.effects) {
        if (effect.kind !== 'spawnUnits') continue;
        const tally = trigger.effects.some((e) => e.kind === 'evacuate' && e.regionId === effect.regionId && e.side === effect.side);
        expect(effect.enter === false, `${id} ${trigger.id}`).toBe(tally || opening(trigger));
      }
    }
  });
});

describe('no dot appears on the field', () => {
  it.each(arriving.map((s) => [s.id, s] as const).flatMap(([id, s]) => (['easy', 'medium'] as const).map((tier) => [id, tier, s] as const)))(
    '%s (%s, no orders): every new dot first stands beyond the edge or at its source',
    (_id, tier, scenario) => {
      const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, tier));
      const { width, height } = scenario.map.bounds;
      const sources = spawns(scenario).flatMap(({ effect }) => (effect.emerge === undefined ? [] : [regionPos(scenario, effect.emerge)]));
      sim.step(1 / 60);
      const known = new Set(sim.dots.map((d) => d.id));
      const popped: string[] = [];
      for (let tick = 1; tick < 60 * 240 && sim.getMatchResult() === null; tick++) {
        sim.step(1 / 60);
        for (const d of sim.dots) {
          if (known.has(d.id)) continue;
          known.add(d.id);
          const inside = Math.min(d.pos.x, d.pos.y, width - d.pos.x, height - d.pos.y);
          const atSource = sources.some((p) => Math.hypot(p.x - d.pos.x, p.y - d.pos.y) <= 3.5);
          if (inside > 0 && !atSource) popped.push(`${d.side} #${d.id} at (${d.pos.x.toFixed(1)}, ${d.pos.y.toFixed(1)}) t=${sim.getElapsed().toFixed(1)}`);
        }
      }
      expect(popped).toEqual([]);
    },
    120_000,
  );
});
