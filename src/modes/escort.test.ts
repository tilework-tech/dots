import type { Ruleset } from '../core/ruleset';
import { describe, expect, it } from 'vitest';

import { createPayload, createDot, DEFAULT_TUNING, Simulation } from '../core/index';
import type { CreatePayloadParams, MapData, Side, Tuning } from '../core/index';
import { escortMode } from './escort';
import { overtimeDeadlineTicks } from './mode';

/**
 * Behavior tests for the escort mode's single-leg triggers. The escorting side (the cart's own side)
 * wins by pushing the payload to its goal; the defender wins if the round timer
 * expires with the cart short of the goal (TF2 Payload attack/defend). Tests drive
 * the public `Simulation` boundary and assert the observed winner and reason; the
 * two-leg match controller is covered separately in assault.test.ts.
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

/** The cart params, matched between the sim and the map the ruleset is built from. */
const CART: CreatePayloadParams = {
  id: 'cart',
  path: [{ x: 0, y: 0 }, { x: 20, y: 0 }],
  progressTicks: 10,
  side: 'A',
  radius: 50,
};

/**
 * A cart whose goal is effectively unreachable within a test window (huge
 * `progressTicks`), so a match that runs past the round timer resolves on the
 * buzzer / overtime, never on a `payloadAtGoal` win — isolating the defender's
 * timeout behavior from the attacker's push.
 */
const OVERTIME_CART: CreatePayloadParams = {
  id: 'cart',
  path: [{ x: 0, y: 0 }, { x: 20, y: 0 }],
  progressTicks: 100000,
  side: 'A',
  radius: 50,
};

/** An escort map carrying an A-side cart (the shipped short cart by default). */
function escortMap(cart: CreatePayloadParams = CART): MapData {
  return {
    version: 1,
    bounds: { width: 200, height: 100 },
    symmetry: 'none',
    entities: [createPayload(cart)],
  };
}

describe('escort single-leg triggers', () => {
  it('declares the escorting side the winner once the payload reaches the goal', () => {
    const sim = new Simulation({
      sides: ['A', 'B'],
      payloads: [CART],
      ruleset: legRules(escortMode.buildRuleset(SIDES, escortMap(), tuning(600))),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 15); // 10 ticks to traverse, then the win trigger fires

    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'win-A' });
  });

  it('declares the defender the winner when the round timer expires short of the goal', () => {
    const sim = new Simulation({
      sides: ['A', 'B'],
      payloads: [CART],
      ruleset: legRules(escortMode.buildRuleset(SIDES, escortMap(), tuning(0.1))), // ~6 ticks
    });
    // No one pushes the cart; the round times out.

    step(sim, 4);
    expect(sim.getMatchResult()).toBeNull();

    step(sim, 60); // well past the round timer
    expect(sim.getMatchResult()?.winner).toBe('B');
  });
});

describe('escort single-leg triggers — overtime grace', () => {
  it('suspends the defender buzzer win while the escort holds the cart, and awards it once the cart is abandoned', () => {
    const sim = new Simulation({
      sides: ['A', 'B'],
      payloads: [OVERTIME_CART],
      ruleset: legRules(escortMode.buildRuleset(SIDES, escortMap(OVERTIME_CART), tuning(0.1))), // ~6-tick round timer
    });
    // The escort holds the cart (goal is out of reach: the cart never wins on its own).
    const escort = createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 });
    sim.addDot(escort);

    step(sim, 60); // well past the round timer
    expect(sim.getMatchResult()).toBeNull(); // overtime: the escort is still on the cart
    expect(sim.getMatchStatus().overtime).toBe(true); // the clock is at 0 but the match runs on

    escort.pos = { x: 1000, y: 1000 }; // the escort abandons the cart
    step(sim, 2);
    expect(sim.getMatchResult()?.winner).toBe('B'); // defender wins once the cart is unattended
    expect(sim.getMatchStatus().overtime).toBe(false); // resolved ⇒ no longer overtime
  });

  it('does not let a defender body-block the buzzer: overtime persists while the escort contests a frozen cart', () => {
    const sim = new Simulation({
      sides: ['A', 'B'],
      payloads: [OVERTIME_CART],
      ruleset: legRules(escortMode.buildRuleset(SIDES, escortMap(OVERTIME_CART), tuning(0.1))),
    });
    // Escort and defender both on the cart (out of combat range, so both survive): the
    // cart is contested and frozen short of the goal, yet the escort is present.
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: { x: 45, y: 0 }, maxHp: 1000 }));

    step(sim, 60); // well past the round timer
    expect(sim.getMatchResult()).toBeNull(); // the escort's presence sustains overtime; the body-block does not win
  });

  it('grants overtime only for the escort side: a defender standing alone on the cart still loses at the buzzer', () => {
    const sim = new Simulation({
      sides: ['A', 'B'],
      payloads: [OVERTIME_CART],
      ruleset: legRules(escortMode.buildRuleset(SIDES, escortMap(OVERTIME_CART), tuning(0.1))),
    });
    // Only the defender stands on the cart; the escort (side A) is absent.
    sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 60); // well past the round timer
    expect(sim.getMatchResult()?.winner).toBe('B'); // no escort present ⇒ no overtime ⇒ defender wins at the buzzer
  });
});

describe('escort single-leg triggers — hard overtime cap', () => {
  it('ends an indefinite escort-held stalemate at the cap, awarding the defender', () => {
    const t = tuning(0.1); // ~6-tick round timer
    const sim = new Simulation({
      sides: ['A', 'B'],
      payloads: [OVERTIME_CART],
      ruleset: legRules(escortMode.buildRuleset(SIDES, escortMap(OVERTIME_CART), t)),
    });
    // The escort parks on the cart and never leaves: the presence grace would hold
    // overtime open forever (the goal is unreachable, no defender to attrit it), so
    // only the hard cap can terminate this match.
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    const cap = overtimeDeadlineTicks(t);
    step(sim, cap - 1); // one tick short of the cap
    expect(sim.getMatchResult()).toBeNull(); // grace still holds: overtime, unresolved
    expect(sim.getMatchStatus().overtime).toBe(true);

    step(sim, 2); // cross the cap
    expect(sim.getMatchResult()?.winner).toBe('B'); // the cap fires the buzzer despite the escort still pushing
    expect(sim.getMatchStatus().overtime).toBe(false); // resolved ⇒ no longer overtime
  });
});
