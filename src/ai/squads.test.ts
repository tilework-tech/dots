import { describe, expect, it } from 'vitest';
import type { SideId } from '../core/matchdef';
import { tierParams } from './difficulty';
import type { Goal, Squad } from './goals';
import { isSquadStuck, squadDots, squadOrder } from './squads';
import type { BoardView, DotView, PointView } from './view';

function dot(id: number, x: number, y: number, vx = 0, vy = 0): DotView {
  return { id, team: 'B', pos: { x, y }, hp: 7, vel: { x: vx, y: vy }, target: null, waypoints: [], arrived: false };
}

function point(x: number): PointView {
  return { pos: { x, y: 0 }, radius: 8, owner: null, capturingSide: null, captureProgress: 0 };
}

function view(dots: DotView[], points: PointView[]): BoardView {
  return {
    dots,
    capturePoints: points,
    pool: { A: 0, B: 0 },
    spawn: { A: { x: 0, y: 0 }, B: { x: 80, y: 0 } },
    pendingRespawns: { A: 0, B: 0 },
    elapsed: 0,
    timeLimit: Infinity,
    bounds: { width: 100, height: 40 },
    obstacles: [],
    navGrid: null,
  };
}

const target = { x: 40, y: 0 };
const attackGoal: Goal = { kind: 'attack', pointIndex: 0, target, score: 0.6 };
const rallyGoal: Goal = { kind: 'rally', pointIndex: 1, target: { x: 80, y: 0 }, score: 0 };

describe('squadOrder', () => {
  it('emits an id-addressed converge order to the goal point', () => {
    const dots = [dot(1, 10, 0), dot(2, 10, 3)];
    const squad: Squad = { goal: attackGoal, dotIds: [1, 2] };
    const order = squadOrder(squad, dots, view(dots, [point(40)]), 'B', 'A', tierParams('easy'));

    expect(order.owner).toBe('B');
    expect(order.selection).toEqual({ kind: 'ids', ids: [1, 2] });
    // Easy does not flank: a single-point path straight to the target.
    expect(order.path).toEqual([target]);
  });

  it('threads an attack through a lateral flank waypoint when the tier flanks', () => {
    const dots = [dot(1, 10, 0), dot(2, 10, 3)];
    const squad: Squad = { goal: attackGoal, dotIds: [1, 2] };
    // An enemy sits above the point, so the emptier side is below it.
    const enemies = [dot(9, 40, 6)];
    enemies[0]!.team = 'A' as SideId;
    const order = squadOrder(squad, dots, view([...dots, ...enemies], [point(40)]), 'B', 'A', tierParams('medium'));

    // Starts where the squad stands, swings out on the emptier side (below), ends on the point.
    expect(order.path).toHaveLength(3);
    expect(order.path[0]).toEqual({ x: 10, y: 1.5 });
    expect(order.path[1]!.y).toBeLessThan(0);
    expect(order.path[order.path.length - 1]).toEqual(target);
  });

  it('does not flank an attack that is closing on a foe rather than on the point centre', () => {
    const dots = [dot(1, 10, 0), dot(2, 10, 3)];
    const enemies = [dot(9, 30, 0)];
    enemies[0]!.team = 'A' as SideId;
    // The goal converges just short of the foe standing in the corridor, not on the point itself.
    const squad: Squad = { goal: { ...attackGoal, target: { x: 26, y: 0 } }, dotIds: [1, 2] };
    const order = squadOrder(squad, dots, view([...dots, ...enemies], [point(40)]), 'B', 'A', tierParams('hard'));

    expect(order.path).toEqual([{ x: 26, y: 0 }]);
  });

  it('does not flank once the squad is already on the point (there is no approach to swing)', () => {
    const dots = [dot(1, 40, 2), dot(2, 42, -1)];
    const enemies = [dot(9, 40, 6)];
    enemies[0]!.team = 'A' as SideId;
    const squad: Squad = { goal: { ...attackGoal, target: { x: 40, y: 6 } }, dotIds: [1, 2] };
    const order = squadOrder(squad, dots, view([...dots, ...enemies], [point(40)]), 'B', 'A', tierParams('hard'));

    expect(order.path).toEqual([{ x: 40, y: 6 }]);
  });

  it('never flanks a rally: the squad converges straight onto the anchor', () => {
    const dots = [dot(1, 10, 0), dot(2, 10, 3)];
    const enemies = [dot(9, 80, 6)];
    enemies[0]!.team = 'A' as SideId;
    const squad: Squad = { goal: rallyGoal, dotIds: [1, 2] };
    const order = squadOrder(squad, dots, view([...dots, ...enemies], [point(40), point(80)]), 'B', 'A', tierParams('hard'));

    expect(order.path).toEqual([{ x: 80, y: 0 }]);
  });
});

describe('isSquadStuck (movement watchdog)', () => {
  it('reports a squad parked far from its goal with no movement', () => {
    const dots = [dot(1, 5, 0), dot(2, 5, 3)]; // at x=5, target x=40, zero velocity
    expect(isSquadStuck(dots, target, 6, 0.05)).toBe(true);
  });

  it('does not report a squad still moving toward its goal', () => {
    const dots = [dot(1, 5, 0, 3, 0)]; // far from target but moving
    expect(isSquadStuck(dots, target, 6, 0.05)).toBe(false);
  });

  it('never reports a squad holding on its goal', () => {
    const dots = [dot(1, 40, 0), dot(2, 41, 1)]; // on the target, at rest
    expect(isSquadStuck(dots, target, 6, 0.05)).toBe(false);
  });

  it('does not report a dot resting on its own outer formation slot off the point centre', () => {
    // A settled outer-slot dot sits ~7 from the point centre (beyond stuckRadius) but
    // AT its own destination slot — it is holding, not stuck.
    const held = dot(1, 47, 0);
    held.target = { x: 47, y: 0 };
    expect(isSquadStuck([held], target, 6, 0.05)).toBe(false);
  });
});

describe('squadDots', () => {
  it('returns only the living dots named by the squad', () => {
    const alive = dot(1, 10, 0);
    const dead = dot(2, 10, 3);
    dead.hp = 0;
    const other = dot(3, 10, 6);
    const squad: Squad = { goal: attackGoal, dotIds: [1, 2] };
    expect(squadDots(squad, [alive, dead, other]).map((d) => d.id)).toEqual([1]);
  });
});
