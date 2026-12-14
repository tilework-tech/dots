/**
 * The pure ruleset evaluator (spec §1.5). Given a {@link Ruleset}, its mutable
 * per-match {@link RulesState}, and a read/actuate view of the world
 * ({@link RulesWorld}), {@link stepRules} advances one tick: it decrements running
 * round timers, accrues per-side control score, then evaluates triggers in
 * ascending `id` order (conditions AND'd, effects run in list order). A
 * match-ending effect (`declareVictory` / `declareDefeat` / `endMatch`) returns a
 * {@link RulesOutcome}; otherwise the tick returns `null`.
 *
 * Determinism discipline (the sim is lockstep): triggers are stable-sorted by id
 * each tick; per-side reads iterate the world's already-sorted `sides` array, never
 * object keys (V8 reorders integer-like keys); the per-tick score sum runs in a
 * fixed side / point-id order. No wall clock, no randomness. The `never`
 * exhaustiveness checks keep the condition/effect vocabularies closed — a new kind
 * fails the build until it is handled here.
 */

import type { SideId } from './matchdef';
import { cloneObjectiveCounter } from './ruleset';
import type { Condition, DialogueLine, DialogueTarget, Effect, ObjectiveCounter, Ruleset, EscortRequirement, RouteOption, ScoringRule, Trigger } from './ruleset';

/** Runtime state of a single round timer. */
export interface TimerState {
  remainingTicks: number;
  running: boolean;
}

/** Runtime state of a single trigger. */
export interface TriggerState {
  enabled: boolean;
  fired: boolean;
}

/** A count of a side's dots split by role (evacuations, losses). */
export interface RoleTally {
  combatant: number;
  civilian: number;
}

/**
 * The mutable per-match state the engine owns: the global tick counter, timer
 * runtimes, per-side control scores, per-trigger runtimes, which sides have been
 * declared defeated, per-side evacuation tallies, the events emitted this tick
 * (delivered to `{ event }` triggers next tick, in emission order), and the current
 * objective the last `setObjective` set (`null` until one fires). Keyed by
 * id/side; always read back over a sorted array.
 */
export interface RulesState {
  elapsedTicks: number;
  timers: Record<string, TimerState>;
  scores: Record<SideId, number>;
  /** Banked sub-units per side when the scoring rule sets `unitsPerScore`. */
  scoreUnits?: Record<SideId, number>;
  /** Score each side gained on the last accrual tick (fractional under `unitsPerScore`); render-only. */
  scoreGain?: Record<SideId, number>;
  triggers: Record<string, TriggerState>;
  defeated: Record<SideId, boolean>;
  evacuated: Record<SideId, RoleTally>;
  pendingEvents: string[];
  objective: { text: string; counter?: ObjectiveCounter; also?: ObjectiveCounter[] } | null;
  /** Every `say` so far, in the order said; render-only. */
  dialogue: DialogueEntry[];
}

/** One `say` effect as it fired: its place in the match's dialogue and the tick it was said on. */
export interface DialogueEntry {
  seq: number;
  tick: number;
  lines: DialogueLine[];
  order: boolean;
  pause: boolean;
  target: DialogueTarget | null;
}

/**
 * The engine's read/actuate view of the world. The simulation implements this so
 * the evaluator stays pure and decoupled from sim internals. Reads answer
 * conditions; the actuators apply entity effects. Every subsystem is live; a read
 * reports the inert default (0 / false) when its objective is not configured on the
 * map.
 */
export interface RulesWorld {
  /** The match's sides, in ascending id order. */
  readonly sides: readonly SideId[];
  /** Every capture point's id, in board order. */
  capturePointIds(): readonly string[];
  /** The owner of a capture point, or `null` if neutral / unknown. */
  pointOwner(pointId: string): SideId | null;
  /** True when two or more distinct sides have a living dot on the point. */
  pointContested(pointId: string): boolean;
  /** True when another side has living men on the point and at least as many as `side`. */
  pointOutnumbered?(pointId: string, side: SideId): boolean;
  /** Whether a payload has reached its goal (`false` when no such payload is configured). */
  payloadAtGoal(payloadId: string): boolean;
  /**
   * Whether a payload is being pushed: its escorting side has a living dot on the
   * (not-yet-goal) cart. Presence-based, so a contested/frozen cart still reads as
   * pushed while the escort is present (`false` when no such payload is configured).
   */
  payloadPushed(payloadId: string): boolean;
  /** How many flags a side has captured (`0` when no flag is configured). */
  flagCaptures(side: SideId): number;
  /**
   * Whether any flag is currently being carried by a live dot (a carry in transit
   * toward a base). Presence-based, so a dropped or resting flag reads `false`
   * (`false` when no flag is configured). Backs the ctf don't-end-mid-carry grace.
   */
  anyFlagCarried(): boolean;
  flagDropped?(entityId: string): boolean;
  notify?(text: string, seconds: number): void;
  /** Whether a positioned entity — a flag, a payload cart or a living authored unit — is inside a region (`false` when either is unknown). */
  entityInRegion(entityId: string, regionId: string): boolean;
  /** Whether the unit placed from an authored entity is still alive (`false` when no unit carried the id). */
  entityAlive(entityId: string): boolean;
  /** Whether the unit placed from an authored entity existed and has since died. */
  entityDestroyed(entityId: string): boolean;
  /** Living dots of `side` (of `role`, when given) inside a region (`0` when the region is unknown). */
  countInRegion(side: SideId, regionId: string, role?: 'combatant' | 'civilian'): number;
  /** Whether a living dot of `side` (of `role`, when given) is within `radius` of the living unit placed from `entityId` (`false` when that unit is unknown or dead). */
  sideNearEntity(entityId: string, side: SideId, radius: number, role?: 'combatant' | 'civilian'): boolean;
  /** Whether a side has no fighting dot, no reinforcement budget, and no pending respawn left. */
  forceExhausted(side: SideId): boolean;
  /** Whether no living dot of `side` (of `role`, when given) stands on the field outside `exceptRegionId` (anywhere, when absent). */
  noneOnField(side: SideId, role?: 'combatant' | 'civilian', exceptRegionId?: string): boolean;
  /** How many of `side`'s dots (of `role`, when given) have died so far; an evacuation is not a death (`0` for an unknown side). */
  lostCount(side: SideId, role?: 'combatant' | 'civilian'): number;
  /** Set which sides may capture a point (the `setCapturable` / `setPointLocked` effect). */
  setPointCapturable(pointId: string, sides: readonly SideId[] | 'all'): void;
  /** Hand a point to a side, ending any capture under way (the `setOwner` effect). */
  setPointOwner(pointId: string, side: SideId): void;
  /** Reset a flag to its home (the `resetFlag` effect). */
  resetFlag(flagId: string): void;
  /**
   * Field `count` new dots of `side` (of `role`, default combatant) in a region (the
   * `spawnUnits` effect; nothing when the region is unknown), marching them along
   * `route` (region ids) when one is given; a `hunt` wave then hunts the nearest foe (the
   * enemy's civilians first, with `quarry: 'civilian'`); a `guard` wave digs in where its
   * route ends (where it spawned, with none), each dot guarding its post within that radius.
   * With `speed`, the wave moves at that share of the normal top speed; a `wounded` wave
   * moves at half pace and stands still while it is hit. With `engage`, a routed wave turns
   * on any foe within that reach on its way, then goes on along its route. A `free` wave's
   * route is only its first order: it takes its side's orders on the way.
   */
  spawnUnits(
    side: SideId,
    regionId: string,
    count: number,
    role?: 'combatant' | 'civilian',
    route?: readonly string[],
    hunt?: boolean,
    guard?: number,
    quarry?: 'civilian',
    speed?: number,
    wounded?: boolean,
    engage?: number,
    free?: boolean,
    escort?: EscortRequirement,
    holdSeconds?: number,
    follow?: boolean,
    enter?: string | false,
    emerge?: string,
  ): void;
  /** Begin a telegraphed area attack on the most crowded candidate region. */
  bombard(side: SideId, regionIds: readonly string[], dps: number, warnTicks: number, ticks: number): void;
  /** Switch the listed obstacles on or off (the `setObstacles` effect); unknown ids are ignored. */
  setObstaclesActive(obstacleIds: readonly string[], active: boolean): void;
  /** Mark the listed regions for the player, or unmark them (the `setMarked` effect); unknown ids are ignored. */
  setRegionsMarked(regionIds: readonly string[], marked: boolean): void;
  /** Take every dot of `side` off watch (the `endWatch` effect). */
  endWatch(side: SideId): void;
  /** Make the listed units escort followers (the `escortFollow` effect); unknown ids are ignored. */
  escortFollow(entityIds: readonly string[]): void;
  /** Send `side`'s living dots (of `role`, when given) inside a region along `route` (region ids) as a scripted march (the `march` effect), digging in at its end with a `guard` reach; a `free` march takes its side's orders on the way. */
  march(side: SideId, regionId: string, route: readonly string[], role?: 'combatant' | 'civilian', guard?: number, free?: boolean, escort?: EscortRequirement): void;
  /** Remove `side`'s living dots (of `role`, when given) inside a region and report how many left, by role (the `evacuate` effect). */
  evacuate(side: SideId, regionId: string, role?: 'combatant' | 'civilian'): RoleTally;
}

/** The outcome of a match-ending effect: a winning side (or `null` for a draw) and an open reason string. */
export interface RulesOutcome {
  winner: SideId | null;
  reason: string;
}

/**
 * The end-of-match reads a mode's {@link MatchEndResolver} may consult — a pure,
 * read-only projection of the capture-point state (spec §1.6). Kept minimal and
 * owned by core so the sim can type the hook and a mode can implement it without a
 * `core → modes` dependency (dependency inversion).
 */
export interface CapturePointEndState {
  readonly owner: SideId | null;
  readonly capturingSide: SideId | null;
  readonly captureProgress: number;
}

/** One side's flag-capture tally at the buzzer (the most-captures-metric input). */
export interface FlagCaptureEndState {
  readonly side: SideId;
  readonly captures: number;
}

/**
 * The end-of-match world the resolver reads: every capture point (the front-metric
 * input) and each side's flag-capture tally (the most-captures-metric input, in
 * ascending side-id order). The sim always provides both; a mode's resolver reads
 * whichever its win rule needs (linear-cp reads points, ctf reads captures).
 */
export interface MatchEndReads {
  readonly capturePoints: readonly CapturePointEndState[];
  readonly flagCaptures: readonly FlagCaptureEndState[];
  /** Each side's control score, in ascending side-id order (the sim provides it with a ruleset; KOTH and domination read it). */
  readonly scores?: readonly { side: SideId; score: number }[];
}

/**
 * The side with the strictly-highest control score, or `null` when the top score is
 * shared or nobody has scored: the score modes' buzzer metric. Scores are whole tick
 * counts, so the comparison is exact.
 */
export function topScorer(scores: readonly { side: SideId; score: number }[]): SideId | null {
  let leader: SideId | null = null;
  let best = 0;
  let tied = false;
  for (const { side, score } of scores) {
    if (score > best) {
      leader = side;
      best = score;
      tied = false;
    } else if (score === best && best > 0) {
      tied = true;
    }
  }
  return tied ? null : leader;
}

/**
 * The furthest-advanced-front runner over a set of capture points: each point
 * contributes ±1 for its owner (side A positive, side B negative) plus its active
 * capture progress toward the capturing side. Positive → `'A'`, negative → `'B'`,
 * exactly zero → `null` (a tie). The two-side front metric shared by the sim's
 * built-in buzzer resolution and linear-cp's end-resolver hook, so both decide a
 * buzzer identically (single-sourcing the invariant).
 */
export function frontRunner(points: readonly CapturePointEndState[]): SideId | null {
  let score = 0;
  for (const point of points) {
    if (point.owner === 'A') score += 1;
    else if (point.owner === 'B') score -= 1;
    if (point.capturingSide === 'A') score += point.captureProgress;
    else if (point.capturingSide === 'B') score -= point.captureProgress;
  }
  return score > 0 ? 'A' : score < 0 ? 'B' : null;
}

/**
 * The side with the strictly-most flag captures, or `null` when the top tally is
 * shared (a draw) or nobody has scored. Scans the tallies in the caller's order
 * (the sim passes them in ascending side-id order); ties resolve to `null`, so the
 * result is independent of order and needs no tie-break beyond that. Capture counts
 * are integers, so the comparison is exact (no float-determinism hazard). The
 * most-captures buzzer metric shared by ctf's end-resolver hook.
 */
export function mostFlagCaptures(flagCaptures: readonly FlagCaptureEndState[]): SideId | null {
  let leader: SideId | null = null;
  let best = 0;
  let tied = false;
  for (const { side, captures } of flagCaptures) {
    if (captures > best) {
      leader = side;
      best = captures;
      tied = false;
    } else if (captures === best && best > 0) {
      tied = true;
    }
  }
  return tied ? null : leader;
}

/**
 * A mode's coded escape hatch for the one win rule the closed vocabulary cannot
 * express (spec §1.6): given a terminal ruleset outcome and the end reads, return the
 * final outcome. The sim consults it on any terminal outcome before latching. Must be
 * pure and deterministic (no wall clock, no randomness, ascending-id tie-breaks) so
 * lockstep and replays stay bit-identical.
 */
export type MatchEndResolver = (outcome: RulesOutcome, reads: MatchEndReads) => RulesOutcome;

/** How many of `side`'s dots (of `role`, when given) have been evacuated so far; 0 for an unknown side. */
export function evacuatedCount(state: RulesState, side: SideId, role?: 'combatant' | 'civilian'): number {
  const tally = state.evacuated[side];
  if (tally === undefined) return 0;
  return role === undefined ? tally.combatant + tally.civilian : tally[role];
}

/** Build the initial rules state: timers running from their start, scores zero, triggers at their declared `enabled`. */
export function initRulesState(ruleset: Ruleset, sides: readonly SideId[]): RulesState {
  const timers: Record<string, TimerState> = {};
  for (const timer of ruleset.timers) {
    timers[timer.id] = { remainingTicks: timer.startTicks, running: true };
  }
  const scores: Record<SideId, number> = {};
  const defeated: Record<SideId, boolean> = {};
  const evacuated: Record<SideId, RoleTally> = {};
  for (const side of sides) {
    scores[side] = 0;
    defeated[side] = false;
    evacuated[side] = { combatant: 0, civilian: 0 };
  }
  const triggers: Record<string, TriggerState> = {};
  for (const trigger of ruleset.triggers) {
    triggers[trigger.id] = { enabled: trigger.enabled, fired: false };
  }
  return { elapsedTicks: 0, timers, scores, triggers, defeated, evacuated, pendingEvents: [], objective: null, dialogue: [] };
}

/**
 * Advance the ruleset by one tick. Returns the match-ending outcome the first
 * firing terminal effect produced, or `null` if the match continues. Mutates
 * `state` (tick counter, timers, scores, trigger runtimes) and, via `world`, any
 * entity effects.
 */
export function stepRules(
  ruleset: Ruleset,
  state: RulesState,
  world: RulesWorld,
): RulesOutcome | null {
  state.elapsedTicks += 1;
  const events = state.pendingEvents;
  state.pendingEvents = [];

  for (const timer of ruleset.timers) {
    const ts = state.timers[timer.id];
    if (ts !== undefined && ts.running && ts.remainingTicks > 0) ts.remainingTicks -= 1;
  }

  if (ruleset.scoring !== undefined) accrueScore(ruleset.scoring, state, world);

  const ordered = [...ruleset.triggers].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  for (const trigger of ordered) {
    const ts = state.triggers[trigger.id];
    if (ts === undefined || !ts.enabled) continue;
    if (trigger.once && ts.fired) continue;
    if (trigger.when !== 'everyTick' && !events.includes(trigger.when.event)) continue;
    if (!conditionsMet(trigger.conditions, state, world)) continue;
    ts.fired = true;
    const outcome = applyEffects(trigger, state, world);
    if (outcome !== null) return outcome;
  }
  return null;
}

/**
 * Accrue control score: each side gains `perPointPerTick` for every qualifying
 * point it owns that is not paused (in sub-units when the rule sets `unitsPerScore`). The rate scales with the count of such points
 * (domination). Summed over sorted sides / fixed point-id order for determinism.
 */
function accrueScore(rule: ScoringRule, state: RulesState, world: RulesWorld): void {
  const ids = rule.pointIds ?? world.capturePointIds();
  for (const side of world.sides) {
    let owned = 0;
    for (const pointId of ids) {
      if (world.pointOwner(pointId) !== side) continue;
      if (rule.pauseWhenContested && (rule.contest === 'majority' && world.pointOutnumbered !== undefined
        ? world.pointOutnumbered(pointId, side)
        : world.pointContested(pointId))) continue;
      owned += rule.pointWeights?.[pointId] ?? 1;
    }
    const gain = rule.perPointPerTick * owned;
    (state.scoreGain ??= {})[side] = rule.unitsPerScore === undefined ? gain : gain / rule.unitsPerScore;
    if (owned === 0) continue;
    if (rule.unitsPerScore === undefined) {
      state.scores[side] = (state.scores[side] ?? 0) + gain;
    } else {
      const units = ((state.scoreUnits ??= {})[side] ?? 0) + gain;
      state.scoreUnits[side] = units;
      state.scores[side] = Math.floor(units / rule.unitsPerScore);
    }
  }
}

/** True when every condition holds (logical AND); an empty list is vacuously true. */
function conditionsMet(
  conditions: readonly Condition[],
  state: RulesState,
  world: RulesWorld,
): boolean {
  for (const condition of conditions) {
    if (!evalCondition(condition, state, world)) return false;
  }
  return true;
}

/** Evaluate a single condition against the current state / world. */
function evalCondition(condition: Condition, state: RulesState, world: RulesWorld): boolean {
  switch (condition.kind) {
    case 'pointOwnedBy':
      return world.pointOwner(condition.pointId) === condition.side;
    case 'countPointsOwnedBy': {
      let count = 0;
      for (const pointId of world.capturePointIds()) {
        if (world.pointOwner(pointId) === condition.side) count += 1;
      }
      return count >= condition.atLeast;
    }
    case 'sideScoreAtLeast':
      return (state.scores[condition.side] ?? 0) >= condition.atLeast;
    case 'roundTimerExpired': {
      const ts = state.timers[condition.timerId];
      return ts !== undefined && ts.remainingTicks <= 0;
    }
    case 'roundTimerAtMost': {
      const ts = state.timers[condition.timerId];
      return ts !== undefined && ts.remainingTicks <= condition.ticks;
    }
    case 'payloadAtGoal':
      return world.payloadAtGoal(condition.payloadId);
    case 'payloadPushed':
      return world.payloadPushed(condition.payloadId);
    case 'sideFlagCaptures':
      return world.flagCaptures(condition.side) >= condition.atLeast;
    case 'anyFlagCarried':
      return world.anyFlagCarried();
    case 'flagDropped':
      return world.flagDropped?.(condition.entityId) ?? false;
    case 'entityInRegion':
      return world.entityInRegion(condition.entityId, condition.regionId);
    case 'entityAlive':
      return world.entityAlive(condition.entityId);
    case 'entityDestroyed':
      return world.entityDestroyed(condition.entityId);
    case 'countInRegion':
      return world.countInRegion(condition.side, condition.regionId, condition.role) >= condition.atLeast;
    case 'sideNearEntity':
      return world.sideNearEntity(condition.entityId, condition.side, condition.radius, condition.role);
    case 'forceExhausted':
      return world.forceExhausted(condition.side);
    case 'noneOnField':
      return world.noneOnField(condition.side, condition.role, condition.exceptRegionId);
    case 'evacuatedAtLeast':
      return evacuatedCount(state, condition.side, condition.role) >= condition.atLeast;
    case 'lostAtLeast':
      return world.lostCount(condition.side, condition.role) >= condition.atLeast;
    case 'timerElapsed':
      return state.elapsedTicks >= condition.ticks;
    case 'and':
      return condition.children.every((child) => evalCondition(child, state, world));
    case 'or':
      return condition.children.some((child) => evalCondition(child, state, world));
    case 'not':
      return !evalCondition(condition.child, state, world);
    default: {
      const exhaustive: never = condition;
      return exhaustive;
    }
  }
}

/**
 * Run a trigger's effects in list order. Returns the outcome of the first terminal
 * effect (`declareVictory` / `endMatch`, or a `declareDefeat` that leaves one side
 * standing), or `null` if none ended the match.
 */
function applyEffects(trigger: Trigger, state: RulesState, world: RulesWorld): RulesOutcome | null {
  for (const effect of trigger.effects) {
    switch (effect.kind) {
      case 'declareVictory':
        return { winner: effect.side, reason: effect.reason ?? trigger.id };
      case 'declareDefeat': {
        state.defeated[effect.side] = true;
        const standing = world.sides.filter((side) => !state.defeated[side]);
        if (standing.length === 1) return { winner: standing[0]!, reason: effect.reason ?? trigger.id };
        break;
      }
      case 'endMatch':
        return { winner: null, reason: effect.reason ?? trigger.id };
      case 'startTimer': {
        const ts = state.timers[effect.timerId];
        if (ts !== undefined) ts.running = true;
        break;
      }
      case 'stopTimer': {
        const ts = state.timers[effect.timerId];
        if (ts !== undefined) ts.running = false;
        break;
      }
      case 'addTime': {
        const ts = state.timers[effect.timerId];
        if (ts !== undefined) ts.remainingTicks += effect.ticks;
        break;
      }
      case 'setPointLocked':
        world.setPointCapturable(effect.pointId, effect.locked ? [] : 'all');
        break;
      case 'setCapturable':
        world.setPointCapturable(effect.pointId, effect.sides);
        break;
      case 'setOwner':
        world.setPointOwner(effect.pointId, effect.side);
        break;
      case 'resetFlag':
        world.resetFlag(effect.flagId);
        break;
      case 'activateTrigger': {
        const ts = state.triggers[effect.triggerId];
        if (ts !== undefined) ts.enabled = true;
        break;
      }
      case 'deactivateTrigger': {
        const ts = state.triggers[effect.triggerId];
        if (ts !== undefined) ts.enabled = false;
        break;
      }
      case 'notify':
        world.notify?.(effect.text, effect.seconds ?? 6);
        break;
      case 'emitEvent':
        state.pendingEvents.push(effect.event);
        break;
      case 'spawnUnits':
        world.spawnUnits(effect.side, effect.regionId, effect.count, effect.role, pressureRoute(effect.side, effect.route, effect.routeOptions, effect.routeChoice, world), effect.hunt === true, effect.guard, effect.quarry, effect.speed, effect.wounded === true, effect.engage, effect.free === true, effect.escort, effect.holdSeconds, effect.follow === true, effect.enter, effect.emerge);
        break;
      case 'evacuate': {
        const left = world.evacuate(effect.side, effect.regionId, effect.role);
        const tally = state.evacuated[effect.side];
        if (tally !== undefined) {
          tally.combatant += left.combatant;
          tally.civilian += left.civilian;
        }
        break;
      }
      case 'march':
        world.march(effect.side, effect.regionId, pressureRoute(effect.side, effect.route, effect.routeOptions, effect.routeChoice, world) ?? [], effect.role, effect.guard, effect.free === true, effect.escort);
        break;
      case 'bombard':
        world.bombard(effect.side, effect.regionIds, effect.dps, effect.warnTicks, effect.ticks);
        break;
      case 'setObstacles':
        world.setObstaclesActive(effect.obstacleIds, effect.active);
        break;
      case 'endWatch':
        world.endWatch(effect.side);
        break;
      case 'escortFollow':
        world.escortFollow(effect.entityIds);
        break;
      case 'setMarked':
        world.setRegionsMarked(effect.regionIds, effect.marked);
        break;
      case 'setObjective':
        state.objective = { text: effect.text };
        if (effect.counter !== undefined) state.objective.counter = cloneObjectiveCounter(effect.counter);
        if (effect.also !== undefined) state.objective.also = effect.also.map(cloneObjectiveCounter);
        break;
      case 'say':
        state.dialogue.push({
          seq: state.dialogue.length,
          tick: state.elapsedTicks,
          lines: effect.lines.map(l => ({ ...l })),
          order: effect.order === true,
          pause: effect.pause === true,
          target: effect.target === undefined ? null : { ...effect.target },
        });
        break;
      default: {
        const exhaustive: never = effect;
        return exhaustive;
      }
    }
  }
  return null;
}

/** Re-evaluate live opposing presence at dispatch; equal counts preserve authored order. */
function pressureRoute(side: SideId, route: readonly string[] | undefined, options: readonly RouteOption[] | undefined, choice: 'most-defended' | undefined, world: RulesWorld): readonly string[] | undefined {
  if (options === undefined || options.length === 0) return route;
  let chosen = options[0]!;
  const defenders = (option: RouteOption): number => world.sides.reduce((count, other) => count + (other === side ? 0 : world.countInRegion(other, option.watch)), 0);
  let selectedCount = defenders(chosen);
  for (let i = 1; i < options.length; i++) {
    const count = defenders(options[i]!);
    if (choice === 'most-defended' ? count > selectedCount : count < selectedCount) { chosen = options[i]!; selectedCount = count; }
  }
  return chosen.route;
}
