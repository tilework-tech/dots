/**
 * Satellite detachments (King of the Hill with satellites): the posture brain fights for the
 * hill with the main body while this planner peels small parties off it for the satellites —
 * relieving an owned satellite under capture, finishing a capture in hand, taking a lightly
 * held one (its own first, then a raid on the enemy's), garrisoning a quiet one with four men —
 * and leaves a post alone when the
 * party it would need is more than the hill can spare. Pure and deterministic: id-sorted
 * rosters and distance-then-index tie-breaks, no RNG.
 */
import { DEFAULT_DOT_MAX_HP } from '../core/dot';
import type { SideId } from '../core/matchdef';
import type { Objective } from '../core/objective';
import { distanceSq } from '../core/vec2';
import type { Vec2 } from '../core/vec2';
import type { Goal } from './goals';
import type { CyclePlan } from './posture';
import type { BoardView, DotView } from './view';

/** Smallest party sent to a post: four men capture at full speed. */
const PARTY = 4;
/** Extra men over the foes seen at a post. */
const PARTY_MARGIN = 1;
/** Men left on a quiet post the side holds: as many as a raid party, so a raid cannot outnumber them on arrival. */
const GARRISON = 4;
/** Foes within this many radii of a post count as its defenders (or its raiders). */
const WATCH_RADII = 3;
/** Share of the army the satellites may take; more while the enemy holds the hill. */
const SHARE = 0.5;
const SHARE_HILL_LOST = 0.5;
/** A dot with a foe this close is fighting and is never peeled off. */
const ENGAGED = 12;

export function planSatellites(view: BoardView, me: SideId, objectives: readonly Objective[], plan: CyclePlan): CyclePlan {
  const secondary = objectives.filter((o) => o.secondary === true);
  if (secondary.length === 0) return plan;
  const points = view.capturePoints;
  const main = objectives.find((o) => o.secondary !== true);
  const hill = main === undefined ? undefined : points.find((p) => p.id === main.targetId);
  const enemies = view.dots.filter((d) => d.team !== me && d.hp > 0);
  const recovering = new Set(plan.squads.filter((s) => s.goal.kind === 'recover').flatMap((s) => s.dotIds));
  const healthy = view.dots.filter((d) => d.team === me && d.hp >= DEFAULT_DOT_MAX_HP * 0.7 && !recovering.has(d.id) &&
    !enemies.some((e) => distanceSq(d.pos, e.pos) < ENGAGED * ENGAGED));
  const share = hill !== undefined && hill.owner !== null && hill.owner !== me ? SHARE_HILL_LOST : SHARE;
  // The budget is a share of the whole army, but only men out of the fight are peeled off,
  // so fresh replacements and the reserve go to the posts while the hill fight carries on.
  const army = view.dots.filter((d) => d.team === me && d.hp > 0 && !recovering.has(d.id)).length;
  let budget = Math.floor(army * share);
  const assigned = new Set<number>();
  const detachments: CyclePlan['squads'] = [];
  const foesAt = (pos: Vec2, radius: number): number =>
    enemies.filter((e) => distanceSq(e.pos, pos) <= (radius * WATCH_RADII) ** 2).length;
  const onPoint = (pos: Vec2, radius: number): DotView[] =>
    view.dots.filter((d) => d.team === me && d.hp > 0 && !recovering.has(d.id) && distanceSq(d.pos, pos) <= radius * radius);

  type Task = { index: number; rank: number; need: number };
  const tasks: Task[] = [];
  for (const o of secondary) {
    const index = points.findIndex((p) => p.id === o.targetId);
    if (index < 0) continue;
    const p = points[index]!;
    const foes = foesAt(p.pos, p.radius);
    if (p.owner === me) {
      // Relieve a post the enemy is standing on or taking; otherwise keep a small garrison on
      // it, so a raid has a fight on its hands (which freezes its capture) until relief comes.
      if (foes === 0 && p.capturingSide === null) tasks.push({ index, rank: 3, need: GARRISON });
      else tasks.push({ index, rank: 0, need: Math.max(PARTY, foes + PARTY_MARGIN) });
    } else {
      const capturing = p.capturingSide === me && p.captureProgress > 0;
      tasks.push({ index, rank: capturing ? 1 : 2, need: Math.max(PARTY, foes + PARTY_MARGIN) });
    }
  }
  const nearest = (index: number): number => {
    const pos = points[index]!.pos;
    return healthy.reduce((best, d) => Math.min(best, distanceSq(d.pos, pos)), Infinity);
  };
  tasks.sort((a, b) => a.rank - b.rank || nearest(a.index) - nearest(b.index) || a.index - b.index);
  // A quiet post's garrison is spoken for: other parties do not draw on it.
  const reserved = new Set<number>();
  for (const task of tasks) {
    if (task.rank !== 3) continue;
    const p = points[task.index]!;
    for (const d of onPoint(p.pos, p.radius).sort((a, b) => a.id - b.id).slice(0, task.need)) reserved.add(d.id);
  }

  for (const task of tasks) {
    const p = points[task.index]!;
    // Men already on the post stay with it; they count toward the party.
    const standing = onPoint(p.pos, p.radius).filter((d) => !assigned.has(d.id) && (task.rank === 3 || !reserved.has(d.id))).sort((a, b) => a.id - b.id);
    // A garrison keeps only its own few; the rest of a party that took the post rejoins the hill.
    const there = task.rank === 3 ? standing.slice(0, task.need) : standing;
    const extra = Math.max(0, task.need - there.length);
    if (extra > budget) {
      if (there.length === 0) continue;
      // Too few to send: those on the post hold on only if nobody is contesting them.
      if (foesAt(p.pos, p.radius) > there.length) continue;
    }
    const pool = healthy.filter((d) => !assigned.has(d.id) && !reserved.has(d.id) && !there.some((t) => t.id === d.id))
      .sort((a, b) => distanceSq(a.pos, p.pos) - distanceSq(b.pos, p.pos) || a.id - b.id);
    const sent = extra > budget ? [] : pool.slice(0, extra);
    const ids = [...there, ...sent].map((d) => d.id).sort((a, b) => a - b);
    if (ids.length === 0) continue;
    for (const id of ids) assigned.add(id);
    budget -= sent.length;
    const goal: Goal = { kind: 'attack', role: 'post', pointIndex: task.index, target: { x: p.pos.x, y: p.pos.y }, score: 1 };
    detachments.push({ goal, dotIds: ids });
  }
  if (detachments.length === 0) return plan;
  const squads = plan.squads.map((s) => ({ ...s, dotIds: s.dotIds.filter((id) => !assigned.has(id)) }))
    .filter((s) => s.dotIds.length > 0).concat(detachments);
  return { ...plan, squads, goals: squads.map((s) => s.goal),
    state: { ...plan.state, strikeIds: plan.state.strikeIds.filter((id) => !assigned.has(id)) } };
}
