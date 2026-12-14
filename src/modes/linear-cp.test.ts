import { describe, expect, it } from 'vitest';

import { createCapturePoint, DEFAULT_TUNING, Simulation } from '../core/index';
import type { MapData, Side, Tuning } from '../core/index';
import { linearCpMode } from './linear-cp';

/**
 * Behavior tests for the linear-cp mode (today's linear control-point game). A side
 * wins by owning every point; if the round timer expires with ownership split the
 * round is a draw. Tests drive the public `Simulation` boundary.
 */

const DT = 1 / 60;
const SIDES: Side[] = [
  { id: 'A', color: '#3b82f6' },
  { id: 'B', color: '#ef4444' },
];

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

function tuning(timeLimit: number): Tuning {
  return { ...DEFAULT_TUNING, reinforcementPool: 0, timeLimit };
}

function cpSetup(owners: ('A' | 'B' | null)[]): {
  map: MapData;
  points: { id: string; pos: { x: number; y: number }; radius: number; owner: 'A' | 'B' | null }[];
} {
  const points = owners.map((owner, i) => ({
    id: `cp${i}`,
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

describe('linear-cp mode', () => {
  it('declares the side owning every capture point the winner', () => {
    const { map, points } = cpSetup(['A', 'A', 'A']);
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: points,
      ruleset: linearCpMode.buildRuleset(SIDES, map, tuning(600)),
    });

    step(sim, 5);

    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'capture' });
  });

  it('ends in a draw when the round timer expires with ownership split', () => {
    const { map, points } = cpSetup(['A', 'B']); // neither side owns all
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: points,
      ruleset: linearCpMode.buildRuleset(SIDES, map, tuning(0.1)), // ~6 ticks
    });

    step(sim, 4);
    expect(sim.getMatchResult()).toBeNull();

    step(sim, 60);
    expect(sim.getMatchResult()).toEqual({ winner: null, reason: expect.any(String) });
  });
});

/**
 * The one win rule the closed ruleset vocabulary cannot express (spec §1.4): the
 * furthest-advanced-front buzzer tiebreak. It lives in the mode's coded end-resolver
 * hook, which upgrades the ruleset's round-timer draw into a winner. Tested at the
 * mode's public boundary as a pure function of the end-of-match reads.
 */
describe('linear-cp buzzer tiebreak hook', () => {
  // Resolved undefined-safe at collection time; each test calls it (a missing hook
  // then fails only that test, never the whole file).
  const resolveEnd = linearCpMode.hooks?.resolveEnd;
  const reads = (owners: (string | null)[], capturing: (string | null)[] = [], progress: number[] = []) => ({
    capturePoints: owners.map((owner, i) => ({
      owner,
      capturingSide: capturing[i] ?? null,
      captureProgress: progress[i] ?? 0,
    })),
    flagCaptures: [], // linear-cp's hook reads only capturePoints; the field is required on MatchEndReads
  });

  it('awards a buzzer draw to the side holding the furthest-advanced front', () => {
    expect(resolveEnd!({ winner: null, reason: 'buzzer' }, reads(['A', 'A', 'B']))).toEqual({
      winner: 'A',
      reason: 'buzzer',
    });
    expect(resolveEnd!({ winner: null, reason: 'buzzer' }, reads(['A', 'B', 'B']))).toEqual({
      winner: 'B',
      reason: 'buzzer',
    });
  });

  it('leaves an exactly-even front a draw at the buzzer', () => {
    expect(resolveEnd!({ winner: null, reason: 'buzzer' }, reads(['A', 'B']))).toEqual({
      winner: null,
      reason: 'buzzer',
    });
  });

  it('counts active capture progress toward the front when ownership is even', () => {
    // One point each owned, plus A mid-capture on a neutral point — A is furthest advanced.
    expect(
      resolveEnd!({ winner: null, reason: 'buzzer' }, reads(['A', 'B', null], [null, null, 'A'], [0, 0, 0.5])),
    ).toEqual({ winner: 'A', reason: 'buzzer' });
  });

  it('passes a decisive (capture) win through untouched', () => {
    expect(resolveEnd!({ winner: 'B', reason: 'capture' }, reads(['B', 'B', 'B']))).toEqual({
      winner: 'B',
      reason: 'capture',
    });
  });
});
