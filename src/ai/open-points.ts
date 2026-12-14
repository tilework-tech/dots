/** Small detachments claim uncontested open objectives while the main force fights.
 * Restricted to maps with multiple freely capturable points (Domination), so
 * sequential fronts and asymmetric defense retain their tuned posture planner.
 */
import { DEFAULT_DOT_MAX_HP } from '../core/dot';
import type { SideId } from '../core/matchdef';
import type { Objective } from '../core/objective';
import { distanceSq } from '../core/vec2';
import type { BoardView } from './view';
import type { CyclePlan } from './posture';
import type { Goal } from './goals';

export function claimOpenPoints(view: BoardView, me: SideId, objectives: readonly Objective[], plan: CyclePlan): CyclePlan {
  if (view.capturePoints.length < 2 || view.capturePoints.some((p) =>
    p.capturableBy !== 'all' || p.id === undefined ||
    p.requires?.[me]?.length !== 1 || p.requires[me]![0] !== p.id)) return plan;
  const candidates = objectives.filter((o) => o.verb === 'take')
    .map((o) => view.capturePoints.findIndex((p) => p.id === o.targetId))
    .filter((i) => i >= 0 && i !== plan.reads.front)
    .filter((i) => {
      const p = view.capturePoints[i]!;
      return p.owner !== me && !view.dots.some((d) => d.hp > 0 && d.team !== me && distanceSq(d.pos, p.pos) < (p.radius * 4) ** 2);
    });
  if (candidates.length === 0) return plan;
  const recovering = new Set(plan.squads.filter((s) => s.goal.kind === 'recover').flatMap((s) => s.dotIds));
  // Keep troops fighting or finishing a capture in place. Use healthy reserves for side captures.
  const enemies = view.dots.filter((d) => d.team !== me && d.hp > 0);
  let available = view.dots.filter((d) => d.team === me && d.hp >= DEFAULT_DOT_MAX_HP * 0.7 && !recovering.has(d.id) &&
    !view.capturePoints.some((p) => p.owner !== me && p.capturingSide === me && p.captureProgress > 0 &&
      distanceSq(d.pos, p.pos) <= p.radius ** 2) &&
    !enemies.some((enemy) => distanceSq(d.pos, enemy.pos) < 12 ** 2));
  // Never divide a small army, or peel away more than a third of the force.
  let budget = Math.floor(available.length / 3);
  // Finish captures already in progress, then choose the closest reserve target.
  // Stable index ties keep the decision deterministic across peers.
  const nearest = (i: number) => available.reduce((best, d) =>
    Math.min(best, distanceSq(d.pos, view.capturePoints[i]!.pos)), Infinity);
  candidates.sort((a, b) => {
    const pa = view.capturePoints[a]!;
    const pb = view.capturePoints[b]!;
    const progressA = pa.capturingSide === me ? pa.captureProgress : 0;
    const progressB = pb.capturingSide === me ? pb.captureProgress : 0;
    return progressB - progressA || nearest(a) - nearest(b) || a - b;
  });
  const detachments: CyclePlan['squads'] = [];
  const assigned = new Set<number>();
  for (const i of candidates) {
    const point = view.capturePoints[i]!;
    // Keep an active side capture staffed even when the lane planner changes front.
    // Existing capturers need no extra four-dot party while the point is safe.
    const committed = point.capturingSide === me && point.captureProgress > 0
      ? view.dots.filter((d) => d.team === me && d.hp >= DEFAULT_DOT_MAX_HP * 0.7 &&
        !recovering.has(d.id) && !assigned.has(d.id) && distanceSq(d.pos, point.pos) <= point.radius ** 2)
        .map((d) => d.id).sort((a, b) => a - b)
      : [];
    if (committed.length === 0 && budget < 4) continue;
    const ids = committed.length > 0 ? committed : available.sort((a, b) => distanceSq(a.pos, point.pos) - distanceSq(b.pos, point.pos) || a.id - b.id)
      .slice(0, 4).map((d) => d.id).sort((a, b) => a - b);
    ids.forEach((id) => assigned.add(id));
    available = available.filter((d) => !assigned.has(d.id));
    if (committed.length === 0) budget -= ids.length;
    const goal: Goal = { kind: 'attack', pointIndex: i, target: { ...point.pos }, score: 1 };
    detachments.push({ goal, dotIds: ids });
  }
  if (!detachments.length) return plan;
  const squads = plan.squads.map((s) => ({ ...s, dotIds: s.dotIds.filter((id) => !assigned.has(id)) }))
    .filter((s) => s.dotIds.length > 0).concat(detachments);
  return { ...plan, squads, goals: squads.map((s) => s.goal),
    state: { ...plan.state, strikeIds: plan.state.strikeIds.filter((id) => !assigned.has(id)) } };
}
