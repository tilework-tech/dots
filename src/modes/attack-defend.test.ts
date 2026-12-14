import type { Ruleset } from '../core/ruleset';
import { describe, expect, it } from 'vitest';

import { createCapturePoint, DEFAULT_TUNING, Simulation } from '../core/index';
import type { MapData, Side, Tuning } from '../core/index';
import { attackDefendMode } from './attack-defend';

/**
 * Behavior tests for the attack/defend mode's single-leg triggers. The attacker wins by capturing every
 * point; the defender wins if the round timer expires with any point uncaptured.
 * Tests drive the public `Simulation` boundary and assert the observed winner.
 */

// Exercise the reusable single-leg triggers; assault.test.ts covers the shipped
// two-leg controller, setup period, role swap, and aggregate result.
function legRules(rules: Ruleset): Ruleset {
  const { assault: _assault, ...leg } = rules;
  return leg;
}

const DT = 1 / 60;
const SIDES: Side[] = [
  { id: 'A', color: '#3b82f6', role: 'attacker' },
  { id: 'B', color: '#ef4444', role: 'defender' },
];

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

/** `timeLimit` seconds → a short round for the defender-timeout test. */
function tuning(timeLimit: number): Tuning {
  return { ...DEFAULT_TUNING, reinforcementPool: 0, timeLimit };
}

/** Two sequential points with the given owners (defender's map: B owns / neutral). */
function adSetup(owners: ('A' | 'B' | null)[]): {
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

describe('attack-defend single-leg triggers', () => {
  it('declares the attacker the winner once it holds every point', () => {
    const { map, points } = adSetup(['A', 'A']); // attacker already holds both
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: points,
      ruleset: legRules(attackDefendMode.buildRuleset(SIDES, map, tuning(600))),
    });

    step(sim, 5);

    expect(sim.getMatchResult()?.winner).toBe('A');
  });

  it('resolves the implicit attacker from a defender-only role spec (the other side attacks)', () => {
    // Only the first side declares a role (defender); B is the implicit attacker.
    const sides: Side[] = [
      { id: 'A', color: '#3b82f6', role: 'defender' },
      { id: 'B', color: '#ef4444' },
    ];
    const { map, points } = adSetup(['B', 'B']); // the implicit attacker B holds both
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: points,
      ruleset: legRules(attackDefendMode.buildRuleset(sides, map, tuning(600))),
    });

    step(sim, 5);

    expect(sim.getMatchResult()?.winner).toBe('B');
  });

  it('declares the defender the winner when the round timer expires with a point uncaptured', () => {
    const { map, points } = adSetup(['B', null]); // attacker holds nothing
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: points,
      ruleset: legRules(attackDefendMode.buildRuleset(SIDES, map, tuning(0.1))), // ~6 ticks
    });

    step(sim, 4);
    expect(sim.getMatchResult()).toBeNull();
    expect(sim.getMatchStatus().overtime).toBe(false); // normal pre-buzzer play (clock > 0) is not overtime

    step(sim, 60); // well past the round timer
    expect(sim.getMatchResult()?.winner).toBe('B');
    // No overtime grace: the buzzer resolves on the expiry tick, so overtime is
    // never observed (the match is already resolved when the timer reaches 0).
    expect(sim.getMatchStatus().overtime).toBe(false);
  });
});
