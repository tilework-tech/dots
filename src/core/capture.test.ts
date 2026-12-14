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
 * Points sit 20 apart with radius 8 so their arenas do not overlap.
 */
function fivePointLayout() {
  return [
    { pos: vec(0, 0), radius: 8, owner: 'A' as const }, // P1 (idx 0)
    { pos: vec(20, 0), radius: 8, owner: 'A' as const }, // P2 (idx 1)
    { pos: vec(40, 0), radius: 8, owner: null }, // P3 MID (idx 2)
    { pos: vec(60, 0), radius: 8, owner: 'B' as const }, // P4 (idx 3)
    { pos: vec(80, 0), radius: 8, owner: 'B' as const }, // P5 (idx 4)
  ];
}

describe('Simulation capture points', () => {
  it('starts a point with no active capture regardless of owner', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [
        { pos: vec(0, 0), radius: 10, owner: null },
        { pos: vec(50, 0), radius: 10, owner: 'A' },
        { pos: vec(100, 0), radius: 10, owner: 'B' },
      ],
    });

    expect(sim.capturePoints[0]!.owner).toBeNull();
    expect(sim.capturePoints[0]!.captureProgress).toBe(0);
    expect(sim.capturePoints[0]!.capturingSide).toBeNull();
    expect(sim.capturePoints[1]!.owner).toBe('A');
    expect(sim.capturePoints[1]!.captureProgress).toBe(0);
    expect(sim.capturePoints[1]!.capturingSide).toBeNull();
    expect(sim.capturePoints[2]!.owner).toBe('B');
    expect(sim.capturePoints[2]!.captureProgress).toBe(0);
    expect(sim.capturePoints[2]!.capturingSide).toBeNull();
  });

  it('does not alias the caller position vector into the point center', () => {
    const center = vec(5, 5);
    const sim = new Simulation({
      capturePoints: [{ pos: center, radius: 10, owner: null }],
    });

    center.x = 999;
    center.y = 999;

    expect(sim.capturePoints[0]!.pos.x).toBe(5);
    expect(sim.capturePoints[0]!.pos.y).toBe(5);
  });

  it('counts no more dots toward a capture than the crowd allows', () => {
    /** Ticks for `count` dots to take a neutral point, with the crowd capped or not. */
    const ticksToTake = (count: number, captureCrowd?: number): number => {
      const sim = new Simulation({ captureRate: 0.1, ...(captureCrowd === undefined ? {} : { captureCrowd }), capturePoints: [{ pos: vec(0, 0), radius: 10, owner: null }] });
      for (let i = 0; i < count; i++) sim.addDot(createDot({ id: i + 1, side: 'A', pos: vec((i % 4) * 2, Math.floor(i / 4) * 2) }));
      let t = 0;
      while (sim.capturePoints[0]!.owner !== 'A' && t < 6000) { sim.step(DT); t++; }
      return t;
    };

    expect(ticksToTake(10) / 60).toBeCloseTo(1, 0);
    expect(ticksToTake(10, 4) / 60).toBeCloseTo(2.5, 0);
    expect(ticksToTake(2, 4) / 60).toBeCloseTo(5, 0);
  });

  it('captures a neutral point held only by one team', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [{ pos: vec(0, 0), radius: 10, owner: null }],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(2, 0) }));

    step(sim, 350);

    expect(sim.capturePoints[0]!.owner).toBe('A');
    expect(sim.capturePoints[0]!.captureProgress).toBe(0);
    expect(sim.capturePoints[0]!.capturingSide).toBeNull();
  });

  it('counts a dot inside the point radius but not one outside it', () => {
    function progressAfter(x: number): number {
      const sim = new Simulation({
        captureRate: 0.1,
        capturePoints: [{ pos: vec(0, 0), radius: 10, owner: null }],
      });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(x, 0) }));
      step(sim, 100);
      return sim.capturePoints[0]!.captureProgress;
    }

    expect(progressAfter(9.5)).toBeGreaterThan(0); // inside the radius
    expect(progressAfter(10.5)).toBe(0); // outside the radius
  });

  it('stalls capture progress when the point is evenly contested', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [{ pos: vec(0, 0), radius: 20, owner: null }],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(-4, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(-8, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(4, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 4, side: 'B', pos: vec(8, 0), maxHp: 1000 }));

    step(sim, 200);

    expect(sim.capturePoints[0]!.captureProgress).toBe(0);
    expect(sim.capturePoints[0]!.owner).toBeNull();
  });

  it('freezes a partially-captured point the instant an enemy contests it', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [{ pos: vec(0, 0), radius: 20, owner: null }],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(-8, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(-12, 0), maxHp: 1000 }));

    step(sim, 60);
    const partial = sim.capturePoints[0]!.captureProgress;
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(1);
    expect(sim.capturePoints[0]!.capturingSide).toBe('A');

    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(8, 0), maxHp: 1000 }));
    step(sim, 200);

    expect(sim.capturePoints[0]!.captureProgress).toBe(partial);
    expect(sim.capturePoints[0]!.capturingSide).toBe('A');
    expect(sim.capturePoints[0]!.owner).toBeNull();
  });

  it('resumes capture once the contesting enemy leaves the point', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [{ pos: vec(0, 0), radius: 20, owner: null }],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(-4, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(-8, 0), maxHp: 1000 }));
    const enemy = sim.addDot(createDot({ id: 3, side: 'B', pos: vec(8, 0), maxHp: 1000 }));

    step(sim, 120);
    expect(sim.capturePoints[0]!.captureProgress).toBe(0);

    enemy.pos = vec(100, 0);
    step(sim, 350);

    expect(sim.capturePoints[0]!.owner).toBe('A');
    expect(sim.capturePoints[0]!.captureProgress).toBe(0);
  });

  it('a lone defender freezes its owned point against a larger attack', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [{ pos: vec(0, 0), radius: 20, owner: 'B' }],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(-4, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(-8, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(6, 0), maxHp: 1000 }));

    step(sim, 300);

    expect(sim.capturePoints[0]!.captureProgress).toBe(0);
    expect(sim.capturePoints[0]!.owner).toBe('B');
  });

  it('does not capture a point behind the enemy front (sequential lock)', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: fivePointLayout(),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(60, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(62, 0) }));

    step(sim, 300);

    expect(sim.capturePoints[3]!.captureProgress).toBe(0);
    expect(sim.capturePoints[3]!.owner).toBe('B');
  });

  it('cannot capture across a neutral gap, keeping ownership contiguous', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [
        { pos: vec(0, 0), radius: 8, owner: 'A' },
        { pos: vec(20, 0), radius: 8, owner: null },
        { pos: vec(40, 0), radius: 8, owner: null },
        { pos: vec(60, 0), radius: 8, owner: 'B' },
      ],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(40, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(42, 0) }));

    step(sim, 400);

    expect(sim.capturePoints[2]!.captureProgress).toBe(0);
    expect(sim.capturePoints[2]!.owner).toBeNull();
    expect(sim.capturePoints[1]!.owner).toBeNull();
  });

  it('unlocks the next point only after the one behind it is captured', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: fivePointLayout(),
    });
    const midPositions = [vec(40, 0), vec(42, 0), vec(38, 0), vec(40, 3), vec(40, -3)];
    for (let i = 0; i < midPositions.length; i++) {
      sim.addDot(createDot({ id: i + 1, side: 'A', pos: midPositions[i]! }));
    }
    sim.addDot(createDot({ id: 10, side: 'A', pos: vec(60, 0) }));
    sim.addDot(createDot({ id: 11, side: 'A', pos: vec(62, 0) }));

    step(sim, 400);

    expect(sim.capturePoints[2]!.owner).toBe('A');
    expect(sim.capturePoints[3]!.captureProgress).toBeGreaterThan(0);
  });

  it('flips a held point directly from one owner to the other (no neutral intermediate)', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [
        { pos: vec(0, 0), radius: 10, owner: 'A' },
        { pos: vec(30, 0), radius: 10, owner: 'B' },
      ],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(30, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(32, 0) }));

    // Partway through: the point is still B-owned while A captures.
    step(sim, 150);
    expect(sim.capturePoints[1]!.owner).toBe('B');
    expect(sim.capturePoints[1]!.captureProgress).toBeGreaterThan(0);
    expect(sim.capturePoints[1]!.captureProgress).toBeLessThan(1);
    expect(sim.capturePoints[1]!.capturingSide).toBe('A');

    // Given enough time, A completes the capture — owner flips directly to A.
    step(sim, 500);
    expect(sim.capturePoints[1]!.owner).toBe('A');
  });

  it('decays capture progress passively when no one is on the point', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      decayRate: 0.05,
      capturePoints: [{ pos: vec(0, 0), radius: 10, owner: null }],
    });
    const dot1 = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 1000 }));

    step(sim, 60);
    const partial = sim.capturePoints[0]!.captureProgress;
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(1);

    // A leaves the point — progress should decay toward 0.
    dot1.pos = vec(100, 0);
    step(sim, 300);

    expect(sim.capturePoints[0]!.captureProgress).toBeLessThan(partial);
    expect(sim.capturePoints[0]!.owner).toBeNull();
  });

  it('resets capturingSide to null once decay reaches zero', () => {
    const sim = new Simulation({
      captureRate: 0.5,
      decayRate: 0.5,
      capturePoints: [{ pos: vec(0, 0), radius: 10, owner: null }],
    });
    const dot1 = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 1000 }));

    step(sim, 30);
    expect(sim.capturePoints[0]!.capturingSide).toBe('A');
    expect(sim.capturePoints[0]!.captureProgress).toBeGreaterThan(0);

    dot1.pos = vec(100, 0);
    step(sim, 200);

    expect(sim.capturePoints[0]!.captureProgress).toBe(0);
    expect(sim.capturePoints[0]!.capturingSide).toBeNull();
  });

  it('scales active revert speed with the number of reverting units', () => {
    function buildAndRevert(revertDots: number): number {
      const sim = new Simulation({
        captureRate: 0.1,
        decayRate: 0.01,
        capturePoints: [{ pos: vec(0, 0), radius: 20, owner: null }],
      });
      const dotA = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(-4, 0), maxHp: 1000 }));
      step(sim, 60);
      dotA.pos = vec(100, 0);
      for (let i = 0; i < revertDots; i++) {
        sim.addDot(createDot({ id: 10 + i, side: 'B', pos: vec(4 + i * 2, 0), maxHp: 1000 }));
      }
      step(sim, 15);
      return sim.capturePoints[0]!.captureProgress;
    }

    const oneRevert = buildAndRevert(1);
    const threeRevert = buildAndRevert(3);
    // More reverting dots = less remaining progress (faster revert).
    expect(threeRevert).toBeLessThan(oneRevert);
  });

  it('after reverting to zero, the opposing team begins its own capture', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      decayRate: 0.01,
      capturePoints: [{ pos: vec(0, 0), radius: 20, owner: null }],
    });
    const dotA = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(-4, 0), maxHp: 1000 }));
    step(sim, 60);
    expect(sim.capturePoints[0]!.capturingSide).toBe('A');

    dotA.pos = vec(100, 0);
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(4, 0), maxHp: 1000 }));
    step(sim, 200);

    // B has reverted A's progress and started its own capture.
    expect(sim.capturePoints[0]!.capturingSide).toBe('B');
    expect(sim.capturePoints[0]!.captureProgress).toBeGreaterThan(0);
  });

  it('the owner defending their point reverts enemy capture progress', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      decayRate: 0.01,
      capturePoints: [
        { pos: vec(0, 0), radius: 20, owner: 'A' },
        { pos: vec(50, 0), radius: 20, owner: 'B' },
      ],
    });
    const dotA = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(50, 0), maxHp: 1000 }));
    step(sim, 60);
    const partial = sim.capturePoints[1]!.captureProgress;
    expect(partial).toBeGreaterThan(0);
    expect(sim.capturePoints[1]!.capturingSide).toBe('A');

    // A leaves, B (the owner) arrives and reverts A's progress.
    dotA.pos = vec(100, 0);
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(50, 0), maxHp: 1000 }));
    step(sim, 200);

    expect(sim.capturePoints[1]!.captureProgress).toBe(0);
    expect(sim.capturePoints[1]!.capturingSide).toBeNull();
    expect(sim.capturePoints[1]!.owner).toBe('B');
  });

  it('moves the trailing spawn anchor when a point is captured', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: fivePointLayout(),
    });
    expect(sim.getSpawn('A').y).toBeGreaterThan(0);
    expect(sim.getSpawn('A').x).toBeLessThan(0);
    expect(0 - sim.getSpawn('A').x).toBeGreaterThan(8);
    expect(sim.getSpawn('B').y).toBeLessThan(0);
    expect(sim.getSpawn('B').x).toBeGreaterThan(80);
    expect(sim.getSpawn('B').x - 80).toBeGreaterThan(8);

    const midPositions = [vec(40, 0), vec(42, 0), vec(38, 0), vec(40, 3), vec(40, -3)];
    for (let i = 0; i < midPositions.length; i++) {
      sim.addDot(createDot({ id: i + 1, side: 'A', pos: midPositions[i]! }));
    }
    step(sim, 200);

    expect(sim.capturePoints[2]!.owner).toBe('A');
    expect(sim.getSpawn('A').y).toBeGreaterThan(0);
    expect(sim.getSpawn('A').x).toBeGreaterThan(0);
    expect(sim.getSpawn('A').x).toBeLessThan(20);
    expect(sim.getSpawn('B').x).toBeGreaterThan(80);
  });

  it('captures and advances the spawn anchor for team B symmetrically', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: fivePointLayout(),
    });
    const midPositions = [vec(40, 0), vec(42, 0), vec(38, 0), vec(40, 3), vec(40, -3)];
    for (let i = 0; i < midPositions.length; i++) {
      sim.addDot(createDot({ id: i + 1, side: 'B', pos: midPositions[i]! }));
    }
    expect(sim.getSpawn('B').x).toBeGreaterThan(80);

    step(sim, 200);

    expect(sim.capturePoints[2]!.owner).toBe('B');
    expect(sim.getSpawn('B').y).toBeLessThan(0);
    expect(sim.getSpawn('B').x).toBeGreaterThan(60);
    expect(sim.getSpawn('B').x).toBeLessThan(80);
    expect(sim.getSpawn('A').x).toBeLessThan(0);
  });

  it('respawns reinforcements at the capture-driven anchor', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      captureRate: 0.1,
      reinforcementPool: 3,
      respawnDelay: 0,
      capturePoints: fivePointLayout(),
    });
    const midPositions = [vec(40, 0), vec(42, 0), vec(38, 0), vec(40, 3), vec(40, -3)];
    for (let i = 0; i < midPositions.length; i++) {
      sim.addDot(createDot({ id: i + 1, side: 'A', pos: midPositions[i]! }));
    }
    sim.addDot(createDot({ id: 20, side: 'A', pos: vec(200, 0), hp: 10 }));
    sim.addDot(createDot({ id: 21, side: 'B', pos: vec(202, 0), maxHp: 1000 }));

    step(sim, 350);

    expect(sim.capturePoints[2]!.owner).toBe('A');
    expect(sim.getPool('A')).toBe(2);
    const anchor = sim.getSpawn('A');
    expect(anchor.x).toBeLessThan(20);
    const reinforcement = sim.dots.find(
      (d) =>
        d.side === 'A' &&
        Math.abs(d.pos.x - anchor.x) < 0.001 &&
        Math.abs(d.pos.y - anchor.y) < 0.001,
    );
    expect(reinforcement).toBeDefined();
  });

  it('musters reinforcements off to the side and behind the point, not on its center', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      spawnRearMargin: 5,
      spawnSideMargin: 6,
      capturePoints: fivePointLayout(),
    });

    expect(sim.getSpawn('A').x).toBeCloseTo(-(8 + 5), 5);
    expect(sim.getSpawn('A').y).toBeCloseTo(8 + 6, 5);
    expect(sim.getSpawn('B').x).toBeCloseTo(80 + 8 + 5, 5);
    expect(sim.getSpawn('B').y).toBeCloseTo(-(8 + 6), 5);
  });

  it('keeps the whole reinforcement muster inside the world bounds', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      captureRate: 0.1,
      reinforcementPool: 20,
      respawnDelay: 0,
      world: { width: 120, height: 48 },
      capturePoints: [
        { pos: vec(24, 24), radius: 12, owner: 'A' },
        { pos: vec(48, 24), radius: 8, owner: 'A' },
        { pos: vec(60, 24), radius: 8, owner: null },
        { pos: vec(72, 24), radius: 8, owner: 'B' },
        { pos: vec(96, 24), radius: 12, owner: 'B' },
      ],
    });
    for (let i = 0; i < 8; i++) {
      sim.addDot(createDot({ id: 2 * i + 1, side: 'A', pos: vec(3 * i, 200), hp: 0.5 }));
      sim.addDot(createDot({ id: 2 * i + 2, side: 'B', pos: vec(3 * i + 2, 200), maxHp: 1000 }));
    }

    step(sim, 60);

    const muster = sim.dots.filter((d) => d.side === 'A');
    expect(muster.length).toBe(8);
    for (const d of muster) {
      expect(d.pos.x).toBeGreaterThanOrEqual(0);
      expect(d.pos.x).toBeLessThanOrEqual(120);
      expect(d.pos.y).toBeGreaterThanOrEqual(0);
      expect(d.pos.y).toBeLessThanOrEqual(48);
    }
  });

  it('produces identical results across two independent runs', () => {
    function build(): Simulation {
      const sim = new Simulation({
        attackDamagePerSecond: 2,
        contactRange: 0.1,
        captureRate: 0.1,
        reinforcementPool: 2,
        respawnDelay: 0.5,
        capturePoints: [{ pos: vec(0, 0), radius: 10, owner: null }],
      });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
      sim.addDot(createDot({ id: 2, side: 'A', pos: vec(2, 0) }));
      sim.addDot(createDot({ id: 3, side: 'A', pos: vec(0, 2) }));
      sim.addDot(createDot({ id: 4, side: 'A', pos: vec(50, 0), hp: 0.5 }));
      sim.addDot(createDot({ id: 5, side: 'B', pos: vec(52, 0), maxHp: 1000 }));
      return sim;
    }

    const s1 = build();
    const s2 = build();
    step(s1, 500);
    step(s2, 500);

    expect(s1.capturePoints[0]!.owner).toBe('A');
    expect(s1.getPool('A')).toBeLessThan(2);

    expect(s1.capturePoints[0]!.captureProgress).toBe(s2.capturePoints[0]!.captureProgress);
    expect(s1.capturePoints[0]!.capturingSide).toBe(s2.capturePoints[0]!.capturingSide);
    expect(s1.capturePoints[0]!.owner).toBe(s2.capturePoints[0]!.owner);
    expect(s1.dots.map((d) => d.id)).toEqual(s2.dots.map((d) => d.id));
    for (let i = 0; i < s1.dots.length; i++) {
      expect(s1.dots[i]!.hp).toBe(s2.dots[i]!.hp);
      expect(s1.dots[i]!.pos.x).toBe(s2.dots[i]!.pos.x);
      expect(s1.dots[i]!.pos.y).toBe(s2.dots[i]!.pos.y);
    }
  });
});

describe('N-side data-driven capture clock', () => {
  it('lets a lone eligible third side capture an independent point', () => {
    const sim = new Simulation({
      sides: ['A', 'B', 'C'],
      captureRate: 1,
      capturePoints: [
        { id: 'P', pos: vec(0, 0), radius: 20, owner: null, requires: { A: ['P'], B: ['P'], C: ['P'] } },
      ],
    });
    // Only side C is present. A two-side clock cannot even name C.
    sim.addDot(createDot({ id: 1, side: 'C', pos: vec(0, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'C', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 120);

    expect(sim.capturePoints[0]!.owner).toBe('C');
  });

  it('freezes an independent point contested by two non-first sides', () => {
    const sim = new Simulation({
      sides: ['A', 'B', 'C'],
      captureRate: 1,
      capturePoints: [
        { id: 'P', pos: vec(0, 0), radius: 20, owner: null, requires: { A: ['P'], B: ['P'], C: ['P'] } },
      ],
    });
    // B and C both stand on the point (no side A). Two distinct sides ⇒ contested.
    sim.addDot(createDot({ id: 1, side: 'B', pos: vec(-4, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'C', pos: vec(4, 0), maxHp: 1000 }));

    step(sim, 120);

    expect(sim.capturePoints[0]!.captureProgress).toBe(0);
    expect(sim.capturePoints[0]!.owner).toBeNull();
    expect(sim.capturePoints[0]!.capturingSide).toBeNull();
  });

  it('captures a self-referencing (independent) point even when points behind it are unowned', () => {
    const sim = new Simulation({
      captureRate: 1,
      capturePoints: [
        { id: 'P0', pos: vec(0, 0), radius: 8, owner: null },
        { id: 'P1', pos: vec(40, 0), radius: 8, owner: null },
        // Independent: capturable regardless of what is owned behind it.
        { id: 'P2', pos: vec(80, 0), radius: 8, owner: null, requires: { A: ['P2'] } },
      ],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(80, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(82, 0), maxHp: 1000 }));
    // A also occupies P1, but P1 is a plain linear point whose prerequisite (P0)
    // is unowned, so it stays neutral while the independent P2 falls.
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(40, 0), maxHp: 1000 }));

    step(sim, 120);

    expect(sim.capturePoints[2]!.owner).toBe('A');
    expect(sim.capturePoints[1]!.owner).toBeNull();
  });

  it('gates capture on explicit prerequisites, independent of point order', () => {
    // P2 needs only P0 (not the adjacent P1). Own P0 ⇒ P2 is capturable even
    // though the point directly behind it (P1) is neutral.
    function build(ownsP0: boolean): Simulation {
      const sim = new Simulation({
        captureRate: 1,
        capturePoints: [
          { id: 'P0', pos: vec(0, 0), radius: 8, owner: ownsP0 ? 'A' : null },
          { id: 'P1', pos: vec(40, 0), radius: 8, owner: null },
          { id: 'P2', pos: vec(80, 0), radius: 8, owner: null, requires: { A: ['P0'] } },
        ],
      });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(80, 0), maxHp: 1000 }));
      sim.addDot(createDot({ id: 2, side: 'A', pos: vec(82, 0), maxHp: 1000 }));
      return sim;
    }

    const blocked = build(false);
    step(blocked, 120);
    expect(blocked.capturePoints[2]!.captureProgress).toBe(0);
    expect(blocked.capturePoints[2]!.owner).toBeNull();

    const allowed = build(true);
    step(allowed, 120);
    expect(allowed.capturePoints[2]!.owner).toBe('A');
  });

  it('refuses capture by a side outside the point\'s capturableBy (attack/defend)', () => {
    // Only A may ever capture this point; B may stand on it but never take it.
    function build(side: 'A' | 'B'): Simulation {
      const sim = new Simulation({
        captureRate: 1,
        capturePoints: [
          { id: 'P', pos: vec(0, 0), radius: 20, owner: null, capturableBy: ['A'], requires: { A: ['P'], B: ['P'] } },
        ],
      });
      sim.addDot(createDot({ id: 1, side, pos: vec(0, 0), maxHp: 1000 }));
      sim.addDot(createDot({ id: 2, side, pos: vec(2, 0), maxHp: 1000 }));
      return sim;
    }

    const byB = build('B');
    step(byB, 120);
    expect(byB.capturePoints[0]!.owner).toBeNull();
    expect(byB.capturePoints[0]!.captureProgress).toBe(0);

    const byA = build('A');
    step(byA, 120);
    expect(byA.capturePoints[0]!.owner).toBe('A');
  });

  it('never lets a lockOnCapture point flip a second time', () => {
    // P0 is A's front to take, then (once A owns it and B still holds P1) it is
    // B's legitimate front to retake — but the lock must forbid the second flip.
    const sim = new Simulation({
      captureRate: 1,
      capturePoints: [
        { id: 'P0', pos: vec(0, 0), radius: 20, owner: null, lockOnCapture: true },
        { id: 'P1', pos: vec(60, 0), radius: 8, owner: 'B' },
      ],
    });
    const aDot1 = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 1000 }));
    const aDot2 = sim.addDot(createDot({ id: 2, side: 'A', pos: vec(2, 0), maxHp: 1000 }));
    step(sim, 120);
    expect(sim.capturePoints[0]!.owner).toBe('A');
    expect(sim.getMatchResult()).toBeNull();

    // A leaves; a full B force tries to retake the now-locked point.
    aDot1.pos = vec(1000, 0);
    aDot2.pos = vec(1000, 0);
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(0, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 4, side: 'B', pos: vec(2, 0), maxHp: 1000 }));
    step(sim, 240);

    expect(sim.capturePoints[0]!.owner).toBe('A');
    expect(sim.capturePoints[0]!.captureProgress).toBe(0);
    expect(sim.capturePoints[0]!.capturingSide).toBeNull();
  });

  it('wins by capture only when a side owns every point, not just the far index', () => {
    // A owns the first and last points, but B still holds the middle one: A does
    // not own everything, so the match is not decided.
    const contested = new Simulation({
      capturePoints: [
        { id: 'P0', pos: vec(0, 0), radius: 8, owner: 'A' },
        { id: 'P1', pos: vec(40, 0), radius: 8, owner: 'B' },
        { id: 'P2', pos: vec(80, 0), radius: 8, owner: 'A' },
      ],
    });
    step(contested, 5);
    expect(contested.getMatchResult()).toBeNull();

    // Once one side owns them all, it wins by capture.
    const swept = new Simulation({
      capturePoints: [
        { id: 'P0', pos: vec(0, 0), radius: 8, owner: 'A' },
        { id: 'P1', pos: vec(40, 0), radius: 8, owner: 'A' },
        { id: 'P2', pos: vec(80, 0), radius: 8, owner: 'A' },
      ],
    });
    step(swept, 5);
    expect(swept.getMatchResult()).toEqual({ winner: 'A', reason: 'capture' });
  });
});
