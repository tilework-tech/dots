/**
 * Guards that call for help: with a side's `guardAlert` on, a guard with a foe on its own
 * ground is alerted and calls the guards of its side posted within the alert radius of its
 * post; each comes off its post to fight, following a foe a little way past its ground,
 * and walks home once the alert lapses — exercised through the public `Simulation` and
 * real move orders only.
 */
import { describe, expect, it } from 'vitest';
import { applyMoveOrder } from '../input/order';
import { createDot } from './dot';
import type { Dot } from './dot';
import type { SideId } from './matchdef';
import { Simulation } from './simulation';
import type { SimulationOptions } from './simulation';
import { vec } from './vec2';
import type { Vec2 } from './vec2';

const DT = 1 / 60;
const RADIUS = 6;
const ALERT = { side: 'B' as SideId, radius: 16, chase: 8 };

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const dot = (sim: Simulation, id: number): Dot | undefined => sim.dots.find((d) => d.id === id);

function field(over: Partial<SimulationOptions> = {}): Simulation {
  return new Simulation({ reinforcementPool: 0, world: { width: 300, height: 200 }, ...over });
}

function guard(sim: Simulation, id: number, post: Vec2, side: SideId = 'B', role: 'combatant' | 'civilian' = 'combatant'): void {
  sim.addDot(createDot({ id, side, pos: post, role, guard: { post, radius: RADIUS } }));
}

/** A foe standing at `pos`, sent on to `to` when given. */
function foe(sim: Simulation, id: number, pos: Vec2, to?: Vec2, side: SideId = 'A'): void {
  sim.addDot(createDot({ id, side, pos }));
  if (to !== undefined) applyMoveOrder(sim.dots, { owner: side, selection: { kind: 'ids', ids: [id] }, path: [to] }, sim.navGrid);
}

/** Step `n` ticks and return the furthest dot `id` strayed from `from` on any tick. */
function furthestOver(sim: Simulation, id: number, from: Vec2, n: number): number {
  let furthest = 0;
  for (let i = 0; i < n; i++) {
    sim.step(DT);
    const d = dot(sim, id);
    if (d !== undefined) furthest = Math.max(furthest, dist(d.pos, from));
  }
  return furthest;
}

const P1 = vec(100, 100);
const P2 = vec(112, 100);

describe('guards that call for help', () => {
  it('stand on their own posts while another guard fights, without the alert', () => {
    const sim = field();
    guard(sim, 1, P1);
    guard(sim, 2, P2);
    foe(sim, 3, vec(P1.x + 1, P1.y));

    expect(furthestOver(sim, 2, P2, 60)).toBeLessThan(0.01);
  });

  it('come off their posts to fight a foe on a nearby guard’s ground', () => {
    const sim = field({ guardAlert: ALERT });
    guard(sim, 1, P1);
    guard(sim, 2, P2);
    foe(sim, 3, vec(P1.x + 1, P1.y));

    step(sim, 60);

    expect(dist(dot(sim, 2)!.pos, P2)).toBeGreaterThan(3);
    expect(dot(sim, 2)!.pos.x).toBeLessThan(P2.x);
  });

  it('are not called from beyond the alert radius', () => {
    const sim = field({ guardAlert: { ...ALERT, chase: 11 } });
    guard(sim, 1, P1);
    const far = vec(P1.x + 21, P1.y);
    guard(sim, 2, far);
    // On the first guard's ground, and within the far guard's chase, but not on its ground.
    foe(sim, 3, vec(P1.x + 5, P1.y));

    expect(furthestOver(sim, 2, far, 60)).toBeLessThan(0.5);
  });

  it('pass no call on: a guard called to help does not call the guards about it', () => {
    const sim = field({ guardAlert: { ...ALERT, chase: 14 } });
    const p2 = vec(P1.x + 2, P1.y + 12);
    const p3 = vec(P1.x + 8, P1.y + 16);
    guard(sim, 1, P1);
    guard(sim, 2, p2);
    guard(sim, 3, p3);
    // The third guard is beyond the first one's call, within the second one's, and could reach the
    // foe; the second never has the foe on its own ground, so only a passed-on call could move the third.
    foe(sim, 4, vec(P1.x + 5, P1.y));

    expect(furthestOver(sim, 3, p3, 60)).toBeLessThan(0.5);
    expect(dist(dot(sim, 2)!.pos, p2)).toBeGreaterThan(1);
  });

  it('follow a foe that backs off their ground, but no further than the chase', () => {
    const sim = field({ guardAlert: ALERT });
    guard(sim, 1, P1);
    foe(sim, 2, vec(P1.x + 4, P1.y), vec(P1.x + 60, P1.y));

    const furthest = furthestOver(sim, 1, P1, 60 * 5);

    expect(furthest).toBeGreaterThan(RADIUS + 1);
    expect(furthest).toBeLessThanOrEqual(RADIUS + ALERT.chase + 0.5);
  });

  it('walk home once the foe is gone, never jumping back', () => {
    const sim = field({ guardAlert: ALERT });
    guard(sim, 1, P1);
    foe(sim, 2, vec(P1.x + 4, P1.y), vec(P1.x + 80, P1.y));

    let last = dot(sim, 1)!.pos;
    let biggestStep = 0;
    let furthest = 0;
    for (let i = 0; i < 60 * 12; i++) {
      sim.step(DT);
      const now = dot(sim, 1)!.pos;
      biggestStep = Math.max(biggestStep, dist(now, last));
      furthest = Math.max(furthest, dist(now, P1));
      last = now;
    }

    expect(furthest).toBeGreaterThan(RADIUS + 1);
    expect(biggestStep).toBeLessThan(0.5);
    expect(dist(dot(sim, 1)!.pos, P1)).toBeLessThan(1);
  });

  it('leave the other side’s guards as they were', () => {
    const sim = field({ guardAlert: ALERT });
    guard(sim, 1, P1, 'A');
    guard(sim, 2, P2, 'A');
    foe(sim, 3, vec(P1.x + 1, P1.y), undefined, 'B');

    expect(furthestOver(sim, 2, P2, 60)).toBeLessThan(0.01);
  });

  it('leave a dug-in civilian on its post', () => {
    const sim = field({ guardAlert: ALERT });
    guard(sim, 1, P1);
    guard(sim, 2, P2, 'B', 'civilian');
    foe(sim, 3, vec(P1.x + 1, P1.y));

    expect(furthestOver(sim, 2, P2, 60)).toBeLessThan(0.01);
  });

  it('are never called by a dug-in civilian', () => {
    const sim = field({ guardAlert: ALERT });
    guard(sim, 1, P1, 'B', 'civilian');
    guard(sim, 2, P2);
    foe(sim, 3, vec(P1.x + 1, P1.y));

    expect(furthestOver(sim, 2, P2, 60)).toBeLessThan(0.01);
  });

  it('do not go for a foe past their ground that cover hides from them', () => {
    const sim = field({ guardAlert: ALERT, obstacles: [{ pos: vec(P1.x + 6, P1.y), radius: 2 }] });
    guard(sim, 1, P1);
    guard(sim, 2, P2);
    foe(sim, 3, vec(P1.x + 1, P1.y));

    expect(furthestOver(sim, 2, P2, 60)).toBeLessThan(0.5);
  });

  it('play out the same way every time', () => {
    const run = (): Vec2[] => {
      const sim = field({ guardAlert: ALERT });
      guard(sim, 1, P1);
      guard(sim, 2, P2);
      guard(sim, 3, vec(P1.x, P1.y + 10));
      foe(sim, 4, vec(P1.x + 1, P1.y));
      foe(sim, 5, vec(P1.x - 3, P1.y + 2), vec(P1.x - 40, P1.y));
      step(sim, 60 * 4);
      return sim.dots.map((d) => ({ ...d.pos }));
    };

    expect(run()).toEqual(run());
  });
});
