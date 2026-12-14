/**
 * Capture-the-flag tactics: raid together, keep a delivery escort when recovering
 * a stolen flag, and detach nearby guards when enemies approach the home flag.
 * Small armies stay together. All distance ties use ascending unit ids.
 */

import type { SideId } from '../core/matchdef';
import type { Objective } from '../core/objective';
import { isFlagVerb } from '../core/objective';
import type { Vec2 } from '../core/vec2';
import type { BoardView, FlagView } from './view';
import type { CyclePlan, CycleReads, PostureState } from './posture';
import type { Goal, Squad } from './goals';
import { distanceSq } from '../core/vec2';
import { livingOf, strength } from './perception';

/**
 * Plan one ctf cycle: converge the side's living force on a single world position — its own
 * carried flag's goal region (finish a delivery), else the top `return` objective's flag
 * (fetch an enemy flag, or chase/reclaim the side's own away flag). Falls back to an idle plan
 * when the side has no living dots or the target is unresolvable. The posture memory is passed
 * through untouched — ctf keeps no rally/strike state.
 */
export function planCtf(
  view: BoardView,
  me: SideId,
  prev: PostureState,
  objectives: readonly Objective[],
): CyclePlan {
  const mine = livingOf(view.dots, me).sort((a, b) => a.id - b.id);
  const target = flagTarget(view, me, objectives);

  if (mine.length === 0 || target === null) {
    return { state: prev, goals: [], squads: [], reads: ctfReads(0, 0) };
  }

  const attack: Goal = { kind: 'attack', pointIndex: -1, target: { x: target.x, y: target.y }, score: 1 };
  const squads: Squad[] = [{ goal: attack, dotIds: mine.map((d) => d.id) }];
  const goals = [attack];
  const carried = (view.flags ?? []).find((f) => carriedBy(view, f) === me);
  const away = (view.flags ?? []).filter((f) => f.side === me && !f.atHome)
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)[0];
  // Preserve a delivery escort while everyone else recovers our flag.
  if (carried && away && mine.length >= 3) {
    const carrier = mine.find((d) => d.id === carried.carrier)!;
    const escort = mine.filter((d) => d.id !== carrier.id)
      .sort((a, b) => distanceSq(a.pos, carrier.pos) - distanceSq(b.pos, carrier.pos) || a.id - b.id)[0]!;
    const deliveryIds = new Set([carrier.id, escort.id]);
    squads[0]!.dotIds = mine.filter((d) => deliveryIds.has(d.id)).map((d) => d.id);
    const defend: Goal = { kind: 'rally', pointIndex: -1, target: { ...away.pos }, score: 1 };
    goals.push(defend);
    squads.push({ goal: defend, dotIds: mine.filter((d) => !deliveryIds.has(d.id)).map((d) => d.id) });
  }
  // An uncontested dropped flag needs a recovery party, not the whole raid.
  // Keep pursuing a carrier or fighting over a guarded flag with the full force.
  if (!carried && away?.carrier === null && mine.length >= 8 &&
      !view.dots.some((d) => d.team !== me && d.hp > 0 && distanceSq(d.pos, away.pos) <= 24 ** 2)) {
    const raidObjective = topFlagObjective(objectives.filter((o) =>
      view.flags?.some((f) => f.id === o.targetId && f.side !== me)));
    const raidFlag = view.flags?.find((f) => f.id === raidObjective?.targetId);
    const local = mine.filter((d) => distanceSq(d.pos, away.pos) <= 48 ** 2)
      .sort((a, b) => distanceSq(a.pos, away.pos) - distanceSq(b.pos, away.pos) || a.id - b.id);
    if (raidFlag && local.length >= 2) {
      const recoveryIds = new Set(local.slice(0, 2).map((d) => d.id));
      attack.target = { ...raidFlag.pos };
      squads[0]!.dotIds = mine.filter((d) => !recoveryIds.has(d.id)).map((d) => d.id);
      const recover: Goal = { kind: 'rally', role: 'flag-recovery', pointIndex: -1, target: { ...away.pos }, score: 1 };
      goals.push(recover);
      squads.push({ goal: recover, dotIds: mine.filter((d) => recoveryIds.has(d.id)).map((d) => d.id) });
    }
  }
  // React before the flag is stolen without recalling the entire raiding force.
  // Only nearby troops guard; distant enemies cannot bait a cross-map retreat.
  const home = (view.flags ?? []).filter((f) => f.side === me && f.atHome)
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)[0];
  if (!carried && !away && home && mine.length >= 8) {
    const radius = 24;
    const threats = view.dots.filter((d) => d.team !== me && d.hp > 0 &&
      distanceSq(d.pos, home.pos) <= radius ** 2);
    const candidates = mine.filter((d) => distanceSq(d.pos, home.pos) <= (radius * 2) ** 2)
      .sort((a, b) => distanceSq(a.pos, home.pos) - distanceSq(b.pos, home.pos) || a.id - b.id);
    const count = Math.min(Math.floor(mine.length / 3), Math.max(2, threats.length + 1), candidates.length);
    if (threats.length > 0 && count >= 2) {
      const guardIds = new Set(candidates.slice(0, count).map((d) => d.id));
      squads[0]!.dotIds = mine.filter((d) => !guardIds.has(d.id)).map((d) => d.id);
      const guard: Goal = { kind: 'rally', role: 'flag-guard', pointIndex: -1, target: { ...home.pos }, score: 1 };
      goals.push(guard);
      squads.push({ goal: guard, dotIds: mine.filter((d) => guardIds.has(d.id)).map((d) => d.id) });
    }
  }
  return {
    state: prev,
    goals,
    squads,
    reads: ctfReads(mine.length, strength(mine)),
  };
}

/**
 * The world position the side should converge on. The **carry rule comes first**: if one of
 * the side's own dots is already carrying any flag, deliver it (converge on that flag's goal
 * region) — a near-score is never abandoned to go defend (mirrors shipped ctf bots' "carrying
 * ⇒ rush base"). Otherwise converge on the flag named by the top `return` objective's live
 * position: the enemy flag to fetch it, or the side's own away flag to recover it (chasing an
 * enemy carrier or reclaiming a dropped flag — both the same convergence). `null` when there
 * is no carry, no objective, no matching flag, or a deliver whose goal region is unknown.
 */
function flagTarget(view: BoardView, me: SideId, objectives: readonly Objective[]): Vec2 | null {
  const carried = (view.flags ?? []).find((f) => carriedBy(view, f) === me);
  if (carried !== undefined) {
    const goal = (view.regions ?? []).find((r) => r.id === carried.goalRegionId);
    return goal === undefined ? null : goal.pos;
  }
  const top = topFlagObjective(objectives);
  if (top === undefined) return null;
  const flag = (view.flags ?? []).find((f) => f.id === top.targetId);
  if (flag === undefined) return null;
  return flag.pos;
}

/** The side currently carrying `flag` (the carrier dot's side), or `null` when it is loose. */
function carriedBy(view: BoardView, flag: FlagView): SideId | null {
  if (flag.carrier === null) return null;
  return view.dots.find((d) => d.id === flag.carrier)?.team ?? null;
}

/**
 * The highest-priority `return` objective (ties broken by ascending `targetId` so the
 * choice is deterministic and stable across cycles), or `undefined` when there is none.
 */
function topFlagObjective(objectives: readonly Objective[]): Objective | undefined {
  let best: Objective | undefined;
  for (const o of objectives) {
    if (!isFlagVerb(o.verb)) continue;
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

/** The observability reads for a ctf cycle; the lane metrics (front/anchor) do not apply. */
function ctfReads(strikeCount: number, wave: number): CycleReads {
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
