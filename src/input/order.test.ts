import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import type { Dot } from '../core/dot';
import { Simulation } from '../core/simulation';
import { distance, length } from '../core/vec2';
import { applyMoveOrder, ringIds } from './order';
import type { MoveOrder, Selection } from './order';

/** A small A/B mix at known positions so radius selection is easy to reason about. */
function army(): Dot[] {
  return [
    createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 } }),
    createDot({ id: 2, side: 'A', pos: { x: 2, y: 0 } }),
    createDot({ id: 3, side: 'A', pos: { x: 50, y: 0 } }),
    createDot({ id: 4, side: 'B', pos: { x: 1, y: 0 } }),
  ];
}

describe('applyMoveOrder', () => {
  it('orders only the ordering team’s dots inside the ring to the destination', () => {
    const dots = army();
    const order: MoveOrder = {
      owner: 'A',
      selection: { kind: 'radius', center: { x: 0, y: 0 }, radius: 5 },
      path: [{ x: 100, y: 100 }],
    };

    const grabbed = applyMoveOrder(dots, order);

    // Dots 1 and 2 (team A, within radius 5) are ordered; dot 3 (team A, far
    // away) and dot 4 (enemy, inside the ring) are left with no target.
    expect(grabbed).toBe(2);
    // The lead grabbed dot heads to the drawn point; the rest fan out into a
    // formation around it rather than all stacking on the identical point.
    expect(dots[0]!.target).toEqual({ x: 100, y: 100 });
    expect(dots[1]!.target).not.toEqual({ x: 100, y: 100 });
    expect(distance(dots[1]!.target!, { x: 100, y: 100 })).toBeLessThan(5);
    expect(dots[2]!.target).toBeNull();
    expect(dots[3]!.target).toBeNull();
  });

  it('does not grab a dot whose center lies just outside the ring', () => {
    const dots = [createDot({ id: 1, side: 'A', pos: { x: 6, y: 0 } })];
    const order: MoveOrder = {
      owner: 'A',
      selection: { kind: 'radius', center: { x: 0, y: 0 }, radius: 5 },
      path: [{ x: 10, y: 10 }],
    };

    expect(applyMoveOrder(dots, order)).toBe(0);
    expect(dots[0]!.target).toBeNull();
  });

  it('includes a dot whose center lies exactly on the ring boundary', () => {
    const dots = [createDot({ id: 1, side: 'A', pos: { x: 5, y: 0 } })];
    const order: MoveOrder = {
      owner: 'A',
      selection: { kind: 'radius', center: { x: 0, y: 0 }, radius: 5 },
      path: [{ x: 9, y: 9 }],
    };

    // A dot exactly at the radius is grabbed (inclusive boundary) and sent to
    // the drawn point.
    expect(applyMoveOrder(dots, order)).toBe(1);
    expect(dots[0]!.target).toEqual({ x: 9, y: 9 });
  });

  it('an “all” selection orders every friendly dot regardless of position', () => {
    const dots = army();
    const order: MoveOrder = {
      owner: 'A',
      selection: { kind: 'all' },
      path: [{ x: 7, y: 8 }],
    };

    const grabbed = applyMoveOrder(dots, order);

    // All three team-A dots (including the far one), none of team B.
    expect(grabbed).toBe(3);
    // Grabbed dots fan into a formation clustered around the destination.
    expect(distance(dots[2]!.target!, { x: 7, y: 8 })).toBeLessThan(5);
    expect(dots[3]!.target).toBeNull();
  });

  it.each<Selection>([
    { kind: 'radius', center: { x: 0, y: 0 }, radius: 5 },
    { kind: 'all' },
    { kind: 'ids', ids: [1] },
  ])('walks a $kind-grabbed dot round the bend of its drawn stroke, then to the final point', (selection) => {
    // The stroke began at (10,0), turned at (10,10) and ended at (20,10): the dot
    // heads for the bend first, then the end. Where the stroke began is not a stop.
    const dots = [createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 } })];
    const order: MoveOrder = {
      owner: 'A',
      selection,
      path: [
        { x: 10, y: 0 },
        { x: 10, y: 10 },
        { x: 20, y: 10 },
      ],
    };

    applyMoveOrder(dots, order);

    expect(dots[0]!.target).toEqual({ x: 10, y: 10 });
    expect(dots[0]!.waypoints).toEqual([{ x: 20, y: 10 }]);
  });

  it('treats a hand-jittered, roughly straight stroke as a straight charge', () => {
    const dots = [createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 } })];
    applyMoveOrder(dots, {
      owner: 'A',
      selection: { kind: 'all' },
      path: [{ x: 0, y: 0 }, { x: 10, y: 1.5 }, { x: 20, y: -1 }, { x: 30, y: 0 }],
    });

    expect(dots[0]!.target).toEqual({ x: 30, y: 0 });
    expect(dots[0]!.waypoints).toEqual([]);
  });

  it('sends a radius-grabbed group to the drawn point, however spread out it was', () => {
    // Like grab-all, a ring grab is "go there": dots spread 30 apart across the
    // ring all head for slots packed around the release point, not for their
    // own offsets from the ring's centre.
    const dots = [
      createDot({ id: 1, side: 'A', pos: { x: -15, y: 0 } }),
      createDot({ id: 2, side: 'A', pos: { x: 15, y: 0 } }),
      createDot({ id: 3, side: 'A', pos: { x: 0, y: 15 } }),
    ];
    const destination = { x: 0, y: 60 };
    const order: MoveOrder = {
      owner: 'A',
      selection: { kind: 'radius', center: { x: 0, y: 0 }, radius: 20 },
      path: [{ x: 0, y: 0 }, destination],
    };

    applyMoveOrder(dots, order);

    for (const d of dots) {
      expect(d.waypoints).toEqual([]);
      expect(distance(d.target!, destination)).toBeLessThan(5);
    }
    for (let i = 0; i < dots.length; i++) {
      for (let j = i + 1; j < dots.length; j++) {
        expect(distance(dots[i]!.target!, dots[j]!.target!)).toBeGreaterThan(1);
      }
    }
  });

  it('copies the drawn path so later mutation of the order cannot re-route dots', () => {
    const dots = [createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 } })];
    const order: MoveOrder = {
      owner: 'A',
      selection: { kind: 'all' },
      path: [
        { x: 10, y: 0 },
        { x: 20, y: 5 },
      ],
    };

    applyMoveOrder(dots, order);
    // Mutate the order's route in place after applying it.
    order.path[0]!.x = 999;
    order.path[1]!.y = 999;
    order.path.push({ x: -1, y: -1 });

    // Grab-all charges to the (copied) final point; the mutation does not reach it.
    expect(dots[0]!.target).toEqual({ x: 20, y: 5 });
    expect(dots[0]!.waypoints).toEqual([]);
  });

  it('replaces a stale route when a dot is re-grabbed by a new order', () => {
    // A dot already mid-route (a queued waypoint) is grabbed by a fresh order:
    // its old route must be discarded, not appended to, or a phantom detour lingers.
    const dot = createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, target: { x: 5, y: 5 }, waypoints: [{ x: 9, y: 9 }] });
    const order: MoveOrder = {
      owner: 'A',
      selection: { kind: 'all' },
      path: [{ x: 100, y: 0 }],
    };

    applyMoveOrder([dot], order);

    expect(dot.target).toEqual({ x: 100, y: 0 });
    expect(dot.waypoints).toEqual([]);
  });

  it('leaves un-grabbed dots holding their prior orders', () => {
    // The spec's two-prong control: send one prong, then grab-and-send a second
    // while the first keeps marching. A dot outside the ring must retain the
    // target it was already given, not be cleared or redirected.
    const marching = createDot({ id: 1, side: 'A', pos: { x: 50, y: 0 }, target: { x: 90, y: 5 } });
    const inRing = createDot({ id: 2, side: 'A', pos: { x: 0, y: 0 } });
    const dots = [marching, inRing];
    const order: MoveOrder = {
      owner: 'A',
      selection: { kind: 'radius', center: { x: 0, y: 0 }, radius: 5 },
      path: [{ x: 100, y: 100 }],
    };

    const grabbed = applyMoveOrder(dots, order);

    expect(grabbed).toBe(1);
    expect(inRing.target).toEqual({ x: 100, y: 100 });
    // The out-of-ring prong keeps its original heading, untouched by the order.
    expect(marching.target).toEqual({ x: 90, y: 5 });
  });

  it('does not order a dead dot', () => {
    const dots = [createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, hp: 0 })];
    const order: MoveOrder = {
      owner: 'A',
      selection: { kind: 'all' },
      path: [{ x: 10, y: 10 }],
    };

    expect(applyMoveOrder(dots, order)).toBe(0);
    expect(dots[0]!.target).toBeNull();
  });
});

describe('applyMoveOrder ids selection', () => {
  it('grabs exactly the named living own-team dots, ignoring the unnamed, dead, enemy, and unknown', () => {
    const dots = [
      createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 } }),
      createDot({ id: 2, side: 'A', pos: { x: 2, y: 0 } }), // living A, not named
      createDot({ id: 3, side: 'A', pos: { x: 50, y: 0 } }),
      createDot({ id: 4, side: 'B', pos: { x: 1, y: 0 } }), // enemy, named
      createDot({ id: 5, side: 'A', pos: { x: 4, y: 0 }, hp: 0 }), // dead A, named
    ];
    const order: MoveOrder = {
      owner: 'A',
      selection: { kind: 'ids', ids: [1, 3, 4, 5, 99] },
      path: [{ x: 100, y: 100 }],
    };

    const grabbed = applyMoveOrder(dots, order);

    // Only the living, own-team, explicitly-named dots (1 and 3) are grabbed.
    expect(grabbed).toBe(2);
    expect(dots[0]!.target).not.toBeNull(); // id 1
    expect(dots[2]!.target).not.toBeNull(); // id 3
    expect(dots[1]!.target).toBeNull(); // id 2 not named
    expect(dots[3]!.target).toBeNull(); // id 4 enemy
    expect(dots[4]!.target).toBeNull(); // id 5 dead
  });

  it('converges every grabbed dot onto a slot ringing the destination — none routed past it', () => {
    // The "runs past the last point" regression: an ids order gathers its dots
    // onto the destination (each to its own slot), it does NOT rigidly translate
    // the group so trailing dots overshoot. However far apart the dots start,
    // every target lands in a tight disc around the drawn point.
    const dots = [
      createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 } }),
      createDot({ id: 2, side: 'A', pos: { x: 40, y: 0 } }),
      createDot({ id: 3, side: 'A', pos: { x: 80, y: 0 } }),
    ];
    const dest = { x: 40, y: 0 };
    const order: MoveOrder = { owner: 'A', selection: { kind: 'ids', ids: [1, 2, 3] }, path: [dest] };

    applyMoveOrder(dots, order);

    for (const d of dots) {
      expect(d.waypoints).toEqual([]); // converge discards the stroke — a straight charge to the slot
      expect(distance(d.target!, dest)).toBeLessThan(5); // clustered on the point, never beyond it
    }
    // Distinct slots: no two dots share the same destination.
    expect(dots[0]!.target).not.toEqual(dots[1]!.target);
    expect(dots[1]!.target).not.toEqual(dots[2]!.target);
  });

  it('fills a partial formation ring on the side facing the destination, whichever way the group comes from', () => {
    // Twelve dots fill a full inner ring plus three outer-ring slots. Those extra slots
    // must lead the formation toward its destination for either approach, so a group
    // marching east and a group marching west present the same front — not one with
    // its spare dots in front and the other with them trailing.
    function slotsFor(startX: number, dest: { x: number; y: number }): number[] {
      const dots = Array.from({ length: 12 }, (_, i) =>
        createDot({ id: i + 1, side: 'A', pos: { x: startX + (i % 4) * 2.2, y: Math.floor(i / 4) * 2.2 } }),
      );
      applyMoveOrder(dots, { owner: 'A', selection: { kind: 'ids', ids: dots.map((d) => d.id) }, path: [dest] });
      return dots.map((d) => Math.round((d.target!.x - dest.x) * 1e6) / 1e6);
    }

    const east = slotsFor(0, { x: 60, y: 0 });
    const west = slotsFor(120, { x: 60, y: 0 });

    const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    expect(mean(east)).toBeGreaterThan(0.5); // the spare slots lie ahead, toward +x
    expect(mean(west)).toBeLessThan(-0.5); // ...and ahead toward -x for the westbound group
    expect(east.map((x) => 0 - x).sort((a, b) => a - b)).toEqual(west.sort((a, b) => a - b)); // mirror images
  });

  it('threads ids-grabbed dots around a wall via the nav grid', () => {
    // A near-solid vertical wall with a gap only up high; an ids order at the
    // bottom must route up and over, exactly like the other selection kinds.
    const wall = [3, 9, 15, 21].map((y) => ({ pos: { x: 30, y }, radius: 6 }));
    const sim = new Simulation({ world: { width: 60, height: 40 }, obstacles: wall });
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 5, y: 8 } }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: { x: 5, y: 14 } }));

    applyMoveOrder(
      sim.dots,
      { owner: 'A', selection: { kind: 'ids', ids: [1, 2] }, path: [{ x: 55, y: 11 }] },
      sim.navGrid,
    );

    const maxY = [-Infinity, -Infinity];
    for (let i = 0; i < 6000; i++) {
      sim.step(1 / 60);
      for (let d = 0; d < 2; d++) maxY[d] = Math.max(maxY[d]!, sim.dots[d]!.pos.y);
    }

    for (let d = 0; d < 2; d++) {
      expect(sim.dots[d]!.arrived).toBe(true);
      expect(distance(sim.dots[d]!.pos, { x: 55, y: 11 })).toBeLessThan(4); // reached the far side
      expect(maxY[d]).toBeGreaterThan(28); // went up and over the wall, not into it
    }
  });
});

describe('applyMoveOrder formation spread', () => {
  const DT = 1 / 60;
  function step(sim: Simulation, n: number): void {
    for (let i = 0; i < n; i++) sim.step(DT);
  }

  it('settles a commanded group into a spread formation at rest, not an orbiting pile', () => {
    const sim = new Simulation();
    // Nine dots clustered near the origin, ordered as one group to a single far point.
    for (let i = 0; i < 9; i++) {
      sim.addDot(createDot({ id: i + 1, side: 'A', pos: { x: i % 3, y: Math.floor(i / 3) } }));
    }
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [{ x: 40, y: 0 }] });

    step(sim, 1500);

    // Every dot has come to rest — no perpetual orbit/jitter around a shared point
    // (which is what all nine sharing one identical target produces).
    for (const d of sim.dots) expect(length(d.vel)).toBeLessThan(0.1);
    // No two dots are stacked: they spread into a formation ~a diameter apart.
    for (let i = 0; i < sim.dots.length; i++) {
      for (let j = i + 1; j < sim.dots.length; j++) {
        expect(distance(sim.dots[i]!.pos, sim.dots[j]!.pos)).toBeGreaterThan(1.5);
      }
    }
    // ...but the whole formation is clustered around the drawn destination.
    for (const d of sim.dots) expect(distance(d.pos, { x: 40, y: 0 })).toBeLessThan(6);
  });

  it('spreads the group deterministically (identical layout across two runs)', () => {
    function build(): Simulation {
      const sim = new Simulation();
      for (let i = 0; i < 7; i++) {
        sim.addDot(createDot({ id: i + 1, side: 'A', pos: { x: i, y: 0 } }));
      }
      applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [{ x: 25, y: 5 }] });
      return sim;
    }

    const a = build();
    const b = build();
    step(a, 600);
    step(b, 600);

    for (let i = 0; i < a.dots.length; i++) {
      expect(a.dots[i]!.pos.x).toBe(b.dots[i]!.pos.x);
      expect(a.dots[i]!.pos.y).toBe(b.dots[i]!.pos.y);
    }
  });
});

describe('applyMoveOrder eligibility keys on owner, not side', () => {
  it('grabs the ordering participant’s own dots, leaving a same-side ally’s dots alone', () => {
    // Two dots on the SAME side 'A' but controlled by different participants.
    const mine = createDot({ id: 1, side: 'A', owner: 'p1', pos: { x: 0, y: 0 } });
    const ally = createDot({ id: 2, side: 'A', owner: 'p2', pos: { x: 1, y: 0 } });
    const order: MoveOrder = { owner: 'p1', selection: { kind: 'all' }, path: [{ x: 10, y: 10 }] };

    const grabbed = applyMoveOrder([mine, ally], order);

    // Only p1's dot is routed; the same-side dot owned by p2 is untouched.
    expect(grabbed).toBe(1);
    expect(mine.target).not.toBeNull();
    expect(ally.target).toBeNull();
  });
});

describe('ringIds', () => {
  it('names the dots a ring would grab: the owner’s living, free dots in it, boundary included', () => {
    const dots = [
      createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 } }),
      createDot({ id: 2, side: 'A', pos: { x: 5, y: 0 } }),
      createDot({ id: 3, side: 'A', pos: { x: 6, y: 0 } }),
      createDot({ id: 4, side: 'B', pos: { x: 1, y: 0 } }),
      { ...createDot({ id: 5, side: 'A', pos: { x: 1, y: 1 } }), hp: 0 },
      createDot({ id: 6, side: 'A', pos: { x: 0, y: 1 }, scripted: true }),
      createDot({ id: 7, side: 'A', pos: { x: 1, y: 0 }, guard: { post: { x: 1, y: 0 }, radius: 4 } }),
      createDot({ id: 8, side: 'A', owner: 'p2', pos: { x: 1, y: 0 } }),
    ];

    expect(ringIds(dots, 'A', { x: 0, y: 0 }, 5)).toEqual([1, 2]);
  });
});
