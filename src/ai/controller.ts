/**
 * The AI controller: the posture brain's driver. Each cadence cycle it snapshots the
 * board, asks {@link planCycle} to advance the rally/strike posture and staff the
 * goals (a strike wave on the front, everyone else rallying at the anchor, and the
 * wounded recovering behind their line), and drives each squad with an id-addressed
 * converge order — re-issuing only when a squad's roster or target changes or its
 * movement watchdog trips. Pure and deterministic (no
 * RNG, no wall clock; id/index tie-breaks) so it is lockstep-safe. The public surface
 * is `new AiController(team, opts)` + `decide(view)`; the driver, replay engine, and
 * app depend on nothing else.
 */

import type { Simulation } from '../core/simulation';
import type { SideId } from '../core/matchdef';
import type { Objective, ObjectivesFor } from '../core/objective';
import { isFlagVerb, isPayloadVerb } from '../core/objective';
import type { MoveOrder } from '../input/order';
import type { BoardView, DotView } from './view';
import { BoardViewBuffer, objectiveBoardFromView } from './view';
import type { Difficulty, TierParams } from './difficulty';
import { DEFAULT_DIFFICULTY, tierParams } from './difficulty';
import type { Goal, Squad } from './goals';
import { distanceSq } from '../core/vec2';
import { goalKey } from './goals';
import { INITIAL_POSTURE, planCycle } from './posture';
import type { CyclePlan, CycleReads, PostureState } from './posture';
import { setupSquads } from './setup';
import { planEscort } from './escort';
import { planCtf } from './ctf';
import { claimOpenPoints } from './open-points';
import { VillagePlanner } from './villages';
import type { VillagePlan } from './villages';
import { planSatellites } from './satellites';
import { isSquadStuck, squadDots, squadOrder } from './squads';
import { centroid, frontFor, otherTeam } from './perception';
import { exploreTarget, knownView, unfoundSites } from './scouting';
import type { KnownGround } from './scouting';
import type { Vec2 } from '../core/vec2';
import type { AiDecisionTrace, GoalTrace } from './log';

/** Most scouting parties a hidden map's AI keeps out, one per this many living soldiers, of this many each. */
const MAX_SCOUT_PARTIES = 2;
const ARMY_PER_SCOUT_PARTY = 8;
const SCOUT_SIZE = 3;
/** How strongly exploring parties lean toward the middle of the map: the army much more than its scouts. */
const ARMY_PULL = 1.5;
const SCOUT_PULL = 0.3;

/** A dot farther than this from its goal but barely moving is treated as stuck. */
const STUCK_RADIUS = 6;
/** Speed at or below which a dot counts as not moving (world units/tick). */
const STUCK_VEL_EPS = 0.05;

/** Whether a mode's objective list is positional (a payload escort/deny), handled by the escort brain. */
function isEscortObjective(objectives: readonly Objective[]): boolean {
  return objectives.some((o) => isPayloadVerb(o.verb));
}

/** Whether a mode's objective list is positional (a flag fetch/deliver), handled by the flag brain. */
function isFlagObjective(objectives: readonly Objective[]): boolean {
  return objectives.some((o) => isFlagVerb(o.verb));
}

/** An attacking squad's intent: the centre of its dots and the target it converges on. */
export interface AttackIntent {
  from: Vec2;
  to: Vec2;
  /** The squad's dots, so a viewer can follow where it stands now. */
  ids: readonly number[];
}

export interface AiControllerOptions {
  /** Ticks between decision cycles; defaults to the tier's cadence. */
  cadence?: number;
  /** Difficulty tier; defaults to {@link DEFAULT_DIFFICULTY}. */
  difficulty?: Difficulty;
  /** Optional sink for the per-cycle decision trace (observability). */
  onDecision?: (trace: AiDecisionTrace) => void;
  /**
   * The mode's objective producer. When set, the brain plans over its `take`/`hold`
   * list instead of the hardcoded linear lane. Payload and flag objectives select
   * their positional planners; omission retains the legacy lane reads.
   */
  objectivesFor?: ObjectivesFor;
  /** Keep pressure on skirmish objectives while rotating wounded soldiers. Campaigns opt out. */
  skirmish?: boolean;
  /** How it weighs villages against the main objective; `balanced` when absent. */
  villagePlan?: VillagePlan;
}

/** What was last emitted for a goal, to decide whether to re-issue its order. */
interface LastEmit {
  ids: string;
  x: number;
  y: number;
}

/**
 * The points the AI is trying to take this cycle, by index: every `take` objective that names
 * a point, or — with no objective list — the lane front.
 */
function takeTargets(view: BoardView, me: SideId, objectives: readonly Objective[] | undefined): number[] {
  if (objectives === undefined) {
    const front = frontFor(view.capturePoints, me);
    return front < 0 ? [] : [front];
  }
  return objectives
    .filter((o) => o.verb === 'take')
    .map((o) => view.capturePoints.findIndex((p) => p.id === o.targetId))
    .filter((i) => i >= 0);
}

export class AiController {
  readonly team: SideId;
  private readonly board = new BoardViewBuffer();
  private readonly held = new Set<number>();
  private readonly liveKeys = new Set<string>();
  private readonly difficulty: Difficulty;
  private readonly params: TierParams;
  private readonly cadence: number;
  private readonly onDecision?: (trace: AiDecisionTrace) => void;
  private readonly objectivesFor?: ObjectivesFor;
  private readonly skirmish: boolean;
  /** Village detachments; idle on a board without villages. */
  private villages: VillagePlanner;
  private readonly villagePlan: VillagePlan;
  private lastAttacker?: SideId;

  /** Ticks since the last evaluation; starts "due" so the first call evaluates. */
  private sinceEval: number;
  /** The posture brain's memory between cycles. */
  private state: PostureState = INITIAL_POSTURE;
  /** goalKey → last emitted roster+target, to suppress redundant re-orders. */
  private lastEmit = new Map<string, LastEmit>();
  /** Own dots on a scripted march at the last cycle — the ones that may be handed over next. */
  private marching = new Set<number>();
  /**
   * The spearheads, by the index of the point each presses: own dots handed over at the end
   * of a scripted march, pressing the point they were marched to (each spearhead its own
   * attack squad) until they die or the point is no longer one the AI is taking.
   */
  private spearheads = new Map<number, Set<number>>();
  /** Where each attacking squad stood and was heading at the last decision cycle. */
  private attackIntents: AttackIntent[] = [];
  /** Scouting parties on a hidden map: their soldiers and the unscouted ground each is bound for. */
  private scouts: { ids: number[]; target: Vec2 | null; key: number }[] = [];
  private nextScoutKey = 0;
  /** Where the army is exploring while it knows of nothing to take (hidden map). */
  private armyTarget: Vec2 | null = null;

  constructor(team: SideId, options: AiControllerOptions = {}) {
    this.team = team;
    this.difficulty = options.difficulty ?? DEFAULT_DIFFICULTY;
    this.skirmish = options.skirmish === true;
    const params = tierParams(this.difficulty);
    // Medium commits its skirmish waves; Hard retains wounded rotation and strength-based retreats.
    this.params = this.skirmish && this.difficulty === 'medium'
      ? { ...params, rotateBelow: 0, retreatMargin: 0 }
      : params;
    this.cadence = options.cadence ?? this.params.cadence;
    this.onDecision = options.onDecision;
    this.objectivesFor = options.objectivesFor;
    this.villagePlan = options.villagePlan ?? 'balanced';
    this.villages = new VillagePlanner(this.villagePlan);
    this.sinceEval = this.cadence;
  }

  /**
   * Where each of its attacking squads stood and was heading at the last decision cycle,
   * for the renderer to telegraph (read-only; an outer layer, never the sim, reads it).
   */
  intents(): readonly AttackIntent[] {
    return this.attackIntents;
  }

  /**
   * Produce the AI team's orders for this tick. Returns `[]` between cadence cycles
   * (dots keep executing their last orders) and on a cycle with no living dots or no
   * front; otherwise re-plans the whole force and returns the orders that changed.
   */
  decide(view: BoardView): MoveOrder[] {
    if (!this.evaluationDue()) return [];
    return this.evaluate(view);
  }

  /** Decide from a simulation, copying into private scratch only on evaluation ticks. */
  decideSimulation(sim: Simulation): MoveOrder[] {
    if (!this.evaluationDue()) return [];
    return this.evaluate(this.board.update(sim, this.team));
  }

  private evaluationDue(): boolean {
    this.sinceEval += 1;
    if (this.sinceEval < this.cadence) return false;
    this.sinceEval = 0;
    return true;
  }

  private objectivesIn(view: BoardView): Objective[] | undefined {
    return this.objectivesFor?.(this.team, objectiveBoardFromView(view, this.team));
  }

  private evaluate(view: BoardView): MoveOrder[] {
    const me = this.team;
    if (view.courseAttacker !== this.lastAttacker) {
      this.lastAttacker = view.courseAttacker;
      this.state = INITIAL_POSTURE;
      this.scouts = [];
      this.armyTarget = null;
      this.villages = new VillagePlanner(this.villagePlan);
      this.lastEmit.clear();
      this.spearheads.clear();
    }
    const ground = view.known ?? null;
    // On a hidden map the AI plans only from what its side has scouted.
    const full = view;
    if (ground !== null) view = knownView(view, me, ground);
    const arrived = this.handedOver(view, me);
    // Own dots on a scripted march (until they arrive), guarding a post or not fighters at all take no orders; plan without them.
    view = { ...view, dots: view.dots.filter((d) => d.team !== me || (d.scripted !== true && d.guard !== true && d.civilian !== true)) };
    if (view.setupFence !== undefined) return this.ordersFor(view, setupSquads(view, me, view.setupFence));
    // A spearhead whose point is no longer one the AI is taking is over: its dots rejoin the force.
    const targets = takeTargets(view, me, this.objectivesIn(view));
    for (const index of this.spearheads.keys()) if (!targets.includes(index)) this.spearheads.delete(index);
    // The posture plans without the spearheads: it neither counts nor commands those dots.
    const held = this.held;
    held.clear();
    for (const ids of this.spearheads.values()) for (const id of ids) held.add(id);
    // Scouting parties look for what is still unfound on a hidden map; the posture neither counts nor commands them.
    const scouting = ground !== null && unfoundSites(full, view) > 0;
    this.staffScouts(view, me, scouting, held);
    for (const party of this.scouts) for (const id of party.ids) held.add(id);
    // Village detachments are planned on their own; the posture neither counts nor commands them.
    const detached = (view.villages?.length ?? 0) > 0 ? this.villages.held() : null;
    if (detached !== null) for (const id of detached) held.add(id);
    const planView = held.size === 0 ? view : { ...view, dots: view.dots.filter((d) => d.team !== me || !held.has(d.id)) };
    let plan = this.withSpearheads(this.planFor(planView, me, this.objectivesIn(planView)), view, me, arrived, targets);
    if (detached !== null) plan = this.villages.apply(plan, view, me);
    if (ground !== null && scouting) plan = this.withExploration(plan, view, me, ground, held);
    this.state = plan.state;
    const orders = this.ordersFor(view, plan.squads);
    this.emitTrace(view, plan.reads, plan.goals, plan.squads, orders.length);
    return orders;
  }

  private ordersFor(view: BoardView, squads: readonly Squad[]): MoveOrder[] {
    const me = this.team;
    const foe = otherTeam(me);
    const orders: MoveOrder[] = [];
    const liveKeys = this.liveKeys;
    liveKeys.clear();
    this.attackIntents = [];
    for (const squad of squads) {
      const members = squadDots(squad, view.dots);
      if (squad.goal.kind === 'attack' && members.length > 0) {
        this.attackIntents.push({ from: centroid(members), to: { x: squad.goal.target.x, y: squad.goal.target.y }, ids: members.map((d) => d.id) });
      }
      const key = goalKey(squad.goal);
      liveKeys.add(key);
      const roster = squad.dotIds.join(',');
      if (this.shouldEmit(key, squad, members, roster)) {
        orders.push(squadOrder(squad, members, view, me, foe, this.params));
        this.lastEmit.set(key, { ids: roster, x: squad.goal.target.x, y: squad.goal.target.y });
      }
    }
    // Forget goals that no longer exist so a stale target never suppresses a re-order.
    for (const key of this.lastEmit.keys()) {
      if (!liveKeys.has(key)) this.lastEmit.delete(key);
    }
    return orders;
  }

  /**
   * Keep the scouting parties staffed while some site is still unfound: drop the dead, and
   * raise parties of {@link SCOUT_SIZE} from the free soldiers (lowest ids first) up to one
   * per {@link ARMY_PER_SCOUT_PARTY} living soldiers. Disband them all once everything is found.
   */
  private staffScouts(view: BoardView, me: SideId, scouting: boolean, held: ReadonlySet<number>): void {
    if (!scouting) {
      this.scouts = [];
      return;
    }
    const living = view.dots.filter((d) => d.team === me && d.hp > 0);
    const alive = new Set(living.map((d) => d.id));
    for (const party of this.scouts) party.ids = party.ids.filter((id) => alive.has(id));
    this.scouts = this.scouts.filter((party) => party.ids.length > 0);
    const wanted = Math.min(MAX_SCOUT_PARTIES, Math.floor(living.length / ARMY_PER_SCOUT_PARTY));
    const taken = new Set<number>(held);
    for (const party of this.scouts) for (const id of party.ids) taken.add(id);
    const free = living.filter((d) => !taken.has(d.id) && d.villager !== true).map((d) => d.id).sort((a, b) => a - b);
    while (this.scouts.length < wanted && free.length >= SCOUT_SIZE) {
      this.scouts.push({ ids: free.splice(0, SCOUT_SIZE), target: null, key: this.nextScoutKey++ });
    }
  }

  /**
   * Send the scouts to look at unscouted ground, each bound for its own piece. While the
   * AI knows of nothing to take (no point, village, foreign flag or cart found), the army
   * that would otherwise wait at its rally explores too, leaning toward the middle of the map.
   */
  private withExploration(plan: CyclePlan, view: BoardView, me: SideId, ground: KnownGround, held: ReadonlySet<number>): CyclePlan {
    const bounds = view.bounds;
    if (bounds === null) return plan;
    const own = (ids: readonly number[]) => view.dots.filter((d) => d.team === me && d.hp > 0 && ids.includes(d.id));
    const claimed: Vec2[] = [];
    const squads = [...plan.squads];
    const goals = [...plan.goals];
    const nothingKnown = view.capturePoints.every((p) => p.owner === me)
      && (view.villages ?? []).every((v) => v.owner === me)
      && (view.flags ?? []).every((f) => f.side === me)
      && (view.payloads ?? []).length === 0;
    const searchCourse = view.courseAttacker === me && !view.payloads?.length && takeTargets(view, me, this.objectivesIn(view)).length === 0;
    if (searchCourse || (view.courseAttacker === undefined && nothingKnown)) {
      const rallying = squads.filter((sq) => sq.goal.kind === 'rally');
      // An active village detachment must not strand an otherwise idle column.
      const assigned = new Set(squads.flatMap(sq => sq.dotIds));
      const ids = rallying.flatMap(sq => sq.dotIds);
      if (searchCourse || squads.length === 0) {
        for (const d of view.dots) {
          if (d.team === me && d.hp > 0 && !held.has(d.id) && !assigned.has(d.id)) ids.push(d.id);
        }
      }
      const army = own(ids);
      if (army.length > 0) {
        if (this.armyTarget === null || ground.knows(this.armyTarget)) this.armyTarget = exploreTarget(ground, centroid(army), bounds, ARMY_PULL);
        if (this.armyTarget !== null) {
          const goal: Goal = { kind: 'rally', role: 'explore', pointIndex: -1, target: this.armyTarget, score: 1 };
          for (let i = squads.length - 1; i >= 0; i--) if (squads[i]!.goal.kind === 'rally') squads.splice(i, 1);
          squads.push({ goal, dotIds: [...ids].sort((a, b) => a - b) });
          goals.push(goal);
          claimed.push(this.armyTarget);
        }
      }
    } else {
      this.armyTarget = null;
    }
    for (const party of this.scouts) {
      const members = own(party.ids);
      if (members.length === 0) continue;
      if (party.target === null || ground.knows(party.target)) party.target = exploreTarget(ground, centroid(members), bounds, SCOUT_PULL, claimed);
      if (party.target === null) continue;
      claimed.push(party.target);
      const goal: Goal = { kind: 'rally', role: 'scout', pointIndex: -2 - party.key, target: party.target, score: 1 };
      squads.push({ goal, dotIds: [...party.ids] });
      goals.push(goal);
    }
    return { ...plan, squads, goals };
  }

  /** The own dots handed over since the last cycle: on a scripted march then, living and free now. */
  private handedOver(view: BoardView, me: SideId): number[] {
    const arrived: number[] = [];
    const marching = new Set<number>();
    for (const d of view.dots) {
      if (d.team !== me || d.hp <= 0 || d.civilian === true) continue;
      if (d.scripted === true) marching.add(d.id);
      else if (this.marching.has(d.id) && d.guard !== true) arrived.push(d.id);
    }
    this.marching = marching;
    return arrived;
  }

  /**
   * Take the spearheads out of the plan's squads and give each its own attack squad on its
   * point: a wave the script has marched up to a point the AI is taking presses that point
   * instead of walking back to gather at the anchor. An arrival joins the spearhead of the
   * target point nearest it, if it stands nearer that point than the anchor (one the script
   * marched home beside the anchor is reinforcement and rallies there); from the next cycle
   * the posture plans without it, so a wounded spearhead dot fights on rather than rotating
   * out — the assault is committed. Spearheads forget their dead.
   */
  private withSpearheads(plan: CyclePlan, view: BoardView, me: SideId, arrived: readonly number[], targets: readonly number[]): CyclePlan {
    const anchor = view.capturePoints[plan.reads.anchor];
    for (const id of arrived) {
      const d = view.dots.find((v) => v.id === id)!;
      let best = -1;
      let bestSq = Infinity;
      for (const index of targets) {
        const dSq = distanceSq(d.pos, view.capturePoints[index]!.pos);
        if (dSq < bestSq) {
          bestSq = dSq;
          best = index;
        }
      }
      if (best < 0 || (anchor !== undefined && distanceSq(d.pos, anchor.pos) <= bestSq)) continue;
      if (!this.spearheads.has(best)) this.spearheads.set(best, new Set());
      this.spearheads.get(best)!.add(id);
    }
    if (this.spearheads.size === 0) return plan;
    const living = new Set(view.dots.filter((d) => d.team === me && d.hp > 0).map((d) => d.id));
    for (const [index, ids] of this.spearheads) {
      for (const id of ids) if (!living.has(id)) ids.delete(id);
      if (ids.size === 0) this.spearheads.delete(index);
    }
    if (this.spearheads.size === 0) return plan;
    const held = this.held;
    held.clear();
    for (const ids of this.spearheads.values()) for (const id of ids) held.add(id);
    const squads = plan.squads
      .map((sq) => ({ ...sq, dotIds: sq.dotIds.filter((id) => !held.has(id)) }))
      .filter((sq) => sq.dotIds.length > 0);
    const goals = [...plan.goals];
    for (const index of [...this.spearheads.keys()].sort((a, b) => a - b)) {
      const point = view.capturePoints[index]!;
      const goal: Goal = { kind: 'attack', role: 'spearhead', pointIndex: index, target: { x: point.pos.x, y: point.pos.y }, score: 1 };
      squads.push({ goal, dotIds: [...this.spearheads.get(index)!].sort((a, b) => a - b) });
      goals.push(goal);
    }
    return { ...plan, squads, goals };
  }

  /**
   * Select the planner for this cycle's objective list. A positional payload objective
   * (escort/deny) goes to the escort brain; a positional flag objective (return) goes to
   * the flag brain; the capture-point lane brain plans everything else (a take/hold list
   * and every objective-less caller).
   */
  private planFor(view: BoardView, me: SideId, objectives: readonly Objective[] | undefined): CyclePlan {
    if (objectives !== undefined && isEscortObjective(objectives)) return planEscort(view, me, this.state, objectives);
    if (objectives !== undefined && isFlagObjective(objectives)) return planCtf(view, me, this.state, objectives);
    if (objectives !== undefined && objectives.some((o) => o.secondary === true)) {
      // The main body plans over the main goals only; detachments take the side goals.
      const main = objectives.filter((o) => o.secondary !== true);
      return planSatellites(view, me, objectives, planCycle(view, me, this.state, this.params, main, this.skirmish));
    }
    const plan = planCycle(view, me, this.state, this.params, objectives, this.skirmish);
    if (view.courseAttacker === me) {
      // A captured post locks. Keep the healthy wave advancing instead of garrisoning it.
      const index = takeTargets(view, me, objectives)[0];
      if (index === undefined) return plan;
      const goal: Goal = { kind: 'attack', pointIndex: index, target: view.capturePoints[index]!.pos, score: 1 };
      const squads = plan.squads.filter(s => s.goal.kind === 'recover');
      const recovering = new Set(squads.flatMap(s => s.dotIds));
      const wave = view.dots.filter(d => d.team === me && d.hp > 0 && !recovering.has(d.id));
      if (wave.length) squads.push({ goal, dotIds: wave.map(d => d.id) });
      return { ...plan, squads, goals: squads.map(s => s.goal) };
    }
    if (view.courseAttacker !== undefined) {
      // Keep a reserve at the rear. Commit everyone at the last known post.
      const posts = view.capturePoints.filter(p => p.owner === me);
      if (!posts.length) return plan;
      const soldiers = view.dots.filter(d => d.team === me && d.hp > 0).map(d => d.id);
      const front = posts[0]!;
      const split = posts.length > 1 && front.capturingSide === null ? Math.ceil(soldiers.length * 2 / 3) : soldiers.length;
      const squads: Squad[] = [front, posts.at(-1)!].map((p, i): Squad => ({
        goal: { kind: 'rally', role: 'defend', pointIndex: view.capturePoints.indexOf(p), target: p.pos, score: 1 },
        dotIds: i === 0 ? soldiers.slice(0, split) : soldiers.slice(split),
      })).filter(s => s.dotIds.length > 0);
      return { ...plan, squads, goals: squads.map(s => s.goal) };
    }
    return objectives === undefined ? plan : claimOpenPoints(view, me, objectives, plan);
  }

  /**
   * Whether to (re)issue a squad's order: on a new goal, a changed roster (deaths /
   * respawns / a launch or retreat), a moved target (the front advanced), or a tripped
   * movement watchdog (a dot parked far from the goal). A squad merely holding on its
   * goal re-issues nothing — so a capturing squad is left to hold, not re-jostled.
   */
  private shouldEmit(key: string, squad: Squad, members: readonly DotView[], roster: string): boolean {
    const prev = this.lastEmit.get(key);
    const target = squad.goal.target;
    if (prev === undefined) return true;
    if (prev.ids !== roster) return true;
    if (Math.abs(prev.x - target.x) > 0.01 || Math.abs(prev.y - target.y) > 0.01) return true;
    return isSquadStuck(members, target, STUCK_RADIUS, STUCK_VEL_EPS);
  }

  private emitTrace(
    view: BoardView,
    reads: CycleReads,
    goals: readonly Goal[],
    squads: readonly Squad[],
    orders: number,
  ): void {
    if (this.onDecision === undefined) return;
    const assignedByKey = new Map<string, number>();
    for (const squad of squads) assignedByKey.set(goalKey(squad.goal), squad.dotIds.length);
    const goalTraces: GoalTrace[] = goals.map((g) => ({
      kind: g.kind,
      pointIndex: g.pointIndex,
      score: g.score,
      assigned: assignedByKey.get(goalKey(g)) ?? 0,
    }));
    this.onDecision({
      team: this.team,
      difficulty: this.difficulty,
      elapsed: view.elapsed,
      front: reads.front,
      anchor: reads.anchor,
      posture: reads.posture,
      living: view.dots.filter((d) => d.team === this.team && d.hp > 0).length,
      pool: view.pool[this.team] ?? 0,
      strike: reads.strike,
      wave: reads.wave,
      opposition: reads.opposition,
      anchorThreat: reads.anchorThreat,
      campaign: reads.campaign,
      behind: reads.behind,
      recovering: reads.recovering,
      goals: goalTraces,
      orders,
    });
  }
}
