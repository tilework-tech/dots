import { describe, expect, it } from 'vitest';

import { createCapturePoint, DEFAULT_TUNING, Simulation } from '../core/index';
import type { MapData, Side } from '../core/index';
import { getMode } from './registry';

/**
 * Behavior tests for the mode registry: an unknown id fails loudly, and every
 * registered id resolves to a mode whose ruleset actually drives a match to a
 * resolved result. No test asserts registry shape or the set of ids directly.
 */

const DT = 1 / 60;
const SIDES: Side[] = [
  { id: 'A', color: '#3b82f6', role: 'attacker' },
  { id: 'B', color: '#ef4444', role: 'defender' },
];
/** The capture-point modes — the ones with a linear/hold win path and take/hold AI objectives. */
const POINT_MODES = ['linear-cp', 'koth', 'domination', 'attack-defend'];

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

/** One point owned by A — enough for every point mode's own-all / hold win path. */
function soloPointMap(): {
  map: MapData;
  points: { id: string; pos: { x: number; y: number }; radius: number; owner: 'A' }[];
} {
  const points = [{ id: 'p0', pos: { x: 0, y: 0 }, radius: 10, owner: 'A' as const }];
  const map: MapData = {
    version: 1,
    bounds: { width: 100, height: 100 },
    symmetry: 'none',
    entities: points.map((p) => createCapturePoint(p)),
  };
  return { map, points };
}

const SCORE_MODES: ReadonlySet<string> = new Set(['koth', 'domination']);

describe('mode registry', () => {
  it('throws a clear error for an unknown mode id', () => {
    expect(() => getMode('not-a-real-mode')).toThrow(/not-a-real-mode/);
  });

  it.each(POINT_MODES)(
    'resolves %s to a mode whose ruleset drives a match to a winner',
    (id) => {
      const mode = getMode(id);
      const { map, points } = soloPointMap();
      const sim = new Simulation({
        sides: ['A', 'B'],
        capturePoints: points,
        // The score modes race to a target well past a 0.1 s buzzer, so they get a full time limit.
        ruleset: mode.buildRuleset(SIDES, map, { ...DEFAULT_TUNING, reinforcementPool: 0, timeLimit: SCORE_MODES.has(id) ? 600 : 0.1 }),
      });

      // A owns the only point uncontested; every point mode resolves in A's favor
      // (own-all for linear-cp, a completed first leg versus an empty return leg
      // for attack-defend, score target for koth / domination).
      step(sim, 20_000);

      expect(sim.getMatchResult()?.winner).toBe('A');
    },
  );

  it.each(POINT_MODES)(
    'lets the AI plan over %s: it offers a take on an eligible unowned point',
    (id) => {
      const mode = getMode(id);
      const objs =
        mode.objectivesFor?.('A', {
          sides: ['A', 'B'],
          points: [
            { id: 'p0', owner: null, capturableBy: 'all', requires: {}, capturingSide: null, captureProgress: 0 },
          ],
        }) ?? [];

      expect(objs.some((o) => o.verb === 'take' && o.targetId === 'p0')).toBe(true);
    },
  );
});
