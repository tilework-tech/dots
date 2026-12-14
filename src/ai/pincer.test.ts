/**
 * Behavioural tests for the AI's intent: a medium or hard wave goes in as a pincer —
 * one half pins the defenders head-on while the other swings round their emptier flank
 * — while easy sends one body straight in; and the controller says where its waves are
 * heading, for the renderer to telegraph. Driven through `AiController.decide` on a
 * hand-built board; only the emitted orders and stated intents are read.
 */

import { describe, expect, it } from 'vitest';
import type { SideId } from '../core/matchdef';
import type { MoveOrder } from '../input/order';
import type { Difficulty } from './difficulty';
import { AiController } from './controller';
import type { BoardView, DotView, PointView } from './view';

function dot(id: number, team: SideId, x: number, y: number): DotView {
  return { id, team, pos: { x, y }, hp: 7, vel: { x: 0, y: 0 }, target: null, waypoints: [], arrived: false };
}
function grid(firstId: number, team: SideId, count: number, cx: number, cy = 0): DotView[] {
  return Array.from({ length: count }, (_, i) => dot(firstId + i, team, cx + ((i % 5) - 2) * 2.2, cy + (Math.floor(i / 5) - 1) * 2.2));
}
function board(): BoardView {
  // B holds MID (x=80) and its side; A holds the next point west (x=40) with a few dots above it.
  const owners: (SideId | null)[] = ['A', 'A', 'B', 'B', 'B'];
  const points: PointView[] = owners.map((owner, k) => ({ pos: { x: k * 40, y: 0 }, radius: 8, owner, capturingSide: null, captureProgress: 0 }));
  return {
    dots: [...grid(1, 'B', 12, 80), ...grid(101, 'A', 4, 40, 4)],
    capturePoints: points,
    pool: { A: 0, B: 0 },
    spawn: { A: { x: 0, y: 0 }, B: { x: 170, y: 0 } },
    pendingRespawns: { A: 0, B: 0 },
    elapsed: 0,
    timeLimit: Infinity,
    bounds: { width: 200, height: 60 },
    obstacles: [],
    navGrid: null,
  };
}

const endsAt = (o: MoveOrder, x: number) => Math.abs(o.path[o.path.length - 1]!.x - x) < 8;
const ids = (o: MoveOrder) => (o.selection.kind === 'ids' ? o.selection.ids : []);
/** How far off the straight line from where it starts to where it ends an order's route swings. */
function swing(o: MoveOrder): number {
  if (o.path.length < 3) return 0;
  return Math.max(...o.path.slice(1, -1).map((p) => Math.abs(p.y - o.path[0]!.y)));
}

function wave(difficulty: Difficulty): MoveOrder[] {
  const ai = new AiController('B', { cadence: 1, difficulty });
  return ai.decide(board()).filter((o) => endsAt(o, 40));
}

describe('AI attack intent', () => {
  it.each(['medium', 'hard'] as const)('%s splits its wave: one half pins head-on, the other swings round the flank', (tier) => {
    const orders = wave(tier);
    expect(orders).toHaveLength(2);
    const [straight, wide] = [...orders].sort((a, b) => swing(a) - swing(b));
    expect(swing(straight!)).toBe(0);
    expect(swing(wide!)).toBeGreaterThan(5);
    expect(Math.abs(ids(straight!).length - ids(wide!).length)).toBeLessThanOrEqual(1);
    expect([...ids(straight!), ...ids(wide!)].sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  it('easy sends its whole wave straight in as one body', () => {
    const orders = wave('easy');
    expect(orders).toHaveLength(1);
    expect(swing(orders[0]!)).toBe(0);
    expect(ids(orders[0]!)).toHaveLength(12);
  });

  it('states where each attacking squad is heading, from where it stands', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'easy' });
    ai.decide(board());
    const intents = ai.intents();
    expect(intents).toHaveLength(1);
    expect(Math.abs(intents[0]!.from.x - 80)).toBeLessThan(5);
    expect(Math.abs(intents[0]!.to.x - 40)).toBeLessThan(8);
    expect(intents[0]!.ids).toHaveLength(12);
  });
});

describe('AI pincer roles', () => {
  it('keeps every surviving dot in its half when one of the wave falls', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const first = board();
    const before = ai.decide(first).filter((o) => endsAt(o, 40));
    const wide = [...before].sort((a, b) => swing(a) - swing(b))[1]!;
    const hammer = new Set(ids(wide));
    // The first dot of the wave falls (it was in the pinning half).
    // The wave is on its way (moving, so the stall watchdog stays quiet).
    const moving = first.dots.filter((d) => d.id !== 1).map((d) => (d.team === 'B' ? { ...d, vel: { x: -5, y: 0 } } : d));
    const after = ai.decide({ ...first, dots: moving, elapsed: 0.5 }).filter((o) => endsAt(o, 40));
    for (const o of after) {
      const inHammer = ids(o).filter((id) => hammer.has(id)).length;
      expect(inHammer === 0 || inHammer === ids(o).length).toBe(true);
    }
    expect(after.every((o) => ids(o).every((id) => !hammer.has(id)))).toBe(true);
  });
});
