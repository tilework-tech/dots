/**
 * Payload tactics: a compact crew stays with the cart while a larger force clears
 * nearby threats. Small armies and defenders concentrate on the objective.
 * Pure and deterministic; distance ties use ascending dot ids.
 */

import type { SideId } from '../core/matchdef';
import type { Objective } from '../core/objective';
import { isPayloadVerb } from '../core/objective';
import type { Vec2 } from '../core/vec2';
import { distanceSq } from '../core/vec2';
import { DEFAULT_PAYLOAD_RADIUS } from '../core/payload';
import type { BoardView, PayloadView } from './view';
import type { CyclePlan, CycleReads, PostureState } from './posture';
import type { Goal, Squad } from './goals';
import { livingOf, strength } from './perception';

/**
 * Plan one escort cycle around the highest-priority cart. An escort with at least
 * eight units retains three nearest crew members and sends the rest to a threat
 * within four cart radii. Denial and uncontested escort concentrate on the cart. Falls back to an idle plan when the side has no living
 * dots or the objective names no cart the view knows (so a future non-payload verb
 * routed here never dereferences a missing cart). The posture memory is passed through
 * untouched — escort keeps no rally/strike state.
 */
export function planEscort(
  view: BoardView,
  me: SideId,
  prev: PostureState,
  objectives: readonly Objective[],
): CyclePlan {
  const mine = livingOf(view.dots, me).sort((a, b) => a.id - b.id);
  const target = escortTarget(view.payloads ?? [], objectives);

  if (mine.length === 0 || target === null) {
    return { state: prev, goals: [], squads: [], reads: escortReads(0, 0) };
  }

  // At the cart start hold a blocking position ahead of the column. Close
  // onto the cart as soon as it clears the attacking deployment.
  if (view.courseAttacker !== undefined && view.courseAttacker !== me) {
    const line = view.spawn[view.courseAttacker]!.x + 48;
    if (target.x < line) {
      const goal: Goal = { kind: 'rally', role: 'intercept', pointIndex: -1,
        target: { x: line, y: target.y }, score: 1 };
      return { state: prev, goals: [goal], squads: [{ goal, dotIds: mine.map(d => d.id) }],
        reads: escortReads(mine.length, strength(mine)) };
    }
  }
  const attack: Goal = { kind: 'attack', role: 'payload-crew', pointIndex: -1, target: { x: target.x, y: target.y }, score: 1 };
  const squads: Squad[] = [{ goal: attack, dotIds: mine.map((d) => d.id) }];
  const objective = topPayloadObjective(objectives);
  const cart = view.payloads?.find((p) => p.id === objective?.targetId);
  // Do not chase distant enemies or leave the cart to roll back. A nearby threat
  // draws the screen only when a real crew can be kept on the payload.
  const threatRadius = (cart?.radius ?? DEFAULT_PAYLOAD_RADIUS) * 4;
  const threats = view.dots.filter((d) => d.team !== me && d.hp > 0 &&
    distanceSq(d.pos, target) <= threatRadius ** 2);
  // Clear the strongest nearby concentration, rather than letting a lone scout
  // draw the screen away from the enemy force threatening the payload crew.
  const supportRadiusSq = ((cart?.radius ?? DEFAULT_PAYLOAD_RADIUS) * 2) ** 2;
  const pressure = (pos: Vec2) => threats.reduce((sum, d) =>
    sum + (distanceSq(d.pos, pos) <= supportRadiusSq ? d.hp : 0), 0);
  const threat = threats.sort((a, b) => pressure(b.pos) - pressure(a.pos) ||
    distanceSq(a.pos, target) - distanceSq(b.pos, target) || a.id - b.id)[0];
  if (objective?.verb === 'escort' && cart?.side === me && mine.length >= 8 && threat) {
    const crew = new Set([...mine].sort((a, b) =>
      distanceSq(a.pos, target) - distanceSq(b.pos, target) || a.id - b.id).slice(0, 3).map((d) => d.id));
    squads[0]!.dotIds = mine.filter((d) => crew.has(d.id)).map((d) => d.id);
    const clear: Goal = { kind: 'attack', role: 'payload-screen', pointIndex: -1, target: { ...threat.pos }, score: 1 };
    squads.push({ goal: clear, dotIds: mine.filter((d) => !crew.has(d.id)).map((d) => d.id) });
  }
  return {
    state: prev,
    goals: squads.map((s) => s.goal),
    squads,
    reads: escortReads(mine.length, strength(mine)),
  };
}

/**
 * The world position of the cart the side's top escort/deny objective names, or `null`
 * when there is no such objective or no matching cart in view.
 */
function escortTarget(payloads: readonly PayloadView[], objectives: readonly Objective[]): Vec2 | null {
  const top = topPayloadObjective(objectives);
  if (top === undefined) return null;
  const cart = payloads.find((p) => p.id === top.targetId);
  return cart === undefined ? null : cart.pos;
}

/**
 * The highest-priority `escort`/`deny` objective (ties broken by ascending `targetId`
 * so the choice is deterministic and stable across cycles), or `undefined` when there
 * is none.
 */
function topPayloadObjective(objectives: readonly Objective[]): Objective | undefined {
  let best: Objective | undefined;
  for (const o of objectives) {
    if (!isPayloadVerb(o.verb)) continue;
    if (
      best === undefined ||
      o.priority > best.priority ||
      (o.priority === best.priority && o.targetId < best.targetId)
    ) {
      best = o;
    }
  }
  return best;
}

/** The observability reads for an escort cycle; the lane metrics (front/anchor) do not apply. */
function escortReads(strikeCount: number, wave: number): CycleReads {
  return {
    front: -1,
    anchor: -1,
    posture: 'strike',
    strike: strikeCount,
    wave,
    opposition: 0,
    anchorThreat: 0,
    campaign: 1,
    behind: false,
    recovering: 0,
  };
}
