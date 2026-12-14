import { expect, it } from 'vitest';
import { Simulation, createDot } from '../core/index';
import { capturePointObjectives, ctfObjectives } from '../core/objective';
import { buildBoardView, objectiveBoardFromView } from './view';
import { AiController } from './controller';
import { planCtf } from './ctf';
import { INITIAL_POSTURE } from './posture';

it('presses two independent empty points without splitting a small army or violating sequential locks', () => {
  const orders = (count: number, independent: boolean) => {
    const sim = new Simulation({ sides: ['A', 'B'], capturePoints: [
      { id: 'one', pos: { x: 40, y: 30 }, requires: independent ? { A: ['one'], B: ['one'] } : {} },
      { id: 'two', pos: { x: 40, y: 100 }, requires: independent ? { A: ['two'], B: ['two'] } : {} },
    ] });
    for (let i = 0; i < count; i++) sim.addDot(createDot({ id: i, side: 'A', pos: { x: 15, y: 30 + i * 2 } }));
    return new AiController('A', { objectivesFor: capturePointObjectives }).decide(buildBoardView(sim));
  };
  const split = orders(18, true);
  expect(split.some((o) => o.path.at(-1)?.y === 30)).toBe(true);
  expect(split.some((o) => o.path.at(-1)?.y === 100)).toBe(true);
  expect(orders(6, true).some((o) => o.path.at(-1)?.y === 100)).toBe(false);
  expect(orders(18, false).some((o) => o.path.at(-1)?.y === 100)).toBe(false);
  expect(orders(18, true)).toEqual(split);
});

it('keeps the flag carrier and an escort delivering while a separate squad recovers its own flag', () => {
  const sim = new Simulation({ sides: ['A', 'B'] });
  for (let id = 1; id <= 8; id++) sim.addDot(createDot({ id, side: 'A', pos: { x: 50 + id, y: 50 } }));
  const view = buildBoardView(sim);
  view.flags = [
    { id: 'ours', side: 'A', pos: { x: 100, y: 90 }, goalRegionId: 'enemy-base', carrier: null, atHome: false },
    { id: 'theirs', side: 'B', pos: { x: 51, y: 50 }, goalRegionId: 'home', carrier: 1, atHome: false },
  ];
  view.regions = [{ id: 'home', pos: { x: 10, y: 50 } }];
  const objectives = ctfObjectives('A', objectiveBoardFromView(view, 'A'));
  const plan = planCtf(view, 'A', INITIAL_POSTURE, objectives);
  expect(plan.squads.find((s) => s.dotIds.includes(1))?.goal.target).toEqual({ x: 10, y: 50 });
  const recovery = plan.squads.find((s) => s.goal.target.y === 90);
  expect(recovery?.dotIds.length).toBeGreaterThan(0);
  expect(recovery?.dotIds).not.toContain(1);
  expect(new Set(plan.squads.flatMap((s) => s.dotIds)).size).toBe(8);
  expect(planCtf(view, 'A', INITIAL_POSTURE, objectives)).toEqual(plan);
});

it('uses healthy reserves for open captures and leaves engaged troops in their squads', async () => {
  const { claimOpenPoints } = await import('./open-points');
  const sim = new Simulation({ sides: ['A', 'B'], capturePoints: [
    { id: 'front', pos: { x: 40, y: 30 }, requires: { A: ['front'], B: ['front'] } },
    { id: 'open', pos: { x: 160, y: 100 }, requires: { A: ['open'], B: ['open'] } },
  ] });
  for (let id = 1; id <= 18; id++) sim.addDot(createDot({ id, side: 'A', pos: { x: id <= 4 ? 100 : 10, y: 100 }, hp: id === 5 ? 1 : 7 }));
  sim.addDot(createDot({ id: 19, side: 'B', pos: { x: 102, y: 100 } }));
  const view = buildBoardView(sim);
  const { planCycle } = await import('./posture');
  const { tierParams } = await import('./difficulty');
  const plan = planCycle(view, 'A', INITIAL_POSTURE, tierParams('medium'));
  plan.reads.front = 0;
  const result = claimOpenPoints(view, 'A', [{ verb: 'take', targetId: 'open', priority: 1 }], plan);
  const detachment = result.squads.find((s) => s.goal.pointIndex === 1);
  expect(detachment?.dotIds.length).toBeGreaterThan(0);
  expect(detachment?.dotIds.every((id) => id > 5)).toBe(true);
  const ids = result.squads.flatMap((s) => s.dotIds);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.slice().sort((a, b) => a - b)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
});

it('keeps a payload crew pushing while its screen clears nearby threats', async () => {
  const { planEscort } = await import('./escort');
  const sim = new Simulation({ sides: ['A', 'B'] });
  for (let id = 1; id <= 10; id++) sim.addDot(createDot({ id, side: 'A', pos: { x: 40 + id, y: 50 } }));
  sim.addDot(createDot({ id: 20, side: 'B', pos: { x: 60, y: 50 } }));
  const view = buildBoardView(sim);
  view.payloads = [{ id: 'cart', side: 'A', pos: { x: 45, y: 50 }, radius: 4 }];
  const objectives = [{ verb: 'escort' as const, targetId: 'cart', priority: 1 }];
  const plan = planEscort(view, 'A', INITIAL_POSTURE, objectives);
  expect(plan.squads).toHaveLength(2);
  expect(plan.squads[0]!.dotIds).toContain(5);
  expect(plan.squads[0]!.goal.target).toEqual({ x: 45, y: 50 });
  expect(plan.squads[1]!.goal.target).toEqual({ x: 60, y: 50 });
  expect(plan.squads.flatMap((s) => s.dotIds).sort((a,b) => a-b)).toEqual(Array.from({ length: 10 }, (_, i) => i+1));
  expect(planEscort(view, 'A', INITIAL_POSTURE, objectives)).toEqual(plan);
  // A threat beyond the cart's immediate neighborhood must not pull the army away.
  view.dots.find((d) => d.id === 20)!.pos.x = 100;
  expect(planEscort(view, 'A', INITIAL_POSTURE, objectives).squads).toHaveLength(1);
  view.dots.find((d) => d.id === 20)!.pos.x = 60;
  view.dots = view.dots.filter((d) => d.id > 4);
  expect(planEscort(view, 'A', INITIAL_POSTURE, objectives).squads).toHaveLength(1);
  // Denial remains concentrated on stopping the payload.
  expect(planEscort(view, 'B', INITIAL_POSTURE, [{ verb: 'deny', targetId: 'cart', priority: 1 }]).squads[0]!.goal.target).toEqual({ x: 45, y: 50 });
});

it('retakes nearby undefended enemy points and finishes an active capture before spreading farther', async () => {
  const { claimOpenPoints } = await import('./open-points');
  const { planCycle } = await import('./posture');
  const { tierParams } = await import('./difficulty');
  const sim = new Simulation({ sides: ['A', 'B'], capturePoints: [
    { id: 'front', pos: { x: 40, y: 30 }, requires: { A: ['front'], B: ['front'] } },
    { id: 'far', pos: { x: 160, y: 100 }, requires: { A: ['far'], B: ['far'] } },
    { id: 'near', pos: { x: 30, y: 100 }, owner: 'B', requires: { A: ['near'], B: ['near'] } },
  ] });
  for (let id = 1; id <= 12; id++) sim.addDot(createDot({ id, side: 'A', pos: { x: 10, y: 100 } }));
  const view = buildBoardView(sim);
  const plan = planCycle(view, 'A', INITIAL_POSTURE, tierParams('medium'));
  plan.reads.front = 0;
  const objectives = [{ verb: 'take' as const, targetId: 'far', priority: 10 }, { verb: 'take' as const, targetId: 'near', priority: 10 }];
  const decide = () => claimOpenPoints(view, 'A', objectives, plan);
  expect(decide().squads.at(-1)?.goal.pointIndex).toBe(2);
  view.capturePoints[1]!.capturingSide = 'A';
  view.capturePoints[1]!.captureProgress = 0.6;
  expect(decide().squads.at(-1)?.goal.pointIndex).toBe(1);
  sim.addDot(createDot({ id: 30, side: 'B', pos: { x: 160, y: 100 } }));
  view.dots = buildBoardView(sim).dots;
  expect(decide().squads.at(-1)?.goal.pointIndex).toBe(2);
  const ids = decide().squads.flatMap((s) => s.dotIds);
  expect(new Set(ids).size).toBe(12);
  expect(ids).toHaveLength(12);
});


it('guards a threatened home flag with nearby troops while keeping the raid moving', () => {
  const sim = new Simulation({ sides: ['A', 'B'] });
  for (let id = 1; id <= 12; id++) sim.addDot(createDot({ id, side: 'A', pos: { x: id <= 4 ? 10 : 100, y: 50 } }));
  sim.addDot(createDot({ id: 20, side: 'B', pos: { x: 30, y: 50 } }));
  const view = buildBoardView(sim);
  view.flags = [
    { id: 'ours', side: 'A', pos: { x: 10, y: 50 }, goalRegionId: 'enemy-base', carrier: null, atHome: true },
    { id: 'theirs', side: 'B', pos: { x: 180, y: 50 }, goalRegionId: 'home', carrier: null, atHome: true },
  ];
  const decide = () => planCtf(view, 'A', INITIAL_POSTURE, ctfObjectives('A', objectiveBoardFromView(view, 'A')));
  const plan = decide();
  expect(plan.squads).toHaveLength(2);
  expect(plan.squads[1]!.dotIds.length).toBeGreaterThan(0);
  expect(plan.squads[1]!.dotIds.every((id) => id <= 4)).toBe(true);
  expect(plan.squads[1]!.goal.target).toEqual({ x: 10, y: 50 });
  expect(plan.squads[0]!.goal.target).toEqual({ x: 180, y: 50 });
  expect(new Set(plan.squads.flatMap((s) => s.dotIds)).size).toBe(12);
  expect(decide()).toEqual(plan);
  // Incoming array order must not change guards chosen on distance ties.
  view.dots.reverse();
  expect(decide()).toEqual(plan);
  const enemy = view.dots.find((d) => d.id === 20)!;
  enemy.pos.x = 90;
  expect(decide().squads).toHaveLength(1);
  enemy.pos.x = 30; enemy.hp = 0;
  expect(decide().squads).toHaveLength(1);
  enemy.hp = 7;
  view.dots = view.dots.filter((d) => d.id > 4);
  expect(decide().squads).toHaveLength(1); // No local defenders: finish the raid.
  view.dots = view.dots.filter((d) => d.id > 6);
  expect(decide().squads).toHaveLength(1); // Small armies stay together.
});

it('screens the strongest payload threat instead of chasing an isolated scout', async () => {
  const { planEscort } = await import('./escort');
  const sim = new Simulation({ sides: ['A', 'B'] });
  for (let id = 1; id <= 10; id++) sim.addDot(createDot({ id, side: 'A', pos: { x: 50, y: 50 } }));
  sim.addDot(createDot({ id: 20, side: 'B', pos: { x: 43, y: 50 } }));
  for (let id = 21; id <= 23; id++) sim.addDot(createDot({ id, side: 'B', pos: { x: 60, y: 50 + id - 21 } }));
  const view = buildBoardView(sim);
  view.payloads = [{ id: 'cart', side: 'A', pos: { x: 50, y: 50 }, radius: 4 }];
  const objectives = [{ verb: 'escort' as const, targetId: 'cart', priority: 1 }];
  const decide = () => planEscort(view, 'A', INITIAL_POSTURE, objectives);
  const plan = decide();
  expect(plan.squads[0]!.dotIds.length).toBeGreaterThan(0);
  expect(plan.squads[1]!.goal.target).toEqual({ x: 60, y: 50 });
  view.dots.reverse();
  expect(decide()).toEqual(plan);
  view.dots.filter((d) => d.id >= 21).forEach((d) => { d.hp = 0; });
  expect(decide().squads[1]!.goal.target).toEqual({ x: 43, y: 50 });
});

it('recovers an uncontested dropped flag locally while continuing the raid, and reunites against a theft', () => {
  const sim = new Simulation({ sides: ['A', 'B'] });
  for (let id = 1; id <= 10; id++) sim.addDot(createDot({ id, side: 'A', pos: { x: id <= 2 ? 15 : 100, y: 50 } }));
  const view = buildBoardView(sim);
  view.flags = [
    { id: 'ours', side: 'A', pos: { x: 20, y: 50 }, goalRegionId: 'enemy-base', carrier: null, atHome: false },
    { id: 'theirs', side: 'B', pos: { x: 180, y: 50 }, goalRegionId: 'home', carrier: null, atHome: true },
  ];
  const decide = () => planCtf(view, 'A', INITIAL_POSTURE, ctfObjectives('A', objectiveBoardFromView(view, 'A')));
  const plan = decide();
  expect(plan.squads).toHaveLength(2);
  expect(plan.squads[0]!.goal.target).toEqual({ x: 180, y: 50 });
  expect(plan.squads[1]!.goal.target).toEqual({ x: 20, y: 50 });
  expect(plan.squads[1]!.dotIds.length).toBeGreaterThan(0);
  expect(plan.squads[1]!.dotIds.every((id) => id <= 2)).toBe(true);
  expect(plan.squads.flatMap(s => s.dotIds).sort((a, b) => a - b)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  view.dots.reverse();
  expect(decide()).toEqual(plan);
  // A guarded drop or live carrier needs the full recovery force.
  sim.addDot(createDot({ id: 20, side: 'B', pos: { x: 22, y: 50 } }));
  view.dots = buildBoardView(sim).dots;
  expect(decide().squads).toHaveLength(1);
  expect(decide().squads[0]!.goal.target).toEqual({ x: 20, y: 50 });
  view.dots.find(d => d.id === 20)!.hp = 0;
  expect(decide()).toEqual(plan);
  view.flags[0]!.carrier = 20;
  expect(decide().squads).toHaveLength(1);
  view.flags[0]!.carrier = null;
  // No local recovery party, or too few troops: keep the army together.
  view.dots = view.dots.filter(d => d.id > 2);
  expect(decide().squads).toHaveLength(1);
  view.dots = buildBoardView(sim).dots.filter(d => d.id <= 7);
  expect(decide().squads).toHaveLength(1);
  // The recovery assignment disappears once the flag is safely home.
  view.dots = buildBoardView(sim).dots.filter(d => d.id < 20);
  view.flags[0]!.atHome = true;
  expect(decide().squads).toHaveLength(1);
  expect(decide().squads[0]!.goal.target).toEqual({ x: 180, y: 50 });
});

it('finishes staffed captures before assigning those troops to another Domination point', async () => {
  const { claimOpenPoints } = await import('./open-points');
  const { planCycle } = await import('./posture');
  const { tierParams } = await import('./difficulty');
  const sim = new Simulation({ sides: ['A', 'B'], capturePoints: [
    { id: 'front', pos: { x: 40, y: 30 }, requires: { A: ['front'], B: ['front'] } },
    { id: 'open', pos: { x: 60, y: 30 }, requires: { A: ['open'], B: ['open'] } },
  ] });
  for (let id = 1; id <= 18; id++) sim.addDot(createDot({ id, side: 'A', pos: { x: id <= 4 ? 40 : 10, y: 30 } }));
  const view = buildBoardView(sim);
  view.capturePoints[0]!.capturingSide = 'A';
  view.capturePoints[0]!.captureProgress = 0.5;
  const plan = planCycle(view, 'A', INITIAL_POSTURE, tierParams('medium'));
  plan.reads.front = 0;
  const decide = () => claimOpenPoints(view, 'A', [{ verb: 'take', targetId: 'open', priority: 1 }], plan);
  const detachment = decide().squads.at(-1)!.dotIds;
  expect(detachment.length).toBeGreaterThan(0);
  expect(detachment.every((id) => id > 4)).toBe(true);
  const assigned = decide().squads.flatMap(s => s.dotIds);
  expect(assigned).toHaveLength(18);
  expect(new Set(assigned).size).toBe(18);
  view.dots.reverse();
  expect(decide().squads.at(-1)?.dotIds).toEqual(detachment);
  view.capturePoints[0]!.owner = 'A';
  const freed = decide().squads.at(-1)!.dotIds;
  expect(freed.length).toBeGreaterThan(0);
  expect(freed.every((id) => id <= 4)).toBe(true);
});


it('holds a side capture through a front change without pulling in another capture party', async () => {
  const { claimOpenPoints } = await import('./open-points');
  const { planCycle } = await import('./posture');
  const { tierParams } = await import('./difficulty');
  const sim = new Simulation({ sides: ['A', 'B'], capturePoints: [
    { id: 'front', pos: { x: 40, y: 30 }, requires: { A: ['front'], B: ['front'] } },
    { id: 'side', pos: { x: 160, y: 100 }, requires: { A: ['side'], B: ['side'] } },
    { id: 'open', pos: { x: 160, y: 200 }, requires: { A: ['open'], B: ['open'] } },
  ] });
  for (let id = 1; id <= 18; id++) sim.addDot(createDot({ id, side: 'A', pos: { x: id <= 4 ? 160 : 10, y: 100 } }));
  const view = buildBoardView(sim);
  view.capturePoints[1]!.capturingSide = 'A';
  view.capturePoints[1]!.captureProgress = 0.5;
  const plan = planCycle(view, 'A', INITIAL_POSTURE, tierParams('medium'));
  plan.reads.front = 0;
  const objectives = [{ verb: 'take' as const, targetId: 'side', priority: 1 }, { verb: 'take' as const, targetId: 'open', priority: 1 }];
  const decide = () => claimOpenPoints(view, 'A', objectives, plan);
  const result = decide();
  expect(result.squads.find(s => s.goal.pointIndex === 1)?.dotIds).toEqual([1, 2, 3, 4]);
  expect(result.squads.find(s => s.goal.pointIndex === 2)?.dotIds.length).toBeGreaterThan(0);
  const ids = result.squads.flatMap(s => s.dotIds);
  expect(ids).toHaveLength(18);
  expect(new Set(ids).size).toBe(18);
  view.dots.reverse();
  expect(decide()).toEqual(result);
  // A contested point returns to the main planner instead of holding a small party.
  view.dots.push({ ...view.dots[0]!, id: 30, team: 'B', pos: { x: 160, y: 100 } });
  expect(decide().squads.filter(s => s.goal.pointIndex === 1)).toHaveLength(0);
});
