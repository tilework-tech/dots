/**
 * The scenario container (campaign spec §1): one authored mission as plain data —
 * its map (with every unit, region, and capture point placed by hand), each side's
 * force, its win/lose ruleset, and the briefing the player reads before the fight.
 * A scenario is launched outside the symmetric skirmish setup: it compiles straight
 * to a `MatchDefinition` under the `mission` mode, so every launch route (solo,
 * replay) runs it unchanged. The player is always side A (a human) and the enemy
 * side B (an AI).
 */

import PORTRAITS from '../../public/art/portraits/manifest.json';
import {
  cloneMapData,
  cloneRuleset,
  cloneTuning,
  DEFAULT_SIDE_A,
  DEFAULT_SIDE_B,
  DEFAULT_TUNING,
  MATCH_DEFINITION_VERSION,
  MAX_UNIT_SPEED,
  twoSideParticipants,
  validateMap,
} from '../core/index';
import type {
  AiTier,
  Condition,
  Effect,
  DialogueTarget,
  EntityKind,
  MapData,
  MatchDefinition,
  ObjectiveCounter,
  Ruleset,
  SideForces,
  SideId,
} from '../core/index';
import { missionMode } from '../modes/index';

/** One authored campaign mission. */
export interface Scenario {
  /** Stable id — the `?scenario=` URL value and the campaign's progress key. */
  id: string;
  name: string;
  /** The orders the player reads before the mission starts. */
  briefing: string;
  /** Seconds shown on the match clock (e.g. how long a position must be held). */
  timeLimit: number;
  /** Each side's starting army and reinforcement pool. */
  forces: Record<SideId, SideForces>;
  map: MapData;
  /** The mission's win/lose rules; every id it names must exist on the map or in the ruleset. */
  ruleset: Ruleset;
  /** `false` keeps the enemy's guards each to its own post; absent, they call one another ({@link CAMPAIGN_GUARD_ALERT}). */
  guardAlert?: false;
  /** `false` leaves the enemy's lookouts and lost points to the player; absent, guards round them come back for them ({@link CAMPAIGN_GUARD_COUNTER}). */
  guardCounter?: false;
  /** `true` once the mission is balanced for manoeuvre combat (see `Tuning.manoeuvre`); absent, it plays the classic rules. */
  manoeuvre?: true;
  /** Enable the pace preset together with this mission's measured redesign. */
  pace?: true;
  /**
   * Reinforcements visibly arrive (`Ruleset.arrivals`): every wave walks in over a map edge,
   * by an authored `enter` region, or out of an in-world `emerge` source. Tally dots that the
   * same effects evacuate, and waves an unconditional trigger fields on the first tick (the
   * starting army), are still fielded in place.
   */
  arrivals?: true;
  /**
   * Authored civilians of the player's side (map unit ids) whom the army escorts: whenever one
   * is not walking where it was sent it keeps behind the nearest group of the player's soldiers,
   * so an area grab that leaves it out (see `areaGrab`) does not leave it behind.
   */
  escortFollow?: readonly string[];
}

export type ScenarioValidation = { ok: true } | { ok: false; reason: string };

/** The player's side; the enemy AI plays {@link ENEMY_SIDE}. */
export const PLAYER_SIDE: SideId = 'A';
export const ENEMY_SIDE: SideId = 'B';

/**
 * A reference from the ruleset to something that must exist for the mission to work:
 * a map entity of one of the listed kinds, a trigger, a timer, or an event some
 * trigger listens for.
 */
type Reference = { what: EntityKind[] | 'trigger' | 'timer' | 'event'; id: string };

/** What a ringed order or a counter's map place names. */
function targetReferences(target: DialogueTarget): Reference[] {
  if ('regionId' in target) return [{ what: ['region'], id: target.regionId }];
  if ('entityId' in target) return [{ what: ['unit'], id: target.entityId }];
  return [{ what: ['capturePoint'], id: target.pointId }];
}

/** What a counter counts, and where it is drawn. */
function counterReferences(counter: ObjectiveCounter): Reference[] {
  const placed = counter.at === undefined ? [] : targetReferences(counter.at);
  switch (counter.kind) {
    case 'pointsOwned': return [...placed, ...counter.pointIds.map((id): Reference => ({ what: ['capturePoint'], id }))];
    case 'timer': return [...placed, { what: 'timer', id: counter.timerId }];
    case 'nearEntity': return [...placed, { what: ['unit'], id: counter.entityId }];
    case 'inRegion': return [...placed, { what: ['region'], id: counter.regionId }];
    default: return placed;
  }
}

function conditionReferences(condition: Condition): Reference[] {
  switch (condition.kind) {
    case 'pointOwnedBy':
      return [{ what: ['capturePoint'], id: condition.pointId }];
    case 'payloadAtGoal':
    case 'payloadPushed':
      return [{ what: ['payload'], id: condition.payloadId }];
    case 'roundTimerExpired':
    case 'roundTimerAtMost':
      return [{ what: 'timer', id: condition.timerId }];
    case 'entityInRegion':
      return [{ what: ['unit', 'flag', 'payload'], id: condition.entityId }, { what: ['region'], id: condition.regionId }];
    case 'entityAlive':
    case 'entityDestroyed':
    case 'sideNearEntity':
      return [{ what: ['unit'], id: condition.entityId }];
    case 'flagDropped':
      return [{ what: ['flag'], id: condition.entityId }];
    case 'countInRegion':
      return [{ what: ['region'], id: condition.regionId }];
    case 'noneOnField':
      return condition.exceptRegionId === undefined ? [] : [{ what: ['region'], id: condition.exceptRegionId }];
    case 'and':
    case 'or':
      return condition.children.flatMap(conditionReferences);
    case 'not':
      return conditionReferences(condition.child);
    case 'countPointsOwnedBy':
    case 'sideScoreAtLeast':
    case 'sideFlagCaptures':
    case 'anyFlagCarried':
    case 'forceExhausted':
    case 'evacuatedAtLeast':
    case 'lostAtLeast':
    case 'timerElapsed':
      return [];
    default: {
      const unreachable: never = condition;
      return unreachable;
    }
  }
}

/** Every counter an objective shows: its `counter`, then each in `also`. */
function objectiveCounters(effect: Extract<Effect, { kind: 'setObjective' }>): ObjectiveCounter[] {
  return [...(effect.counter === undefined ? [] : [effect.counter]), ...(effect.also ?? [])];
}

function effectReferences(effect: Effect): Reference[] {
  switch (effect.kind) {
    case 'startTimer':
    case 'stopTimer':
    case 'addTime':
      return [{ what: 'timer', id: effect.timerId }];
    case 'setPointLocked':
    case 'setCapturable':
    case 'setOwner':
      return [{ what: ['capturePoint'], id: effect.pointId }];
    case 'resetFlag':
      return [{ what: ['flag'], id: effect.flagId }];
    case 'activateTrigger':
    case 'deactivateTrigger':
      return [{ what: 'trigger', id: effect.triggerId }];
    case 'emitEvent':
      return [{ what: 'event', id: effect.event }];
    case 'spawnUnits':
      return [effect.regionId, ...(typeof effect.enter === 'string' ? [effect.enter] : []), ...(effect.emerge === undefined ? [] : [effect.emerge]), ...(effect.route ?? []), ...(effect.routeOptions ?? []).flatMap(o => [o.watch, ...o.route])].map((id) => ({ what: ['region'], id }));
    case 'evacuate':
      return [{ what: ['region'], id: effect.regionId }];
    case 'march':
      return [effect.regionId, ...(effect.route ?? []), ...(effect.routeOptions ?? []).flatMap(o => [o.watch, ...o.route])].map((id) => ({ what: ['region'], id }));
    case 'setObstacles':
      return effect.obstacleIds.map((id) => ({ what: ['obstacle'], id }));
    case 'bombard':
    case 'setMarked':
      return effect.regionIds.map((id) => ({ what: ['region'], id }));
    case 'escortFollow':
      return effect.entityIds.map((id) => ({ what: ['unit'], id }));
    case 'setObjective':
      return objectiveCounters(effect).flatMap(counterReferences);
    case 'say':
      return effect.target === undefined ? [] : targetReferences(effect.target);
    case 'declareVictory':
    case 'declareDefeat':
    case 'endMatch':
    case 'endWatch':
    case 'notify':
      return [];
    default: {
      const unreachable: never = effect;
      return unreachable;
    }
  }
}

function resolves(ref: Reference, scenario: Scenario): boolean {
  if (ref.what === 'trigger') return scenario.ruleset.triggers.some((t) => t.id === ref.id);
  if (ref.what === 'timer') return scenario.ruleset.timers.some((t) => t.id === ref.id);
  if (ref.what === 'event') {
    return scenario.ruleset.triggers.some((t) => typeof t.when !== 'string' && t.when.event === ref.id);
  }
  const kinds = ref.what;
  return scenario.map.entities.some((e) => e.id === ref.id && kinds.includes(e.kind));
}

/** Every condition in a tree, parents before children (the `and` / `or` / `not` nodes included). */
function flattenConditions(condition: Condition): Condition[] {
  if (condition.kind === 'and' || condition.kind === 'or') return [condition, ...condition.children.flatMap(flattenConditions)];
  if (condition.kind === 'not') return [condition, ...flattenConditions(condition.child)];
  return [condition];
}

function describe(ref: Reference): string {
  return typeof ref.what === 'string' ? ref.what : ref.what.join(' or ');
}

/**
 * Check a scenario before it can be played: its map must pass the map validator for
 * a player-vs-enemy match, trigger ids must be unique, every spawned wave must be a
 * positive whole number of dots, every evacuation / casualty threshold a positive
 * whole number, every watch radius positive and finite, every objective must have text (and an evacuation, losses or region counter a
 * positive whole-number target, a points counter at least one point, none twice, a
 * timer counter a timer a whole number of seconds long), and every id its ruleset
 * names must exist as the kind the rule reads (e.g. `entityDestroyed` only ever sees
 * authored units). Returns the first failure with a readable reason.
 */
export function validateScenario(scenario: Scenario): ScenarioValidation {
  const map = validateMap(scenario.map, {
    requiredEntityKinds: [...missionMode.requiredEntityKinds],
    sides: [PLAYER_SIDE, ENEMY_SIDE],
    requireSymmetry: false,
  });
  if (!map.ok) return { ok: false, reason: `Scenario '${scenario.id}': ${map.reason}` };
  const escortees = [
    ...(scenario.escortFollow ?? []),
    ...scenario.ruleset.triggers.flatMap((t) => t.effects.flatMap((e) => (e.kind === 'escortFollow' ? e.entityIds : []))),
  ];
  for (const id of escortees) {
    const unit = scenario.map.entities.find((e) => e.id === id);
    if (unit?.kind !== 'unit' || unit.side !== PLAYER_SIDE || unit.role !== 'civilian' || unit.wild === true || (unit.path ?? []).length > 0) {
      return { ok: false, reason: `Scenario '${scenario.id}': escort-follower '${id}' is not an authored civilian of ours with no path` };
    }
  }
  const triggerIds = scenario.ruleset.triggers.map((t) => t.id);
  const duplicate = triggerIds.find((id, i) => triggerIds.indexOf(id) !== i);
  if (duplicate !== undefined) return { ok: false, reason: `Scenario '${scenario.id}': duplicate trigger '${duplicate}'` };
  const timetabled = (scenario.map.presentation?.scenery ?? []).find((sc) => sc.kind === 'train' && !scenario.ruleset.timers.some((t) => t.id === sc.timerId));
  if (timetabled?.kind === 'train') {
    return { ok: false, reason: `Scenario '${scenario.id}': a train runs on timer '${timetabled.timerId}', which the ruleset does not declare` };
  }
  for (const pool of scenario.ruleset.lossPools ?? []) {
    if (!(pool.minGap > 0) || !(pool.warn === undefined || pool.warn >= 0) || (pool.role !== 'civilian' && pool.role !== 'combatant')) {
      return { ok: false, reason: `Scenario '${scenario.id}': a loss pool needs a positive minGap, a warn of 0 or more, and a role` };
    }
  }
  for (const trigger of scenario.ruleset.triggers) {
    for (const condition of trigger.conditions.flatMap(flattenConditions)) {
      if (
        (condition.kind === 'evacuatedAtLeast' || condition.kind === 'lostAtLeast') &&
        !(Number.isInteger(condition.atLeast) && condition.atLeast > 0)
      ) {
        return {
          ok: false,
          reason: `Scenario '${scenario.id}': trigger '${trigger.id}' has a ${condition.kind} threshold of ${condition.atLeast} (must be a positive whole number)`,
        };
      }
      if (condition.kind === 'sideNearEntity' && !(Number.isFinite(condition.radius) && condition.radius > 0)) {
        return {
          ok: false,
          reason: `Scenario '${scenario.id}': trigger '${trigger.id}' watches with a radius of ${condition.radius} (must be a positive finite number)`,
        };
      }
    }
    for (const effect of trigger.effects) {
      if (effect.kind === 'spawnUnits' && effect.holdSeconds !== undefined &&
        (!(Number.isFinite(effect.holdSeconds) && effect.holdSeconds > 0) || effect.free !== true || !effect.route?.length)) {
        return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' holds a reserve without a positive finite duration and a free route` };
      }
      if ((effect.kind === 'spawnUnits' || effect.kind === 'march') && effect.routeChoice !== undefined &&
        (effect.routeChoice !== 'most-defended' || effect.routeOptions === undefined)) {
        return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' has an invalid route choice preference` };
      }
      if ((effect.kind === 'spawnUnits' || effect.kind === 'march') && effect.routeOptions !== undefined) {
        if (effect.routeOptions.length === 0 || effect.routeOptions.some(o => o.watch.trim() === '' || o.route.length === 0)) {
          return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' has an empty route choice` };
        }
      }
      if (effect.kind === 'bombard' && (
        effect.regionIds.length === 0 || !Number.isFinite(effect.dps) || effect.dps <= 0 ||
        !Number.isInteger(effect.warnTicks) || effect.warnTicks <= 0 || !Number.isInteger(effect.ticks) || effect.ticks <= 0
      )) return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' has an invalid bombardment region, warning, duration or damage` };
      if (effect.kind === 'spawnUnits' && !(Number.isInteger(effect.count) && effect.count > 0)) {
        return {
          ok: false,
          reason: `Scenario '${scenario.id}': trigger '${trigger.id}' spawns ${effect.count} dots (must be a positive whole number)`,
        };
      }
      if (effect.kind === 'march' && (effect.route?.length === 0 || (effect.route === undefined && effect.routeOptions === undefined))) {
        return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' marches dots along an empty route` };
      }
      if (effect.kind === 'spawnUnits' && effect.route?.length === 0) {
        return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' spawns a wave with an empty route` };
      }
      if (effect.kind === 'spawnUnits' && effect.quarry !== undefined && effect.hunt !== true) {
        return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' gives a quarry to a wave that does not hunt` };
      }
      if (effect.kind === 'spawnUnits' && effect.speed !== undefined && !(effect.speed > 0 && effect.speed <= MAX_UNIT_SPEED)) {
        return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' spawns a wave at speed ${effect.speed} (must be above 0 and at most ${MAX_UNIT_SPEED})` };
      }
      if (effect.kind === 'spawnUnits' && effect.wounded === true && effect.role !== 'civilian') {
        return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' spawns wounded that are not civilians` };
      }
      if (effect.kind === 'spawnUnits' && effect.engage !== undefined && effect.route === undefined && effect.routeOptions === undefined) {
        return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' spawns a wave that engages on the way but has no route` };
      }
      if (effect.kind === 'spawnUnits' && effect.engage !== undefined && effect.hunt === true) {
        return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' spawns a hunting wave that also engages on the way` };
      }
      if (effect.kind === 'spawnUnits' && effect.engage !== undefined && !(effect.engage > 0)) {
        return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' spawns a wave that engages within ${effect.engage} (must be above 0)` };
      }
      if (effect.kind === 'spawnUnits' && effect.hunt === true && effect.guard !== undefined) {
        return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' spawns a hunting wave that also digs in` };
      }
      if (effect.kind === 'spawnUnits' && effect.free === true) {
        const clash = effect.route === undefined && effect.routeOptions === undefined ? 'has no route' : effect.hunt === true ? 'hunts' : effect.guard !== undefined ? 'digs in' : effect.engage !== undefined ? 'engages on the way' : undefined;
        if (clash !== undefined) return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' spawns a free wave that ${clash}` };
      }
      if (effect.kind === 'spawnUnits' && effect.follow === true) {
        const clash = effect.route !== undefined || effect.routeOptions !== undefined ? 'have a route of their own' : effect.hunt === true ? 'hunt' : effect.guard !== undefined ? 'dig in' : effect.role === 'civilian' ? 'are civilians' : undefined;
        if (clash !== undefined) return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' spawns followers that ${clash}` };
      }
      if (effect.kind === 'march' && effect.free === true && effect.guard !== undefined) {
        return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' sends a free march that digs in` };
      }
      if (effect.kind === 'say') {
        const fault = effect.lines.length === 0 ? 'says nothing'
          : effect.lines.some(l => l.text.trim() === '') ? 'says a line with no text'
            : effect.lines.find(l => !(l.speaker in PORTRAITS)) !== undefined ? `gives a line to '${effect.lines.find(l => !(l.speaker in PORTRAITS))!.speaker}', who has no portrait`
              : null;
        if (fault !== null) return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' ${fault}` };
      }
      if (effect.kind === 'setObjective') {
        if (effect.text.trim() === '') {
          return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' sets an objective with no text` };
        }
        for (const counter of objectiveCounters(effect)) {
          // The player's losses are a loss limit and must show it; any other count may be a bare tally, but a target it has must be a count.
          const target = counter.kind === 'lost' || counter.kind === 'evacuated' || counter.kind === 'inRegion' || counter.kind === 'nearEntity' ? counter.target : undefined;
          const needsTarget = (counter.kind === 'lost' && counter.side === PLAYER_SIDE) || target !== undefined;
          if (needsTarget && !(Number.isInteger(target) && target! > 0)) {
            return {
              ok: false,
              reason: `Scenario '${scenario.id}': trigger '${trigger.id}' sets an objective counter target of ${target} (must be a positive whole number)`,
            };
          }
          if (counter.kind === 'pointsOwned') {
            if (counter.pointIds.length === 0) {
              return { ok: false, reason: `Scenario '${scenario.id}': trigger '${trigger.id}' sets an objective counter over no points` };
            }
            const repeated = counter.pointIds.find((id, i) => counter.pointIds.indexOf(id) !== i);
            if (repeated !== undefined) {
              return {
                ok: false,
                reason: `Scenario '${scenario.id}': trigger '${trigger.id}' counts point '${repeated}' twice in an objective counter`,
              };
            }
          }
          if (counter.kind === 'timer') {
            const timer = scenario.ruleset.timers.find((t) => t.id === counter.timerId);
            if (timer !== undefined && !(timer.startTicks > 0 && timer.startTicks % 60 === 0)) {
              return {
                ok: false,
                reason: `Scenario '${scenario.id}': trigger '${trigger.id}' counts timer '${timer.id}', which is not a whole number of seconds long`,
              };
            }
          }
        }
      }
    }
    const refs = [...trigger.conditions.flatMap(conditionReferences), ...trigger.effects.flatMap(effectReferences)];
    const missing = refs.find((ref) => !resolves(ref, scenario));
    if (missing !== undefined) {
      return {
        ok: false,
        reason: `Scenario '${scenario.id}': trigger '${trigger.id}' references unknown ${describe(missing)} '${missing.id}'`,
      };
    }
  }
  return { ok: true };
}

/**
 * How capture points are taken in the campaign: each soldier on a point advances it at
 * `rate` a second, and no more than `crowd` of them count — one soldier takes a point in
 * 12.5 s, and no crowd in less than about 3 s.
 */
export const CAMPAIGN_CAPTURE = { rate: 0.08, crowd: 4 };

/**
 * How the enemy's guards hold together in the campaign: one with a foe on its ground calls
 * every guard of theirs posted within `radius`, and each goes for a foe up to `chase` past
 * its own ground before walking home.
 */
export const CAMPAIGN_GUARD_ALERT = { radius: 16, chase: 8 };

/**
 * How the enemy's guards come back for ground the player takes in the campaign: once the
 * player's men have stood `delay` seconds on a lookout, or on a point the enemy held,
 * every guard of theirs posted within `radius` of it with no foe of its own comes for it.
 */
export const CAMPAIGN_GUARD_COUNTER = { radius: 40, delay: 4 };

/**
 * How much bigger (or smaller) the enemy's scripted waves are on each AI tier. Most missions
 * press the player with waves rather than with the AI's own force, so without this every
 * tier would play the same.
 */
export const WAVE_SCALE: Record<AiTier, number> = { easy: 0.8, medium: 1, hard: 1.1 };

/** Campaign march and contact rules; recorded in each newly launched match. */
export const CAMPAIGN_PACE = {
  maxSpeed: 16.5,
  attackDamagePerSecond: 2.5,
  regenPerSecond: 0.15,
  regenDelay: 10,
  woundedPace: 0.6,
  targetedEscortPace: true,
  authoredWaitingWatch: true,
} as const;

/** Wagons, rams and other authored half-pace civilians use this share of the campaign march. */
const SLOW_PACE = 0.6;

/**
 * The ruleset with every enemy `spawnUnits` count scaled for the tier (rounded, never below one),
 * and arrivals on when the mission has them, with its tally dots and its first-tick starting army
 * fielded in place.
 */
function scaledForTier(ruleset: Ruleset, aiTier: AiTier, paced: boolean, arrivals: boolean): Ruleset {
  const factor = WAVE_SCALE[aiTier];
  const copy = cloneRuleset(ruleset);
  if (arrivals) copy.arrivals = 'enter';
  else delete copy.arrivals;
  for (const trigger of copy.triggers) {
    // The match's first tick fields the starting army: it is there from the outset, not a reinforcement.
    const opening = trigger.when === 'everyTick' && trigger.conditions.length === 0 && trigger.enabled !== false;
    for (const effect of trigger.effects) {
      if (arrivals && effect.kind === 'spawnUnits' && (opening ||
        trigger.effects.some((e) => e.kind === 'evacuate' && e.side === effect.side && e.regionId === effect.regionId))) effect.enter = false;
      if (effect.kind === 'spawnUnits' && effect.side === ENEMY_SIDE) effect.count = Math.max(1, Math.round(effect.count * factor));
      if (paced && aiTier === 'easy' && effect.kind === 'bombard' && effect.side === PLAYER_SIDE) effect.dps *= 0.6;
      if (paced && effect.kind === 'spawnUnits' && effect.role === 'civilian' && effect.speed === 0.5) effect.speed = SLOW_PACE;
    }
  }
  return copy;
}

/**
 * Compile a scenario into the match it launches: the player (human) on A against an AI on B,
 * the enemy's waves sized for the AI's tier.
 */
export function scenarioMatchDefinition(scenario: Scenario, seed: number, aiTier: AiTier): MatchDefinition {
  const map = cloneMapData(scenario.map);
  for (const entity of map.entities) {
    if (scenario.pace === true && entity.kind === 'unit' && entity.role === 'civilian' && entity.speed === 0.5) entity.speed = SLOW_PACE;
    if (entity.kind === 'unit' && scenario.escortFollow?.includes(entity.id) === true) entity.follow = true;
  }
  return {
    version: MATCH_DEFINITION_VERSION,
    seed,
    modeId: missionMode.id,
    sides: [{ ...DEFAULT_SIDE_A }, { ...DEFAULT_SIDE_B }],
    participants: twoSideParticipants({ kind: 'human' }, { kind: 'ai', aiTier }),
    tuning: cloneTuning({
      ...DEFAULT_TUNING,
      ...(scenario.pace === true ? { ...CAMPAIGN_PACE, waitingArmyWatch: aiTier === 'easy' ? 24 : 12 } : {}),
      captureRate: CAMPAIGN_CAPTURE.rate,
      captureCrowd: CAMPAIGN_CAPTURE.crowd,
      ...(scenario.guardAlert === false ? {} : { guardAlert: { side: ENEMY_SIDE, ...CAMPAIGN_GUARD_ALERT } }),
      ...(scenario.guardCounter === false ? {} : { guardCounter: { side: ENEMY_SIDE, ...CAMPAIGN_GUARD_COUNTER } }),
      ...(scenario.manoeuvre === true ? { manoeuvre: true } : {}),
      timeLimit: scenario.timeLimit,
      sideForces: scenario.forces,
    }),
    ruleset: scaledForTier(scenario.ruleset, aiTier, scenario.pace === true, scenario.arrivals === true),
    map,
  };
}
