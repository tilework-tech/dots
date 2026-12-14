/**
 * Squad execution: turning a staffed squad into a concrete move order, plus the
 * movement watchdog that detects a stalled squad. Orders are id-addressed
 * ({@link MoveOrder} `ids` selection) so grabbed dots converge onto formation slots
 * ringing the target rather than rigid-translating past it. When the tier flanks, an
 * attack still heading for the point centre routes through a lateral waypoint on the
 * enemy's emptier side; one closing on a foe, a rally, and a recovery all converge
 * straight onto their target. Pure and deterministic.
 */

import type { SideId } from '../core/matchdef';
import type { Vec2 } from '../core/vec2';
import { distanceSq, lengthSq } from '../core/vec2';
import type { MoveOrder } from '../input/order';
import type { BoardView, DotView } from './view';
import type { TierParams } from './difficulty';
import type { Squad } from './goals';
import { centroid, flankWaypoint } from './perception';

/** The half of a pincer that goes straight in to pin the defenders while the other half swings round. */
export const PIN_ROLE = 'pin';
/** The half of a pincer that swings round the defenders' emptier flank. */
export const HAMMER_ROLE = 'hammer';

/** An attack flanks only when its squad starts farther than this many point radii out. */
export const FLANK_MIN_APPROACH_RADII = 2;

/** The living dots belonging to a squad. */
export function squadDots(squad: Squad, dots: readonly DotView[]): DotView[] {
  const ids = new Set(squad.dotIds);
  return dots.filter((d) => ids.has(d.id) && d.hp > 0);
}

/**
 * Build the move order that drives a squad to its goal. An `ids` selection converges
 * the exact dots onto the goal target; a flanking attack still bound for the point
 * centre threads through a lateral waypoint on the enemy's emptier side first.
 */
export function squadOrder(
  squad: Squad,
  dots: readonly DotView[],
  view: BoardView,
  me: SideId,
  foe: SideId,
  params: TierParams,
): MoveOrder {
  const target = squad.goal.target;
  const path: Vec2[] = [];
  const point = view.capturePoints[squad.goal.pointIndex];
  if (params.flank && squad.goal.kind === 'attack' && squad.goal.role !== PIN_ROLE && point !== undefined && dots.length > 0) {
    // Only a real approach to the point is worth swinging wide; a squad already on the
    // point, or closing on a foe it has picked out, goes straight in.
    const centre = centroid(dots);
    const approachSq = (point.radius * FLANK_MIN_APPROACH_RADII) ** 2;
    const forCentre = target.x === point.pos.x && target.y === point.pos.y;
    if (forCentre && distanceSq(centre, point.pos) > approachSq) {
      const waypoint = flankWaypoint(centre, point, view.dots, foe);
      // The squad's centre opens the path as its start, so the waypoint is a bend to walk round.
      if (waypoint !== null) path.push(centre, waypoint);
    }
  }
  path.push({ x: target.x, y: target.y });
  // `me` is the AI's participant id (equal to its side in a one-controller-per-side
  // roster); the order grabs the dots that participant owns.
  return { owner: me, selection: { kind: 'ids', ids: [...squad.dotIds] }, path };
}

/**
 * Whether a squad is stalled: any of its dots sits well away from *its own current
 * destination* (its formation slot, `dot.target`, falling back to the goal centre
 * when it has none) yet is barely moving — parked against an obstacle or each other.
 * Measuring against the dot's own slot rather than the point centre is what keeps a
 * dot legitimately holding on an outer formation slot (beyond `stuckRadius` from the
 * centre, but *at* its slot) from tripping the watchdog, so it only ever re-tasks
 * genuinely stuck dots and never re-jostles a squad holding on its goal.
 */
export function isSquadStuck(
  dots: readonly DotView[],
  target: Vec2,
  stuckRadius: number,
  velEps: number,
): boolean {
  const stuckRadiusSq = stuckRadius * stuckRadius;
  const velEpsSq = velEps * velEps;
  for (const d of dots) {
    const ref = d.target ?? target;
    if (distanceSq(d.pos, ref) > stuckRadiusSq && lengthSq(d.vel) <= velEpsSq) return true;
  }
  return false;
}
