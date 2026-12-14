import { describe, expect, it } from 'vitest';
import { Simulation } from '../core/simulation';
import { everySeconds } from './cadence';
it('authors escalating waves at each stated beat once, then stops', () => {
  const sim = new Simulation({ reinforcementPool: 0, regions: [{ kind: 'region', id: 'camp', shape: 'circle', pos: { x: 10, y: 10 }, radius: 1 }], ruleset: { timers: [], triggers: everySeconds(2, 3, 3, i => [{ kind: 'spawnUnits', side: 'B', regionId: 'camp', count: i + 1 }]) } });
  const counts: number[] = [];
  for (let tick = 1; tick <= 660; tick++) {
    sim.step(1 / 60);
    if ([119, 120, 299, 300, 479, 480, 660].includes(tick))
      counts.push(sim.dots.length);
  }
  expect(counts).toEqual([0, 1, 1, 3, 3, 6, 6]);
});
describe('invalid cadence', () => {
  it.each([[0, 0, 3], [0, -1, 3], [-1, 3, 3], [0, 3, -1], [0, 3, 1.5], [Infinity, 3, 1]])('rejects start=%s period=%s count=%s', (start, period, count) => {
    expect(() => everySeconds(start, period, count, () => [])).toThrow();
  });
});
