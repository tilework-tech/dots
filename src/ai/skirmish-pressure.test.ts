import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import { buildMatchDefinition, objectivesForDef } from '../app/setup';
import { capturePointObjectives } from '../core/objective';
import { applyMoveOrder } from '../input/order';
import type { MoveOrder } from '../input/order';
import { AiController } from './controller';
import { buildBoardView } from './view';
import type { BoardView, DotView } from './view';

function dot(id: number, team: string, x: number, hp = 7): DotView {
  return { id, team, pos: { x, y: 0 }, hp, vel: { x: 1, y: 0 }, target: null, waypoints: [], arrived: false };
}

function board(dots: DotView[]): BoardView {
  return {
    dots, sides: ['A', 'B'],
    capturePoints: ['A', 'A', null, 'B', 'B'].map((owner, i) => ({
      id: `p${i}`, owner, pos: { x: i * 50, y: 0 }, radius: 10,
      capturingSide: null, captureProgress: 0, capturableBy: 'all', requires: {},
    })),
    pool: { A: 40, B: 40 }, pendingRespawns: { A: 0, B: 0 },
    spawn: { A: { x: 0, y: 0 }, B: { x: 200, y: 0 } },
    elapsed: 0, timeLimit: 600, bounds: null, obstacles: [], navGrid: null,
  };
}

const members = (o: MoveOrder) => o.selection.kind === 'ids' ? o.selection.ids : [];
const end = (o: MoveOrder) => o.path.at(-1)!;

describe('skirmish pressure', () => {
  it('musters at its forward holding point when safe holds have equal priority', () => {
    const own = Array.from({ length: 12 }, (_, i) => dot(i + 1, 'A', 50));
    const enemy = Array.from({ length: 24 }, (_, i) => dot(i + 100, 'B', 100));
    const ai = new AiController('A', { difficulty: 'hard', skirmish: true, objectivesFor: capturePointObjectives });
    const orders = ai.decide(board([...own, ...enemy]));
    expect(orders).toHaveLength(1);
    expect(end(orders[0]!).x).toBe(50);
    expect(members(orders[0]!)).toHaveLength(12);
  });

  it('keeps a fighting majority while allowing the most wounded to recover', () => {
    const own = Array.from({ length: 12 }, (_, i) => dot(i + 1, 'A', 50));
    const ai = new AiController('A', { cadence: 1, difficulty: 'hard', skirmish: true, objectivesFor: capturePointObjectives });
    const initial = ai.decide(board(own));
    expect(initial.flatMap(members)).toHaveLength(12);
    own.forEach((d, i) => { d.pos.x = 94; d.hp = 3 + i / 10; });
    const enemy = Array.from({ length: 6 }, (_, i) => dot(i + 100, 'B', 98));
    // Healthy reserves behind the line cannot disguise withdrawal of the whole wave.
    const reserves = Array.from({ length: 12 }, (_, i) => dot(i + 20, 'A', 50));
    const current = board([...own, ...enemy, ...reserves]);
    current.elapsed = 10;
    const orders = ai.decide(current);
    const recovering = orders.filter(o => end(o).x < 85).flatMap(members).filter(id => id < 20);
    expect(recovering.length).toBeGreaterThan(0);
    expect(recovering.length).toBeLessThanOrEqual(6);
    expect(recovering).toContain(1);
    expect(recovering).not.toContain(12);
    expect(orders.filter(o => end(o).x >= 90).flatMap(members).filter(id => id < 20).length).toBeGreaterThanOrEqual(6);
  });

  it('keeps campaign recovery behavior when the skirmish policy is absent', () => {
    const own = Array.from({ length: 12 }, (_, i) => dot(i + 1, 'A', 50, 3));
    const ai = new AiController('A', { difficulty: 'hard', objectivesFor: capturePointObjectives });
    const orders = ai.decide(board([...own, dot(100, 'B', 54)]));
    expect(orders.flatMap(members)).toHaveLength(12);
    expect(orders.every(o => end(o).x < 40)).toBe(true);
  });

  it('still withdraws a badly outmatched attack instead of feeding it to the enemy', () => {
    const ai = new AiController('A', { cadence: 1, difficulty: 'hard', skirmish: true, objectivesFor: capturePointObjectives });
    const own = Array.from({ length: 12 }, (_, i) => dot(i + 1, 'A', 50));
    ai.decide(board(own));
    const next = board([...own.slice(0, 3).map(d => ({ ...d, hp: 5, pos: { x: 94, y: 0 } })),
      ...Array.from({ length: 10 }, (_, i) => dot(i + 100, 'B', 100))]);
    next.elapsed = 10;
    const orders = ai.decide(next);
    expect(orders.flatMap(members)).toHaveLength(3);
    expect(orders.every(o => end(o).x === 50)).toBe(true);
  });

  it('presses at local parity even when the passive enemy has more unused reserves', () => {
    const ai = new AiController('A', { difficulty: 'hard', skirmish: true, objectivesFor: capturePointObjectives });
    const current = board([...Array.from({ length: 12 }, (_, i) => dot(i + 1, 'A', 50)),
      ...Array.from({ length: 12 }, (_, i) => dot(i + 100, 'B', 100))]);
    current.pool = { A: 0, B: 40 };
    const orders = ai.decide(current);
    expect(orders.filter(o => end(o).x === 100).flatMap(members)).toHaveLength(12);
  });

  it('lets a wounded soldier finish recovering and then rejoin the attack', () => {
    const ai = new AiController('A', { cadence: 1, difficulty: 'hard', skirmish: true, objectivesFor: capturePointObjectives });
    const own = Array.from({ length: 12 }, (_, i) => dot(i + 1, 'A', 50));
    ai.decide(board(own));
    own.forEach(d => { d.pos.x = 94; });
    own[0]!.hp = 2;
    const next = board([...own, dot(100, 'B', 98)]);
    next.elapsed = 10;
    const retreat = ai.decide(next).find(o => members(o).includes(1))!;
    expect(end(retreat).x).toBeLessThan(85);
    own[0]!.pos.x = end(retreat).x;
    own[0]!.hp = 5;
    next.elapsed = 11;
    expect(ai.decide(next).filter(o => members(o).includes(1)).every(o => end(o).x < 85)).toBe(true);
    own[0]!.hp = 6.5;
    next.elapsed = 15;
    expect(ai.decide(next).some(o => members(o).includes(1) && end(o).x >= 90)).toBe(true);
  });

  it.each([['default', undefined], ['unlimited', 'unlimited']] as const)('punishes a human army left at its base without orders (%s reinforcements)', (_label, reinforcements) => {
    const built = buildMatchDefinition({ modeId: 'linear-cp', mapId: 'union-station', seed: 7,
      layout: { sides: 2, perSide: 1 }, humanCount: 1, aiTier: 'hard', ...(reinforcements === undefined ? {} : { reinforcements }) });
    if (!built.ok) throw new Error(built.reason);
    const { sim } = createMatchSimulation(built.def);
    const ai = new AiController('B', { difficulty: 'hard', skirmish: true, objectivesFor: objectivesForDef(built.def) });
    for (let t = 0; t < 540 * 60 && !sim.getMatchResult(); t++) {
      for (const order of ai.decide(buildBoardView(sim))) applyMoveOrder(sim.dots, order, sim.navGrid);
      sim.step(1 / 60);
    }
    expect(sim.getMatchResult()?.winner).toBe('B');
    expect(['capture', 'groundOut']).toContain(sim.getMatchResult()?.reason);
  }, 120_000);

  // A named map ignores the seed. Exercise both simultaneous and staggered first decisions
  // on Union Station, where simultaneous Hard armies can fight into the final minute.
  it.each([
    ['union-station', 'hard', 0, 600],
    ['union-station', 'hard', 1, 540],
    ['customs-quay', 'medium', 0, 540],
  ] as const)('settles %s %s (B starts on tick %i) by capture or attrition within %i seconds', (mapId, difficulty, startB, limit) => {
    const built = buildMatchDefinition({ modeId: 'linear-cp', mapId, seed: 7,
      layout: { sides: 2, perSide: 1 }, humanCount: 0, aiTier: difficulty });
    if (!built.ok) throw new Error(built.reason);
    const { sim } = createMatchSimulation(built.def);
    const ai = ['A', 'B'].map(side => new AiController(side, {
      difficulty, skirmish: true, objectivesFor: objectivesForDef(built.def),
    }));
    for (let t = 0; t < limit * 60 && sim.getMatchResult() === null; t++) {
      for (const [index, controller] of ai.entries()) {
        if (index === 1 && t < startB) continue;
        for (const order of controller.decide(buildBoardView(sim))) applyMoveOrder(sim.dots, order, sim.navGrid);
      }
      sim.step(1 / 60);
    }
    expect(['A', 'B']).toContain(sim.getMatchResult()?.winner);
    expect(['capture', 'groundOut']).toContain(sim.getMatchResult()?.reason);
  }, 120_000);
});
