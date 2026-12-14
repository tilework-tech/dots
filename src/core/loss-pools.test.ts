import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { cloneRuleset, type LossPool, type Ruleset } from './ruleset';
import { LOSS_POOL_SIGHT, Simulation } from './simulation';

const DT = 1 / 60;

/** Six of A's civilians in a row at x = 100, and a band of B's soldiers that `arriveAt` (x) beside them, after `walk` from x = 100 + `from`. */
function massacre(pool: LossPool | undefined, from = 4) {
  const ruleset: Ruleset = { timers: [], triggers: [], ...(pool === undefined ? {} : { lossPools: [pool] }) };
  const sim = new Simulation({ ruleset, regenPerSecond: 0 });
  for (let k = 0; k < 6; k++) sim.addDot(createDot({ id: k, side: 'A', role: 'civilian', pos: { x: 100, y: 100 + k * 6 }, maxHp: 1 }));
  for (let k = 0; k < 18; k++) sim.addDot(createDot({ id: 100 + k, side: 'B', pos: { x: 100 + from + (k % 3) * 0.6, y: 100 + Math.floor(k / 3) * 6 }, target: { x: 100, y: 100 + Math.floor(k / 3) * 6 }, maxHp: 50 }));
  const deaths: number[] = [];
  for (let t = 0; t < 30 * 60; t++) {
    const before = sim.getLostCount('A', 'civilian');
    sim.step(DT);
    if (sim.getLostCount('A', 'civilian') > before) for (let n = before; n < sim.getLostCount('A', 'civilian'); n++) deaths.push(sim.getElapsed());
  }
  return deaths;
}

describe('loss pools', () => {
  it('lets a pool lose several at once when it has no rule', () => {
    const deaths = massacre(undefined);
    expect(deaths.length).toBe(6);
    expect(deaths[5]! - deaths[0]!).toBeLessThan(1);
  });

  it('never ticks a pool twice within its minimum gap', () => {
    const deaths = massacre({ side: 'A', role: 'civilian', minGap: 2 });
    expect(deaths.length).toBe(6);
    for (let i = 1; i < deaths.length; i++) expect(deaths[i]! - deaths[i - 1]!).toBeGreaterThanOrEqual(2 - 1e-9);
  });

  it('takes no loss until the threat has been in sight for the warning time', () => {
    const deaths = massacre({ side: 'A', role: 'civilian', minGap: 0.5, warn: 5 });
    expect(deaths[0]).toBeGreaterThanOrEqual(5 - 1e-9);
  });

  it('starts the warning when the threat comes in sight, not at the start of the match', () => {
    const far = massacre({ side: 'A', role: 'civilian', minGap: 0.5, warn: 3 }, LOSS_POOL_SIGHT + 40);
    const near = massacre({ side: 'A', role: 'civilian', minGap: 0.5, warn: 3 }, 4);
    expect(near[0]).toBeGreaterThanOrEqual(3 - 1e-9);
    expect(far[0]! - near[0]!).toBeGreaterThan(1);
  });

  it('does not shield those outside the pool', () => {
    const ruleset: Ruleset = { timers: [], triggers: [], lossPools: [{ side: 'A', role: 'civilian', minGap: 60 }] };
    const sim = new Simulation({ ruleset, regenPerSecond: 0 });
    for (let k = 0; k < 4; k++) sim.addDot(createDot({ id: k, side: 'A', pos: { x: 100, y: 100 + k * 6 }, maxHp: 1 }));
    for (let k = 0; k < 12; k++) sim.addDot(createDot({ id: 100 + k, side: 'B', pos: { x: 102 + (k % 3) * 0.6, y: 100 + Math.floor(k / 3) * 6 }, maxHp: 50 }));
    for (let t = 0; t < 120; t++) sim.step(DT);
    expect(sim.getLostCount('A', 'combatant')).toBe(4);
  });

  it('keeps its loss pools in a match definition\'s snapshot of the ruleset', () => {
    const ruleset: Ruleset = { timers: [], triggers: [], lossPools: [{ side: 'A', role: 'civilian', minGap: 2, warn: 5 }] };
    const copy = cloneRuleset(ruleset);
    expect(copy.lossPools).toEqual(ruleset.lossPools);
    expect(copy.lossPools![0]).not.toBe(ruleset.lossPools![0]);
  });
});
