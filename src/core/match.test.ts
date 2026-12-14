import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { Simulation } from './simulation';
import { vec } from './vec2';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

/**
 * The spec's linear 5-point layout, from A's perspective:
 *   [P1 A-base] [P2] [P3 MID] [P4] [P5 B-base]
 * A owns P1+P2, B owns P4+P5, MID neutral.
 */
function fivePointLayout() {
  return [
    { pos: vec(0, 0), radius: 8, owner: 'A' as const },
    { pos: vec(20, 0), radius: 8, owner: 'A' as const },
    { pos: vec(40, 0), radius: 8, owner: null },
    { pos: vec(60, 0), radius: 8, owner: 'B' as const },
    { pos: vec(80, 0), radius: 8, owner: 'B' as const },
  ];
}

describe('Simulation match resolution', () => {
  it('reports no result while the match is still being contested', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: fivePointLayout(),
    });
    // A small A group pushes MID but is nowhere near capturing it yet.
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(40, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(42, 0) }));

    step(sim, 30);

    // The match is genuinely live and progressing, not static.
    expect(sim.capturePoints[2]!.captureProgress).toBeGreaterThan(0);
    expect(sim.getMatchResult()).toBeNull();
  });

  it('declares B the winner the instant it captures A\'s base point', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [
        { pos: vec(0, 0), radius: 10, owner: 'A' }, // A's base (B's front)
        { pos: vec(30, 0), radius: 10, owner: 'B' }, // B's base
      ],
    });
    // Three B dots stand on A's base and capture it.
    sim.addDot(createDot({ id: 1, side: 'B', pos: vec(-2, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(2, 0) }));

    step(sim, 500);

    expect(sim.capturePoints[0]!.owner).toBe('B');
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'capture' });
  });

  it('declares A the winner when B is ground out (pool dry and wiped)', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 1,
      respawnDelay: 0,
      spawnB: vec(-100, 0),
      capturePoints: [{ pos: vec(0, 500), radius: 5, owner: null }],
    });
    sim.addDot(createDot({ id: 1, side: 'B', pos: vec(-100, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(-102, 0), maxHp: 1000 }));

    step(sim, 400);

    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'groundOut' });
  });

  it('does not resolve by ground-out when reinforcements are disabled', () => {
    // Capture point present (a real match) but no reinforcement pool. Team B has
    // no dots at all — an "empty pool + no bodies" shape — yet because
    // reinforcements are off, that is not a loss and the match stays live.
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [{ pos: vec(0, 0), radius: 5, owner: null }],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(100, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(102, 0) }));

    step(sim, 200);

    expect(sim.getMatchResult()).toBeNull();
  });

  it('awards the buzzer to the team whose front is furthest advanced', () => {
    // A has pushed to own P1..P3; B holds only P4+P5. No dots, so the board is
    // static and only the time limit can resolve it.
    const sim = new Simulation({
      timeLimit: 0.5,
      capturePoints: [
        { pos: vec(0, 0), radius: 8, owner: 'A' },
        { pos: vec(20, 0), radius: 8, owner: 'A' },
        { pos: vec(40, 0), radius: 8, owner: 'A' },
        { pos: vec(60, 0), radius: 8, owner: 'B' },
        { pos: vec(80, 0), radius: 8, owner: 'B' },
      ],
    });

    step(sim, 60);

    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'buzzer' });
  });

  it('resolves the buzzer as a draw at exact parity', () => {
    const sim = new Simulation({
      timeLimit: 0.5,
      capturePoints: fivePointLayout(), // symmetric: A {0,1}, B {3,4}, MID neutral
    });

    step(sim, 60);

    expect(sim.getMatchResult()).toEqual({ winner: null, reason: 'buzzer' });
  });

  it('never fires the buzzer when no time limit is set', () => {
    // A lopsided board: were a buzzer to fire erroneously, it would return a
    // decisive winner (A), a louder failure than a draw.
    const sim = new Simulation({
      capturePoints: [
        { pos: vec(0, 0), radius: 8, owner: 'A' },
        { pos: vec(20, 0), radius: 8, owner: 'A' },
        { pos: vec(40, 0), radius: 8, owner: 'A' },
        { pos: vec(60, 0), radius: 8, owner: 'B' },
        { pos: vec(80, 0), radius: 8, owner: 'B' },
      ], // no timeLimit => no buzzer
    });

    step(sim, 600);

    expect(sim.getMatchResult()).toBeNull();
  });

  it('stops mutating the simulation once the match is resolved', () => {
    const sim = new Simulation({
      timeLimit: 1,
      capturePoints: [
        { pos: vec(0, 0), radius: 8, owner: 'A' },
        { pos: vec(20, 0), radius: 8, owner: 'A' },
        { pos: vec(40, 0), radius: 8, owner: 'A' },
        { pos: vec(60, 0), radius: 8, owner: 'B' },
        { pos: vec(80, 0), radius: 8, owner: 'B' },
      ],
    });
    // A lone dot marching far from every arena, so it moves but changes no capture progress.
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 200), target: vec(0, 400) }));

    step(sim, 90); // past the 1s limit: the buzzer resolves the match

    const result = sim.getMatchResult();
    expect(result).toEqual({ winner: 'A', reason: 'buzzer' });
    // The dot had been advancing before the freeze (non-vacuous check).
    expect(sim.dots[0]!.pos.y).toBeGreaterThan(200);

    const frozenY = sim.dots[0]!.pos.y;
    step(sim, 100);

    expect(sim.dots[0]!.pos.y).toBe(frozenY);
    expect(sim.getMatchResult()).toEqual(result);
  });

  it('does not resolve a match that has no capture points', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 1,
      respawnDelay: 0,
      spawnA: vec(100, 0),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(100, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(102, 0), maxHp: 1000 }));

    step(sim, 400);

    // A is wiped with an empty pool, but with no map there is no match to resolve.
    expect(sim.dots.filter((d) => d.side === 'A').length).toBe(0);
    expect(sim.getPool('A')).toBe(0);
    expect(sim.getMatchResult()).toBeNull();
  });

  it('produces identical match results across two independent runs', () => {
    function build(): Simulation {
      const sim = new Simulation({
        attackDamagePerSecond: 2,
        contactRange: 0.1,
        reinforcementPool: 1,
        respawnDelay: 0,
        spawnA: vec(100, 0),
        capturePoints: [{ pos: vec(0, 500), radius: 5, owner: null }],
      });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(100, 0), hp: 0.5 }));
      sim.addDot(createDot({ id: 2, side: 'B', pos: vec(102, 0), maxHp: 1000 }));
      return sim;
    }

    const s1 = build();
    const s2 = build();
    step(s1, 400);
    step(s2, 400);

    // Guard against a degenerate no-op: the match actually resolved.
    expect(s1.getMatchResult()).toEqual({ winner: 'B', reason: 'groundOut' });

    expect(s1.getMatchResult()).toEqual(s2.getMatchResult());
    expect(s1.dots.map((d) => d.id)).toEqual(s2.dots.map((d) => d.id));
    for (let i = 0; i < s1.dots.length; i++) {
      expect(s1.dots[i]!.hp).toBe(s2.dots[i]!.hp);
      expect(s1.dots[i]!.pos.x).toBe(s2.dots[i]!.pos.x);
      expect(s1.dots[i]!.pos.y).toBe(s2.dots[i]!.pos.y);
    }
  });
});

describe('Simulation match clock', () => {
  it('advances elapsed time from zero with the simulated match time', () => {
    const sim = new Simulation({ capturePoints: fivePointLayout() });
    expect(sim.getElapsed()).toBe(0);

    step(sim, 90);

    expect(sim.getElapsed()).toBeCloseTo(90 * DT, 6);
  });

  it('freezes the clock once the match is resolved', () => {
    // A captures B's base almost immediately, latching the result; the clock
    // must then stop so the reported match time is stable for late frames.
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [
        { pos: vec(0, 0), radius: 10, owner: 'A' },
        { pos: vec(30, 0), radius: 10, owner: 'B' },
      ],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(28, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(30, 0) }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(32, 0) }));

    step(sim, 500);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'capture' });
    const frozen = sim.getElapsed();
    // The match ran for a real span before freezing (non-vacuous check).
    expect(frozen).toBeGreaterThan(0);

    step(sim, 200);

    expect(sim.getElapsed()).toBe(frozen);
  });
});
