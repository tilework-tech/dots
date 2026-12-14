import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import { areaGrab, companiesInRing, companyOf, hitOwnedUnit, lockedUnitsAt, nearestGroup, unorderableUnits } from './hit-unit';
import { Gesture } from './gesture';
import { applyMoveOrder } from './order';

const make = (id: number, x: number) => createDot({ id, side: 'A', pos: { x, y: 10 } });
describe('precise unit dragging', () => {
  it('hits the closest controlled living unit and resolves overlaps consistently', () => {
    const a = make(1, 10), b = make(2, 12);
    const enemy = { ...make(3, 12), owner: 'B' };
    const dead = { ...make(4, 12), hp: 0 };
    expect(hitOwnedUnit([a, b, enemy, dead], 'A', { x: 12, y: 10 })).toEqual({ id: 2, radius: b.radius });
    expect(hitOwnedUnit([b, a], 'A', { x: 11, y: 10 }, 1)?.id).toBe(1);
    expect(hitOwnedUnit([enemy, dead], 'A', { x: 12, y: 10 })).toBeUndefined();
    expect(hitOwnedUnit([a], 'A', { x: 50, y: 10 }, 1)).toBeUndefined();
  });

  it('passes over the player’s own herd, which takes no orders, to the drover beneath', () => {
    const drover = make(1, 11);
    const cow = createDot({ id: 2, side: 'A', role: 'civilian', wild: true, pos: { x: 10, y: 10 } });
    expect(hitOwnedUnit([cow, drover], 'A', { x: 10, y: 10 }, 1)?.id).toBe(1);
    expect(hitOwnedUnit([cow], 'A', { x: 10, y: 10 }, 1)).toBeUndefined();
  });

  it('moves only the pressed unit even if it leaves the grab location before release', () => {
    const dots = [make(1, 10), make(2, 12)];
    const g = new Gesture('A');
    g.handle({ phase: 'down', pos: { x: 10, y: 10 }, time: 0, unit: hitOwnedUnit(dots, 'A', { x: 10, y: 10 }) });
    expect(g.preview(0.1).unitId).toBe(1);
    g.handle({ phase: 'move', pos: { x: 15, y: 10 }, time: 0.1 });
    expect(g.preview(2).unitId).toBe(1); // a long route must not expand selection
    dots[0]!.pos = { x: 30, y: 20 };
    const order = g.handle({ phase: 'up', pos: { x: 60, y: 30 }, time: 2 });
    expect(order!.selection).toEqual({ kind: 'ids', ids: [1] });
    expect(applyMoveOrder(dots, order!)).toBe(1);
    expect(dots[0]!.target).toEqual({ x: 60, y: 30 });
    expect(dots[1]!.target).toBeNull();
  });

  it('expands a held unit grab into a squad, while double tap still selects all', () => {
    const g = new Gesture('A');
    const down = { phase: 'down' as const, pos: { x: 10, y: 10 }, time: 0, unit: { id: 1, radius: 1 } };
    g.handle(down);
    expect(g.preview(0.4).unitId).toBeUndefined();
    g.handle({ phase: 'move', pos: { x: 15, y: 10 }, time: 0.5 });
    expect(g.handle({ phase: 'up', pos: { x: 50, y: 10 }, time: 0.6 })!.selection.kind).toBe('radius');
    g.handle({ ...down, time: 1 });
    expect(g.handle({ phase: 'up', pos: down.pos, time: 1.1 })).toBeNull();
    g.handle({ ...down, time: 1.2 });
    expect(g.preview(1.21).kind).toBe('all');
    expect(g.preview(1.21).unitId).toBeUndefined();
    g.handle({ phase: 'move', pos: { x: 15, y: 10 }, time: 1.25 });
    expect(g.handle({ phase: 'up', pos: { x: 50, y: 10 }, time: 1.3 })!.selection.kind).toBe('all');
  });

  it('cancellation discards the exact unit and the next background drag is a squad grab', () => {
    const g = new Gesture('A');
    g.handle({ phase: 'down', pos: { x: 10, y: 10 }, time: 0, unit: { id: 1, radius: 1 } });
    g.cancel();
    expect(g.handle({ phase: 'up', pos: { x: 50, y: 10 }, time: 0.2 })).toBeNull();
    g.handle({ phase: 'down', pos: { x: 10, y: 10 }, time: 1 });
    expect(g.preview(1.1).unitId).toBeUndefined();
    g.handle({ phase: 'move', pos: { x: 15, y: 10 }, time: 1.1 });
    expect(g.handle({ phase: 'up', pos: { x: 50, y: 10 }, time: 1.2 })!.selection.kind).toBe('radius');
  });
});

describe('units that will not take orders', () => {
  const scripted = (id: number, x: number) => createDot({ id, side: 'A', pos: { x, y: 10 }, scripted: true });

  it('never selects the player’s own scripted or guard unit as a unit to drag', () => {
    const marcher = scripted(1, 10);
    const guard = { ...make(2, 20), guard: { post: { x: 20, y: 10 } } } as ReturnType<typeof make>;
    expect(hitOwnedUnit([marcher], 'A', { x: 10, y: 10 }, 1)).toBeUndefined();
    expect(hitOwnedUnit([guard], 'A', { x: 20, y: 10 }, 1)).toBeUndefined();
  });

  it('finds the player’s own units under a press that will not take orders', () => {
    const marcher = scripted(1, 10);
    const free = make(2, 11);
    const enemy = { ...scripted(3, 10), owner: 'B' };
    expect(lockedUnitsAt([marcher, free, enemy], 'A', { x: 10, y: 10 }, 2).map(d => d.id)).toEqual([1]);
    expect(lockedUnitsAt([free], 'A', { x: 10, y: 10 }, 2)).toHaveLength(0);
  });
});

describe('the player’s units that take no orders', () => {
  it('lists the player’s own living scripted and guard units, not free, enemy, dead or wild ones', () => {
    const marcher = createDot({ id: 1, side: 'A', pos: { x: 10, y: 10 }, scripted: true });
    const guard = { ...make(2, 20), guard: { post: { x: 20, y: 10 } } } as ReturnType<typeof make>;
    const free = make(3, 30);
    const enemy = { ...createDot({ id: 4, side: 'B', pos: { x: 40, y: 10 }, scripted: true }) };
    const dead = { ...createDot({ id: 5, side: 'A', pos: { x: 50, y: 10 }, scripted: true }), hp: 0 };
    const deer = createDot({ id: 6, side: 'A', role: 'civilian', wild: true, pos: { x: 60, y: 10 } });
    expect(unorderableUnits([marcher, guard, free, enemy, dead, deer], 'A').map(d => d.id)).toEqual([1, 2]);
  });
});

describe('the company nearest a press', () => {
  const block = (firstId: number, x0: number, cols: number) =>
    Array.from({ length: cols * 3 }, (_, k) => ({ ...createDot({ id: firstId + k, side: 'A', pos: { x: x0 + (k % cols) * 4, y: 10 + Math.floor(k / cols) * 4 } }), cohesionGroupId: firstId + k }));

  it('is the whole block of spaced dots beside the press, not one dot of it nor the block beyond', () => {
    const near = block(1, 10, 5);
    const far = block(50, 40, 5); // 14 units past the near block's edge
    const company = nearestGroup([...near, ...far], 'A', { x: 6, y: 10 }, 5);
    expect(company?.ids.sort((a, b) => a - b)).toEqual(near.map(d => d.id));
  });

  it('leaves out units that take no orders standing in the block', () => {
    const dots = block(1, 10, 5);
    dots[2] = { ...dots[2]!, guard: { post: { ...dots[2]!.pos } } } as (typeof dots)[number];
    const company = nearestGroup(dots, 'A', { x: 6, y: 10 }, 5);
    expect(company?.ids).not.toContain(dots[2]!.id);
    expect(company?.ids).toHaveLength(14);
  });

  it('is every whole block a ring touches, and nothing when it touches no one', () => {
    const near = block(1, 10, 5);
    const far = block(50, 40, 5);
    const corner = { x: 9, y: 9 };
    expect(companiesInRing([...near, ...far], 'A', corner, 3)?.ids.sort((a, b) => a - b)).toEqual(near.map(d => d.id));
    expect(companiesInRing([...near, ...far], 'A', { x: 0, y: 50 }, 3)).toBeNull();
  });
});

describe('a company on the move or in a fight', () => {
  /** A unit on its way to `to` (it has not arrived), standing at `x`. */
  const marching = (id: number, x: number, to: { x: number; y: number }) =>
    ({ ...createDot({ id, side: 'A', pos: { x, y: 100 } }), cohesionGroupId: id, target: { ...to }, arrived: false });
  /** A unit holding the slot `slot`, though the fight has pushed it to `x`. */
  const holding = (id: number, x: number, slot: { x: number; y: number }) =>
    ({ ...createDot({ id, side: 'A', pos: { x, y: 100 } }), cohesionGroupId: id, target: { ...slot }, arrived: true });

  it('is the whole column when a march strings it out past arm’s length', () => {
    // Ordered together, they gather on neighbouring slots; on the road they are 9 apart.
    const column = Array.from({ length: 8 }, (_, k) => marching(k + 1, 100 - k * 9, { x: 300 + (k % 3) * 2.2, y: 100 + Math.floor(k / 3) * 2.2 }));
    const tail = column[7]!.pos;
    expect(companiesInRing(column, 'A', tail, 1)?.ids).toEqual(column.map(d => d.id));
  });

  it('is the whole column when its route threads round cover to one place', () => {
    // Each unit's next corner differs; where the route ends is what they share.
    const column = Array.from({ length: 5 }, (_, k) => ({
      ...marching(k + 1, 100 - k * 9, { x: 150 + k * 20, y: 60 }),
      waypoints: [{ x: 300 + k * 2.2, y: 100 }],
    }));
    expect(companiesInRing(column, 'A', column[4]!.pos, 1)?.ids).toEqual(column.map(d => d.id));
  });

  it('is the whole block when a fight scatters it off the ground it was told to hold', () => {
    const block = Array.from({ length: 6 }, (_, k) => holding(k + 1, 100 + k * 9, { x: 100 + k * 2.2, y: 100 }));
    expect(companiesInRing(block, 'A', block[0]!.pos, 1)?.ids).toEqual(block.map(d => d.id));
  });

  it('keeps the stragglers still marching with the company that has arrived', () => {
    const arrived = Array.from({ length: 4 }, (_, k) => holding(k + 1, 300 + k * 2.2, { x: 300 + k * 2.2, y: 100 }));
    const stragglers = Array.from({ length: 2 }, (_, k) => marching(k + 10, 270 + k * 3, { x: 300 + (k + 4) * 2.2, y: 100 }));
    expect(companiesInRing([...arrived, ...stragglers], 'A', stragglers[0]!.pos, 1)?.ids).toEqual([...arrived, ...stragglers].map(d => d.id));
  });

  it('keeps apart parties sent to one place while they are far apart on the way', () => {
    const near = Array.from({ length: 3 }, (_, k) => marching(k + 1, 250 + k * 3, { x: 300 + k * 2.2, y: 100 }));
    const far = Array.from({ length: 3 }, (_, k) => marching(k + 10, 100 + k * 3, { x: 300 + (k + 3) * 2.2, y: 100 }));
    expect(companiesInRing([...near, ...far], 'A', far[0]!.pos, 1)?.ids).toEqual(far.map(d => d.id));
  });

  it('keeps apart two companies marching to different places', () => {
    const a = Array.from({ length: 3 }, (_, k) => marching(k + 1, 100 + k * 9, { x: 300, y: 50 + k * 2.2 }));
    const b = Array.from({ length: 3 }, (_, k) => marching(k + 10, 130 + k * 9, { x: 300, y: 150 + k * 2.2 }));
    expect(companiesInRing([...a, ...b], 'A', a[0]!.pos, 1)?.ids).toEqual(a.map(d => d.id));
  });

});

describe('the company a grab was taken from', () => {
  it('is the whole block, from any part of it', () => {
    const block = Array.from({ length: 12 }, (_, k) => createDot({ id: k + 1, side: 'A', pos: { x: 100 + (k % 4) * 4, y: 100 + Math.floor(k / 4) * 4 } }));
    const beyond = createDot({ id: 50, side: 'A', pos: { x: 200, y: 100 } });
    expect(companyOf([...block, beyond], 'A', [1, 2])?.ids).toEqual(block.map(d => d.id));
    expect(companyOf([...block, beyond], 'A', [])).toBeNull();
  });
});

describe('an area grab among civilians', () => {
  const soldier = (id: number, x: number, y = 10) => createDot({ id, side: 'A', pos: { x, y } });
  const refugee = (id: number, x: number, y = 10) => createDot({ id, side: 'A', role: 'civilian', pos: { x, y } });
  // Troops standing among refugees on a mole: one linked block of soldiers and civilians.
  const mole = [soldier(1, 10), refugee(2, 13), soldier(3, 16), refugee(4, 19), soldier(5, 22)];

  it('takes only the soldiers when the press is on a soldier', () => {
    const take = areaGrab(mole, 'A', { x: 10, y: 10 }, 2);
    expect(take.company(companiesInRing(mole, 'A', { x: 16, y: 10 }, 8), [1, 2, 3, 4, 5])?.ids).toEqual([1, 3, 5]);
    expect(take.company(nearestGroup(mole, 'A', { x: 16, y: 14 }, 6), [3])?.ids).toEqual([1, 3, 5]);
  });

  it('re-centres the taken soldiers on themselves', () => {
    const take = areaGrab(mole, 'A', { x: 10, y: 10 }, 2);
    const taken = take.company(companiesInRing(mole, 'A', { x: 16, y: 10 }, 8), [1, 2, 3, 4, 5])!;
    const inside = (d: (typeof mole)[number]) => Math.hypot(d.pos.x - taken.center.x, d.pos.y - taken.center.y) <= taken.radius;
    expect(mole.filter((d) => d.role !== 'civilian').every(inside)).toBe(true);
    expect(taken.center).toEqual({ x: 16, y: 10 });
  });

  it('takes the civilians with their escort when the press starts on a civilian', () => {
    const take = areaGrab(mole, 'A', { x: 13, y: 10 }, 2);
    expect(take.company(companiesInRing(mole, 'A', { x: 16, y: 10 }, 8), [1, 2, 3, 4, 5])?.ids).toEqual([1, 2, 3, 4, 5]);
  });

  it('takes the civilians a full ring caught, not the soldiers linked to them outside it', () => {
    // Refugees at the far end of a mixed block; the ring holds only refugees.
    const line = [soldier(1, 10), soldier(2, 15), refugee(3, 20), refugee(4, 25)];
    const caught = companiesInRing(line, 'A', { x: 25, y: 10 }, 6);
    expect(caught?.ids).toEqual([1, 2, 3, 4]);
    expect(areaGrab(line, 'A', { x: 40, y: 10 }, 2).company(caught, [3, 4])?.ids).toEqual([3, 4]);
  });

  it('takes the civilian a near miss was aimed at', () => {
    expect(areaGrab(mole, 'A', { x: 13, y: 20 }, 2).company(nearestGroup(mole, 'A', { x: 13, y: 20 }, 12), [2])?.ids).toEqual([2, 4]);
  });

  it('takes civilians when a ring holds nothing else', () => {
    const wagons = [soldier(1, 10), refugee(2, 40), refugee(3, 43)];
    const take = areaGrab(wagons, 'A', { x: 30, y: 10 }, 2);
    expect(take.company(companiesInRing(wagons, 'A', { x: 41, y: 10 }, 4), [2, 3])?.ids).toEqual([2, 3]);
  });

  it('leaves a grab of soldiers alone', () => {
    const block = [soldier(1, 10), soldier(2, 13)];
    expect(areaGrab(block, 'A', { x: 10, y: 10 }, 2).company(companiesInRing(block, 'A', { x: 11, y: 10 }, 4), [1, 2])?.ids).toEqual([1, 2]);
  });

  it('grabs nothing when the grab caught nothing', () => {
    expect(areaGrab(mole, 'A', { x: 10, y: 10 }, 2).company(null, [])).toBeNull();
  });

  it('keeps a ring\'s soldiers and drops the civilians among them', () => {
    expect(areaGrab(mole, 'A', { x: 10, y: 10 }, 2).ids([1, 2, 3])).toEqual([1, 3]);
    expect(areaGrab(mole, 'A', { x: 10, y: 10 }, 2).ids([2, 4])).toEqual([2, 4]);
  });
});
