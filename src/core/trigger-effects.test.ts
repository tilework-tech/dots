/**
 * Scripted trigger effects — the event signal, spawned waves, and evacuation —
 * exercised through the public `Simulation` only: build a sim with a ruleset, step
 * it, and read the match result and the dots on the field.
 */
import { describe, expect, it } from 'vitest';
import { applyMoveOrder } from '../input/order';
import { createDot, WOUNDED_PACE } from './dot';
import type { Dot } from './dot';
import type { CircleRegion } from './entities';
import type { Trigger } from './ruleset';
import { Simulation } from './simulation';
import { vec } from './vec2';
import type { Vec2 } from './vec2';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

const SAFE_ZONE: CircleRegion = { kind: 'region', id: 'safe', shape: 'circle', pos: vec(50, 0), radius: 5 };

function inSafeZone(d: Dot): boolean {
  return Math.hypot(d.pos.x - SAFE_ZONE.pos.x, d.pos.y - SAFE_ZONE.pos.y) <= SAFE_ZONE.radius;
}

function idsOnField(sim: Simulation): number[] {
  return sim.dots.map((d) => d.id).sort((a, b) => a - b);
}

describe('emitEvent', () => {
  function eventSim(listener: Partial<Trigger>, listenerId = 'a-listener'): Simulation {
    const sim = new Simulation({
      reinforcementPool: 0,
      ruleset: {
        timers: [],
        triggers: [
          trigger(listenerId, {
            when: { event: 'go' },
            effects: [{ kind: 'declareVictory', side: 'A', reason: 'heard' }],
            ...listener,
          }),
          trigger('b-emitter', {
            conditions: [{ kind: 'timerElapsed', ticks: 10 }],
            effects: [{ kind: 'emitEvent', event: 'go' }],
          }),
        ],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(500, 0) }));
    return sim;
  }

  it.each([
    ['ordered before the emitter', 'a-listener'],
    ['ordered after the emitter', 'c-listener'],
  ])('wakes a listener %s on the tick after the event is emitted', (_label, listenerId) => {
    const sim = eventSim({}, listenerId);

    step(sim, 10);
    expect(sim.getMatchResult()).toBeNull();
    step(sim, 1);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'heard' });
  });

  it('does not wake a trigger listening for a different event', () => {
    const sim = eventSim({ when: { event: 'stop' } });

    step(sim, 120);

    expect(sim.getMatchResult()).toBeNull();
  });

  it('still requires the listening trigger’s own conditions', () => {
    const sim = eventSim({ conditions: [{ kind: 'timerElapsed', ticks: 60 }] });

    step(sim, 120);

    expect(sim.getMatchResult()).toBeNull();
  });

  it('does not wake a disabled listener', () => {
    const sim = eventSim({ enabled: false });

    step(sim, 120);

    expect(sim.getMatchResult()).toBeNull();
  });

  function drumbeatSim(once: boolean): Simulation {
    return new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE],
      ruleset: {
        timers: [],
        triggers: [
          trigger('drumbeat', { once: false, effects: [{ kind: 'emitEvent', event: 'beat' }] }),
          trigger('reinforce', {
            when: { event: 'beat' },
            once,
            effects: [{ kind: 'spawnUnits', side: 'A', regionId: 'safe', count: 1 }],
          }),
        ],
      },
    });
  }

  it('fires a once listener a single time however often the event repeats', () => {
    const sim = drumbeatSim(true);

    step(sim, 30);

    expect(sim.dots).toHaveLength(1);
  });

  it('wakes a repeating listener every tick the event is emitted', () => {
    const sim = drumbeatSim(false);

    step(sim, 30);

    // Emitted on ticks 1–30, heard one tick later: ticks 2–30.
    expect(sim.dots).toHaveLength(29);
  });
});

describe('spawnUnits', () => {
  function waveSim(effect: Trigger['effects'][number]): Simulation {
    const sim = new Simulation({
      reinforcementPool: { A: 0, B: 3 },
      regions: [SAFE_ZONE],
      ruleset: { timers: [], triggers: [trigger('wave', { effects: [effect] })] },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(-100, 0) }));
    return sim;
  }

  it('places the wave inside the region for its side', () => {
    const sim = waveSim({ kind: 'spawnUnits', side: 'B', regionId: 'safe', count: 5 });

    step(sim, 1);

    const wave = sim.dots.filter((d) => d.id !== 1 && d.id !== 2);
    expect(wave).toHaveLength(5);
    expect(wave.every((d) => d.side === 'B' && inSafeZone(d))).toBe(true);
    expect(new Set(sim.dots.map((d) => d.id)).size).toBe(sim.dots.length);
  });

  it('does not spend the side’s reinforcement pool', () => {
    const sim = waveSim({ kind: 'spawnUnits', side: 'B', regionId: 'safe', count: 5 });

    step(sim, 1);

    expect(sim.dots).toHaveLength(7);
    expect(sim.getPool('B')).toBe(3);
  });

  it('spawns civilians when the wave asks for them', () => {
    const sim = waveSim({ kind: 'spawnUnits', side: 'A', regionId: 'safe', count: 2, role: 'civilian' });

    step(sim, 1);

    const wave = sim.dots.filter((d) => d.id !== 1 && d.id !== 2);
    expect(wave.map((d) => d.role)).toEqual(['civilian', 'civilian']);
  });

  it('fields a combatant wave that fights the other side', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE],
      ruleset: {
        timers: [],
        triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'safe', count: 3 }] })],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(40, 0), target: vec(50, 0), maxHp: 1000 }));

    step(sim, 120);

    expect(sim.dots.find((d) => d.id === 1)!.hp).toBeLessThan(1000);
  });

  it('spawns nothing into a region the map does not have', () => {
    const sim = waveSim({ kind: 'spawnUnits', side: 'B', regionId: 'nowhere', count: 5 });

    step(sim, 1);

    expect(idsOnField(sim)).toEqual([1, 2]);
  });

  it('leaves an unrouted wave standing where it spawned', () => {
    const sim = waveSim({ kind: 'spawnUnits', side: 'B', regionId: 'safe', count: 4 });

    step(sim, 300);

    const wave = sim.dots.filter((d) => d.id !== 1 && d.id !== 2);
    expect(wave.every(inSafeZone)).toBe(true);
  });
});

describe('spawnUnits dug in', () => {
  function dugInSim(): Simulation {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE],
      ruleset: { timers: [], triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'safe', count: 4, guard: 10 }] })] },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 1000 }));
    return sim;
  }
  const wave = (sim: Simulation) => sim.dots.filter((d) => d.side === 'B');

  it('holds its ground against a foe beyond its reach, and takes no orders', () => {
    const sim = dugInSim();
    step(sim, 1);
    const start = wave(sim).map((d) => ({ ...d.pos }));
    applyMoveOrder(sim.dots, { owner: 'B', selection: { kind: 'all' }, path: [vec(0, 0)] }, sim.navGrid);

    step(sim, 240);

    expect(wave(sim).every((d, i) => Math.hypot(d.pos.x - start[i]!.x, d.pos.y - start[i]!.y) < 2)).toBe(true);
    expect(sim.dots.find((d) => d.id === 1)!.hp).toBe(1000);
  });

  it('goes for a foe that comes within its reach', () => {
    const sim = dugInSim();
    step(sim, 1);
    sim.dots.find((d) => d.id === 1)!.pos = vec(SAFE_ZONE.pos.x - 12, 0);

    step(sim, 240);

    expect(sim.dots.find((d) => d.id === 1)!.hp).toBeLessThan(1000);
  });

  it('keeps a dug-in civilian at its post when a foe comes within its reach', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE],
      ruleset: { timers: [], triggers: [trigger('wagons', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'safe', count: 1, role: 'civilian', guard: 4 }] })] },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(-200, 0) }));
    step(sim, 1);
    const wagon = sim.dots.find((d) => d.side === 'B')!;
    const post = { ...wagon.pos };
    sim.dots.find((d) => d.id === 1)!.pos = vec(post.x - 6, post.y);
    sim.dots.find((d) => d.id === 1)!.vel = vec(0, 0);

    let furthest = 0;
    for (let t = 0; t < 30; t++) {
      step(sim, 1);
      const w = sim.dots.find((d) => d.id === wagon.id);
      if (w !== undefined) furthest = Math.max(furthest, Math.hypot(w.pos.x - post.x, w.pos.y - post.y));
    }

    expect(furthest).toBeLessThan(1);
  });
});

describe('spawnUnits along a route', () => {
  const BEND: CircleRegion = { kind: 'region', id: 'bend', shape: 'circle', pos: vec(50, 40), radius: 3 };
  const END: CircleRegion = { kind: 'region', id: 'end', shape: 'circle', pos: vec(20, 40), radius: 3 };
  const WAVE = 4;

  /** A B wave of four spawns in `safe` and is routed through `bend` to `end`; both sides' only other dots sit far off. */
  function routedSim(): Simulation {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE, BEND, END],
      ruleset: {
        timers: [],
        triggers: [
          trigger('wave', {
            effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'safe', count: WAVE, route: ['bend', 'end'] }],
          }),
        ],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(-200, -200) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(120, -30) }));
    return sim;
  }

  function wave(sim: Simulation): Dot[] {
    return sim.dots.filter((d) => d.id !== 1 && d.id !== 2);
  }

  function near(d: Dot, p: { x: number; y: number }, within: number): boolean {
    return Math.hypot(d.pos.x - p.x, d.pos.y - p.y) <= within;
  }

  const AWAY = vec(150, 0);
  const orderAllB = (sim: Simulation) =>
    applyMoveOrder(sim.dots, { owner: 'B', selection: { kind: 'all' }, path: [AWAY] }, sim.navGrid);

  it('marches the wave along its route to the last region without any orders', () => {
    const sim = routedSim();

    step(sim, 60 * 12);

    expect(wave(sim)).toHaveLength(WAVE);
    expect(wave(sim).every((d) => near(d, END.pos, 8))).toBe(true);
  });

  it('passes through the route’s earlier regions on the way', () => {
    const sim = routedSim();
    let reachedBend = false;

    for (let t = 0; t < 60 * 12; t++) {
      step(sim, 1);
      if (wave(sim).some((d) => near(d, BEND.pos, 4))) reachedBend = true;
    }

    expect(reachedBend).toBe(true);
  });

  it('ignores its side’s move orders while it is still on the route', () => {
    const sim = routedSim();
    step(sim, 2);

    orderAllB(sim);
    step(sim, 60 * 12);

    expect(wave(sim).every((d) => near(d, END.pos, 8))).toBe(true);
    expect(near(sim.dots.find((d) => d.id === 2)!, AWAY, 8)).toBe(true);
  });

  it('brings every dot of a large wave to the end of its march, so all of them take orders again', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE, END],
      ruleset: {
        timers: [],
        triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'safe', count: 16, route: ['end'] }] })],
      },
    });
    step(sim, 60 * 15);

    orderAllB(sim);
    step(sim, 60 * 25);

    expect(sim.dots).toHaveLength(16);
    expect(sim.dots.every((d) => near(d, AWAY, 10))).toBe(true);
  });

  it('marches around cover that stands between two stops on the route', () => {
    // A wall across the straight leg from `safe` to `end`, open only at the top.
    const wall = [10, 16, 22, 28, 34, 40].map((y) => ({ pos: vec(35, y), radius: 4 }));
    const sim = new Simulation({
      world: { width: 80, height: 60 },
      obstacles: wall,
      reinforcementPool: 0,
      regions: [
        { kind: 'region', id: 'start', shape: 'circle', pos: vec(60, 25), radius: 3 },
        { kind: 'region', id: 'finish', shape: 'circle', pos: vec(10, 25), radius: 3 },
      ],
      ruleset: {
        timers: [],
        triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'start', count: 4, route: ['finish'] }] })],
      },
    });

    step(sim, 60 * 20);

    expect(sim.dots).toHaveLength(4);
    expect(sim.dots.every((d) => near(d, vec(10, 25), 6))).toBe(true);
  });

  describe('free', () => {
    /** As `routedSim`, but the wave's route is only its first order. */
    function freeSim(): Simulation {
      const sim = new Simulation({
        reinforcementPool: 0,
        regions: [SAFE_ZONE, BEND, END],
        ruleset: {
          timers: [],
          triggers: [
            trigger('wave', {
              effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'safe', count: WAVE, route: ['bend', 'end'], free: true }],
            }),
          ],
        },
      });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(-200, -200) }));
      sim.addDot(createDot({ id: 2, side: 'B', pos: vec(120, -30) }));
      return sim;
    }

    it('walks its route to the last region and holds there when no one orders it', () => {
      const sim = freeSim();

      step(sim, 60 * 12);
      const there = wave(sim).map((d) => ({ ...d.pos }));
      step(sim, 60 * 6);

      expect(wave(sim)).toHaveLength(WAVE);
      expect(wave(sim).every((d) => near(d, END.pos, 8))).toBe(true);
      expect(wave(sim).every((d, i) => near(d, there[i]!, 1))).toBe(true);
    });

    it('takes its side’s move orders while still on the route', () => {
      const sim = freeSim();
      step(sim, 2);

      orderAllB(sim);
      step(sim, 60 * 20);

      expect(wave(sim).every((d) => near(d, AWAY, 8))).toBe(true);
    });
  });
});

describe('spawnUnits at a slower pace', () => {
  const FAR: CircleRegion = { kind: 'region', id: 'far', shape: 'circle', pos: vec(-150, 0), radius: 3 };

  /** The fastest any of a routed wave walks over three seconds of its march, with `speed` given or not (and wounded or not). */
  function topSpeed(speed?: number, wounded = false): number {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE, FAR],
      ruleset: {
        timers: [],
        triggers: [
          trigger('wave', {
            effects: [
              {
                kind: 'spawnUnits',
                side: 'A',
                regionId: 'safe',
                count: 3,
                role: 'civilian',
                route: ['far'],
                ...(speed === undefined ? {} : { speed }),
                ...(wounded ? { wounded: true as const } : {}),
              },
            ],
          }),
        ],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'B', pos: vec(200, 200) }));
    let top = 0;
    for (let t = 0; t < 60 * 3; t++) {
      step(sim, 1);
      for (const d of sim.dots) if (d.id !== 1) top = Math.max(top, Math.hypot(d.vel.x, d.vel.y));
    }
    return top;
  }

  it('walks a wave given a speed at that share of the normal pace', () => {
    const normal = topSpeed();
    const slow = topSpeed(0.5);

    expect(slow).toBeLessThanOrEqual(normal * 0.5 + 0.01);
    expect(slow).toBeGreaterThan(normal * 0.45);
  });

  it('walks a wounded wave at the wounded share of the normal pace', () => {
    const normal = topSpeed();
    const wounded = topSpeed(undefined, true);

    expect(wounded).toBeLessThanOrEqual(normal * WOUNDED_PACE + 0.01);
    expect(wounded).toBeGreaterThan(normal * WOUNDED_PACE * 0.9);
  });
});

describe('spawnUnits wounded, under attack', () => {
  const FAR: CircleRegion = { kind: 'region', id: 'far', shape: 'circle', pos: vec(-150, 0), radius: 3 };
  /** Where a dug-in enemy stands beside the wave's road west, close enough to reach it as it passes. */
  const POST = vec(20, 1.5);

  /**
   * One civilian marching from the safe zone to `far`, past a dug-in enemy that cannot be
   * killed; `wounded` marks it wounded, else it walks at the same half pace unwounded. Returns
   * the sim, the civilian's id and the enemy.
   */
  function pastAGuard(wounded: boolean): { sim: Simulation; id: number; guard: Dot } {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE, FAR],
      ruleset: {
        timers: [],
        triggers: [
          trigger('wave', {
            effects: [
              { kind: 'spawnUnits', side: 'A', regionId: 'safe', count: 1, role: 'civilian', route: ['far'], ...(wounded ? { wounded: true as const } : { speed: 0.5 }) },
            ],
          }),
        ],
      },
    });
    const guard = createDot({ id: 1, side: 'B', pos: POST, guard: { post: POST, radius: 6 }, maxHp: 1e6 });
    sim.addDot(guard);
    step(sim, 1);
    const id = sim.dots.find((d) => d.side === 'A')!.id;
    return { sim, id, guard: sim.dots.find((d) => d.id === 1)! };
  }

  /** Step until the civilian is first hurt (or 20 s pass); its position then. */
  function untilHit(sim: Simulation, id: number): Vec2 {
    for (let t = 0; t < 60 * 20; t++) {
      step(sim, 1);
      const d = sim.dots.find((x) => x.id === id)!;
      if (d.hp < d.maxHp) return { ...d.pos };
    }
    throw new Error('the civilian was never hit');
  }

  /** How far the civilian (if still alive) has moved from `from` after `ticks` more ticks. */
  function movedAfter(sim: Simulation, id: number, from: Vec2, ticks: number): number {
    let moved = 0;
    for (let t = 0; t < ticks; t++) {
      step(sim, 1);
      const d = sim.dots.find((x) => x.id === id);
      if (d !== undefined) moved = Math.hypot(d.pos.x - from.x, d.pos.y - from.y);
    }
    return moved;
  }

  it('stops a wounded dot where it is hit, though an unwounded one at the same pace walks on past', () => {
    const wounded = pastAGuard(true);
    const woundedMoved = movedAfter(wounded.sim, wounded.id, untilHit(wounded.sim, wounded.id), 120);
    const walker = pastAGuard(false);
    const walkerMoved = movedAfter(walker.sim, walker.id, untilHit(walker.sim, walker.id), 120);

    expect(wounded.sim.dots.some((d) => d.id === wounded.id), 'still alive, so it stopped rather than fell').toBe(true);
    expect(woundedMoved).toBeLessThan(2);
    expect(walkerMoved).toBeGreaterThan(6);
  });

  it('sets a wounded dot walking on again soon after whoever was hitting it is cut down', () => {
    const { sim, id, guard } = pastAGuard(true);
    const hitAt = untilHit(sim, id);
    const whileHit = movedAfter(sim, id, hitAt, 30);
    guard.hp = 0;
    const fallenAt = { ...sim.dots.find((d) => d.id === id)!.pos };

    // In the 3 s after the guard falls it walks on well clear (at half pace, 15 units at most).
    const moved = movedAfter(sim, id, fallenAt, 180);

    expect(whileHit).toBeLessThan(2);
    expect(sim.dots.some((d) => d.id === id)).toBe(true);
    expect(moved).toBeGreaterThan(6);
  });
});

describe('spawnUnits on the hunt', () => {
  const START: CircleRegion = { kind: 'region', id: 'start', shape: 'circle', pos: vec(180, 40), radius: 3 };
  const END: CircleRegion = { kind: 'region', id: 'end', shape: 'circle', pos: vec(130, 40), radius: 3 };
  const TARGET = vec(40, 40);

  /** A four-dot B wave from `start` routed to `end` (hunting or not); the given dots stand where they are put. */
  function waveSim(hunt: boolean, dots: Dot[], obstacles: { pos: { x: number; y: number }; radius: number }[] = []): Simulation {
    const sim = new Simulation({
      world: { width: 200, height: 80 },
      obstacles,
      reinforcementPool: 0,
      regions: [START, END],
      ruleset: {
        timers: [],
        triggers: [
          trigger('wave', {
            effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'start', count: 4, route: ['end'], ...(hunt ? { hunt: true } : {}) }],
          }),
        ],
      },
    });
    for (const d of dots) sim.addDot(d);
    return sim;
  }
  const alive = (sim: Simulation, id: number) => sim.dots.some((d) => d.id === id);

  it('hunts down a foe standing well beyond the end of its route', () => {
    const hunting = waveSim(true, [createDot({ id: 1, side: 'A', pos: TARGET })]);
    const holding = waveSim(false, [createDot({ id: 1, side: 'A', pos: TARGET })]);

    step(hunting, 60 * 30);
    step(holding, 60 * 30);

    expect(alive(hunting, 1)).toBe(false);
    expect(alive(holding, 1)).toBe(true);
  });

  it('hunts the enemy\u2019s civilians too, but leaves wild animals and neutral civilians be', () => {
    const civilians = waveSim(true, [createDot({ id: 1, side: 'A', pos: TARGET, role: 'civilian' })]);
    const bystanders = waveSim(true, [
      createDot({ id: 1, side: 'wild', pos: TARGET, role: 'civilian', wild: true }),
      createDot({ id: 2, side: 'neutral', pos: vec(60, 20), role: 'civilian' }),
    ]);

    step(civilians, 60 * 30);
    step(bystanders, 60 * 30);

    expect(alive(civilians, 1)).toBe(false);
    expect(alive(bystanders, 1)).toBe(true);
    expect(alive(bystanders, 2)).toBe(true);
  });

  it('goes round cover to reach its quarry', () => {
    // A wall between the end of the route and the foe, open only at the top.
    const wall = [24, 32, 40, 48, 56, 64, 72, 80].map((y) => ({ pos: vec(90, y), radius: 5 }));
    const sim = waveSim(true, [createDot({ id: 1, side: 'A', pos: TARGET })], wall);

    step(sim, 60 * 40);

    expect(alive(sim, 1)).toBe(false);
  });

  it('hunts the nearest foe it can reach, not a nearer one across water it cannot', () => {
    // A wall of water between the end of the route and a nearby foe; a farther foe on the open side.
    const water = [0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80].map((y) => ({ pos: vec(110, y), radius: 5 }));
    const sim = waveSim(true, [createDot({ id: 1, side: 'A', pos: vec(100, 40) }), createDot({ id: 2, side: 'A', pos: vec(170, 70) })], water);

    step(sim, 60 * 30);

    expect(alive(sim, 2)).toBe(false);
    expect(alive(sim, 1)).toBe(true);
  });

  it('takes no orders from its side, even once its route is done', () => {
    const sim = waveSim(true, [createDot({ id: 1, side: 'A', pos: TARGET })]);
    step(sim, 60 * 8);

    applyMoveOrder(sim.dots, { owner: 'B', selection: { kind: 'all' }, path: [vec(190, 70)] }, sim.navGrid);
    step(sim, 60 * 30);

    expect(alive(sim, 1)).toBe(false);
  });

  it('plays out the same way every time', () => {
    const run = () => {
      const sim = waveSim(true, [createDot({ id: 1, side: 'A', pos: TARGET }), createDot({ id: 2, side: 'A', pos: vec(60, 60) })]);
      step(sim, 60 * 12);
      return sim.dots.map((d) => [d.id, d.pos.x, d.pos.y, d.hp]);
    };
    expect(run()).toEqual(run());
  });
});

describe('spawnUnits engaging on the way', () => {
  const START: CircleRegion = { kind: 'region', id: 'start', shape: 'circle', pos: vec(190, 40), radius: 3 };
  const END: CircleRegion = { kind: 'region', id: 'end', shape: 'circle', pos: vec(10, 40), radius: 3 };

  /** A four-dot B wave routed from `start` to `end` along y = 40, engaging within `engage` (or not); the given dots stand where they are put. */
  function waveSim(engage: number | undefined, dots: Dot[], obstacles: { pos: { x: number; y: number }; radius: number }[] = []): Simulation {
    const sim = new Simulation({
      world: { width: 200, height: 80 },
      obstacles,
      reinforcementPool: 0,
      regions: [START, END],
      ruleset: {
        timers: [],
        triggers: [
          trigger('wave', {
            effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'start', count: 4, route: ['end'], ...(engage === undefined ? {} : { engage }) }],
          }),
        ],
      },
    });
    for (const d of dots) sim.addDot(d);
    return sim;
  }
  const alive = (sim: Simulation, id: number) => sim.dots.some((d) => d.id === id);
  const wave = (sim: Simulation) => sim.dots.filter((d) => d.side === 'B');
  const fromEnd = (d: Dot) => Math.hypot(d.pos.x - END.pos.x, d.pos.y - END.pos.y);

  it('turns on a foe it passes within reach and cuts him down, where a plain march walks by', () => {
    const engaging = waveSim(12, [createDot({ id: 1, side: 'A', pos: vec(100, 50) })]);
    const marching = waveSim(undefined, [createDot({ id: 1, side: 'A', pos: vec(100, 50) })]);

    step(engaging, 60 * 30);
    step(marching, 60 * 30);

    expect(alive(engaging, 1)).toBe(false);
    expect(alive(marching, 1)).toBe(true);
  });

  it('turns only on a foe within its reach', () => {
    const far = waveSim(25, [createDot({ id: 1, side: 'A', pos: vec(100, 58) })]);
    const short = waveSim(12, [createDot({ id: 1, side: 'A', pos: vec(100, 58) })]);

    step(far, 60 * 30);
    step(short, 60 * 30);

    expect(alive(far, 1)).toBe(false);
    expect(alive(short, 1)).toBe(true);
  });

  it('goes on to the end of its route once the fight is over', () => {
    const sim = waveSim(12, [createDot({ id: 1, side: 'A', pos: vec(100, 50) })]);

    step(sim, 60 * 40);

    expect(alive(sim, 1)).toBe(false);
    expect(wave(sim).length).toBeGreaterThan(0);
    for (const d of wave(sim)) expect(fromEnd(d)).toBeLessThan(8);
  });

  it('is not held up by a foe behind cover it cannot walk straight to', () => {
    // A wall along the south side of the road, the foe behind it.
    const wall = [64, 70, 76, 82, 88, 94, 100, 106, 112, 118, 124, 130, 136].map((x) => ({ pos: vec(x, 48), radius: 3 }));
    const sim = waveSim(12, [createDot({ id: 1, side: 'A', pos: vec(100, 54) })], wall);

    step(sim, 60 * 30);

    expect(wave(sim).length).toBeGreaterThan(0);
    for (const d of wave(sim)) expect(fromEnd(d)).toBeLessThan(8);
  });

  it('finds its way on out of a corner a fight leaves it in', () => {
    // A corner south of the road, open to the east: walls to its west and along its north side.
    const west = [52, 58, 64, 70].map((y) => ({ pos: vec(92, y), radius: 3 }));
    const north = [92, 98].map((x) => ({ pos: vec(x, 47), radius: 3 }));
    const sim = waveSim(30, [createDot({ id: 1, side: 'A', pos: vec(100, 58) })], [...west, ...north]);

    step(sim, 60 * 40);

    expect(alive(sim, 1)).toBe(false);
    expect(wave(sim).length).toBeGreaterThan(0);
    for (const d of wave(sim)) expect(fromEnd(d)).toBeLessThan(8);
  });

  it('leaves wild animals and neutral civilians be', () => {
    const sim = waveSim(12, [
      createDot({ id: 1, side: 'wild', pos: vec(100, 46), role: 'civilian', wild: true }),
      createDot({ id: 2, side: 'neutral', pos: vec(100, 50), role: 'civilian' }),
    ]);

    step(sim, 60 * 30);

    expect(alive(sim, 1)).toBe(true);
    expect(alive(sim, 2)).toBe(true);
  });

  it('no longer chases once it arrives, and takes orders again', () => {
    const sim = waveSim(25, []);
    step(sim, 60 * 30);
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(30, 40) }));

    step(sim, 60 * 10);
    expect(alive(sim, 1)).toBe(true);
    for (const d of wave(sim)) expect(fromEnd(d)).toBeLessThan(8);

    applyMoveOrder(sim.dots, { owner: 'B', selection: { kind: 'all' }, path: [vec(10, 75)] }, sim.navGrid);
    step(sim, 60 * 10);
    for (const d of wave(sim)) expect(fromEnd(d)).toBeGreaterThan(20);
  });
});

describe('spawnUnits marching to dig in', () => {
  const START: CircleRegion = { kind: 'region', id: 'start', shape: 'circle', pos: vec(180, 40), radius: 3 };
  const END: CircleRegion = { kind: 'region', id: 'end', shape: 'circle', pos: vec(130, 40), radius: 3 };

  /** A four-dot B wave from `start` marches to `end` and digs in there (reach 6); one tough A dot stands far off. */
  function marchSim(): Simulation {
    const sim = new Simulation({
      world: { width: 200, height: 80 },
      reinforcementPool: 0,
      regions: [START, END],
      ruleset: { timers: [], triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'start', count: 4, route: ['end'], guard: 6 }] })] },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(40, 40), maxHp: 1000 }));
    return sim;
  }
  const wave = (sim: Simulation) => sim.dots.filter((d) => d.side === 'B');
  const fromEnd = (d: Dot) => Math.hypot(d.pos.x - END.pos.x, d.pos.y - END.pos.y);

  it('marches its route, then digs in at its end: it holds there against orders and a foe beyond its reach', () => {
    const sim = marchSim();
    step(sim, 60 * 10);
    expect(wave(sim).every((d) => fromEnd(d) < 8)).toBe(true);

    applyMoveOrder(sim.dots, { owner: 'B', selection: { kind: 'all' }, path: [vec(40, 40)] }, sim.navGrid);
    step(sim, 60 * 6);

    expect(wave(sim).every((d) => fromEnd(d) < 8)).toBe(true);
    expect(sim.dots.find((d) => d.id === 1)!.hp).toBe(1000);
  });

  it('goes for a foe that comes within its reach at the end of its march', () => {
    const sim = marchSim();
    step(sim, 60 * 10);
    sim.dots.find((d) => d.id === 1)!.pos = vec(END.pos.x - 6, END.pos.y);

    step(sim, 240);

    expect(sim.dots.find((d) => d.id === 1)!.hp).toBeLessThan(1000);
  });
});

describe('march to dig in', () => {
  const POST: CircleRegion = { kind: 'region', id: 'post', shape: 'circle', pos: vec(170, 40), radius: 10 };
  const GATE: CircleRegion = { kind: 'region', id: 'gate', shape: 'circle', pos: vec(120, 40), radius: 3 };

  /** Three B dots stand at `post`; at tick 10 they march to `gate`, digging in there with a reach of `guard` (none: an ordinary march). One tough A dot stands far off. */
  function marchSim(guard?: number): Simulation {
    const sim = new Simulation({
      world: { width: 200, height: 80 },
      reinforcementPool: 0,
      regions: [POST, GATE],
      ruleset: {
        timers: [],
        triggers: [
          trigger('fall-back', {
            conditions: [{ kind: 'timerElapsed', ticks: 10 }],
            effects: [{ kind: 'march', side: 'B', regionId: 'post', route: ['gate'], ...(guard === undefined ? {} : { guard }) }],
          }),
        ],
      },
    });
    for (const [i, dy] of [-3, 0, 3].entries()) sim.addDot(createDot({ id: 10 + i, side: 'B', pos: vec(170, 40 + dy) }));
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(30, 40), maxHp: 1000 }));
    return sim;
  }
  const marched = (sim: Simulation) => sim.dots.filter((d) => d.side === 'B');
  const fromGate = (d: Dot) => Math.hypot(d.pos.x - GATE.pos.x, d.pos.y - GATE.pos.y);

  it('digs the marchers in where they arrive: they hold there against orders and a foe beyond their reach', () => {
    const sim = marchSim(6);
    step(sim, 60 * 8);
    expect(marched(sim)).toHaveLength(3);
    expect(marched(sim).every((d) => fromGate(d) < 8)).toBe(true);

    applyMoveOrder(sim.dots, { owner: 'B', selection: { kind: 'all' }, path: [vec(30, 40)] }, sim.navGrid);
    step(sim, 60 * 6);

    expect(marched(sim).every((d) => fromGate(d) < 8)).toBe(true);
    expect(sim.dots.find((d) => d.id === 1)!.hp).toBe(1000);
  });

  it('goes for a foe that comes within its reach where it dug in', () => {
    const sim = marchSim(6);
    step(sim, 60 * 8);
    sim.dots.find((d) => d.id === 1)!.pos = vec(GATE.pos.x - 6, GATE.pos.y);

    step(sim, 240);

    expect(sim.dots.find((d) => d.id === 1)!.hp).toBeLessThan(1000);
  });
});

describe('spawnUnits hunting civilians', () => {
  const START: CircleRegion = { kind: 'region', id: 'start', shape: 'circle', pos: vec(180, 40), radius: 3 };
  const END: CircleRegion = { kind: 'region', id: 'end', shape: 'circle', pos: vec(130, 40), radius: 3 };

  /** A four-dot B hunting wave from `start` routed to `end`, after civilians or any foe; the given dots stand where they are put. */
  function huntSim(quarry: 'civilian' | undefined, dots: Dot[]): Simulation {
    const sim = new Simulation({
      world: { width: 200, height: 80 },
      reinforcementPool: 0,
      regions: [START, END],
      ruleset: {
        timers: [],
        triggers: [
          trigger('wave', {
            effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'start', count: 4, route: ['end'], hunt: true, ...(quarry ? { quarry } : {}) }],
          }),
        ],
      },
    });
    for (const d of dots) sim.addDot(d);
    return sim;
  }
  const alive = (sim: Simulation, id: number) => sim.dots.some((d) => d.id === id);
  /** A soldier too tough to bring down, standing nearer the wave than a civilian. */
  const field = () => [createDot({ id: 1, side: 'A', pos: vec(110, 40), maxHp: 1000 }), createDot({ id: 2, side: 'A', pos: vec(30, 60), role: 'civilian' })];

  it('goes past nearer soldiers after the enemy\u2019s civilians', () => {
    const afterCivilians = huntSim('civilian', field());
    const afterAnyone = huntSim(undefined, field());

    step(afterCivilians, 60 * 30);
    step(afterAnyone, 60 * 30);

    expect(alive(afterCivilians, 2)).toBe(false);
    expect(alive(afterAnyone, 2)).toBe(true);
  });

  it('turns on the soldiers once no civilians are left', () => {
    const sim = huntSim('civilian', [createDot({ id: 1, side: 'A', pos: vec(40, 40) })]);

    step(sim, 60 * 30);

    expect(alive(sim, 1)).toBe(false);
  });
});

describe('march', () => {
  const YARD: CircleRegion = { kind: 'region', id: 'yard', shape: 'circle', pos: vec(50, 0), radius: 30 };
  const BEND: CircleRegion = { kind: 'region', id: 'bend', shape: 'circle', pos: vec(50, 40), radius: 3 };
  const END: CircleRegion = { kind: 'region', id: 'end', shape: 'circle', pos: vec(20, 40), radius: 3 };
  const AWAY = vec(150, 0);

  /**
   * In `yard`: two A civilians (1, 2) — one dug in — an A combatant (3) at its west end and a
   * B civilian (5) at its east end, far apart; outside it an A civilian (4). At tick 30, `go`
   * marches A's civilians in `yard` through `bend` to `end`.
   */
  function marchSim(): Simulation {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [YARD, BEND, END],
      ruleset: {
        timers: [],
        triggers: [
          trigger('go', {
            conditions: [{ kind: 'timerElapsed', ticks: 30 }],
            effects: [{ kind: 'march', side: 'A', regionId: 'yard', role: 'civilian', route: ['bend', 'end'] }],
          }),
        ],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(49, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', role: 'civilian', pos: vec(52, 1), guard: { post: vec(52, 1), radius: 4 } }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(24, 0) }));
    sim.addDot(createDot({ id: 4, side: 'A', role: 'civilian', pos: vec(-60, 0) }));
    sim.addDot(createDot({ id: 5, side: 'B', role: 'civilian', pos: vec(78, 0) }));
    return sim;
  }

  const byId = (sim: Simulation, id: number) => sim.dots.find((d) => d.id === id)!;
  const near = (d: Dot, p: { x: number; y: number }, within: number) => Math.hypot(d.pos.x - p.x, d.pos.y - p.y) <= within;

  it('marches the side’s dots of the role standing in the region along the route to its last region, a dug-in one too', () => {
    const sim = marchSim();
    const reachedBend = new Set<number>();

    step(sim, 29);
    expect(near(byId(sim, 1), vec(49, 0), 1)).toBe(true);
    expect(near(byId(sim, 2), vec(52, 1), 1)).toBe(true);
    for (let t = 0; t < 60 * 12; t++) {
      step(sim, 1);
      for (const id of [1, 2]) if (near(byId(sim, id), BEND.pos, 5)) reachedBend.add(id);
    }

    expect([...reachedBend].sort()).toEqual([1, 2]);
    expect(near(byId(sim, 1), END.pos, 6)).toBe(true);
    expect(near(byId(sim, 2), END.pos, 6)).toBe(true);
  });

  it('leaves other roles, other sides and dots outside the region where they are', () => {
    const sim = marchSim();

    step(sim, 60 * 12);

    expect(near(byId(sim, 3), vec(24, 0), 3)).toBe(true);
    expect(near(byId(sim, 4), vec(-60, 0), 1)).toBe(true);
    expect(near(byId(sim, 5), vec(78, 0), 3)).toBe(true);
  });

  it('keeps the marchers deaf to their side’s move orders until they arrive, and theirs to order after', () => {
    const sim = marchSim();
    step(sim, 40);

    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [AWAY] }, sim.navGrid);
    step(sim, 60 * 15);

    expect(near(byId(sim, 1), END.pos, 6)).toBe(true);
    expect(near(byId(sim, 2), END.pos, 6)).toBe(true);
    expect(near(byId(sim, 3), AWAY, 6)).toBe(true);

    const back = vec(20, 0);
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [1, 2] }, path: [back] }, sim.navGrid);
    step(sim, 60 * 8);

    expect(near(byId(sim, 1), back, 4)).toBe(true);
    expect(near(byId(sim, 2), back, 4)).toBe(true);
  });

  describe('with `free`', () => {
    /** Two dug-in A soldiers in `yard`; at tick 30 a free march sends them through `bend` to `end`. */
    const freeSim = (): Simulation => {
      const sim = new Simulation({
        reinforcementPool: 0,
        regions: [YARD, BEND, END],
        ruleset: {
          timers: [],
          triggers: [
            trigger('go', {
              conditions: [{ kind: 'timerElapsed', ticks: 30 }],
              effects: [{ kind: 'march', side: 'A', regionId: 'yard', route: ['bend', 'end'], free: true }],
            }),
          ],
        },
      });
      for (const [i, x] of [48, 52].entries()) sim.addDot(createDot({ id: 1 + i, side: 'A', pos: vec(x, 0), guard: { post: vec(x, 0), radius: 4 } }));
      return sim;
    };

    it('frees dug-in marchers to their side’s orders at once', () => {
      const sim = freeSim();
      step(sim, 40);

      const grabbed = applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [AWAY] }, sim.navGrid);
      step(sim, 60 * 15);

      expect(grabbed).toBe(2);
      expect(near(byId(sim, 1), AWAY, 6)).toBe(true);
      expect(near(byId(sim, 2), AWAY, 6)).toBe(true);
    });

    it('forms the marchers up where the route ends when no one orders them', () => {
      const sim = freeSim();

      step(sim, 60 * 15);

      expect(near(byId(sim, 1), END.pos, 6)).toBe(true);
      expect(near(byId(sim, 2), END.pos, 6)).toBe(true);
    });
  });

  it('leaves a hunter in the region to its hunt', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [YARD, BEND, END],
      ruleset: {
        timers: [],
        triggers: [
          trigger('pack', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'yard', count: 1, hunt: true }] }),
          trigger('go', {
            conditions: [{ kind: 'timerElapsed', ticks: 5 }],
            effects: [{ kind: 'march', side: 'B', regionId: 'yard', route: ['bend', 'end'] }],
          }),
        ],
      },
    });
    const quarry = vec(100, 0);
    sim.addDot(createDot({ id: 1, side: 'A', pos: quarry, maxHp: 1000 }));
    let nearestEnd = Infinity;

    for (let t = 0; t < 60 * 10; t++) {
      step(sim, 1);
      const hunter = sim.dots.find((d) => d.side === 'B');
      if (hunter !== undefined) nearestEnd = Math.min(nearestEnd, Math.hypot(hunter.pos.x - END.pos.x, hunter.pos.y - END.pos.y));
    }

    expect(nearestEnd).toBeGreaterThan(20);
    expect(sim.dots.find((d) => d.id === 1)!.hp).toBeLessThan(1000);
  });
});

describe('setObstacles', () => {
  /**
   * A 120×60 field split by a wall at x = 60 with a 12-wide gap at y 24–36; `plug`
   * fills the gap (authored switched off unless `plugged`). A trigger at `at` ticks
   * switches the plug to `active`. One A dot stands at `from`.
   */
  function gapSim(opts: { plugged: boolean; at: number; active: boolean; from?: { x: number; y: number } }): Simulation {
    const wall = [
      { id: 'wall-north', pos: vec(60, 12), footprint: { kind: 'rect' as const, halfWidth: 3, halfHeight: 12, axis: vec(1, 0) } },
      { id: 'wall-south', pos: vec(60, 48), footprint: { kind: 'rect' as const, halfWidth: 3, halfHeight: 12, axis: vec(1, 0) } },
    ];
    const plug = { id: 'plug', pos: vec(60, 30), footprint: { kind: 'rect' as const, halfWidth: 3, halfHeight: 6, axis: vec(1, 0) }, inactive: !opts.plugged };
    const sim = new Simulation({
      world: { width: 120, height: 60 },
      obstacles: [...wall, plug],
      reinforcementPool: 0,
      ruleset: {
        timers: [],
        triggers: [
          trigger('switch', {
            conditions: [{ kind: 'timerElapsed', ticks: opts.at }],
            effects: [{ kind: 'setObstacles', obstacleIds: ['plug'], active: opts.active }],
          }),
        ],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: opts.from ?? vec(20, 30) }));
    return sim;
  }
  const orderTo = (sim: Simulation, to: { x: number; y: number }) =>
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [to] }, sim.navGrid);
  const dot = (sim: Simulation) => sim.dots[0]!;

  it('lets dots through an obstacle that is switched off, and not once it is switched on', () => {
    const open = gapSim({ plugged: false, at: 1_000_000, active: true });
    const shut = gapSim({ plugged: false, at: 1, active: true });
    step(shut, 2);

    orderTo(open, vec(100, 30));
    orderTo(shut, vec(100, 30));
    step(open, 60 * 15);
    step(shut, 60 * 15);

    expect(dot(open).pos.x).toBeGreaterThan(90);
    expect(dot(shut).pos.x).toBeLessThan(60);
  });

  it('opens the way when an obstacle is switched off', () => {
    const sim = gapSim({ plugged: true, at: 60, active: false });
    step(sim, 61);

    orderTo(sim, vec(100, 30));
    step(sim, 60 * 15);

    expect(dot(sim).pos.x).toBeGreaterThan(90);
  });

  it('keeps a dot ordered across a shut gap waiting at it, and takes it on through when the gap opens', () => {
    const sim = gapSim({ plugged: true, at: 60 * 6, active: false });

    orderTo(sim, vec(100, 30));
    step(sim, 60 * 5);
    expect(dot(sim).pos.x).toBeGreaterThan(50);
    expect(dot(sim).pos.x).toBeLessThan(60);

    step(sim, 60 * 15);
    expect(dot(sim).pos.x).toBeGreaterThan(90);
  });

  it.each([
    ['in the middle of it', vec(60, 30)],
    ['where it meets the wall', vec(60, 25)],
  ])('moves a dot standing %s, when it is switched on, out onto open ground', (_where, at) => {
    const sim = gapSim({ plugged: false, at: 1, active: true, from: at });

    step(sim, 60);

    expect(sim.navGrid!.isBlockedAt(dot(sim).pos)).toBe(false);
  });

  it('re-routes a dot already on its way through a gap when the gap is shut, the long way round to where it was going', () => {
    // A wall at x = 60 from y 12 down to the south edge, with a gap at y 24–36 the plug can shut; open north of y 12.
    const sim = new Simulation({
      world: { width: 120, height: 60 },
      obstacles: [
        { id: 'wall-north', pos: vec(60, 18), footprint: { kind: 'rect' as const, halfWidth: 3, halfHeight: 6, axis: vec(1, 0) } },
        { id: 'wall-south', pos: vec(60, 48), footprint: { kind: 'rect' as const, halfWidth: 3, halfHeight: 12, axis: vec(1, 0) } },
        { id: 'plug', pos: vec(60, 30), footprint: { kind: 'rect' as const, halfWidth: 3, halfHeight: 6, axis: vec(1, 0) }, inactive: true },
      ],
      reinforcementPool: 0,
      ruleset: {
        timers: [],
        triggers: [trigger('shut', { conditions: [{ kind: 'timerElapsed', ticks: 60 }], effects: [{ kind: 'setObstacles', obstacleIds: ['plug'], active: true }] })],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(10, 30) }));
    orderTo(sim, vec(100, 30));

    step(sim, 60 * 30);

    expect(dot(sim).pos.x).toBeGreaterThan(90);
  });

  it('draws and reports only the obstacles that are switched on', () => {
    const sim = gapSim({ plugged: false, at: 1, active: true });
    expect(sim.obstacles.map((o) => o.id).sort()).toEqual(['wall-north', 'wall-south']);

    step(sim, 2);

    expect(sim.obstacles.map((o) => o.id).sort()).toEqual(['plug', 'wall-north', 'wall-south']);
  });
});

describe('evacuate', () => {
  /**
   * Two A civilians (1, 2) and one A combatant (3) inside the safe zone, one A
   * civilian outside (4), and two B dots inside (5, 6). Trigger `a-evac`
   * evacuates side A every tick; `z-win` (ordered after it, so it reads the same
   * tick's evacuations) declares A the victor when `win` holds.
   */
  function evacuationSim(
    role?: 'combatant' | 'civilian',
    win: Trigger['conditions'] = [{ kind: 'timerElapsed', ticks: 1_000_000 }],
  ): Simulation {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE],
      ruleset: {
        timers: [],
        triggers: [
          trigger('a-evac', {
            once: false,
            effects: [
              role === undefined
                ? { kind: 'evacuate', side: 'A', regionId: 'safe' }
                : { kind: 'evacuate', side: 'A', regionId: 'safe', role },
            ],
          }),
          trigger('z-win', { conditions: win, effects: [{ kind: 'declareVictory', side: 'A', reason: 'saved' }] }),
        ],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(50, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', role: 'civilian', pos: vec(50, 3) }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(47, 0) }));
    sim.addDot(createDot({ id: 4, side: 'A', role: 'civilian', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 5, side: 'B', pos: vec(53, 0) }));
    sim.addDot(createDot({ id: 6, side: 'B', pos: vec(50, -3) }));
    return sim;
  }

  it('takes the side’s dots inside the region off the field', () => {
    const sim = evacuationSim();

    step(sim, 1);

    expect(idsOnField(sim)).toEqual([4, 5, 6]);
  });

  it('tells an evacuated dot apart from one still on the field', () => {
    const sim = evacuationSim();

    step(sim, 1);

    expect([1, 2, 3, 4, 5].map((id) => sim.wasEvacuated(id))).toEqual([true, true, true, false, false]);
  });

  it('takes only dots of the requested role', () => {
    const sim = evacuationSim('civilian');

    step(sim, 1);

    expect(idsOnField(sim)).toEqual([3, 4, 5, 6]);
  });

  it('meets evacuatedAtLeast once enough of the side has been evacuated', () => {
    const met = evacuationSim(undefined, [{ kind: 'evacuatedAtLeast', side: 'A', atLeast: 3 }]);
    step(met, 1);
    expect(met.getMatchResult()).toEqual({ winner: 'A', reason: 'saved' });

    const unmet = evacuationSim(undefined, [{ kind: 'evacuatedAtLeast', side: 'A', atLeast: 4 }]);
    step(unmet, 5);
    expect(unmet.getMatchResult()).toBeNull();
  });

  it('counts only evacuees of the requested role for evacuatedAtLeast', () => {
    const met = evacuationSim(undefined, [{ kind: 'evacuatedAtLeast', side: 'A', atLeast: 2, role: 'civilian' }]);
    step(met, 1);
    expect(met.getMatchResult()).toEqual({ winner: 'A', reason: 'saved' });

    const unmet = evacuationSim(undefined, [{ kind: 'evacuatedAtLeast', side: 'A', atLeast: 3, role: 'civilian' }]);
    step(unmet, 5);
    expect(unmet.getMatchResult()).toBeNull();
  });

  it('keeps a running total as dots arrive one at a time', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE],
      ruleset: {
        timers: [],
        triggers: [
          trigger('a-evac', { once: false, effects: [{ kind: 'evacuate', side: 'A', regionId: 'safe' }] }),
          trigger('z-win', {
            conditions: [{ kind: 'evacuatedAtLeast', side: 'A', atLeast: 2 }],
            effects: [{ kind: 'declareVictory', side: 'A', reason: 'saved' }],
          }),
        ],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(40, 0), target: vec(50, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', role: 'civilian', pos: vec(0, 0), target: vec(50, 0) }));

    for (let t = 0; t < 60 * 30 && sim.dots.length === 2; t++) sim.step(DT);
    expect(idsOnField(sim)).toEqual([2]);
    expect(sim.getMatchResult()).toBeNull();

    for (let t = 0; t < 60 * 30 && sim.getMatchResult() === null; t++) sim.step(DT);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'saved' });
  });

  it('spends no reinforcement and brings no one back for an evacuated combatant', () => {
    const sim = new Simulation({
      reinforcementPool: { A: 5, B: 5 },
      regions: [SAFE_ZONE],
      ruleset: {
        timers: [],
        triggers: [trigger('a-evac', { once: false, effects: [{ kind: 'evacuate', side: 'A', regionId: 'safe' }] })],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(50, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(-100, 0) }));

    step(sim, 60 * 20);

    expect(sim.getPool('A')).toBe(5);
    expect(sim.getPendingRespawns('A')).toBe(0);
    expect(sim.dots.filter((d) => d.side === 'A').map((d) => d.id)).toEqual([2]);
  });

  it('credits evacuations only to the side that was evacuated', () => {
    const sim = evacuationSim(undefined, [{ kind: 'evacuatedAtLeast', side: 'B', atLeast: 1 }]);

    step(sim, 5);

    expect(idsOnField(sim)).toEqual([4, 5, 6]);
    expect(sim.getMatchResult()).toBeNull();
  });

  it('does not read an evacuated authored unit as destroyed', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE],
      ruleset: {
        timers: [],
        triggers: [
          trigger('a-evac', { once: false, effects: [{ kind: 'evacuate', side: 'A', regionId: 'safe' }] }),
          trigger('z-lost', {
            conditions: [{ kind: 'entityDestroyed', entityId: 'vip' }],
            effects: [{ kind: 'declareVictory', side: 'B', reason: 'vipLost' }],
          }),
        ],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', entityId: 'vip', pos: vec(50, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(0, 0) }));

    step(sim, 30);

    expect(idsOnField(sim)).toEqual([2]);
    expect(sim.getMatchResult()).toBeNull();
  });

  it('awards the evacuation before the side’s emptied field reads as ground-out', () => {
    const sim = new Simulation({
      reinforcementPool: { A: 0, B: 5 },
      regions: [SAFE_ZONE],
      ruleset: {
        timers: [],
        triggers: [
          trigger('a-evac', { once: false, effects: [{ kind: 'evacuate', side: 'A', regionId: 'safe' }] }),
          trigger('z-win', {
            conditions: [{ kind: 'evacuatedAtLeast', side: 'A', atLeast: 1 }],
            effects: [{ kind: 'declareVictory', side: 'A', reason: 'saved' }],
          }),
        ],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(50, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(-100, 0) }));

    step(sim, 1);

    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'saved' });
  });
});

describe('setObjective', () => {
  function objectiveSim(triggers: Trigger[]): Simulation {
    const sim = new Simulation({ reinforcementPool: 0, regions: [SAFE_ZONE], ruleset: { timers: [], triggers } });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(50, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(47, 0) }));
    sim.addDot(createDot({ id: 3, side: 'A', role: 'civilian', pos: vec(0, 0) }));
    return sim;
  }

  it('reports no objective until a rule sets one', () => {
    const sim = objectiveSim([
      trigger('later', {
        conditions: [{ kind: 'timerElapsed', ticks: 60 }],
        effects: [{ kind: 'setObjective', text: 'Go' }],
      }),
    ]);

    step(sim, 1);
    expect(sim.getMatchStatus().objective).toBeUndefined();

    step(sim, 60);
    expect(sim.getMatchStatus().objective?.text).toBe('Go');
  });

  it('shows the text a rule sets, and a later rule replaces it, counter and all', () => {
    const sim = objectiveSim([
      trigger('a-brief', {
        effects: [{ kind: 'setObjective', text: 'Hold the line', counter: { kind: 'evacuated', side: 'A', target: 3 } }],
      }),
      trigger('b-phase', {
        conditions: [{ kind: 'timerElapsed', ticks: 10 }],
        effects: [{ kind: 'setObjective', text: 'Fall back' }],
      }),
    ]);

    step(sim, 1);
    expect(sim.getMatchStatus().objective).toEqual({ text: 'Hold the line', progress: { done: 0, target: 3 } });

    step(sim, 10);
    expect(sim.getMatchStatus().objective).toEqual({ text: 'Fall back', progress: null });
  });

  it('counts evacuations from the start of the match, including those before the objective was set', () => {
    const sim = objectiveSim([
      trigger('a-evac', { effects: [{ kind: 'evacuate', side: 'A', regionId: 'safe' }] }),
      trigger('b-objective', {
        conditions: [{ kind: 'timerElapsed', ticks: 10 }],
        effects: [{ kind: 'setObjective', text: 'Get them out', counter: { kind: 'evacuated', side: 'A', target: 3 } }],
      }),
    ]);

    step(sim, 11);

    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 2, target: 3 });
  });

  it('reports every labelled counter of an objective whose goal has several parts, each live', () => {
    const sim = objectiveSim([
      trigger('a-brief', {
        effects: [
          {
            kind: 'setObjective',
            text: 'Get them all out',
            counter: { kind: 'evacuated', side: 'A', target: 2, role: 'civilian', label: 'villagers' },
            also: [{ kind: 'evacuated', side: 'A', target: 1, role: 'combatant', label: 'soldiers' }],
          },
        ],
      }),
      trigger('b-evac', { conditions: [{ kind: 'timerElapsed', ticks: 5 }], effects: [{ kind: 'evacuate', side: 'A', regionId: 'safe' }] }),
    ]);

    step(sim, 1);
    expect(sim.getMatchStatus().objective).toEqual({
      text: 'Get them all out',
      progress: { done: 0, target: 2, label: 'villagers' },
      also: [{ done: 0, target: 1, label: 'soldiers' }],
    });

    step(sim, 5);
    expect(sim.getMatchStatus().objective).toEqual({
      text: 'Get them all out',
      progress: { done: 1, target: 2, label: 'villagers' },
      also: [{ done: 1, target: 1, label: 'soldiers' }],
    });
  });

  it('counts only the counter side’s evacuees toward the target as they leave', () => {
    const sim = objectiveSim([
      trigger('a-brief', {
        effects: [{ kind: 'setObjective', text: 'Get them out', counter: { kind: 'evacuated', side: 'A', target: 3 } }],
      }),
      trigger('b-evac', {
        conditions: [{ kind: 'timerElapsed', ticks: 5 }],
        effects: [
          { kind: 'evacuate', side: 'A', regionId: 'safe' },
          { kind: 'evacuate', side: 'B', regionId: 'safe' },
        ],
      }),
    ]);
    sim.addDot(createDot({ id: 4, side: 'B', pos: vec(52, 0) }));

    step(sim, 1);
    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 0, target: 3 });

    step(sim, 5);
    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 2, target: 3 });
  });

  it('counts the listed points the counter side owns, as its dots capture them', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      capturePoints: [
        { id: 'north', pos: vec(0, 0), radius: 5, requires: { A: ['north'], B: ['north'] } },
        { id: 'south', pos: vec(0, 100), radius: 5, owner: 'B', requires: { A: ['south'], B: ['south'] } },
        { id: 'yard', pos: vec(100, 0), radius: 5, owner: 'A', requires: { A: ['yard'], B: ['yard'] } },
      ],
      ruleset: {
        timers: [],
        triggers: [
          trigger('a-brief', {
            effects: [
              { kind: 'setObjective', text: 'Burn the dumps', counter: { kind: 'pointsOwned', side: 'A', pointIds: ['north', 'south'] } },
            ],
          }),
        ],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));

    step(sim, 1);
    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 0, target: 2 });

    step(sim, 60 * 10);
    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 1, target: 2 });
  });

  it('counts the whole seconds a timer has run toward its length, holding still while it is stopped', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      ruleset: {
        timers: [{ id: 'hold', kind: 'round', startTicks: 60 * 10 }],
        triggers: [
          trigger('a-brief', {
            effects: [{ kind: 'setObjective', text: 'Hold the yard', counter: { kind: 'timer', timerId: 'hold' } }],
          }),
          trigger('b-pause', {
            conditions: [{ kind: 'timerElapsed', ticks: 60 * 5 }],
            effects: [{ kind: 'stopTimer', timerId: 'hold' }],
          }),
          trigger('c-resume', {
            conditions: [{ kind: 'timerElapsed', ticks: 60 * 8 }],
            effects: [{ kind: 'startTimer', timerId: 'hold' }],
          }),
        ],
      },
    });

    step(sim, 60 * 3 + 30);
    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 3, target: 10 });

    step(sim, 60 * 4);
    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 5, target: 10 });

    step(sim, 60 * 2 + 30);
    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 7, target: 10 });
  });

  it('reports whether a trigger can still fire: not once switched off, nor once spent', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      ruleset: {
        timers: [],
        triggers: [
          trigger('a-off', { conditions: [{ kind: 'timerElapsed', ticks: 60 }], effects: [{ kind: 'deactivateTrigger', triggerId: 'c-guard' }] }),
          trigger('b-once', { conditions: [{ kind: 'timerElapsed', ticks: 30 }], effects: [] }),
          trigger('c-guard', { conditions: [{ kind: 'timerElapsed', ticks: 60 * 60 }], effects: [] }),
          trigger('d-later', { enabled: false, effects: [] }),
        ],
      },
    });
    expect(['b-once', 'c-guard', 'd-later'].map((id) => sim.isTriggerArmed(id))).toEqual([true, true, false]);
    step(sim, 90);
    expect(['b-once', 'c-guard', 'd-later'].map((id) => sim.isTriggerArmed(id))).toEqual([false, false, false]);
    expect(sim.isTriggerArmed('unknown')).toBe(false);
  });

  it('reads out to the tick how long a timer has run, holding still while it is stopped', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      ruleset: {
        timers: [{ id: 'hold', kind: 'round', startTicks: 60 * 10 }],
        triggers: [
          trigger('b-pause', { conditions: [{ kind: 'timerElapsed', ticks: 60 * 5 }], effects: [{ kind: 'stopTimer', timerId: 'hold' }] }),
          trigger('c-resume', { conditions: [{ kind: 'timerElapsed', ticks: 60 * 8 }], effects: [{ kind: 'startTimer', timerId: 'hold' }] }),
        ],
      },
    });

    step(sim, 90);
    const early = sim.getTimerRun('hold');
    step(sim, 1);
    expect(sim.getTimerRun('hold')).toBe(early + 1);

    step(sim, 60 * 4);
    const paused = sim.getTimerRun('hold');
    step(sim, 60);
    expect(sim.getTimerRun('hold')).toBe(paused);
    expect(sim.getTimerRun('unknown')).toBe(0);
  });

  it('shows a timer counter full once the timer has run out', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      ruleset: {
        timers: [{ id: 'hold', kind: 'round', startTicks: 60 * 2 }],
        triggers: [
          trigger('a-brief', {
            effects: [{ kind: 'setObjective', text: 'Hold the yard', counter: { kind: 'timer', timerId: 'hold' } }],
          }),
        ],
      },
    });

    step(sim, 60 * 4);

    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 2, target: 2 });
  });

  it('never counts a timer below zero when time is added past its length', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      ruleset: {
        timers: [{ id: 'hold', kind: 'round', startTicks: 60 * 10 }],
        triggers: [
          trigger('a-brief', {
            effects: [
              { kind: 'setObjective', text: 'Hold the yard', counter: { kind: 'timer', timerId: 'hold' } },
              { kind: 'addTime', timerId: 'hold', ticks: 60 * 5 },
            ],
          }),
        ],
      },
    });

    step(sim, 60);

    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 0, target: 10 });
  });

  it('counts the counter side’s dots of its role standing in a region, live as they come and go', () => {
    const sim = objectiveSim([
      trigger('a-brief', {
        effects: [
          {
            kind: 'setObjective',
            text: 'Bring them in',
            counter: { kind: 'inRegion', side: 'A', regionId: 'safe', target: 3, label: 'in' },
            also: [{ kind: 'inRegion', side: 'A', regionId: 'safe', target: 2, role: 'civilian' }],
          },
        ],
      }),
    ]);
    sim.addDot(createDot({ id: 4, side: 'B', pos: vec(52, 0) }));

    step(sim, 1);
    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 2, target: 3, label: 'in' });
    expect(sim.getMatchStatus().objective?.also).toEqual([{ done: 1, target: 2 }]);

    sim.dots.find((d) => d.id === 3)!.pos = vec(50, 1);
    step(sim, 1);
    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 3, target: 3, label: 'in' });
    expect(sim.getMatchStatus().objective?.also).toEqual([{ done: 2, target: 2 }]);
  });
});

describe('setMarked', () => {
  /** A sim with a hidden `spot` region and an `other` region; `spot` is marked at `on` ticks and unmarked at `off`. */
  function markSim(on: number, off: number): Simulation {
    const sim = new Simulation({
      regions: [
        { kind: 'region', id: 'spot', shape: 'circle', pos: vec(20, 20), radius: 4, marked: false },
        { kind: 'region', id: 'other', shape: 'circle', pos: vec(60, 20), radius: 4, marked: true },
      ],
      reinforcementPool: 0,
      ruleset: {
        timers: [],
        triggers: [
          trigger('a-show', { conditions: [{ kind: 'timerElapsed', ticks: on }], effects: [{ kind: 'setMarked', regionIds: ['spot'], marked: true }] }),
          trigger('b-hide', { conditions: [{ kind: 'timerElapsed', ticks: off }], effects: [{ kind: 'setMarked', regionIds: ['spot'], marked: false }] }),
        ],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    return sim;
  }
  const marked = (sim: Simulation) => sim.regions.filter((r) => r.marked === true).map((r) => r.id).sort();

  it('shows a region to the player when its trigger fires, and hides it again', () => {
    const sim = markSim(30, 120);
    expect(marked(sim)).toEqual(['other']);

    step(sim, 60);
    expect(marked(sim)).toEqual(['other', 'spot']);

    step(sim, 90);
    expect(marked(sim)).toEqual(['other']);
  });
});
