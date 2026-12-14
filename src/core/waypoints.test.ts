import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { Simulation } from './simulation';
import { distance, vec } from './vec2';

const DT = 1 / 60;

describe('waypoint routing', () => {
  it('follows an L-shaped route through the corner then rests at the final waypoint', () => {
    // A route (0,0) → (30,0) → (30,30): the dot must detour through the corner,
    // not cut the diagonal straight to the end.
    const sim = new Simulation();
    const dot = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(30, 0), waypoints: [vec(30, 30)] }),
    );

    let minCornerDist = Infinity;
    for (let i = 0; i < 1200; i++) {
      sim.step(DT);
      minCornerDist = Math.min(minCornerDist, distance(dot.pos, { x: 30, y: 0 }));
    }

    // It passed close to the corner (a straight diagonal would stay ~21 units away)...
    expect(minCornerDist).toBeLessThan(3);
    // ...and came to rest at the final waypoint.
    expect(distance(dot.pos, { x: 30, y: 30 })).toBeLessThan(1);
  });

  it('does not slow down at an intermediate waypoint (a colinear route keeps pace with a direct charge)', () => {
    // Same endpoint (40,0); one dot routes through a colinear intermediate (20,0),
    // the other charges straight. If the intermediate caused deceleration, the
    // routed dot would fall behind.
    const routed = new Simulation();
    const routedDot = routed.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(20, 0), waypoints: [vec(40, 0)] }),
    );
    const direct = new Simulation();
    const directDot = direct.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(40, 0) }),
    );

    // Enough steps to carry both well past the intermediate but short of the
    // final slowdown, so a deceleration at (20,0) would show as a lag.
    for (let i = 0; i < 250; i++) {
      routed.step(DT);
      direct.step(DT);
    }

    // The routed dot is already well past the intermediate...
    expect(routedDot.pos.x).toBeGreaterThan(22);
    // ...and neck-and-neck with the straight charge (no slow-down at the waypoint).
    expect(Math.abs(routedDot.pos.x - directDot.pos.x)).toBeLessThan(0.5);
  });

  it('steps two identical sims bit-identically through a multi-waypoint route', () => {
    function build(): { sim: Simulation; dot: ReturnType<Simulation['addDot']> } {
      const sim = new Simulation();
      const dot = sim.addDot(
        createDot({
          id: 1,
          side: 'A',
          pos: vec(0, 0),
          target: vec(15, 5),
          waypoints: [vec(30, -5), vec(45, 0)],
        }),
      );
      return { sim, dot };
    }

    const a = build();
    const b = build();
    for (let i = 0; i < 800; i++) {
      a.sim.step(DT);
      b.sim.step(DT);
    }

    // The dot actually drained the whole route and rests at the final waypoint
    // (non-trivial), and both runs agree bit-for-bit.
    expect(distance(a.dot.pos, { x: 45, y: 0 })).toBeLessThan(1);
    expect(a.dot.pos.x).toBe(b.dot.pos.x);
    expect(a.dot.pos.y).toBe(b.dot.pos.y);
    expect(a.dot.vel.x).toBe(b.dot.vel.x);
    expect(a.dot.vel.y).toBe(b.dot.vel.y);
  });
});
