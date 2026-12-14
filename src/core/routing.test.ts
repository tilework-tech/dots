import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { Simulation } from './simulation';
import { footprintBoundingRadius } from './footprint';
import { generateLayout } from './terrain';
import { distance, length, vec } from './vec2';
import { applyMoveOrder } from '../input/order';

const DT = 1 / 60;
function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

// A near-solid vertical wall at x=30 (stacked circles) with a gap only at the top
// (free above y≈28). A straight left-to-right drag at the bottom must route up and
// over the wall — the exact "go up and over, not straight into it" scenario.
const WALL = [3, 9, 15, 21].map((y) => ({ pos: vec(30, y), radius: 6 }));

describe('routing: a straight order across a wall with an off-axis gap', () => {
  it('routes the group up and over the wall to the drawn point — none pinned against it', () => {
    const sim = new Simulation({ world: { width: 60, height: 40 }, obstacles: WALL });
    const ys = [8, 11, 14];
    for (let i = 0; i < ys.length; i++) {
      sim.addDot(createDot({ id: i + 1, side: 'A', pos: vec(5, ys[i]!) }));
    }
    // Straight drag across the wall at the bottom; the only gap is far above the line.
    applyMoveOrder(
      sim.dots,
      {
        owner: 'A',
        selection: { kind: 'radius', center: vec(5, 11), radius: 50 },
        path: [vec(5, 11), vec(55, 11)],
      },
      sim.navGrid,
    );

    const maxY = ys.map(() => -Infinity);
    for (let i = 0; i < 6000; i++) {
      sim.step(DT);
      for (let d = 0; d < ys.length; d++) maxY[d] = Math.max(maxY[d]!, sim.dots[d]!.pos.y);
    }

    for (let i = 0; i < ys.length; i++) {
      const dot = sim.dots[i]!;
      expect(dot.arrived).toBe(true);
      expect(distance(dot.pos, vec(55, 11))).toBeLessThan(4);
      // The wall's top circle reaches y≈27; a dot's center must clear y≈28 to pass
      // the gap, so this witnesses that it actually routed up and over.
      expect(maxY[i]).toBeGreaterThan(28);
    }
  });
});

describe('routing: a clear path is followed exactly', () => {
  it('does not detour a dot whose lane is unobstructed', () => {
    const sim = new Simulation({
      world: { width: 60, height: 30 },
      obstacles: [{ pos: vec(30, 5), radius: 6 }], // well below the lane
    });
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(5, 20) }));
    applyMoveOrder(
      sim.dots,
      {
        owner: 'A',
        selection: { kind: 'radius', center: vec(5, 20), radius: 5 },
        path: [vec(5, 20), vec(55, 20)],
      },
      sim.navGrid,
    );

    let maxDev = 0;
    for (let i = 0; i < 2000; i++) {
      sim.step(DT);
      maxDev = Math.max(maxDev, Math.abs(dot.pos.y - 20));
    }

    expect(maxDev).toBeLessThan(1); // stayed straight, no spurious swerve
    expect(distance(dot.pos, vec(55, 20))).toBeLessThan(1);
  });
});

describe('routing: an unreachable destination inside cover', () => {
  it('snaps the slot out of cover and lets the dot settle at rest', () => {
    const sim = new Simulation({
      world: { width: 60, height: 30 },
      obstacles: [{ pos: vec(30, 15), radius: 6 }],
    });
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(5, 15) }));
    applyMoveOrder(
      sim.dots,
      { owner: 'A', selection: { kind: 'all' }, path: [vec(30, 15)] },
      sim.navGrid,
    );

    step(sim, 2500);

    expect(dot.arrived).toBe(true);
    const d = distance(dot.pos, vec(30, 15));
    expect(d).toBeGreaterThan(6); // pushed out to the cover surface
    expect(d).toBeLessThan(9);
    expect(length(dot.vel)).toBeLessThan(0.5); // came to rest, not orbiting
  });
});

describe('routing: a concave pocket', () => {
  it('escapes a cup that opens toward the dot and reaches the far target', () => {
    // A cup opening toward the dot, with clear room to route over the top — a
    // local-minimum trap for reactive steering, but globally reachable.
    const sim = new Simulation({
      world: { width: 48, height: 40 },
      obstacles: [
        { pos: vec(24, 20), radius: 5 }, // back of the cup
        { pos: vec(18, 11), radius: 5 }, // lower lip
        { pos: vec(18, 29), radius: 5 }, // upper lip
      ],
    });
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(2, 20) }));
    applyMoveOrder(
      sim.dots,
      { owner: 'A', selection: { kind: 'all' }, path: [vec(46, 20)] },
      sim.navGrid,
    );

    step(sim, 4000);

    expect(dot.arrived).toBe(true);
    expect(distance(dot.pos, vec(46, 20))).toBeLessThan(3);
  });
});

describe('routing: arbitrary generated maps', () => {
  for (const seed of [1, 42]) {
    it(`routes a dot across a generated layout (seed ${seed})`, () => {
      const layout = generateLayout({ seed });
      const sim = new Simulation({
        world: { width: layout.width, height: layout.height },
        obstacles: layout.obstacles,
        capturePoints: layout.capturePoints,
      });
      const from = layout.capturePoints[0]!.pos;
      const to = layout.capturePoints[layout.capturePoints.length - 1]!.pos;
      const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(from.x, from.y) }));
      applyMoveOrder(
        sim.dots,
        { owner: 'A', selection: { kind: 'all' }, path: [vec(to.x, to.y)] },
        sim.navGrid,
      );

      // The route must never drive the dot into an obstacle on any step.
      let worstClearance = Infinity;
      for (let i = 0; i < 6000; i++) {
        sim.step(DT);
        for (const obs of sim.obstacles) {
          worstClearance = Math.min(
            worstClearance,
            distance(dot.pos, obs.pos) - footprintBoundingRadius(obs.footprint) - dot.radius,
          );
        }
      }

      expect(worstClearance).toBeGreaterThan(-0.05); // no penetration en route
      expect(dot.arrived).toBe(true);
      expect(distance(dot.pos, vec(to.x, to.y))).toBeLessThan(3);
    });
  }
});

describe('routing: determinism', () => {
  it('keeps two identical routed runs bit-identical', () => {
    function build(): Simulation {
      const sim = new Simulation({ world: { width: 60, height: 40 }, obstacles: WALL });
      const ys = [8, 11, 14];
      for (let i = 0; i < ys.length; i++) {
        sim.addDot(createDot({ id: i + 1, side: 'A', pos: vec(5, ys[i]!) }));
      }
      applyMoveOrder(
        sim.dots,
        {
          owner: 'A',
          selection: { kind: 'radius', center: vec(5, 11), radius: 50 },
          path: [vec(5, 11), vec(55, 11)],
        },
        sim.navGrid,
      );
      return sim;
    }

    const s1 = build();
    const s2 = build();
    step(s1, 1500);
    step(s2, 1500);

    for (let i = 0; i < s1.dots.length; i++) {
      expect(s1.dots[i]!.pos.x).toBe(s2.dots[i]!.pos.x);
      expect(s1.dots[i]!.pos.y).toBe(s2.dots[i]!.pos.y);
      expect(s1.dots[i]!.vel.x).toBe(s2.dots[i]!.vel.x);
      expect(s1.dots[i]!.vel.y).toBe(s2.dots[i]!.vel.y);
    }
  });
});
