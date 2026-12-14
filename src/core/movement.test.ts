/**
 * Behavioral tests for grouped dot movement: gathering at the drawn point
 * (radius grab and grab-all), obstacle rounding, and lockstep
 * determinism. These drive the real `Simulation` + `applyMoveOrder` and assert
 * only on resulting dot *positions* after stepping — the interior (how a route is
 * followed, how an obstacle is avoided) is a black box.
 */

import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import type { Dot } from './dot';
import { Simulation } from './simulation';
import { distance, vec } from './vec2';
import { applyMoveOrder } from '../input/order';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

function byId(sim: Simulation, id: number): Dot {
  const d = sim.dots.find((x) => x.id === id);
  if (d === undefined) throw new Error(`no dot ${id}`);
  return d;
}

describe('radius-grab movement', () => {
  it('gathers a spread-out ring of dots at the drawn point', () => {
    // Four dots at the corners of a 16×16 square, grabbed by a ring and sent 40
    // up: they go to the point, not to their own corners shifted 40 up.
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(-8, -8) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(8, -8) }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(-8, 8) }));
    sim.addDot(createDot({ id: 4, side: 'A', pos: vec(8, 8) }));
    const destination = vec(0, 40);

    applyMoveOrder(sim.dots, {
      owner: 'A',
      selection: { kind: 'radius', center: vec(0, 0), radius: 20 },
      path: [vec(0, 0), destination],
    });

    step(sim, 900);

    for (const d of sim.dots) expect(distance(d.pos, destination)).toBeLessThan(4);
    for (let i = 0; i < sim.dots.length; i++) {
      for (let j = i + 1; j < sim.dots.length; j++) {
        expect(distance(sim.dots[i]!.pos, sim.dots[j]!.pos)).toBeGreaterThan(1.5);
      }
    }
  });
});

describe('grab-all converge movement', () => {
  it('sends dots straight to the final drawn point along a hand-jittered, roughly straight stroke', () => {
    // A cluster of ten dots, double-tap-grabbed and routed along a stroke that
    // wobbles a couple of units either side of y=0 before ending at (60,0). The
    // wobble is not a bend, so the group should hug the straight line y≈0.
    const sim = new Simulation();
    for (let i = 0; i < 10; i++) {
      sim.addDot(createDot({ id: i + 1, side: 'A', pos: vec((i % 5) * 2, Math.floor(i / 5) * 2) }));
    }
    const endpoint = vec(60, 0);

    applyMoveOrder(sim.dots, {
      owner: 'A',
      selection: { kind: 'all' },
      path: [vec(0, 0), vec(15, 2), vec(30, -2), vec(45, 1.5), endpoint],
    });

    let maxExcursion = 0;
    for (let i = 0; i < 1500; i++) {
      sim.step(DT);
      for (const d of sim.dots) maxExcursion = Math.max(maxExcursion, Math.abs(d.pos.y));
    }

    // The group went straight (any excursion is just the destination grid's own spread).
    expect(maxExcursion).toBeLessThan(10);
    // ...and every dot gathered at the destination on distinct slots.
    for (const d of sim.dots) expect(distance(d.pos, endpoint)).toBeLessThan(8);
    for (let i = 0; i < sim.dots.length; i++) {
      for (let j = i + 1; j < sim.dots.length; j++) {
        expect(distance(sim.dots[i]!.pos, sim.dots[j]!.pos)).toBeGreaterThan(1.5);
      }
    }
  });
});

describe('obstacle rounding', () => {
  it('gets a whole ring-grabbed group past an obstacle to the drawn point', () => {
    // Three dots in a column sent straight across, with a circle squarely
    // between them and the destination.
    const sim = new Simulation({
      world: { width: 50, height: 40 },
      obstacles: [{ pos: vec(25, 20), radius: 6 }],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(5, 16) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(5, 20) }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(5, 24) }));

    applyMoveOrder(
      sim.dots,
      {
        owner: 'A',
        selection: { kind: 'radius', center: vec(5, 20), radius: 20 },
        path: [vec(5, 20), vec(45, 20)],
      },
      sim.navGrid,
    );

    step(sim, 1500);

    // Every dot got round the obstacle and gathered at the destination.
    for (const id of [1, 2, 3]) expect(distance(byId(sim, id).pos, vec(45, 20))).toBeLessThan(4);
  });
});

describe('movement determinism', () => {
  it('steps two identical grouped-move sims bit-for-bit the same, with an obstacle in play', () => {
    function build(): Simulation {
      const sim = new Simulation({ obstacles: [{ pos: vec(25, 1), radius: 6 }] });
      for (let i = 0; i < 6; i++) {
        sim.addDot(createDot({ id: i + 1, side: 'A', pos: vec((i % 3) * 3, Math.floor(i / 3) * 3) }));
      }
      applyMoveOrder(sim.dots, {
        owner: 'A',
        selection: { kind: 'radius', center: vec(3, 1.5), radius: 30 },
        path: [vec(3, 1.5), vec(50, 1.5)],
      });
      return sim;
    }

    const a = build();
    const b = build();
    step(a, 800);
    step(b, 800);

    for (let i = 0; i < a.dots.length; i++) {
      expect(a.dots[i]!.pos.x).toBe(b.dots[i]!.pos.x);
      expect(a.dots[i]!.pos.y).toBe(b.dots[i]!.pos.y);
      expect(a.dots[i]!.vel.x).toBe(b.dots[i]!.vel.x);
      expect(a.dots[i]!.vel.y).toBe(b.dots[i]!.vel.y);
    }
  });
});

describe('whole-army pace', () => {
  /** The furthest any two of `ids` stand apart. */
  function spread(sim: Simulation, ids: number[]): number {
    let worst = 0;
    for (const a of ids) for (const b of ids) worst = Math.max(worst, distance(byId(sim, a).pos, byId(sim, b).pos));
    return worst;
  }

  function army(): Simulation {
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), role: 'civilian', wounded: true }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(0, 3) }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(0, -3) }));
    return sim;
  }

  it('marches a whole-army order at the slowest member’s pace, so a wounded litter is not left behind', () => {
    const sim = army();
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [vec(120, 0)] });
    step(sim, 240);
    expect(byId(sim, 2).pos.x - byId(sim, 1).pos.x).toBeLessThan(4);
    expect(byId(sim, 3).pos.x - byId(sim, 1).pos.x).toBeLessThan(4);
    expect(spread(sim, [1, 2, 3])).toBeLessThan(8);
  });

  it('leaves a ring or picked order at each dot’s own pace', () => {
    const sim = army();
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [1, 2, 3] }, path: [vec(120, 0)] });
    step(sim, 240);
    expect(byId(sim, 2).pos.x - byId(sim, 1).pos.x).toBeGreaterThan(10);
  });

  it('frees the escort to its own pace once the whole army has arrived', () => {
    const sim = army();
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [vec(20, 0)] });
    step(sim, 900);
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [1] }, path: [vec(20, 60)] });
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [2] }, path: [vec(20, 60)] });
    const before = byId(sim, 2).pos.y;
    step(sim, 60);
    const fullPace = byId(sim, 2).pos.y - before;
    expect(fullPace).toBeGreaterThan(5);
    const sim2 = new Simulation();
    sim2.addDot(createDot({ id: 9, side: 'A', pos: vec(20, 0) }));
    applyMoveOrder(sim2.dots, { owner: 'A', selection: { kind: 'all' }, path: [vec(20, 60)] });
    step(sim2, 60);
    expect(fullPace).toBeGreaterThan(byId(sim2, 9).pos.y * 0.8);
  });
});
