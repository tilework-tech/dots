import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import type { Dot } from './dot';
import type { Trigger } from './ruleset';
import { Simulation } from './simulation';
import type { SimulationOptions } from './simulation';
import { distance, length, vec } from './vec2';
import type { Vec2 } from './vec2';
import { applyMoveOrder } from '../input/order';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

/** A block of `count` A dots on a 2.2 grid, `cols` wide, its top-left dot at `origin`. */
function block(sim: Simulation, origin: Vec2, count: number, cols: number): Dot[] {
  const dots: Dot[] = [];
  for (let i = 0; i < count; i++) {
    dots.push(sim.addDot(createDot({ id: i + 1, side: 'A', pos: vec(origin.x + (i % cols) * 2.2, origin.y + Math.floor(i / cols) * 2.2) })));
  }
  return dots;
}

function order(sim: Simulation, to: Vec2): void {
  applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [to] }, sim.navGrid);
}

/** Step until every dot has arrived (or `seconds` run out); returns the seconds taken, or Infinity. */
function untilArrived(sim: Simulation, seconds: number): number {
  for (let t = 0; t < seconds * 60; t++) {
    sim.step(DT);
    if (sim.dots.every((d) => d.arrived)) return (t + 1) / 60;
  }
  return Infinity;
}

function rect(id: string, x: number, y: number, halfWidth: number, halfHeight: number): NonNullable<SimulationOptions['obstacles']>[number] {
  return { id, pos: vec(x, y), footprint: { kind: 'rect', halfWidth, halfHeight, axis: vec(1, 0) } };
}

describe('pathing: a destination the dots cannot reach', () => {
  // A wall right across the field at x = 60, with a gap at y 24–36 that `plug` shuts.
  function walledSim(openAt: number): Simulation {
    return new Simulation({
      world: { width: 120, height: 60 },
      obstacles: [
        rect('wall-north', 60, 12, 3, 12),
        rect('wall-south', 60, 48, 3, 12),
        rect('plug', 60, 30, 3, 6),
      ],
      reinforcementPool: 0,
      ruleset: {
        timers: [],
        triggers: [trigger('open', { conditions: [{ kind: 'timerElapsed', ticks: openAt }], effects: [{ kind: 'setObstacles', obstacleIds: ['plug'], active: false }] })],
      },
    });
  }

  it('brings an ordered group to rest on the near side, as close as it can get, instead of pressing at the wall', () => {
    const sim = walledSim(1_000_000);
    block(sim, vec(10, 20), 12, 4);

    order(sim, vec(100, 30));
    const took = untilArrived(sim, 20);

    expect(took).toBeLessThan(20);
    step(sim, 120);
    const at = sim.dots.map((d) => ({ ...d.pos }));
    step(sim, 120);
    sim.dots.forEach((d, i) => {
      expect(d.arrived).toBe(true);
      expect(distance(d.pos, at[i]!)).toBeLessThan(0.1);
      expect(length(d.vel)).toBeLessThan(0.5);
      expect(distance(d.pos, vec(56, 30))).toBeLessThan(9);
    });
  });

  it('walks a group that has come to rest at a shut gate on through once it opens', () => {
    const sim = walledSim(60 * 12);
    block(sim, vec(10, 20), 6, 3);

    order(sim, vec(100, 30));
    expect(untilArrived(sim, 10)).toBeLessThan(10);
    step(sim, 60 * 20);

    for (const d of sim.dots) {
      expect(d.arrived).toBe(true);
      expect(distance(d.pos, vec(100, 30))).toBeLessThan(8);
    }
  });
});

describe('pathing: a destination in or beside cover', () => {
  // A copse: a tight cluster of trees round (60, 40).
  const COPSE = [vec(56, 36), vec(64, 36), vec(60, 43), vec(53, 44), vec(67, 44), vec(60, 30)].map((pos, i) => ({ id: `tree-${i}`, pos, radius: 3.5 }));

  it('gathers a company sent into a copse round its edge: every dot arrives, on open ground, none on top of another', () => {
    const sim = new Simulation({ world: { width: 120, height: 80 }, obstacles: COPSE });
    block(sim, vec(5, 30), 30, 6);

    order(sim, vec(60, 40));
    const took = untilArrived(sim, 25);

    expect(took).toBeLessThan(25);
    step(sim, 120);
    for (const d of sim.dots) {
      for (const t of COPSE) expect(distance(d.pos, t.pos)).toBeGreaterThan(t.radius + d.radius - 0.05);
      expect(distance(d.pos, vec(60, 40))).toBeLessThan(20);
      for (const o of sim.dots) if (o !== d) expect(distance(o.pos, d.pos)).toBeGreaterThan(1.9);
    }
  });

  it('keeps a company sent beside a long thin wall on the side it was sent to', () => {
    // A thin wall from y 0 to y 70 at x = 60; the only way round is far to the south.
    const sim = new Simulation({ world: { width: 120, height: 80 }, obstacles: [rect('wall', 60, 35, 1, 35)] });
    block(sim, vec(10, 30), 30, 6);

    order(sim, vec(58, 35));
    const took = untilArrived(sim, 20);

    expect(took).toBeLessThan(20);
    for (const d of sim.dots) {
      expect(d.pos.x).toBeLessThan(60);
      expect(distance(d.pos, vec(58, 35))).toBeLessThan(12);
    }
  });
});

describe('pathing: crowds through corners and bridges', () => {
  it('takes a whole army round the end of a wall without the back ranks stalling at the corner', () => {
    // A wall from the north edge down to y = 50 at x = 60: everyone must turn at its southern end.
    const sim = new Simulation({ world: { width: 140, height: 80 }, obstacles: [rect('wall', 60, 25, 2, 25)] });
    block(sim, vec(15, 10), 48, 8);

    order(sim, vec(110, 15));
    expect(untilArrived(sim, 20)).toBeLessThan(20);
    for (const d of sim.dots) expect(distance(d.pos, vec(110, 15))).toBeLessThan(12);
  });

  it('files a whole army over a narrow bridge to the far bank', () => {
    // A river along x = 60 with a 3-wide bridge at y 38.5–41.5, met at an angle from the north-west.
    const sim = new Simulation({
      world: { width: 140, height: 80 },
      obstacles: [rect('river-north', 60, 19.25, 4, 19.25), rect('river-south', 60, 60.75, 4, 19.25)],
    });
    block(sim, vec(15, 5), 48, 8);

    order(sim, vec(105, 40));
    expect(untilArrived(sim, 40)).toBeLessThan(40);
    for (const d of sim.dots) expect(d.pos.x).toBeGreaterThan(64);
  });

  it('ends the bridge crossing bit-identically on two runs', () => {
    const run = (): string => {
      const sim = new Simulation({
        world: { width: 140, height: 80 },
        obstacles: [rect('river-north', 60, 19.25, 4, 19.25), rect('river-south', 60, 60.75, 4, 19.25)],
      });
      block(sim, vec(15, 5), 48, 8);
      order(sim, vec(105, 40));
      step(sim, 60 * 20);
      expect(sim.dots.some((d) => d.pos.x > 64)).toBe(true);
      return sim.dots.map((d) => `${d.pos.x},${d.pos.y},${d.vel.x},${d.vel.y},${d.arrived}`).join(';');
    };
    expect(run()).toBe(run());
  });
});

describe('pathing: a dot knocked off its route', () => {
  it('finds its way out when shoved into a pocket of cover facing away from where it is going', () => {
    // A cup open to the west at x 50–62, y 30–50; the dot's leg runs past its north lip.
    const sim = new Simulation({
      world: { width: 120, height: 80 },
      obstacles: [rect('cup-north', 56, 31, 6, 1), rect('cup-south', 56, 49, 6, 1), rect('cup-back', 61, 40, 1, 10)],
    });
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(20, 25) }));
    order(sim, vec(100, 40));
    step(sim, 30);

    // Shoved deep into the cup: the corner it was walking to, past the cup's north-east end, is now behind cover.
    dot.pos = vec(58, 40);
    dot.vel = vec(0, 0);
    expect(untilArrived(sim, 20)).toBeLessThan(20);
    expect(distance(dot.pos, vec(100, 40))).toBeLessThan(3);
  });
});
