import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { Simulation } from './simulation';
import { rectFootprint } from './footprint';
import { distance, vec } from './vec2';
import { applyMoveOrder } from '../input/order';
import { Rng } from './rng';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

describe('Simulation obstacle collision', () => {
  it('pushes an overlapping dot out to the obstacle surface without overlap or overshoot', () => {
    const sim = new Simulation({ obstacles: [{ pos: vec(10, 0), radius: 5 }] });
    // A resting dot (no target) spawned deep inside the obstacle.
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(12, 0) }));

    step(sim, 20);

    const minDist = dot.radius + 5; // 1 + 5 = 6
    const d = distance(dot.pos, vec(10, 0));
    expect(d).toBeGreaterThanOrEqual(minDist - 0.01); // no residual overlap
    expect(d).toBeCloseTo(minDist, 4); // sits exactly on the surface, no overshoot
  });

  it('leaves a dot clear of every obstacle unaffected', () => {
    const sim = new Simulation({
      obstacles: [
        { pos: vec(10, 0), radius: 5 },
        { pos: vec(10, 20), radius: 5 },
      ],
    });
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(30, 0) }));

    step(sim, 20);

    expect(dot.pos.x).toBeCloseTo(30, 6);
    expect(dot.pos.y).toBeCloseTo(0, 6);
  });

  it('routes around an obstacle dead behind its target and still reaches it (no penetration)', () => {
    const obstacle = { pos: vec(15, 15), radius: 5 };
    const sim = new Simulation({ world: { width: 40, height: 30 }, obstacles: [obstacle] });
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(5, 15) }));
    applyMoveOrder(
      sim.dots,
      { owner: 'A', selection: { kind: 'all' }, path: [vec(25, 15)] },
      sim.navGrid,
    );

    const minDist = dot.radius + obstacle.radius; // 6
    let minSeen = Infinity;
    for (let i = 0; i < 800; i++) {
      sim.step(DT);
      minSeen = Math.min(minSeen, distance(dot.pos, obstacle.pos));
    }

    // Never cut through the obstacle on any step ...
    expect(minSeen).toBeGreaterThanOrEqual(minDist - 0.05);
    // ... yet still routed around it to reach the far-side target rather than
    // stalling on the near face.
    expect(distance(dot.pos, vec(25, 15))).toBeLessThan(3);
  });

  it('slides a dot around an obstacle to reach an off-axis target', () => {
    const obstacle = { pos: vec(10, 0), radius: 5 };
    const sim = new Simulation({ obstacles: [obstacle] });
    const dot = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(20, -6) }),
    );

    const minDist = dot.radius + obstacle.radius; // 6
    let minSeen = Infinity;
    for (let i = 0; i < 2000; i++) {
      sim.step(DT);
      minSeen = Math.min(minSeen, distance(dot.pos, obstacle.pos));
    }

    // Never cut through the obstacle ...
    expect(minSeen).toBeGreaterThanOrEqual(minDist - 0.05);
    // ... yet still flanked around it to the far side.
    expect(dot.pos.x).toBeGreaterThan(obstacle.pos.x + obstacle.radius);
  });

  it('exposes configured obstacles without aliasing the caller vector', () => {
    const center = vec(10, 0);
    const sim = new Simulation({ obstacles: [{ pos: center, radius: 5 }] });
    expect(sim.obstacles.length).toBe(1);

    center.x = 999;
    center.y = 999;

    expect(sim.obstacles[0]!.pos.x).toBe(10);
    expect(sim.obstacles[0]!.pos.y).toBe(0);
  });

  it('pushes a dot spawned exactly at an obstacle center out, with no NaN', () => {
    const sim = new Simulation({ obstacles: [{ pos: vec(10, 0), radius: 5 }] });
    // Exactly coincident with the center: the degenerate zero-distance case.
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(10, 0) }));

    step(sim, 20);

    expect(Number.isNaN(dot.pos.x)).toBe(false);
    expect(Number.isNaN(dot.pos.y)).toBe(false);
    // Shoved clear of the obstacle along the fixed fallback axis.
    expect(distance(dot.pos, vec(10, 0))).toBeGreaterThanOrEqual(
      dot.radius + 5 - 0.01,
    );
  });

  it('pushes a dot wedged between two overlapping obstacles clear of both', () => {
    const left = { pos: vec(0, 0), radius: 5 };
    const right = { pos: vec(8, 0), radius: 5 };
    const sim = new Simulation({ obstacles: [left, right] });
    // Just off the symmetric midline so the summed push-out escapes upward
    // instead of the two opposing pushes cancelling exactly.
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(4, 0.5) }));

    step(sim, 40);

    const minDist = dot.radius + 5; // 6
    expect(distance(dot.pos, left.pos)).toBeGreaterThanOrEqual(minDist - 0.05);
    expect(distance(dot.pos, right.pos)).toBeGreaterThanOrEqual(minDist - 0.05);
  });

  it('is deterministic across identical runs through obstacle collision', () => {
    function build(): Simulation {
      const sim = new Simulation({
        obstacles: [{ pos: vec(10, 0), radius: 5 }],
      });
      sim.addDot(
        createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(20, -6) }),
      );
      sim.addDot(
        createDot({ id: 2, side: 'A', pos: vec(0, 2), target: vec(20, 6) }),
      );
      return sim;
    }

    const s1 = build();
    const s2 = build();
    step(s1, 300);
    step(s2, 300);

    // The scenario is non-trivial: a dot was deflected off the straight axis.
    expect(Math.abs(s1.dots[0]!.pos.y)).toBeGreaterThan(0.5);

    for (let i = 0; i < s1.dots.length; i++) {
      expect(s1.dots[i]!.pos.x).toBe(s2.dots[i]!.pos.x);
      expect(s1.dots[i]!.pos.y).toBe(s2.dots[i]!.pos.y);
      expect(s1.dots[i]!.vel.x).toBe(s2.dots[i]!.vel.x);
      expect(s1.dots[i]!.vel.y).toBe(s2.dots[i]!.vel.y);
    }
  });

  it('pushes an overlapping dot out to a rectangular obstacle face without overlap or overshoot', () => {
    // A wide, thin rect (halfWidth 20, halfHeight 4) centered at (10,0): top face at y=4.
    const sim = new Simulation({
      obstacles: [{ pos: vec(10, 0), footprint: rectFootprint(20, 4) }],
    });
    // A resting dot spawned inside the rect, just above center.
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(10, 1) }));

    step(sim, 20);

    // Exits the nearest (top) face and rests exactly at face(4) + dot radius(1) = 5.
    expect(dot.pos.x).toBeCloseTo(10, 4);
    expect(dot.pos.y).toBeCloseTo(5, 4);
  });
});

describe('Simulation obstacle collision on a crowded map', () => {
  it('pushes dots out of a dense obstacle field exactly as it does with no world bounds to index by', () => {
    const rng = new Rng(19);
    const obstacles = Array.from({ length: 220 }, (_, i) => ({
      pos: vec(rng.range(0, 160), rng.range(0, 100)),
      ...(i % 4 === 0
        ? { footprint: rectFootprint(rng.range(0.5, 6), rng.range(0.5, 3), vec(rng.range(-1, 1), rng.range(-1, 1))) }
        : { radius: rng.range(0.5, 7) }),
    }));
    const positions = Array.from({ length: 120 }, () => vec(rng.range(-2, 162), rng.range(-2, 102)));
    const run = (world?: { width: number; height: number }) => {
      const sim = new Simulation({ obstacles, ...(world ? { world } : {}) });
      positions.forEach((pos, i) =>
        sim.addDot(createDot({ id: i + 1, side: i % 2 === 0 ? 'A' : 'B', pos, radius: i % 10 === 0 ? 3 : 1 })),
      );
      step(sim, 30);
      return sim.dots.map((d) => [d.id, d.pos.x, d.pos.y]);
    };

    const scanned = run();
    expect(run({ width: 160, height: 100 })).toEqual(scanned);
    expect(scanned.some(([, x, y], i) => x !== positions[i]!.x || y !== positions[i]!.y)).toBe(true);
  });
});
