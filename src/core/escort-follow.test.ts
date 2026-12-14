/**
 * Escorted characters (a marshal on his cart, couriers): until sent somewhere themselves they
 * keep a little way behind the nearest group of their side's soldiers, stop when it stops and
 * go with it when it marches — exercised through the public `Simulation` and real move orders.
 */
import { describe, expect, it } from 'vitest';
import { applyMoveOrder } from '../input/order';
import { createDot } from './dot';
import type { Dot } from './dot';
import { Simulation } from './simulation';
import { vec } from './vec2';
import type { Vec2 } from './vec2';

const DT = 1 / 60;
const step = (sim: Simulation, seconds: number): void => {
  for (let i = 0; i < Math.round(seconds * 60); i++) sim.step(DT);
};
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const dot = (sim: Simulation, id: number): Dot => sim.dots.find((d) => d.id === id)!;
const order = (sim: Simulation, ids: number[], to: Vec2) => applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids }, path: [to] }, sim.navGrid);

function field(): Simulation {
  return new Simulation({ reinforcementPool: 0, world: { width: 400, height: 300 }, obstacles: [], ruleset: { timers: [], triggers: [] } });
}

/** Six soldiers in a block round `at`, ids `first`..`first + 5`. */
function company(sim: Simulation, first: number, at: Vec2): number[] {
  const ids: number[] = [];
  for (let i = 0; i < 6; i++) {
    const id = first + i;
    sim.addDot(createDot({ id, side: 'A', pos: vec(at.x + (i % 3) * 3 - 3, at.y + Math.floor(i / 3) * 3 - 1.5) }));
    ids.push(id);
  }
  return ids;
}
const escortee = (id: number, pos: Vec2) => createDot({ id, side: 'A', role: 'civilian', pos, follow: 'escort' });
const soldiersOf = (sim: Simulation, ids: number[]): Dot[] => ids.map((id) => dot(sim, id)).filter((d) => d.hp > 0);
const within = (sim: Simulation, ids: number[], p: Vec2, r: number): number => soldiersOf(sim, ids).filter((d) => dist(d.pos, p) <= r).length;

describe('an escorted character', () => {
  it('goes with its escort when the escort is ordered away, keeping behind it and inside its ring', () => {
    const sim = field();
    const escort = company(sim, 1, vec(100, 150));
    sim.addDot(escortee(10, vec(96, 150)));
    step(sim, 1.5);
    order(sim, escort, vec(250, 150));

    for (let t = 0; t < 12; t++) {
      step(sim, 1);
      const hale = dot(sim, 10).pos;
      const rear = Math.min(...soldiersOf(sim, escort).map((d) => d.pos.x));
      expect(hale.x).toBeLessThanOrEqual(rear + 1);
      expect(within(sim, escort, hale, 10)).toBeGreaterThanOrEqual(2);
    }
    step(sim, 6);
    expect(dot(sim, 10).pos.x).toBeGreaterThan(235);
  });

  it('keeps inside the ring of a long strung-out column all the way to where it closes up', () => {
    const sim = field();
    const column: number[] = [];
    for (let i = 0; i < 24; i++) {
      sim.addDot(createDot({ id: 1 + i, side: 'A', pos: vec(40 + i * 3, 150) }));
      column.push(1 + i);
    }
    sim.addDot(escortee(30, vec(36, 150)));
    step(sim, 1.5);
    order(sim, column, vec(300, 150));

    for (let t = 0; t < 50; t++) {
      step(sim, 0.5);
      expect(within(sim, column, dot(sim, 30).pos, 10), `at ${(t + 1) / 2} s`).toBeGreaterThanOrEqual(2);
    }
  });

  it('goes round cover the way its escort goes, not the other way', () => {
    const sim = new Simulation({ reinforcementPool: 0, world: { width: 400, height: 300 }, obstacles: [{ pos: vec(100, 150), radius: 30 }], ruleset: { timers: [], triggers: [] } });
    const escort = company(sim, 1, vec(111, 262));
    sim.addDot(escortee(10, vec(102, 262)));
    step(sim, 1.5);
    order(sim, escort, vec(100, 40));

    for (let t = 0; t < 40; t++) {
      step(sim, 0.5);
      expect(within(sim, escort, dot(sim, 10).pos, 10), `at ${(t + 1) / 2} s`).toBeGreaterThanOrEqual(2);
    }
  });

  it('keeps with a column it starts in the middle of, never left behind it', () => {
    const sim = field();
    const column: number[] = [];
    for (let i = 0; i < 16; i++) {
      sim.addDot(createDot({ id: 1 + i, side: 'A', pos: vec(60 + (i % 8) * 3, 147 + Math.floor(i / 8) * 6) }));
      column.push(1 + i);
    }
    sim.addDot(escortee(20, vec(70, 150)));
    step(sim, 1.5);
    order(sim, column, vec(320, 150));

    for (let t = 0; t < 20; t++) {
      step(sim, 1);
      expect(within(sim, column, dot(sim, 20).pos, 10), `at ${t + 1} s`).toBeGreaterThanOrEqual(2);
    }
  });

  it('falls in behind rather than walking ahead toward the enemy the escort marches on', () => {
    const sim = field();
    const escort = company(sim, 1, vec(100, 150));
    sim.addDot(escortee(10, vec(112, 150)));
    sim.addDot(createDot({ id: 20, side: 'B', pos: vec(330, 150), guard: { post: vec(330, 150), radius: 3 } }));
    step(sim, 1.5);
    order(sim, escort, vec(220, 150));

    step(sim, 4);
    for (let t = 0; t < 6; t++) {
      step(sim, 1);
      const rear = Math.min(...soldiersOf(sim, escort).map((d) => d.pos.x));
      expect(dot(sim, 10).pos.x).toBeLessThanOrEqual(rear + 1);
    }
    expect(dot(sim, 10).pos.x).toBeGreaterThan(180);
  });

  it('sent beside a halted escort, holds there until the escort marches off, then goes with it', () => {
    const sim = field();
    const escort = company(sim, 1, vec(150, 150));
    sim.addDot(escortee(10, vec(130, 150)));
    step(sim, 1.5);
    order(sim, [10], vec(140, 160));
    step(sim, 6);
    const sent = { ...dot(sim, 10).pos };

    step(sim, 3);
    expect(dist(dot(sim, 10).pos, sent)).toBeLessThan(0.5);

    order(sim, escort, vec(300, 150));
    step(sim, 20);
    expect(dist(dot(sim, 10).pos, vec(300, 150))).toBeLessThan(12);
  });

  it.each([200, 206])('sent ahead of its escort, holds where it was sent while the escort closes up round it at x %i', (x) => {
    const sim = field();
    const escort = company(sim, 1, vec(100, 150));
    sim.addDot(escortee(10, vec(96, 150)));
    step(sim, 1.5);
    order(sim, [10], vec(200, 150));
    step(sim, 12);
    const sent = { ...dot(sim, 10).pos };
    order(sim, escort, vec(x, 150));

    let furthest = 0;
    for (let t = 0; t < 16 * 6; t++) {
      step(sim, 1 / 6);
      furthest = Math.max(furthest, dist(dot(sim, 10).pos, sent));
    }

    // Men marching past may shove it a little; it never walks off.
    expect(furthest).toBeLessThan(3);
  });

  it('lets its escort go once the escort has left it far behind, rather than trailing after it alone', () => {
    const sim = field();
    const escort = company(sim, 1, vec(60, 150));
    sim.addDot(createDot({ id: 10, side: 'A', role: 'civilian', pos: vec(56, 150), follow: 'escort', speed: 0.2 }));
    step(sim, 1.5);
    order(sim, escort, vec(380, 150));
    step(sim, 20);

    const left = { ...dot(sim, 10).pos };
    step(sim, 4);

    expect(dist(dot(sim, 10).pos, left)).toBeLessThan(0.5);
    expect(left.x).toBeLessThan(150);
  });

  it('stops when its escort stops, and stays stopped', () => {
    const sim = field();
    const escort = company(sim, 1, vec(100, 150));
    sim.addDot(escortee(10, vec(96, 150)));
    step(sim, 1.5);
    order(sim, escort, vec(180, 150));
    step(sim, 12);

    const settled = { ...dot(sim, 10).pos };
    step(sim, 4);

    expect(dist(dot(sim, 10).pos, settled)).toBeLessThan(0.5);
    expect(dist(dot(sim, 10).pos, vec(180, 150))).toBeLessThan(12);
  });

  it('stays with the main body when a few men peel off from beside it, even the nearest', () => {
    const sim = field();
    company(sim, 1, vec(150, 150));
    sim.addDot(escortee(10, vec(143, 150)));
    step(sim, 1.5);
    order(sim, [1, 4], vec(60, 240));
    order(sim, [2, 3, 5, 6], vec(250, 40));

    step(sim, 16);

    expect(dist(dot(sim, 10).pos, vec(250, 40))).toBeLessThan(12);
  });

  it('stays with the half of an evenly split escort it is nearest', () => {
    const sim = field();
    company(sim, 1, vec(150, 150));
    sim.addDot(escortee(10, vec(143, 150)));
    step(sim, 1.5);
    order(sim, [1, 2, 4], vec(60, 240));
    order(sim, [3, 5, 6], vec(250, 40));

    step(sim, 16);

    expect(dist(dot(sim, 10).pos, vec(60, 240))).toBeLessThan(12);
  });

  it('goes where it is sent and waits there, even while its escort marches elsewhere', () => {
    const sim = field();
    const escort = company(sim, 1, vec(150, 150));
    sim.addDot(escortee(10, vec(146, 150)));
    step(sim, 1.5);
    order(sim, [10], vec(60, 250));
    order(sim, escort, vec(300, 60));

    step(sim, 16);
    const arrived = { ...dot(sim, 10).pos };
    step(sim, 4);

    expect(dist(arrived, vec(60, 250))).toBeLessThan(4);
    expect(dist(dot(sim, 10).pos, arrived)).toBeLessThan(1);
  });

  it('takes up following again once an escort comes to it where it was sent', () => {
    const sim = field();
    const escort = company(sim, 1, vec(150, 150));
    sim.addDot(escortee(10, vec(146, 150)));
    step(sim, 1.5);
    order(sim, [10], vec(60, 250));
    step(sim, 14);
    order(sim, escort, vec(66, 250));
    step(sim, 14);
    order(sim, escort, vec(300, 250));

    step(sim, 30);

    expect(dist(dot(sim, 10).pos, vec(300, 250))).toBeLessThan(12);
  });

  it('stays where it stands among a halted escort until the escort marches off', () => {
    const sim = field();
    company(sim, 1, vec(150, 140));
    company(sim, 11, vec(150, 160));
    sim.addDot(escortee(30, vec(150, 150)));

    step(sim, 4);

    expect(dist(dot(sim, 30).pos, vec(150, 150))).toBeLessThan(0.5);
  });

  it('waits where it is until soldiers of its side come near, then goes with them', () => {
    const sim = field();
    const escort = company(sim, 1, vec(300, 150));
    sim.addDot(escortee(10, vec(80, 150)));

    step(sim, 5);
    expect(dist(dot(sim, 10).pos, vec(80, 150))).toBeLessThan(1);

    order(sim, escort, vec(86, 150));
    step(sim, 24);
    order(sim, escort, vec(200, 250));
    step(sim, 16);

    expect(dist(dot(sim, 10).pos, vec(200, 250))).toBeLessThan(12);
  });

  it.each<[string, (id: number, pos: Vec2, to: Vec2) => Dot, boolean]>([
    ['soldiers', (id, pos, to) => createDot({ id, side: 'A', pos, target: to }), true],
    ['civilians', (id, pos, to) => createDot({ id, side: 'A', role: 'civilian', pos, target: to }), false],
    ['enemy soldiers', (id, pos, to) => createDot({ id, side: 'B', pos, target: to }), false],
    ['guards going back to their post', (id, pos, to) => createDot({ id, side: 'A', pos, guard: { post: to, radius: 2 } }), false],
    ['soldiers on a scripted march', (id, pos, to) => createDot({ id, side: 'A', pos, scripted: true, target: to }), false],
  ])('decides whether to go with a pair of %s walking off from beside it', (_, make, follows) => {
    const sim = field();
    sim.addDot(escortee(10, vec(100, 150)));
    sim.addDot(make(1, vec(104, 150), vec(160, 150)));
    sim.addDot(make(2, vec(104, 153), vec(160, 153)));

    step(sim, 10);

    expect(dot(sim, 10).pos.x > 120).toBe(follows);
  });
});
