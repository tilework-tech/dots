import { describe, expect, it } from 'vitest';

import {
  createCapturePoint,
  createDot,
  DEFAULT_TUNING,
  Simulation,
} from '../core/index';
import type { MapData, Side, Tuning } from '../core/index';
import { kothMode } from './koth';

/**
 * Behavior tests for the KOTH mode. Each drives the public `Simulation` boundary
 * with the ruleset `kothMode.buildRuleset(...)` produces, asserting only
 * player-observable outcomes (winner, live control score). The mode's ruleset is a
 * black box: no test inspects its shape.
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

/** A one-point (single hill) KOTH map, the hill preset to `owner`. */
function kothMap(owner: 'A' | 'B' | null): MapData {
  return {
    version: 1,
    bounds: { width: 100, height: 100 },
    symmetry: 'none',
    entities: [createCapturePoint({ id: 'hill', pos: { x: 0, y: 0 }, radius: 10, owner })],
  };
}

describe('koth mode', () => {
  it('lets the side holding the hill uncontested win once its control score reaches the target', () => {
    const map = kothMap('A');
    const ruleset = kothMode.buildRuleset(SIDES, map, tuning());
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [{ id: 'hill', pos: { x: 0, y: 0 }, radius: 10, owner: 'A' }],
      ruleset,
    });

    step(sim, 60);
    expect(scoreOf(sim, 'A')).toBe(100);
    expect(sim.getMatchStatus().scoring).toEqual({
      target: 10_000, rates: [{ side: 'A', perSecond: 100 }, { side: 'B', perSecond: 0 }],
    });
    expect(sim.getMatchStatus().overtime).toBe(false);

    step(sim, 99 * 60 - 1);
    expect(sim.getMatchResult()).toBeNull();
    step(sim, 1);
    expect(scoreOf(sim, 'A')).toBe(10_000);
    expect(sim.getMatchResult()?.winner).toBe('A');
  });

  it('pauses the owner’s score while the hill is contested (never advances toward a win)', () => {
    const map = kothMap('A');
    const ruleset = kothMode.buildRuleset(SIDES, map, tuning());
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [{ id: 'hill', pos: { x: 0, y: 0 }, radius: 10, owner: 'A' }],
      ruleset,
    });
    // Both sides stand on the hill (high hp so neither dies during the window).
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 200);

    expect(scoreOf(sim, 'A')).toBe(0);
    expect(sim.getMatchResult()).toBeNull();
  });
});
