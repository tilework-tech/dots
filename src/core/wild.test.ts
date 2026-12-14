/**
 * Wild animals (deer, and a herd of the player's own): non-combatant dots that bolt
 * from any armed dot that comes near, exercised through the public `Simulation` and
 * real move orders only.
 */
import { describe, expect, it } from 'vitest';
import { applyMoveOrder, ringIds } from '../input/order';
import { createDot, WILD_DOT_MAX_HP } from './dot';
import type { Dot } from './dot';
import type { CircleRegion } from './entities';
import { createObstacle } from './obstacle';
import type { Ruleset } from './ruleset';
import { Simulation, WILD_FLEE_RADIUS } from './simulation';
import type { SimulationOptions } from './simulation';
import { vec } from './vec2';
import type { Vec2 } from './vec2';

const DT = 1 / 60;
const WILD = 'wild';

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

function deer(id: number, pos: Vec2): Dot {
  return createDot({ id, side: WILD, role: 'civilian', wild: true, pos, maxHp: WILD_DOT_MAX_HP });
}

function hunter(id: number, pos: Vec2): Dot {
  return createDot({ id, side: 'A', pos });
}

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function alive(sim: Simulation, id: number): Dot | undefined {
  return sim.dots.find((d) => d.id === id);
}

/** Chase for `seconds`, re-aiming every hunter at the deer's current position every half second. */
function chase(sim: Simulation, hunters: number[], quarry: number, seconds: number): void {
  for (let t = 0; t < seconds * 60; t++) {
    const prey = alive(sim, quarry);
    if (prey === undefined) return;
    if (t % 30 === 0) {
      applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: hunters }, path: [prey.pos] }, sim.navGrid);
    }
    sim.step(DT);
  }
}

function openField(extra: Partial<SimulationOptions> = {}): Simulation {
  return new Simulation({ reinforcementPool: 0, world: { width: 1000, height: 1000 }, ...extra });
}

describe('wild animals', () => {
  it('graze in place while every armed dot is beyond the flee radius', () => {
    const sim = openField();
    sim.addDot(deer(1, vec(500, 500)));
    sim.addDot(hunter(2, vec(500 - WILD_FLEE_RADIUS - 6, 500)));

    step(sim, 120);

    expect(alive(sim, 1)!.pos).toEqual(vec(500, 500));
  });

  it('bolt straight away from an armed dot that comes within the flee radius, then settle once clear', () => {
    const sim = openField();
    sim.addDot(deer(1, vec(500, 500)));
    sim.addDot(hunter(2, vec(500 - WILD_FLEE_RADIUS / 2, 500)));

    step(sim, 60);
    const fled = { ...alive(sim, 1)!.pos };
    expect(fled.x).toBeGreaterThan(505);
    expect(Math.abs(fled.y - 500)).toBeLessThan(1);

    step(sim, 180);
    const settled = alive(sim, 1)!;
    expect(dist(settled.pos, alive(sim, 2)!.pos)).toBeGreaterThanOrEqual(WILD_FLEE_RADIUS);
    expect(Math.hypot(settled.vel.x, settled.vel.y)).toBeLessThan(0.01);
  });

  it('do not bolt from another animal or from a civilian', () => {
    const sim = openField();
    sim.addDot(deer(1, vec(500, 500)));
    sim.addDot(deer(2, vec(500 + WILD_FLEE_RADIUS / 2, 500)));
    sim.addDot(createDot({ id: 3, side: 'A', role: 'civilian', pos: vec(500, 500 + WILD_FLEE_RADIUS / 2) }));

    step(sim, 60);

    expect(dist(alive(sim, 1)!.pos, vec(500, 500))).toBeLessThan(1);
    expect(dist(alive(sim, 2)!.pos, vec(500 + WILD_FLEE_RADIUS / 2, 500))).toBeLessThan(1);
  });

  it('bolt from an armed dot of any side', () => {
    const sim = openField();
    sim.addDot(deer(1, vec(500, 500)));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(500, 500 - WILD_FLEE_RADIUS / 3) }));

    step(sim, 20);

    expect(alive(sim, 1)!.pos.y).toBeGreaterThan(501);
  });

  it('run away from two armed dots on one side, the nearer pushing harder', () => {
    const sim = openField();
    sim.addDot(deer(1, vec(500, 500)));
    sim.addDot(hunter(2, vec(500 - WILD_FLEE_RADIUS / 3, 500)));
    sim.addDot(hunter(3, vec(500, 500 - WILD_FLEE_RADIUS / 2)));

    step(sim, 30);

    const prey = alive(sim, 1)!;
    expect(prey.pos.x - 500).toBeGreaterThan(prey.pos.y - 500);
    expect(prey.pos.y).toBeGreaterThan(500);
    expect(dist(prey.pos, vec(500, 500))).toBeGreaterThan(3);
  });

  it('stand pinned between armed dots on opposite sides', () => {
    const sim = openField();
    sim.addDot(deer(1, vec(500, 500)));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(500, 500 - WILD_FLEE_RADIUS / 3) }));
    sim.addDot(hunter(3, vec(500, 500 + WILD_FLEE_RADIUS / 2)));

    step(sim, 30);

    expect(dist(alive(sim, 1)!.pos, vec(500, 500))).toBeLessThan(0.5);
  });

  it('slide along a wall they are driven against instead of being pinned to it', () => {
    const sim = openField({
      obstacles: [createObstacle({ pos: vec(520, 500), footprint: { kind: 'rect', halfWidth: 4, halfHeight: 200, axis: vec(1, 0) } })],
    });
    sim.addDot(deer(1, vec(510, 500)));
    sim.addDot(hunter(2, vec(496, 500)));

    chase(sim, [2], 1, 8);

    const prey = alive(sim, 1);
    expect(prey).toBeDefined();
    expect(Math.abs(prey!.pos.y - 500)).toBeGreaterThan(40);
    expect(prey!.pos.x).toBeLessThan(516);
  });

  it('stand at bay inside the world when every way out is shut', () => {
    const sim = new Simulation({ reinforcementPool: 0, world: { width: 8, height: 8 } });
    sim.addDot(deer(1, vec(2, 2)));
    sim.addDot(hunter(2, vec(6, 6)));

    step(sim, 60);

    const prey = alive(sim, 1)!;
    expect(prey.pos.x).toBeGreaterThanOrEqual(0);
    expect(prey.pos.y).toBeGreaterThanOrEqual(0);
  });

  it('are counted as lost to their side when taken', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'a-brief',
          when: 'everyTick',
          conditions: [],
          effects: [{ kind: 'setObjective', text: 'Take a deer', counter: { kind: 'lost', side: WILD, target: 1 } }],
          once: true,
          enabled: true,
        },
        {
          id: 'b-taken',
          when: 'everyTick',
          conditions: [{ kind: 'lostAtLeast', side: WILD, atLeast: 1 }],
          effects: [{ kind: 'declareVictory', side: 'A', reason: 'taken' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = openField({ ruleset });
    sim.addDot(deer(1, vec(500, 500)));
    sim.addDot(hunter(2, vec(500 - WILD_FLEE_RADIUS - 2, 500)));
    sim.addDot(hunter(3, vec(500 + WILD_FLEE_RADIUS + 2, 500)));

    step(sim, 1);
    expect(sim.getMatchStatus().objective).toEqual({ text: 'Take a deer', progress: { done: 0, target: 1 } });

    chase(sim, [2, 3], 1, 10);

    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'taken' });
    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 1, target: 1 });
    expect(sim.getLostCount(WILD)).toBe(1);
    expect(sim.getLostCount('A')).toBe(0);
  });
});

/** A packed disc of `n` hunters round `at`, as a drag drops them, with ids from `first`. */
function band(sim: Simulation, first: number, n: number, at: Vec2): number[] {
  const ids: number[] = [];
  for (let k = 0; k < n; k++) {
    const ring = Math.ceil(k / 6);
    const turn = (k * Math.PI) / 3;
    sim.addDot(hunter(first + k, vec(at.x + Math.cos(turn) * ring * 2.2, at.y + Math.sin(turn) * ring * 2.2)));
    ids.push(first + k);
  }
  return ids;
}

/** `bands` (angle off the deer in radians, distance) of three hunters each close on a deer grazing at (500, 500) for `seconds`; whether they took it. */
function closeIn(bands: readonly (readonly [number, number])[], seconds: number, perBand = 3): boolean {
  const sim = openField();
  sim.addDot(deer(1, vec(500, 500)));
  const ids = bands.map(([angle, distance], i) => band(sim, 10 + i * 10, perBand, vec(500 + Math.cos(angle) * distance, 500 + Math.sin(angle) * distance)));
  for (let t = 0; t < seconds * 60 && alive(sim, 1) !== undefined; t++) {
    if (t % 30 === 0) {
      for (const group of ids) applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: group }, path: [alive(sim, 1)!.pos] }, sim.navGrid);
    }
    sim.step(DT);
  }
  return alive(sim, 1) === undefined;
}

describe('a deer closed on from two sides', () => {
  // Eight headings round the deer, the second band a little off the line and further out, as a player places them.
  const headings = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4 + 0.1);
  const OFF_LINE = (20 * Math.PI) / 180;

  it('is taken by two bands closing from opposite sides, even off the line and unevenly', () => {
    for (const angle of headings) {
      expect(closeIn([[angle, 26], [angle + Math.PI + OFF_LINE, 34]], 10), `heading ${angle.toFixed(2)}`).toBe(true);
      expect(closeIn([[angle, 30], [angle + Math.PI - OFF_LINE, 24]], 10), `heading ${angle.toFixed(2)}`).toBe(true);
    }
  });

  it('outruns one band closing from one side, however many are in it', () => {
    for (const angle of headings) {
      expect(closeIn([[angle, 26]], 20)).toBe(false);
      expect(closeIn([[angle, 26]], 20, 6)).toBe(false);
    }
  });

  it('outruns two bands closing from the same side', () => {
    for (const angle of headings) expect(closeIn([[angle, 26], [angle + 0.5, 32]], 20)).toBe(false);
  });
});

describe("a herd of the player's own", () => {
  function cow(id: number, pos: Vec2): Dot {
    return createDot({ id, side: 'A', role: 'civilian', wild: true, pos, maxHp: WILD_DOT_MAX_HP });
  }

  it("bolts from the player's own soldiers", () => {
    const sim = openField();
    sim.addDot(cow(1, vec(500, 500)));
    sim.addDot(hunter(2, vec(500 - WILD_FLEE_RADIUS / 2, 500)));

    step(sim, 60);

    expect(alive(sim, 1)!.pos.x).toBeGreaterThan(505);
  });

  it("is not hurt by the player's own soldiers it stands at bay against", () => {
    const sim = new Simulation({ reinforcementPool: 0, world: { width: 8, height: 8 } });
    sim.addDot(cow(1, vec(2, 2)));
    sim.addDot(hunter(2, vec(4, 4)));

    step(sim, 120);

    expect(alive(sim, 1)!.hp).toBe(WILD_DOT_MAX_HP);
  });

  it('is cut down by an enemy soldier that reaches it', () => {
    const sim = openField();
    sim.addDot(cow(1, vec(500, 500)));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(500 - WILD_FLEE_RADIUS - 2, 500) }));
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(500 + WILD_FLEE_RADIUS + 2, 500) }));

    for (let t = 0; t < 60 * 10 && alive(sim, 1) !== undefined; t++) {
      if (t % 30 === 0) applyMoveOrder(sim.dots, { owner: 'B', selection: { kind: 'ids', ids: [2, 3] }, path: [alive(sim, 1)!.pos] }, sim.navGrid);
      sim.step(DT);
    }

    expect(alive(sim, 1)).toBeUndefined();
  });

  it('goes along with herd-mates bolting beside it, out of reach of the drover himself, and settles with them', () => {
    const sim = openField();
    // A column of cattle 5 apart; the drover stands behind the last, out of reach of the rest.
    for (let i = 0; i < 6; i++) sim.addDot(cow(1 + i, vec(500 - i * 5, 500)));
    sim.addDot(hunter(9, vec(475 - WILD_FLEE_RADIUS / 2, 500)));

    chase(sim, [9], 6, 3);
    const lead = alive(sim, 1)!.pos.x;
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [9] }, path: [alive(sim, 9)!.pos] }, sim.navGrid);
    step(sim, 60 * 8);

    expect(lead).toBeGreaterThan(510);
    for (let i = 0; i < 6; i++) expect(Math.hypot(alive(sim, 1 + i)!.vel.x, alive(sim, 1 + i)!.vel.y)).toBeLessThan(0.01);
  });

  it('is not drawn along by a herd-mate bolting far off', () => {
    const sim = openField();
    sim.addDot(cow(1, vec(500, 500)));
    sim.addDot(cow(2, vec(470, 500)));
    sim.addDot(hunter(9, vec(470 - WILD_FLEE_RADIUS / 2, 500)));

    step(sim, 60);

    expect(alive(sim, 2)!.pos.x).toBeGreaterThan(475);
    expect(alive(sim, 1)!.pos).toEqual(vec(500, 500));
  });

  it('takes no orders from the player', () => {
    const sim = openField();
    sim.addDot(cow(1, vec(500, 500)));
    sim.addDot(hunter(2, vec(100, 100)));

    const grabbed = applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [vec(900, 500)] }, sim.navGrid);
    step(sim, 120);

    expect(grabbed).toBe(1);
    expect(ringIds(sim.dots, 'A', vec(500, 500), 10)).toEqual([]);
    expect(alive(sim, 1)!.pos).toEqual(vec(500, 500));
    expect(alive(sim, 2)!.pos.x).toBeGreaterThan(100);
  });

  it("is hunted by raiders who ride for the player's civilians, ahead of a nearer soldier", () => {
    const sim = openField({
      regions: [
        { kind: 'region', id: 'start', shape: 'circle', pos: vec(300, 500), radius: 4 },
        { kind: 'region', id: 'end', shape: 'circle', pos: vec(310, 500), radius: 4 },
      ],
      ruleset: {
        timers: [],
        triggers: [
          {
            id: 'raid',
            when: 'everyTick',
            conditions: [],
            effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'start', count: 2, route: ['end'], hunt: true, quarry: 'civilian' }],
            once: true,
            enabled: true,
          },
        ],
      },
    });
    sim.addDot(cow(1, vec(700, 500)));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(250, 500), maxHp: 1000 }));

    step(sim, 60 * 8);

    const raiders = sim.dots.filter((d) => d.side === 'B');
    expect(raiders).toHaveLength(2);
    for (const raider of raiders) expect(raider.pos.x).toBeGreaterThan(340);
  });

  it('keeps together as a body when drovers in a bunch press it from behind, rather than fanning out to the sides', () => {
    const sim = openField();
    // A 4 x 4 herd 5 apart round (500, 500), and three drovers in a bunch behind it.
    for (let i = 0; i < 16; i++) sim.addDot(cow(1 + i, vec(492.5 + (i % 4) * 5, 492.5 + Math.floor(i / 4) * 5)));
    const drovers = [20, 21, 22];
    drovers.forEach((id, k) => sim.addDot(hunter(id, vec(474, 498 + k * 2))));
    const herd = (): Dot[] => sim.dots.filter((d) => d.wild === true);

    // Every second the bunch is sent to stand 8 behind the herd's rearmost beast, level with its middle.
    for (let t = 0; t < 60 * 10; t++) {
      if (t % 60 === 0) {
        const cattle = herd();
        const rear = Math.min(...cattle.map((c) => c.pos.x));
        const midY = cattle.reduce((s, c) => s + c.pos.y, 0) / cattle.length;
        applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: drovers }, path: [vec(rear - 8, midY)] }, sim.navGrid);
      }
      sim.step(DT);
    }

    const ys = herd().map((c) => c.pos.y);
    expect(Math.min(...herd().map((c) => c.pos.x))).toBeGreaterThan(540);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(30);
  });
});

describe('a herd driven off by a march', () => {
  const RANGE: CircleRegion = { kind: 'region', id: 'range', shape: 'circle', pos: vec(500, 500), radius: 30 };
  const RIDGE: CircleRegion = { kind: 'region', id: 'ridge', shape: 'circle', pos: vec(800, 500), radius: 6 };

  /** Three deer grazing in `range`; on the first tick the wild side marches to `ridge`. A wall stands between them. */
  function herdSim(): Simulation {
    const sim = openField({
      regions: [RANGE, RIDGE],
      obstacles: [createObstacle({ pos: vec(650, 500), footprint: { kind: 'rect', halfWidth: 4, halfHeight: 40, axis: vec(1, 0) } })],
      ruleset: {
        timers: [],
        triggers: [
          {
            id: 'break',
            when: 'everyTick',
            conditions: [],
            effects: [{ kind: 'march', side: WILD, regionId: 'range', route: ['ridge'] }],
            once: true,
            enabled: true,
          },
        ],
      },
    });
    for (const [i, dy] of [-10, 0, 10].entries()) sim.addDot(deer(1 + i, vec(500, 500 + dy)));
    return sim;
  }
  const herd = (sim: Simulation) => sim.dots.filter((d) => d.wild === true);

  /** The tick on which every deer is within 8 of the ridge, or -1 within a minute. */
  function arrival(sim: Simulation): number {
    for (let t = 0; t < 60 * 60; t++) {
      if (herd(sim).every((d) => dist(d.pos, RIDGE.pos) < 8)) return t;
      sim.step(DT);
    }
    return -1;
  }

  it('runs round cover to the end of its route with no one near, and grazes there', () => {
    const sim = herdSim();

    step(sim, 60 * 60);

    expect(herd(sim)).toHaveLength(3);
    for (const d of herd(sim)) {
      expect(dist(d.pos, RIDGE.pos)).toBeLessThan(8);
      expect(Math.hypot(d.vel.x, d.vel.y)).toBeLessThan(0.01);
    }
  });

  it('runs on past an armed dot standing beside its way, without turning back', () => {
    const unhindered = arrival(herdSim());
    const sim = herdSim();
    sim.addDot(hunter(9, vec(560, 520)));
    let closest = Infinity;
    const watch = sim.step.bind(sim);
    sim.step = (dt: number) => {
      watch(dt);
      for (const d of herd(sim)) closest = Math.min(closest, dist(d.pos, alive(sim, 9)!.pos));
    };

    const passed = arrival(sim);

    expect(closest).toBeLessThan(WILD_FLEE_RADIUS);
    expect(unhindered).toBeGreaterThan(0);
    expect(passed).toBeGreaterThan(0);
    expect(passed).toBeLessThanOrEqual(unhindered + 30);
  });

  it('bolts from an armed dot again once it has reached the end', () => {
    const sim = herdSim();
    step(sim, 60 * 60);
    sim.addDot(hunter(9, vec(RIDGE.pos.x - WILD_FLEE_RADIUS / 2, RIDGE.pos.y)));

    step(sim, 60);

    for (const d of herd(sim)) expect(d.pos.x).toBeGreaterThan(RIDGE.pos.x + 4);
  });
});
