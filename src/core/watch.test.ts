/**
 * Watchmen: a dot on watch walks after the nearest foe within its reach that it can
 * walk straight to, and once none is left goes back to its post or its patrol, until
 * an `endWatch` takes it off watch — exercised through the public `Simulation` and real
 * move orders only.
 */
import { describe, expect, it } from 'vitest';
import { applyMoveOrder } from '../input/order';
import { createDot } from './dot';
import type { Dot } from './dot';
import type { Trigger } from './ruleset';
import { Simulation } from './simulation';
import { vec } from './vec2';
import type { Vec2 } from './vec2';

const DT = 1 / 60;
const POST = vec(100, 100);
const REACH = 14;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const dot = (sim: Simulation, id: number): Dot | undefined => sim.dots.find((d) => d.id === id);

function field(obstacles: { pos: Vec2; radius: number }[] = [], triggers: Trigger[] = []): Simulation {
  return new Simulation({
    reinforcementPool: 0,
    world: { width: 300, height: 200 },
    obstacles,
    ruleset: { timers: [], triggers },
  });
}

function watchman(id: number, over: Partial<Parameters<typeof createDot>[0]> = {}): Dot {
  return createDot({ id, side: 'B', pos: POST, watch: REACH, ...over });
}

/** A foe of side A standing at `pos`, sent on to `to` when given (at `speed` of the normal pace, when given). */
function foe(sim: Simulation, id: number, pos: Vec2, to?: Vec2, speed?: number): void {
  sim.addDot(createDot({ id, side: 'A', pos, ...(speed === undefined ? {} : { speed }) }));
  if (to !== undefined) applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [id] }, path: [to] }, sim.navGrid);
}

describe('a dot on watch', () => {
  it('walks after a foe that comes within its reach', () => {
    const sim = field();
    sim.addDot(watchman(1));
    foe(sim, 2, vec(POST.x + 12, POST.y));

    step(sim, 60);

    expect(dist(dot(sim, 1)!.pos, POST)).toBeGreaterThan(3);
    expect(dot(sim, 1)!.pos.x).toBeGreaterThan(POST.x);
  });

  it('stands while the nearest foe is beyond its reach', () => {
    const sim = field();
    sim.addDot(watchman(1));
    foe(sim, 2, vec(POST.x + 20, POST.y));

    step(sim, 60 * 3);

    expect(dist(dot(sim, 1)!.pos, POST)).toBeLessThan(0.01);
  });

  it('follows a foe walking away from it far from its post', () => {
    const sim = field();
    sim.addDot(watchman(1));
    foe(sim, 2, vec(POST.x + 10, POST.y), vec(280, POST.y));

    step(sim, 60 * 8);

    expect(dot(sim, 1)!.pos.x).toBeGreaterThan(POST.x + 40);
  });

  it('goes back to its post once the foe it followed has got away', () => {
    const sim = field();
    sim.addDot(watchman(1, { speed: 0.4 }));
    foe(sim, 2, vec(POST.x + 10, POST.y), vec(280, POST.y), 0.6);

    let furthest = 0;
    for (let t = 0; t < 60 * 30; t++) {
      sim.step(DT);
      furthest = Math.max(furthest, dist(dot(sim, 1)!.pos, POST));
    }

    expect(furthest).toBeGreaterThan(4);
    expect(dist(dot(sim, 1)!.pos, POST)).toBeLessThan(2);
  });

  it('goes back to its patrol once the foe it followed has got away, and walks the rest of it', () => {
    const sim = field();
    // A patrol east along y = 100 to x = 160, then north to y = 40.
    const patrol = [vec(160, POST.y), vec(160, 40)];
    sim.addDot(watchman(1, { speed: 0.4, target: patrol[0], waypoints: patrol.slice(1) }));
    foe(sim, 2, vec(POST.x + 4, POST.y + 10), vec(POST.x + 4, 195), 0.6);

    let furthestSouth = 0;
    for (let t = 0; t < 60 * 60; t++) {
      sim.step(DT);
      furthestSouth = Math.max(furthestSouth, dot(sim, 1)!.pos.y - POST.y);
    }

    expect(furthestSouth).toBeGreaterThan(4);
    expect(dist(dot(sim, 1)!.pos, patrol[1]!)).toBeLessThan(3);
  });

  it('does not follow a foe behind cover it cannot walk straight to', () => {
    // A wall between the watchman and the foe.
    const wall = [88, 94, 100, 106, 112].map((y) => ({ pos: vec(POST.x + 6, y), radius: 3 }));
    const sim = field(wall);
    sim.addDot(watchman(1));
    foe(sim, 2, vec(POST.x + 12, POST.y));

    step(sim, 60 * 3);

    expect(dist(dot(sim, 1)!.pos, POST)).toBeLessThan(0.5);
  });

  it.each([
    ['a wild animal', createDot({ id: 2, side: 'wild', pos: vec(POST.x + 8, POST.y), role: 'civilian', wild: true })],
    ['a neutral civilian', createDot({ id: 2, side: 'neutral', pos: vec(POST.x - 10, POST.y), role: 'civilian' })],
  ])('leaves %s in its reach be', (_label, other) => {
    const sim = field();
    sim.addDot(watchman(1));
    sim.addDot(other);

    step(sim, 60 * 3);

    expect(dist(dot(sim, 1)!.pos, POST)).toBeLessThan(0.5);
  });

  it('is taken off watch by `endWatch`, and then lets a foe in its reach be', () => {
    const endWatch: Trigger = {
      id: 'end',
      when: 'everyTick',
      conditions: [],
      effects: [{ kind: 'endWatch', side: 'B' }],
      once: true,
      enabled: true,
    };
    const sim = field([], [endWatch]);
    sim.addDot(watchman(1));
    step(sim, 2);
    foe(sim, 2, vec(POST.x + 12, POST.y));

    step(sim, 60 * 3);

    expect(dist(dot(sim, 1)!.pos, POST)).toBeLessThan(0.5);
  });

  it('taken off watch in the middle of a chase, walks on from where it stands rather than jumping back to its post', () => {
    // The watch ends 32 s in: after a first chase and the walk back, 2 s into a second chase.
    const endWatch: Trigger = {
      id: 'end',
      when: 'everyTick',
      conditions: [{ kind: 'timerElapsed', ticks: 60 * 32 }],
      effects: [{ kind: 'endWatch', side: 'B' }],
      once: true,
      enabled: true,
    };
    const sim = field([], [endWatch]);
    sim.addDot(watchman(1, { speed: 0.4 }));
    foe(sim, 2, vec(POST.x + 10, POST.y), vec(280, POST.y), 0.6);
    step(sim, 60 * 30);
    expect(dist(dot(sim, 1)!.pos, POST)).toBeLessThan(2);
    foe(sim, 3, vec(POST.x - 10, POST.y), vec(10, POST.y), 0.6);
    step(sim, 60 * 2 - 5);
    expect(dist(dot(sim, 1)!.pos, POST)).toBeGreaterThan(4);

    let largestStep = 0;
    for (let t = 0; t < 60; t++) {
      const before = { ...dot(sim, 1)!.pos };
      sim.step(DT);
      largestStep = Math.max(largestStep, dist(before, dot(sim, 1)!.pos));
    }

    expect(largestStep).toBeLessThan(0.5);
  });

  it('plays out the same way every time', () => {
    const run = () => {
      const sim = field();
      sim.addDot(watchman(1));
      sim.addDot(watchman(2, { pos: vec(POST.x, POST.y + 6) }));
      foe(sim, 3, vec(POST.x + 10, POST.y + 3), vec(200, 150));
      step(sim, 60 * 10);
      return sim.dots.map((d) => [d.id, d.pos.x, d.pos.y, d.hp]);
    };
    expect(run()).toEqual(run());
  });
});
