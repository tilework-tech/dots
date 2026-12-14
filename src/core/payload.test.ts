import { describe, expect, it } from 'vitest';

import { createDot, Simulation } from './index';

/**
 * Behavior tests for the payload sim subsystem: a mobile objective that advances
 * along its path while exactly one eligible side (its own escorting side) stands
 * on it, and stalls otherwise (contested or enemy-only). Tests drive the public
 * `Simulation` boundary and read the observable payload progress off
 * `getMatchStatus()`; the interior is a black box. A large cart `radius` over a
 * short `path` keeps a stationary escort dot on the cart for the whole traverse,
 * so presence — not pathing — is what is under test. Each test contains a positive
 * control (a real, nonzero advance) so it fails until the subsystem exists.
 */

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

/** The 0→1 progress fraction the HUD would show for a payload, or 0 if absent. */
function progressOf(sim: Simulation, id: string): number {
  const entry = sim.getMatchStatus().payloads.find((p) => p.id === id);
  return entry ? entry.progress : 0;
}

/** Walk the escort (the first dot) far off the cart so it is unattended. */
function abandonCart(sim: Simulation): void {
  sim.dots[0]!.pos = { x: 500, y: 0 };
}

/** A sim with one A-escorted cart, wide enough that a dot at the origin stays on it. */
function cartSim(): Simulation {
  return new Simulation({
    sides: ['A', 'B'],
    payloads: [
      { id: 'cart', path: [{ x: 0, y: 0 }, { x: 20, y: 0 }], progressTicks: 10, side: 'A', radius: 50 },
    ],
  });
}

/**
 * A sim with one A-escorted cart that rolls back `rollbackPerTick` per tick once its
 * escort has been absent for more than `grace` ticks. The wide radius keeps a
 * stationary origin dot on the cart for the whole traverse, so presence — not
 * pathing — drives advance vs rollback.
 */
function rollbackCartSim(rollbackPerTick: number, grace: number): Simulation {
  return new Simulation({
    sides: ['A', 'B'],
    payloads: [
      {
        id: 'cart',
        path: [{ x: 0, y: 0 }, { x: 20, y: 0 }],
        progressTicks: 100,
        side: 'A',
        radius: 50,
        rollbackPerTick,
        rollbackGraceTicks: grace,
      },
    ],
  });
}

/**
 * A rollback cart (as above) that also has `checkpoints` — progress-tick thresholds
 * an abandoned cart cannot recede past once reached. `progressTicks` is 100, so a
 * checkpoint at 30 sits at the 0.3 progress fraction the HUD would show.
 */
function checkpointCartSim(rollbackPerTick: number, grace: number, checkpoints: number[]): Simulation {
  return new Simulation({
    sides: ['A', 'B'],
    payloads: [
      {
        id: 'cart',
        path: [{ x: 0, y: 0 }, { x: 20, y: 0 }],
        progressTicks: 100,
        side: 'A',
        radius: 50,
        rollbackPerTick,
        rollbackGraceTicks: grace,
        checkpoints,
      },
    ],
  });
}

describe('payload subsystem', () => {
  it('advances to the goal while only the escorting side stands on the cart', () => {
    const sim = cartSim();
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 5); // halfway through the 10-tick traverse
    const mid = progressOf(sim, 'cart');
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);

    step(sim, 5); // the remaining ticks reach the goal
    expect(progressOf(sim, 'cart')).toBe(1);
  });

  it('freezes the cart when an enemy contests it, without losing earned progress', () => {
    const sim = cartSim();
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 5); // the escort earns some progress
    const earned = progressOf(sim, 'cart');
    expect(earned).toBeGreaterThan(0);

    sim.addDot(createDot({ id: 2, side: 'B', pos: { x: 2, y: 0 }, maxHp: 1000 })); // now contested
    step(sim, 50);

    expect(progressOf(sim, 'cart')).toBe(earned); // frozen: no further gain, no regress
  });

  it('advances only for the escorting side — an enemy alone cannot move the cart', () => {
    const escort = cartSim();
    escort.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));
    step(escort, 5);

    const enemy = cartSim();
    enemy.addDot(createDot({ id: 1, side: 'B', pos: { x: 0, y: 0 }, maxHp: 1000 }));
    step(enemy, 5);

    expect(progressOf(escort, 'cart')).toBeGreaterThan(0); // the escort side moves it
    expect(progressOf(enemy, 'cart')).toBe(0); // the enemy alone does not
  });
});

describe('payload rollback', () => {
  it('recedes toward the start after the escort abandons it past the grace window', () => {
    const sim = rollbackCartSim(1, 5);
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 20); // the escort earns some progress
    const earned = progressOf(sim, 'cart');
    expect(earned).toBeGreaterThan(0);

    abandonCart(sim); // the escort walks off the cart

    step(sim, 5); // still inside the grace window: the cart holds its ground
    expect(progressOf(sim, 'cart')).toBe(earned);

    step(sim, 10); // past the grace window: the cart slips back
    expect(progressOf(sim, 'cart')).toBeLessThan(earned);
  });

  it('never rolls back a cart with rollback disabled, even abandoned indefinitely', () => {
    const sim = rollbackCartSim(0, 0); // rollbackPerTick 0 ⇒ rollback disabled (the default)
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 5); // earn some progress
    const earned = progressOf(sim, 'cart');
    expect(earned).toBeGreaterThan(0);

    abandonCart(sim); // and abandon it for a long time
    step(sim, 200);

    expect(progressOf(sim, 'cart')).toBe(earned); // stalls in place — no regress (spec §6 default)
  });

  it('floors the rollback at the start and never goes negative', () => {
    // A rate (7) that does not evenly divide the earned progress (10) makes the
    // final decrement overshoot below zero, so reaching exactly 0 proves the clamp.
    const sim = rollbackCartSim(7, 5);
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 10); // earn a little progress
    expect(progressOf(sim, 'cart')).toBeGreaterThan(0);

    abandonCart(sim); // abandon it for a long time
    step(sim, 200);

    expect(progressOf(sim, 'cart')).toBe(0); // fully rolled back, clamped at the start
  });

  it('keeps rolling back while only the enemy camps the cart', () => {
    const sim = rollbackCartSim(1, 5);
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 20); // the escort earns progress
    const earned = progressOf(sim, 'cart');
    expect(earned).toBeGreaterThan(0);

    abandonCart(sim); // the escort leaves
    sim.addDot(createDot({ id: 2, side: 'B', pos: { x: 0, y: 0 }, maxHp: 1000 })); // an enemy camps the cart
    step(sim, 30);

    expect(progressOf(sim, 'cart')).toBeLessThan(earned); // a camper does not stop the rollback
  });

  it('gives a fresh grace window each time the escort returns, so repeated brief lapses never roll back', () => {
    const sim = rollbackCartSim(1, 5);
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 20); // earn some progress
    const earned = progressOf(sim, 'cart');
    expect(earned).toBeGreaterThan(0);

    // Two absences that each stay within the 5-tick grace window, separated by the
    // escort briefly returning. Their 4+4 durations sum past the grace, so only a
    // counter that resets on the escort's return keeps the cart from rolling back.
    for (let lapse = 0; lapse < 2; lapse++) {
      abandonCart(sim); // escort steps off, within the grace window
      step(sim, 4);
      sim.dots[0]!.pos = { x: 0, y: 0 }; // escort returns to the cart
      step(sim, 1);
    }

    expect(progressOf(sim, 'cart')).toBeGreaterThanOrEqual(earned); // no ground ever lost
  });
});

describe('payload checkpoints', () => {
  it('floors at the highest checkpoint reached when several are passed', () => {
    const sim = checkpointCartSim(1, 5, [20, 40, 60]);
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 50); // past 20 and 40, short of 60
    expect(progressOf(sim, 'cart')).toBeGreaterThan(40 / 100);
    expect(progressOf(sim, 'cart')).toBeLessThan(60 / 100);

    abandonCart(sim);
    step(sim, 500);

    expect(progressOf(sim, 'cart')).toBe(40 / 100); // the highest reached checkpoint, not 0.2 or 0
  });

  it('rolls fully back to the start when the cart has not reached its first checkpoint', () => {
    const sim = checkpointCartSim(1, 5, [50]);
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 20); // short of the checkpoint at 50
    const earned = progressOf(sim, 'cart');
    expect(earned).toBeGreaterThan(0);
    expect(earned).toBeLessThan(50 / 100);

    abandonCart(sim);
    step(sim, 500);

    expect(progressOf(sim, 'cart')).toBe(0); // no checkpoint captured ⇒ full rollback to the start
  });

  it('clamps the rollback up to the checkpoint when the recede rate overshoots it', () => {
    // A rate (7) that does not divide the distance from the earned progress (40) to
    // the checkpoint (30) would carry the cart past 30 (40 → 33 → 26) without a clamp,
    // so settling exactly on 30 proves the floor clamps up rather than overshooting.
    const sim = checkpointCartSim(7, 5, [30]);
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 40); // push past the checkpoint at 30
    expect(progressOf(sim, 'cart')).toBeGreaterThan(30 / 100);

    abandonCart(sim);
    step(sim, 500);

    expect(progressOf(sim, 'cart')).toBe(30 / 100); // clamped to the checkpoint, not carried below it
  });
});

describe('escorts that keep pace', () => {
  /** A 60-unit road crossed in 10 s, with a contact radius small enough that a standing escort is soon left behind. */
  function roadSim(escortsFollow: boolean): Simulation {
    return new Simulation({
      sides: ['A', 'B'],
      payloads: [
        { id: 'cart', path: [{ x: 0, y: 0 }, { x: 60, y: 0 }], progressTicks: 600, side: 'A', radius: 6, escortsFollow },
      ],
    });
  }

  /** One escort ordered onto the cart, and a second sent to stand well off the road. */
  function withEscorts(sim: Simulation): { escort: number; elsewhere: number } {
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: -4, y: 0 }, target: { x: 0, y: 0 }, maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: { x: 0, y: 30 }, target: { x: 0, y: 30 }, maxHp: 1000 }));
    return { escort: 1, elsewhere: 2 };
  }

  it('walks a cart to its goal with the escort ordered onto it, the escort staying with it', () => {
    const sim = roadSim(true);
    const { escort, elsewhere } = withEscorts(sim);

    step(sim, 900);

    expect(progressOf(sim, 'cart')).toBe(1);
    const at = (id: number) => sim.dots.find((d) => d.id === id)!.pos;
    expect(Math.hypot(at(escort).x - 60, at(escort).y)).toBeLessThan(6);
    expect(Math.hypot(at(elsewhere).x, at(elsewhere).y - 30)).toBeLessThan(2);
  });

  it('leaves a standing escort behind on an ordinary cart, which stops once he is out of reach', () => {
    const sim = roadSim(false);
    withEscorts(sim);

    step(sim, 900);

    expect(progressOf(sim, 'cart')).toBeGreaterThan(0);
    expect(progressOf(sim, 'cart')).toBeLessThan(0.3);
  });
});
