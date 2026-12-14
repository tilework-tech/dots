import { describe, expect, it } from 'vitest';

import { createDot, Simulation, vec } from '../core/index';
import type { CircleRegion, Simulation as Sim, Vec2 } from '../core/index';
import { applyMoveOrder } from '../input/order';
import { reliefFinale } from './relief';

const DT = 1 / 60;
const EDGE: CircleRegion = { kind: 'region', id: 'edge', shape: 'circle', pos: vec(10, 50), radius: 6 };
const CAMP_YARD: CircleRegion = { kind: 'region', id: 'camp-yard', shape: 'circle', pos: vec(170, 50), radius: 6 };
const RELIEF = 12;
const ARRIVES_TICK = 30;

/** A 200×100 field: our edge on the west, their camp on the east, one tough enemy soldier (by default between); the relief is due at tick 30. */
function finaleSim(enemyAt: Vec2 = vec(60, 50)): Sim {
  const sim = new Simulation({
    world: { width: 200, height: 100 },
    reinforcementPool: 0,
    regions: [EDGE, CAMP_YARD],
    capturePoints: [{ id: 'camp', pos: CAMP_YARD.pos, radius: 8, owner: 'B', capturableBy: [] }],
    ruleset: {
      timers: [],
      triggers: reliefFinale({
        id: 'relieved',
        arrives: [{ kind: 'timerElapsed', ticks: ARRIVES_TICK }],
        from: 'edge',
        count: RELIEF,
        camp: 'camp',
        text: 'The relief is here',
        reason: 'relieved',
      }),
    },
  });
  sim.addDot(createDot({ id: 1, side: 'B', pos: enemyAt, maxHp: 1000 }));
  return sim;
}

const relief = (sim: Sim) => sim.dots.filter((d) => d.side === 'A');
const near = (p: Vec2, q: Vec2, within: number) => Math.hypot(p.x - q.x, p.y - q.y) <= within;

function step(sim: Sim, ticks: number): void {
  for (let i = 0; i < ticks && sim.getMatchResult() === null; i++) sim.step(DT);
}

describe('reliefFinale', () => {
  it('brings the relief on at our edge, where it stands ready rather than going after the enemy', () => {
    const sim = finaleSim();

    step(sim, ARRIVES_TICK + 60 * 8);

    expect(relief(sim)).toHaveLength(RELIEF);
    expect(relief(sim).every((d) => near(d.pos, EDGE.pos, 15))).toBe(true);
    expect(sim.dots.find((d) => d.id === 1)!.hp).toBe(1000);
  });

  it('puts the whole relief under the player’s orders the moment it arrives', () => {
    const sim = finaleSim();
    step(sim, ARRIVES_TICK + 2);
    const to = vec(30, 85);
    expect(relief(sim)).toHaveLength(RELIEF);

    const grabbed = applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: relief(sim).map((d) => d.id) }, path: [to] }, sim.navGrid);
    step(sim, 60 * 8);

    expect(grabbed).toBe(RELIEF);
    expect(relief(sim).every((d) => near(d.pos, to, 10))).toBe(true);
  });

  it('wins once the player leads the relief onto their camp', () => {
    const sim = finaleSim(vec(100, 95));
    step(sim, ARRIVES_TICK + 2);

    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: relief(sim).map((d) => d.id) }, path: [CAMP_YARD.pos] }, sim.navGrid);
    step(sim, 60 * 40);

    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'relieved' });
  });
});
