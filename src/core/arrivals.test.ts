/**
 * Arrivals (`Ruleset.arrivals: 'enter'`): a fielded wave or a respawn never appears on the
 * field. It walks in from beyond the map edge (or in by an authored `enter` region),
 * reaches its spawn region, and only then behaves as a wave spawned there would.
 * Exercised through the public `Simulation` only.
 */
import { describe, expect, it } from 'vitest';
import { applyMoveOrder } from '../input/order';
import { createDot } from './dot';
import type { Dot } from './dot';
import type { CircleRegion, RectRegion } from './entities';
import { pointInRegion } from './flag';
import { cloneRuleset } from './ruleset';
import type { Effect, Ruleset, Trigger } from './ruleset';
import { Simulation } from './simulation';
import { vec } from './vec2';
import type { Vec2 } from './vec2';

const DT = 1 / 60;
const WORLD = { width: 200, height: 100 };
type Spawn = Extract<Effect, { kind: 'spawnUnits' }>;

function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

const circle = (id: string, x: number, y: number, radius = 5): CircleRegion => ({ kind: 'region', id, shape: 'circle', pos: vec(x, y), radius });
/** 20 u in from the right edge, mid-height. */
const CAMP = circle('camp', 180, 50);
const BEND = circle('bend', 120, 50, 3);
const END = circle('end', 80, 50, 3);
/** Near the top edge at the far left: an authored way in. */
const ROAD_END: RectRegion = { kind: 'region', id: 'road-end', shape: 'rect', pos: vec(20, 4), width: 10, height: 8 };
const FAR_A = vec(10, 90);
const AWAY = vec(150, 90);

const near = (d: Dot, p: Vec2, within: number) => Math.hypot(d.pos.x - p.x, d.pos.y - p.y) <= within;
const inWorld = (p: Vec2) => p.x >= 0 && p.y >= 0 && p.x <= WORLD.width && p.y <= WORLD.height;
const edgeDistance = (p: Vec2) => Math.min(p.x, p.y, WORLD.width - p.x, WORLD.height - p.y);

function arrivalsSim(spawn: Omit<Spawn, 'kind'>): Simulation {
  const sim = new Simulation({
    reinforcementPool: 0,
    world: WORLD,
    regions: [CAMP, BEND, END, ROAD_END],
    ruleset: { arrivals: 'enter', timers: [], triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', ...spawn }] })] },
  });
  sim.addDot(createDot({ id: 1, side: 'A', pos: FAR_A, maxHp: 1000 }));
  sim.addDot(createDot({ id: 2, side: 'B', pos: vec(10, 10), maxHp: 1000 }));
  return sim;
}

const wave = (sim: Simulation) => sim.dots.filter((d) => d.id > 2);
const run = (sim: Simulation, ticks: number) => { for (let i = 0; i < ticks; i++) sim.step(DT); };

/** Field the wave (one tick) and check it has not appeared anywhere on the field. */
function fieldOutside(sim: Simulation, count: number): void {
  sim.step(DT);
  expect(wave(sim)).toHaveLength(count);
  expect(wave(sim).some((d) => inWorld(d.pos))).toBe(false);
}

/** Step `ticks` times, recording where and when each new dot first stood inside the world. */
function watchEntries(sim: Simulation, ticks: number, seen = new Map<number, { at: Vec2; tick: number }>()) {
  for (let i = 0; i < ticks; i++) {
    sim.step(DT);
    for (const d of wave(sim)) if (!seen.has(d.id) && inWorld(d.pos)) seen.set(d.id, { at: { ...d.pos }, tick: i });
  }
  return seen;
}

describe('a wave that arrives', () => {
  it('stands outside the world on the tick it is fielded, then walks in over the nearest edge to its region', () => {
    const sim = arrivalsSim({ side: 'B', regionId: 'camp', count: 9 });
    fieldOutside(sim, 9);

    const entries = watchEntries(sim, 60 * 6);

    expect(entries.size).toBe(9);
    for (const { at } of entries.values()) {
      expect(edgeDistance(at)).toBeLessThan(1);
      expect(at.x).toBeGreaterThan(WORLD.width - 1);
      expect(Math.abs(at.y - CAMP.pos.y)).toBeLessThan(5);
    }
    expect(wave(sim).every((d) => near(d, CAMP.pos, 8))).toBe(true);
  });

  it('files in as a column rather than one block over the edge', () => {
    const sim = arrivalsSim({ side: 'B', regionId: 'camp', count: 12 });
    const ticks = [...watchEntries(sim, 60 * 6).values()].map((e) => e.tick);

    expect(ticks).toHaveLength(12);
    expect(Math.max(...ticks) - Math.min(...ticks)).toBeGreaterThanOrEqual(30);
  });

  it('comes in by an authored region: over the edge beside it, then through it', () => {
    const sim = arrivalsSim({ side: 'B', regionId: 'end', count: 3, enter: 'road-end' });
    fieldOutside(sim, 3);
    const passed = new Set<number>();
    const entries = new Map<number, { at: Vec2; tick: number }>();
    for (let t = 0; t < 60 * 12; t++) {
      watchEntries(sim, 1, entries);
      for (const d of wave(sim)) if (pointInRegion(d.pos, ROAD_END)) passed.add(d.id);
    }

    expect(entries.size).toBe(3);
    for (const { at } of entries.values()) {
      expect(at.y).toBeLessThan(1);
      expect(Math.abs(at.x - ROAD_END.pos.x)).toBeLessThan(6);
    }
    expect(passed.size).toBe(3);
    expect(wave(sim).every((d) => near(d, END.pos, 6))).toBe(true);
  });

  it('is deterministic: two runs field the same ids at the same places, on the way in and after', () => {
    const snapshot = (ticks: number) => {
      const sim = arrivalsSim({ side: 'B', regionId: 'camp', count: 7, route: ['bend', 'end'] });
      run(sim, ticks);
      return wave(sim).map((d) => [d.id, d.pos.x, d.pos.y]);
    };

    expect(snapshot(5)).toEqual(snapshot(5));
    expect(snapshot(60 * 4)).toEqual(snapshot(60 * 4));
  });
});

describe('once it reaches its region it behaves as a wave fielded there', () => {
  it('a routed wave goes on along its route, deaf to orders until it ends', () => {
    const sim = arrivalsSim({ side: 'B', regionId: 'camp', count: 4, route: ['bend', 'end'] });
    fieldOutside(sim, 4);
    applyMoveOrder(sim.dots, { owner: 'B', selection: { kind: 'all' }, path: [AWAY] }, sim.navGrid);

    run(sim, 60 * 20);

    expect(near(sim.dots.find((d) => d.id === 2)!, AWAY, 8)).toBe(true);
    expect(wave(sim).every((d) => near(d, END.pos, 8))).toBe(true);
  });

  it('a guarding wave digs in at the region: deaf to orders, it goes for a foe only within its reach', () => {
    const sim = arrivalsSim({ side: 'B', regionId: 'camp', count: 4, guard: 10 });
    fieldOutside(sim, 4);
    run(sim, 60 * 6);
    applyMoveOrder(sim.dots, { owner: 'B', selection: { kind: 'all' }, path: [FAR_A] }, sim.navGrid);
    const foe = sim.dots.find((d) => d.id === 1)!;
    foe.pos = vec(CAMP.pos.x - 25, CAMP.pos.y);

    run(sim, 60 * 4);
    expect(wave(sim).every((d) => near(d, CAMP.pos, 8))).toBe(true);
    expect(foe.hp).toBe(1000);

    foe.pos = vec(CAMP.pos.x - 9, CAMP.pos.y);
    run(sim, 60 * 4);
    expect(foe.hp).toBeLessThan(1000);
  });

  it('a hunting wave reaches its region before it hunts', () => {
    const sim = arrivalsSim({ side: 'B', regionId: 'camp', count: 3, hunt: true });
    const foe = sim.dots.find((d) => d.id === 1)!;
    foe.maxHp = 1;
    foe.hp = 1;
    fieldOutside(sim, 3);
    let reachedCamp = false;
    for (let t = 0; t < 60 * 40 && sim.dots.includes(foe); t++) {
      sim.step(DT);
      if (wave(sim).some((d) => near(d, CAMP.pos, 4))) reachedCamp = true;
    }

    expect(reachedCamp).toBe(true);
    expect(sim.dots.includes(foe)).toBe(false);
  });

  it('a free wave that waits for orders starts its wait only once it has arrived', () => {
    const hold = 6;
    const sim = arrivalsSim({ side: 'A', regionId: 'camp', count: 4, route: ['end'], free: true, holdSeconds: hold });
    fieldOutside(sim, 4);
    let arrivedAt = -1;
    for (let t = 0; t < 60 * 10 && arrivedAt < 0; t++) {
      sim.step(DT);
      if (wave(sim).every((d) => near(d, CAMP.pos, 6))) arrivedAt = t;
    }
    expect(arrivedAt).toBeGreaterThan(0);

    run(sim, 60 * (hold - 1));
    expect(wave(sim).every((d) => near(d, CAMP.pos, 6))).toBe(true);

    run(sim, 60 * 20);
    expect(wave(sim).every((d) => near(d, END.pos, 8))).toBe(true);
  });
});

describe('orders on the way in', () => {
  it('a free wave takes its side’s orders while still walking in, and goes where it was sent', () => {
    const sim = arrivalsSim({ side: 'A', regionId: 'camp', count: 4, route: ['end'], free: true });
    fieldOutside(sim, 4);
    run(sim, 10);
    expect(wave(sim).some((d) => near(d, CAMP.pos, 6))).toBe(false);
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [AWAY] }, sim.navGrid);

    run(sim, 60 * 20);

    expect(wave(sim).every((d) => near(d, AWAY, 8))).toBe(true);
  });
});

describe('a tally that never takes the field', () => {
  it('enter: false fields the dot in its region at once, where the same effects can evacuate it', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      world: WORLD,
      regions: [CAMP],
      ruleset: {
        arrivals: 'enter',
        timers: [],
        triggers: [
          trigger('a-tally', { effects: [
            { kind: 'spawnUnits', side: 'B', regionId: 'camp', count: 1, role: 'civilian', enter: false },
            { kind: 'evacuate', side: 'B', regionId: 'camp', role: 'civilian' },
          ] }),
          trigger('b-counted', { conditions: [{ kind: 'evacuatedAtLeast', side: 'B', atLeast: 1, role: 'civilian' }], effects: [{ kind: 'declareVictory', side: 'A', reason: 'tally' }] }),
        ],
      },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: FAR_A }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(10, 10) }));
    run(sim, 2);

    expect(sim.getMatchResult()).toMatchObject({ winner: 'A', reason: 'tally' });
  });

  it('enter: false fields an ordinary wave in place', () => {
    const sim = arrivalsSim({ side: 'B', regionId: 'camp', count: 4, enter: false });
    sim.step(DT);

    expect(wave(sim).every((d) => near(d, CAMP.pos, 6))).toBe(true);
  });
});

describe('respawns arrive too', () => {
  it('a reserve-pool replacement first appears beyond the edge and walks to its muster', () => {
    const sim = new Simulation({
      reinforcementPool: 2,
      respawnDelay: 0.5,
      world: WORLD,
      spawnA: vec(100, 70),
      spawnB: vec(100, 30),
      ruleset: { arrivals: 'enter', timers: [], triggers: [] },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(100, 60) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(100, 30), maxHp: 1000 }));
    sim.step(DT);
    sim.dots.find((d) => d.id === 1)!.hp = 0;

    const firstSeen = new Map<number, Vec2>();
    for (let t = 0; t < 60 * 8; t++) {
      sim.step(DT);
      for (const d of sim.dots) if (d.id > 2 && !firstSeen.has(d.id)) firstSeen.set(d.id, { ...d.pos });
    }

    expect(firstSeen.size).toBe(1);
    const [id, at] = [...firstSeen.entries()][0]!;
    expect(inWorld(at)).toBe(false);
    expect(near(sim.dots.find((d) => d.id === id)!, vec(100, 70), 4)).toBe(true);
  });
});

describe('a copied ruleset', () => {
  it('keeps its arrivals: a sim built from the copy still walks waves in', () => {
    const rules: Ruleset = { arrivals: 'enter', timers: [], triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'camp', count: 3 }] })] };
    const sim = new Simulation({ reinforcementPool: 0, world: WORLD, regions: [CAMP], ruleset: cloneRuleset(rules) });
    sim.addDot(createDot({ id: 1, side: 'A', pos: FAR_A }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(10, 10) }));

    fieldOutside(sim, 3);
  });
});

/** A door inside the world: a gaol or guardroom the wave files out of. */
const DOOR = circle('door', 100, 20, 2);

function emergeSim(spawn: Omit<Spawn, 'kind'>, arrivals = true): Simulation {
  const sim = new Simulation({
    reinforcementPool: 0,
    world: WORLD,
    regions: [CAMP, BEND, END, ROAD_END, DOOR],
    ruleset: { ...(arrivals ? { arrivals: 'enter' as const } : {}), timers: [], triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', ...spawn }] })] },
  });
  sim.addDot(createDot({ id: 1, side: 'A', pos: FAR_A, maxHp: 1000 }));
  sim.addDot(createDot({ id: 2, side: 'B', pos: vec(10, 10), maxHp: 1000 }));
  return sim;
}

describe('a wave that emerges from an in-world source', () => {
  it('files out of its door a rank at a time, at most three abreast, then walks to its region', () => {
    const sim = emergeSim({ side: 'B', regionId: 'end', count: 6, emerge: 'door' });
    sim.step(DT);
    expect(wave(sim).length).toBeLessThanOrEqual(1);

    const firsts = new Map<number, { at: Vec2; tick: number }>();
    for (let i = 0; i < 60 * 8; i++) {
      sim.step(DT);
      for (const d of wave(sim)) if (!firsts.has(d.id)) firsts.set(d.id, { at: { ...d.pos }, tick: i });
    }

    expect(firsts.size).toBe(6);
    const perTick = new Map<number, number>();
    for (const { tick } of firsts.values()) perTick.set(tick, (perTick.get(tick) ?? 0) + 1);
    expect(Math.max(...perTick.values())).toBe(3);
    expect(perTick.size).toBe(2);
    for (const { at } of firsts.values()) expect(Math.hypot(at.x - DOOR.pos.x, at.y - DOOR.pos.y)).toBeLessThanOrEqual(2.5);
    for (const d of wave(sim)) expect(pointInRegion(d.pos, { ...END, radius: 6 })).toBe(true);
  });

  it('a following wave comes out of the door and goes after its side, with no walk to the region first', () => {
    const sim = emergeSim({ side: 'A', regionId: 'camp', count: 4, emerge: 'door', follow: true, role: 'civilian' });
    run(sim, 60 * 6);
    const freed = wave(sim);
    expect(freed).toHaveLength(4);
    for (const d of freed) expect(near(d, CAMP.pos, 20)).toBe(false);
    for (const d of freed) expect(Math.hypot(d.pos.x - FAR_A.x, d.pos.y - FAR_A.y)).toBeLessThan(Math.hypot(DOOR.pos.x - FAR_A.x, DOOR.pos.y - FAR_A.y));
  });

  it('a side whose only fighters are still to come out is not ground out', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      world: WORLD,
      regions: [CAMP, DOOR],
      ruleset: { arrivals: 'enter', timers: [], triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'camp', count: 5, emerge: 'door' }] })] },
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: FAR_A, maxHp: 1000 }));
    sim.step(DT);
    expect(sim.getMatchResult()).toBeNull();
    run(sim, 60 * 3);
    expect(sim.getMatchResult()).toBeNull();
    expect(sim.dots.filter((d) => d.side === 'B')).toHaveLength(5);
  });

  it('is deterministic: two runs field the same ids at the same places', () => {
    const trace = () => {
      const sim = emergeSim({ side: 'B', regionId: 'end', count: 5, emerge: 'door', hunt: true });
      run(sim, 60 * 3);
      return sim.dots.map((d) => [d.id, d.pos.x, d.pos.y]);
    };
    expect(trace()).toEqual(trace());
  });

  it('without arrivals it is fielded in its region at once, as before', () => {
    const sim = emergeSim({ side: 'B', regionId: 'end', count: 4, emerge: 'door' }, false);
    sim.step(DT);
    expect(wave(sim)).toHaveLength(4);
    for (const d of wave(sim)) expect(near(d, END.pos, 4)).toBe(true);
  });
});
