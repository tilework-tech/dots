import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import { Simulation } from '../core/simulation';
import { VILLAGE_DEFAULTS } from '../core/villages';
import type { VillageSite } from '../core/villages';
import { INITIAL_POSTURE } from './posture';
import type { CyclePlan } from './posture';
import { buildBoardView } from './view';
import { VillagePlanner } from './villages';

const SITES: VillageSite[] = [
  { id: 'near', name: 'Ashby', pos: { x: 60, y: 20 }, radius: 11, company: { A: 2, B: 6 } },
  { id: 'far', name: 'Brockley', pos: { x: 140, y: 80 }, radius: 11, company: { A: 6, B: 2 } },
];

function board(armyX = 20): Simulation {
  const s = new Simulation({
    sides: ['A', 'B'],
    world: { width: 200, height: 100 },
    spawnA: { x: 10, y: 50 },
    spawnB: { x: 190, y: 50 },
    reinforcementPool: 50,
    villages: { sites: SITES, ...VILLAGE_DEFAULTS },
  });
  for (let i = 0; i < 24; i++) s.addDot(createDot({ id: i + 1, side: 'A', pos: { x: armyX + (i % 5) * 2, y: 45 + Math.floor(i / 5) * 2 } }));
  return s;
}

/** A plan with the whole A army rallying at its base, as the posture would leave it. */
function rallyPlan(s: Simulation): CyclePlan {
  const ids = s.dots.filter((d) => d.side === 'A').map((d) => d.id);
  const goal = { kind: 'rally' as const, pointIndex: 0, target: { x: 20, y: 50 }, score: 0 };
  return {
    state: INITIAL_POSTURE,
    goals: [goal],
    squads: [{ goal, dotIds: ids }],
    reads: { front: 0, anchor: 0, posture: 'rally', strike: 0, wave: 24, opposition: 0, anchorThreat: 0, campaign: 1, behind: false, recovering: 0 },
  };
}

const villageSquads = (plan: CyclePlan) => plan.squads.filter((s) => s.goal.role?.startsWith('village-'));

describe('the village planner', () => {
  it('sends a capture party to a village and keeps most of the army on the main objective', () => {
    const s = board();
    const plan = new VillagePlanner('balanced').apply(rallyPlan(s), buildBoardView(s), 'A');
    const parties = villageSquads(plan);
    expect(parties.length).toBeGreaterThan(0);
    expect(parties[0]!.dotIds.length).toBeGreaterThanOrEqual(6);
    const detached = parties.reduce((a, p) => a + p.dotIds.length, 0);
    expect(detached).toBeLessThanOrEqual(24 * 0.75);
    expect(plan.squads.find((q) => q.goal.kind === 'rally')!.dotIds.length).toBe(24 - detached);
  });

  it('sends nobody under the ignore plan', () => {
    const s = board();
    const plan = new VillagePlanner('ignore').apply(rallyPlan(s), buildBoardView(s), 'A');
    expect(villageSquads(plan)).toHaveLength(0);
  });

  it('keeps a party on its village from one cycle to the next', () => {
    const s = board();
    const planner = new VillagePlanner('balanced');
    const first = villageSquads(planner.apply(rallyPlan(s), buildBoardView(s), 'A'));
    const second = villageSquads(planner.apply(rallyPlan(s), buildBoardView(s), 'A'));
    expect(second.map((q) => q.dotIds)).toEqual(first.map((q) => q.dotIds));
  });

  it('raids an enemy company marching on its own within reach, aiming ahead of it', () => {
    const s = board(90);
    s.villages[1]!.owner = 'B';
    s.villages[1]!.untilCompany = 0.01;
    // Let the company come out and start its march home.
    for (let t = 0; t < 120; t++) s.step(1 / 60);
    expect(s.getVillagersRaised('B')).toBe(2);
    const planner = new VillagePlanner('raider');
    const plan = planner.apply(rallyPlan(s), buildBoardView(s), 'A');
    const raid = plan.squads.find((q) => q.goal.role?.startsWith('village-raid'));
    expect(raid).toBeDefined();
    expect(raid!.dotIds.length).toBeGreaterThanOrEqual(4);
    expect(raid!.goal.target.x).toBeGreaterThan(140);
  });
});
