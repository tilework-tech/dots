/**
 * On a hidden map the AI plans only from what its own side has scouted: it does not head
 * for a site it has not seen, it explores to find them, and it still contests what it finds.
 */

import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef, proceduralMatchDefinition } from '../app/setup';
import { LockstepSession, LOCKSTEP_PLAYERS } from '../net/lockstep';
import type { MoveOrder } from '../input/order';
import { AiController } from './controller';
import { exploreTarget, knownView } from './scouting';
import { SideKnowledge } from '../core/knowledge';
import { buildBoardView } from './view';

const DT = 1 / 60;

function match(modeId: string, seed: number, villages = false) {
  const built = proceduralMatchDefinition(modeId, seed, 'hard', undefined, villages ? 'extra' : undefined);
  if (!built.ok) throw new Error(built.reason);
  const def = built.def;
  const { sim } = createMatchSimulation(def);
  const objectivesFor = objectivesForDef(def);
  const ai = { A: new AiController('A', { difficulty: 'hard', objectivesFor, skirmish: true }), B: new AiController('B', { difficulty: 'hard', objectivesFor, skirmish: true }) };
  const session = new LockstepSession({ localPlayer: 'A' });
  const orders: { tick: number; side: string; order: MoveOrder }[] = [];
  const run = (ticks: number, until?: () => boolean): void => {
    for (let t = 0; t < ticks && sim.getMatchResult() === null && !(until?.() ?? false); t++) {
      const tick = session.currentTick;
      for (const p of LOCKSTEP_PLAYERS) {
        const side = p as 'A' | 'B';
        const issued = ai[side].decideSimulation(sim);
        for (const order of issued) orders.push({ tick, side, order });
        session.receiveTurn({ tick, player: p, orders: issued });
      }
      session.advanceOne(sim, DT);
    }
  };
  return { sim, run, orders };
}

describe('the AI on a hidden map', () => {
  it('never orders anyone onto the hill before its side has seen it, then finds and takes it', () => {
    const { sim, run, orders } = match('koth', 3);
    const hill = sim.capturePoints[0]!;
    const knewAt: Record<string, number> = {};
    let tick = 0;
    const sides = ['A', 'B'];
    run(60 * 150, () => {
      tick++;
      for (const side of sides) if (knewAt[side] === undefined && sim.knows(side, hill.pos)) knewAt[side] = tick;
      return hill.owner !== null;
    });
    expect(knewAt.A).toBeDefined();
    expect(knewAt.B).toBeDefined();
    for (const { tick: t, side, order } of orders) {
      if (t + 1 >= knewAt[side]!) continue;
      const end = order.path[order.path.length - 1]!;
      // Exploring may lead toward the middle of the map, but no order is aimed at the hill itself.
      expect(Math.hypot(end.x - hill.pos.x, end.y - hill.pos.y)).toBeGreaterThan(0.5);
    }
    expect(hill.owner).not.toBeNull();
  }, 60000);

  it.each(['linear-cp', 'escort', 'ctf'])('makes headway in a %s match', (modeId) => {
    const { sim, run } = match(modeId, 5);
    let progress = false;
    run(60 * 240, () => {
      const status = sim.getMatchStatus();
      progress ||= status.pointsOwned.some((p) => p.count > 0)
        || status.payloads.some((p) => p.progress > 0.1)
        || status.flagCaptures.some((f) => f.captures > 0)
        || sim.flags.some((f) => f.carrier !== null);
      return progress;
    });
    expect(progress || sim.getMatchResult() !== null).toBe(true);
  }, 90000);

  it('finds and takes villages', () => {
    const { sim, run } = match('koth', 7, true);
    run(60 * 200, () => sim.villages.some((v) => v.owner !== null));
    expect(sim.villages.some((v) => v.owner !== null)).toBe(true);
  }, 60000);

  it('sees only the sites on ground it has scouted and only the enemies in its sight', () => {
    const { sim } = match('koth', 3);
    const view = buildBoardView(sim);
    const ground = sim.knowledgeOf('B')!;
    const known = knownView(view, 'B', ground);
    expect(view.capturePoints.length).toBe(1);
    expect(known.capturePoints.length).toBe(0);
    expect(known.dots.some((d) => d.team === 'A')).toBe(false);
    expect(known.dots.filter((d) => d.team === 'B').length).toBe(view.dots.filter((d) => d.team === 'B').length);
  });
});

describe('a village that changes hands on a hidden map', () => {
  it('joins the other side\'s known board, with its owner, though that side never scouted it', () => {
    const { sim } = match('koth', 7, true);
    const far = sim.villages.find((v) => !sim.knows('B', v.site.pos))!;
    const knownIds = () => (knownView(buildBoardView(sim), 'B', sim.knowledgeOf('B')!).villages ?? []).map((v) => v.id);
    expect(knownIds()).not.toContain(far.site.id);
    far.owner = 'A';
    far.revealed = true;
    const known = knownView(buildBoardView(sim), 'B', sim.knowledgeOf('B')!).villages!.find((v) => v.id === far.site.id);
    expect(known?.owner).toBe('A');
    expect(sim.knows('B', far.site.pos)).toBe(false);
  });
});

describe('choosing ground to explore', () => {
  it('heads for the nearest unscouted ground, pulled toward the middle, and spreads parties apart', () => {
    const k = new SideKnowledge({ width: 200, height: 100 });
    k.see({ x: 10, y: 50 });
    const bounds = { width: 200, height: 100 };
    const first = exploreTarget(k, { x: 10, y: 50 }, bounds, 1)!;
    expect(k.knows(first)).toBe(false);
    expect(first.x).toBeGreaterThan(10);
    const second = exploreTarget(k, { x: 10, y: 50 }, bounds, 1, [first])!;
    expect(Math.hypot(second.x - first.x, second.y - first.y)).toBeGreaterThan(30);
    k.seeAll();
    expect(exploreTarget(k, { x: 10, y: 50 }, bounds, 1)).toBeNull();
  });
});
