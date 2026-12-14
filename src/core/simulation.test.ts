import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { Simulation } from './simulation';
import { distance, length, sub, vec } from './vec2';
import type { Vec2 } from './vec2';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

describe('Simulation movement (arrive steering)', () => {
  it('moves a dot monotonically closer to its target while it is far away', () => {
    // Explicit low maxSpeed so the dot stays far from the target (and thus in
    // motion) for the whole window, independent of the default speed.
    const sim = new Simulation({ maxSpeed: 5 });
    const target = vec(0, 0);
    const dot = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(30, 0), target }),
    );

    let prev = distance(dot.pos, target);
    for (let i = 0; i < 60; i++) {
      sim.step(DT);
      const d = distance(dot.pos, target);
      expect(d).toBeLessThan(prev);
      prev = d;
    }
  });

  it('arrives at the target and comes to rest (decelerates, does not orbit)', () => {
    const sim = new Simulation();
    const target = vec(30, 10);
    const dot = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), target }),
    );

    step(sim, 2000);

    expect(distance(dot.pos, target)).toBeLessThan(0.1);
    expect(length(dot.vel)).toBeLessThan(0.1);
  });

  it('lets a rider outpace a foot soldier and still pull up on its target without overshooting', () => {
    const sim = new Simulation();
    const target = vec(60, 0);
    const foot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target }));
    const rider = sim.addDot(createDot({ id: 2, side: 'A', pos: vec(0, 20), target: vec(60, 20), speed: 1.6 }));

    step(sim, 120);
    expect(rider.pos.x).toBeGreaterThan(foot.pos.x * 1.5);

    let furthest = 0;
    for (let i = 0; i < 600; i++) {
      sim.step(DT);
      furthest = Math.max(furthest, rider.pos.x);
    }
    expect(furthest).toBeLessThan(60 + 0.25);
    expect(distance(rider.pos, vec(60, 20))).toBeLessThan(0.1);
    expect(length(rider.vel)).toBeLessThan(0.1);
    expect(foot.pos.x).toBeGreaterThan(59);
  });

  it('never moves a dot more than maxSpeed * dt in a single step', () => {
    const maxSpeed = 10;
    const sim = new Simulation({ maxSpeed });
    const dot = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(1000, 0) }),
    );

    let maxDisplacement = 0;
    let prev: Vec2 = { x: dot.pos.x, y: dot.pos.y };
    for (let i = 0; i < 300; i++) {
      sim.step(DT);
      const moved = length(sub(dot.pos, prev));
      if (moved > maxDisplacement) maxDisplacement = moved;
      prev = { x: dot.pos.x, y: dot.pos.y };
    }

    expect(maxDisplacement).toBeLessThanOrEqual(maxSpeed * DT * (1 + 1e-9));
  });
});

describe('Simulation collision (soft body)', () => {
  it('pushes two overlapping dots apart symmetrically until they no longer overlap', () => {
    const sim = new Simulation();
    const a = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    const b = sim.addDot(createDot({ id: 2, side: 'B', pos: vec(1, 0) }));

    step(sim, 20);

    // radius 1 each => must end up at least a diameter apart
    expect(distance(a.pos, b.pos)).toBeGreaterThanOrEqual(2 - 0.01);
    // equal mass => the midpoint between them is conserved
    const midX = (a.pos.x + b.pos.x) / 2;
    const midY = (a.pos.y + b.pos.y) / 2;
    expect(midX).toBeCloseTo(0.5, 6);
    expect(midY).toBeCloseTo(0, 6);
  });

  it('does not move dots that are not overlapping and have no target', () => {
    const sim = new Simulation();
    const a = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    const b = sim.addDot(createDot({ id: 2, side: 'B', pos: vec(10, 0) }));

    step(sim, 100);

    expect(a.pos.x).toBeCloseTo(0, 6);
    expect(a.pos.y).toBeCloseTo(0, 6);
    expect(b.pos.x).toBeCloseTo(10, 6);
    expect(b.pos.y).toBeCloseTo(0, 6);
  });

  it('separates two exactly-coincident dots (degenerate case, no NaN)', () => {
    const sim = new Simulation();
    const a = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    const b = sim.addDot(createDot({ id: 2, side: 'B', pos: vec(0, 0) }));

    step(sim, 50);

    expect(Number.isNaN(a.pos.x)).toBe(false);
    expect(Number.isNaN(b.pos.x)).toBe(false);
    expect(distance(a.pos, b.pos)).toBeGreaterThanOrEqual(2 - 0.01);
  });

  it('resolves a dense clump so that no pair of dots overlaps', () => {
    const sim = new Simulation();
    let id = 1;
    // 16 dots on a tight 4x4 grid (spacing 0.5, radius 1) => heavy overlap
    for (let gx = 0; gx < 4; gx++) {
      for (let gy = 0; gy < 4; gy++) {
        sim.addDot(
          createDot({ id: id++, side: 'A', pos: vec(gx * 0.5, gy * 0.5) }),
        );
      }
    }

    step(sim, 400);

    const dots = sim.dots;
    for (let i = 0; i < dots.length; i++) {
      for (let j = i + 1; j < dots.length; j++) {
        const di = dots[i]!;
        const dj = dots[j]!;
        expect(distance(di.pos, dj.pos)).toBeGreaterThanOrEqual(2 - 0.05);
      }
    }
  });
});

describe('Simulation determinism', () => {
  it('produces identical results for two independent runs with the same setup', () => {
    function build(): Simulation {
      const sim = new Simulation();
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(10, 3) }));
      sim.addDot(createDot({ id: 2, side: 'B', pos: vec(1, 0), target: vec(-5, 2) }));
      sim.addDot(createDot({ id: 3, side: 'A', pos: vec(0.5, 0.5), target: vec(4, -4) }));
      return sim;
    }

    const simA = build();
    const simB = build();
    step(simA, 500);
    step(simB, 500);

    for (let i = 0; i < simA.dots.length; i++) {
      expect(simA.dots[i]!.pos.x).toBe(simB.dots[i]!.pos.x);
      expect(simA.dots[i]!.pos.y).toBe(simB.dots[i]!.pos.y);
      expect(simA.dots[i]!.vel.x).toBe(simB.dots[i]!.vel.x);
      expect(simA.dots[i]!.vel.y).toBe(simB.dots[i]!.vel.y);
    }
  });
});

describe('Simulation config accessors (AI / logging perception)', () => {
  it('exposes the configured play-area bounds, and reports none when unbounded', () => {
    expect(new Simulation({ world: { width: 80, height: 40 } }).getBounds()).toEqual({
      width: 80,
      height: 40,
    });
    expect(new Simulation().getBounds()).toBeNull();
  });

  it('returns a copy of the bounds so a caller cannot reach in and mutate sim state', () => {
    const sim = new Simulation({ world: { width: 80, height: 40 } });
    const bounds = sim.getBounds()!;
    bounds.width = 999;
    expect(sim.getBounds()).toEqual({ width: 80, height: 40 });
  });

  it('exposes the configured match time limit (Infinity when none is set)', () => {
    expect(new Simulation({ timeLimit: 120 }).getTimeLimit()).toBe(120);
    expect(new Simulation().getTimeLimit()).toBe(Infinity);
  });

  it('reports a team’s queued respawns: one while a dead dot waits, zero once it returns', () => {
    const sim = new Simulation({
      reinforcementPool: 5,
      respawnDelay: 5,
      spawnA: vec(100, 0),
    });
    // A frail A dot pinned by a nigh-immortal B dot dies in ~0.25s.
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    expect(sim.getPendingRespawns('A')).toBe(0); // nobody has died yet

    step(sim, 60); // A has died and entered the 5s respawn queue
    expect(sim.getPendingRespawns('A')).toBe(1);
    expect(sim.getPendingRespawns('B')).toBe(0); // B lost nobody

    step(sim, 360); // the delay elapses; the reinforcement returns and the queue drains
    expect(sim.getPendingRespawns('A')).toBe(0);
  });
});
