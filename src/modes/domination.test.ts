import { describe, expect, it } from 'vitest';

import { createCapturePoint, DEFAULT_TUNING, Simulation } from '../core/index';
import type { MapData, Side, Tuning } from '../core/index';
import { dominationMode } from './domination';

/**
 * Behavior tests for the domination mode. Domination is multi-point control-score
 * accrual: a side's rate scales with the number of uncontested points it holds.
 * Tests drive the public `Simulation` boundary and assert observable score/winner.
 */

const DT = 1 / 60;
const SIDES: Side[] = [
  { id: 'A', color: '#3b82f6' },
  { id: 'B', color: '#ef4444' },
];

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

function tuning(): Tuning {
  return { ...DEFAULT_TUNING, reinforcementPool: 0 };
}

function scoreOf(sim: Simulation, side: string): number {
  const entry = sim.getMatchStatus().scores.find((e) => e.side === side);
  return entry ? entry.score : 0;
}

/** Three scattered independent points with the given owners. */
function dominationSetup(owners: ('A' | 'B' | null)[]): {
  map: MapData;
  points: { id: string; pos: { x: number; y: number }; radius: number; owner: 'A' | 'B' | null }[];
} {
  const points = owners.map((owner, i) => ({
    id: `p${i}`,
    pos: { x: i * 40, y: 0 },
    radius: 10,
    owner,
  }));
  const map: MapData = {
    version: 1,
    bounds: { width: 200, height: 100 },
    symmetry: 'none',
    entities: points.map((p) => createCapturePoint(p)),
  };
  return { map, points };
}

describe('domination mode', () => {
  it('accrues score twice as fast for a side holding two points as for one holding a single point', () => {
    const { map, points } = dominationSetup(['A', 'A', 'B']); // A holds 2, B holds 1
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: points,
      ruleset: dominationMode.buildRuleset(SIDES, map, tuning()),
    });

    step(sim, 600);
    expect(sim.getMatchResult()).toBeNull(); // still live — the ratio is meaningful

    const a = scoreOf(sim, 'A');
    const b = scoreOf(sim, 'B');
    expect(b).toBeGreaterThan(0);
    expect(a).toBe(2 * b);
    expect(b).toBe(500); // 50 a second for one point, over 10 s
    expect(sim.getMatchStatus().scoring).toEqual({ target: 10_000, rates: [{ side: 'A', perSecond: 100 }, { side: 'B', perSecond: 50 }] });

    step(sim, 90 * 60 - 1);
    expect(sim.getMatchResult()).toBeNull();
    step(sim, 1);
    expect(scoreOf(sim, 'A')).toBe(10_000);
    expect(sim.getMatchResult()?.winner).toBe('A');
  });
});
