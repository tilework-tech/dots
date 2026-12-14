/**
 * Guard posts: an entrenched dot that holds its post, closes on any foe that comes
 * within its radius of the post, and walks back once the post is clear — exercised
 * through the public `Simulation` and real move orders only.
 */
import { describe, expect, it } from 'vitest';
import { applyMoveOrder } from '../input/order';
import { createDot, WILD_DOT_MAX_HP } from './dot';
import type { Dot } from './dot';
import { NEUTRAL_SIDE } from './matchdef';
import { Simulation } from './simulation';
import { vec } from './vec2';
import type { Vec2 } from './vec2';

const DT = 1 / 60;
const POST = vec(500, 500);
const RADIUS = 12;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

function guard(id: number, pos: Vec2 = POST, post: Vec2 = POST, radius = RADIUS): Dot {
  return createDot({ id, side: 'B', pos, guard: { post, radius } });
}

function foe(id: number, pos: Vec2): Dot {
  return createDot({ id, side: 'A', pos });
}

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function alive(sim: Simulation, id: number): Dot | undefined {
  return sim.dots.find((d) => d.id === id);
}

function openField(): Simulation {
  return new Simulation({ reinforcementPool: 0, world: { width: 1000, height: 1000 } });
}

/** Step `n` ticks and return the furthest dot `id` strayed from `from` on any tick. */
function furthestOver(sim: Simulation, id: number, from: Vec2, n: number): number {
  let furthest = 0;
  for (let i = 0; i < n; i++) {
    sim.step(DT);
    furthest = Math.max(furthest, dist(alive(sim, id)!.pos, from));
  }
  return furthest;
}

describe('guard posts', () => {
  it('hold the post while a foe paces just out of reach of the ground it guards', () => {
    const sim = openField();
    sim.addDot(guard(1));
    sim.addDot(foe(2, vec(POST.x - RADIUS - 3, POST.y - 8)));
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [2] }, path: [vec(POST.x - RADIUS - 3, POST.y + 8)] });

    expect(furthestOver(sim, 1, POST, 120)).toBeLessThan(0.01);
  });

  it('close on a foe that stands inside the radius and cut it down, then return to the post', () => {
    const sim = openField();
    // Two guards: an even one-on-one trade would not settle inside the window.
    sim.addDot(guard(1, vec(POST.x, POST.y - 2)));
    sim.addDot(guard(2, vec(POST.x, POST.y + 2)));
    sim.addDot(foe(3, vec(POST.x + RADIUS - 2, POST.y)));

    step(sim, 60 * 10);

    expect(alive(sim, 3)).toBeUndefined();
    expect(dist(alive(sim, 1)!.pos, POST)).toBeLessThan(3);
    expect(dist(alive(sim, 2)!.pos, POST)).toBeLessThan(3);
  });

  it('never chase a foe out of the radius, and walk back to the post once it is clear', () => {
    const sim = openField();
    sim.addDot(guard(1));
    sim.addDot(foe(2, vec(POST.x + RADIUS - 4, POST.y)));
    // The foe stops out of reach of the guarded ground, where a guard that chased on would catch it.
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [2] }, path: [vec(POST.x + RADIUS + 7, POST.y)] });

    const furthest = furthestOver(sim, 1, POST, 60 * 10);

    expect(furthest).toBeGreaterThan(2);
    expect(furthest).toBeLessThanOrEqual(RADIUS + 1.5);
    expect(alive(sim, 2)).toBeDefined();
    expect(dist(alive(sim, 1)!.pos, POST)).toBeLessThan(0.5);
  });

  it('go for the intruder nearest the post, not the one nearest the guard', () => {
    const sim = openField();
    const wide = 24;
    sim.addDot(guard(1, vec(POST.x, POST.y - 10), POST, wide));
    sim.addDot(foe(2, vec(POST.x, POST.y - 20)));
    sim.addDot(foe(3, vec(POST.x, POST.y + 12)));

    step(sim, 60 * 3);

    // Past the post: neither the nearer foe to the north nor the post itself held it.
    expect(alive(sim, 1)!.pos.y).toBeGreaterThan(POST.y + 4);
  });

  it('ignore wild animals and neutral civilians', () => {
    const sim = openField();
    sim.addDot(guard(1));
    sim.addDot(createDot({ id: 2, side: 'wild', role: 'civilian', wild: true, maxHp: WILD_DOT_MAX_HP, pos: vec(POST.x + 5, POST.y) }));
    sim.addDot(createDot({ id: 3, side: NEUTRAL_SIDE, role: 'civilian', pos: vec(POST.x - 5, POST.y) }));

    expect(furthestOver(sim, 1, POST, 60)).toBeLessThan(0.01);
  });

  it('take no move orders, even from their own side', () => {
    const sim = openField();
    sim.addDot(guard(1));

    const grabbed = applyMoveOrder(sim.dots, { owner: 'B', selection: { kind: 'all' }, path: [vec(POST.x + 100, POST.y)] });

    expect(grabbed).toBe(0);
    expect(furthestOver(sim, 1, POST, 120)).toBeLessThan(0.01);
  });
});
