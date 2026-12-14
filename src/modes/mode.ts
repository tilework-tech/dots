/**
 * The mode layer's core contract. A {@link ModeDefinition} packages one game mode
 * as data: its identity, the side layouts it supports, the entity kinds a map must
 * provide, and a pure `buildRuleset` that compiles the mode to the serializable
 * `Ruleset` the deterministic sim evaluates. The resolved ruleset is snapshotted
 * into a `MatchDefinition`, so replays never depend on this registry.
 *
 * Modes depend inward on core only; core never imports the mode layer. Each mode
 * module imports only these shared types (never the registry), so the dependency
 * graph is one-directional and cycle-free.
 */

import type { EntityKind, MapData, MapRequirements, MatchEndResolver, ObjectivesFor, Ruleset, Side, SideId, Tuning } from '../core/index';

/**
 * Ticks per real second at the fixed simulation timestep (`DT = 1/60`). A round
 * timer's `startTicks` is derived from a match's `timeLimit` (seconds) through this.
 */
export const TICKS_PER_SECOND = 60;
export const SETUP_TICKS = 30 * TICKS_PER_SECOND;

/** The control-score target in KOTH and Domination: first to it wins. */
export const CONTROL_SCORE_TARGET = 10_000;
/** Integer sub-units per whole control score point, so the rate and a quarter-weight post stay exact. */
export const CONTROL_SCORE_UNITS = 120;

/** Convert the mode’s rate per held point into the integer rule saved with the match. */
export function controlScoring(pointsPerSecond: number): { perPointPerTick: number; unitsPerScore: number; target: number; pauseWhenContested: true } {
  return {
    perPointPerTick: (pointsPerSecond * CONTROL_SCORE_UNITS) / TICKS_PER_SECOND,
    unitsPerScore: CONTROL_SCORE_UNITS,
    target: CONTROL_SCORE_TARGET,
    pauseWhenContested: true,
  };
}

/** A legal side/participant shape for a mode: `sides` alliances of `perSide` controllers each. */
export interface SideLayout {
  /** Number of alliances (e.g. 2 for 1v1 / 3v3, 3 for 2v2v2). */
  sides: number;
  /** Controllers per alliance (e.g. 1 for 1v1, 3 for 3v3). */
  perSide: number;
}

/**
 * A mode's coded escape hatches (spec §1.6) — the rare rules the closed ruleset
 * vocabulary cannot express. `resolveEnd` post-processes a terminal ruleset outcome
 * (e.g. linear-cp turns the round-timer draw into the furthest-front winner). Pure and
 * deterministic; the sim consults it inside the lockstep tick, so replays reproduce it
 * (the app build seam resolves it from the definition's `modeId`).
 */
export interface ModeHooks {
  resolveEnd?: MatchEndResolver;
}

/** One game mode, packaged as data plus a pure ruleset compiler. */
export interface ModeDefinition {
  /** Registry id — `'linear-cp' | 'koth' | 'domination' | 'attack-defend' | ...`. */
  id: string;
  /** Human-readable name for the lobby / HUD. */
  name: string;
  /** The side/participant layouts this mode can be played with. */
  validSideLayouts: SideLayout[];
  /** Entity kinds a map must provide for this mode (the validator gate). */
  requiredEntityKinds: EntityKind[];
  /** Compile the mode's win/scoring rules for the given sides, map, and tuning. */
  buildRuleset(sides: readonly Side[], map: MapData, tuning: Tuning): Ruleset;
  /**
   * The side's priority-ordered objective list for the current board — what the AI
   * plans over instead of the linear lane. Optional: a mode omits it until its AI verbs
   * land and stays human-playable meanwhile (the point modes, escort, and ctf all supply
   * one today).
   */
  objectivesFor?: ObjectivesFor;
  /** Coded escape hatches for rules the closed ruleset vocabulary cannot express (rare). */
  hooks?: ModeHooks;
  /** Capture pacing the mode plays at, over the setup's tuning (e.g. slow, sticky captures). */
  tuning?: Pick<Tuning, 'captureRate' | 'captureCrowd'>;
}

/** The round-timer length, in ticks, for a match's time limit. */
export function roundTicks(tuning: Tuning): number {
  return Math.round(tuning.timeLimit * TICKS_PER_SECOND);
}

/**
 * The hard overtime cap, in ticks: the maximum overtime an anti-stalemate presence
 * grace (escort's `not(payloadPushed)`, ctf's `not(anyFlagCarried)`) may hold a
 * match open past the round buzzer before the buzzer fires unconditionally. Bounds a
 * contrived stalemate so every match terminates (spec §6). ~60 s at the fixed
 * timestep — generous enough never to cut a legitimate close contest (real overtimes
 * resolve in tens of seconds), while guaranteeing liveness.
 */
export const OVERTIME_CAP_TICKS = 60 * TICKS_PER_SECOND;

/**
 * The absolute elapsed-tick deadline at which a grace-bearing mode force-ends
 * overtime: the round timer plus the hard overtime cap. A mode compiles this into a
 * `timerElapsed` trigger, so the deadline is a pure function of the synchronized tick
 * counter — bit-identical across peers and replays (a determinism-safe liveness bound).
 */
export function overtimeDeadlineTicks(tuning: Tuning): number {
  return roundTicks(tuning) + OVERTIME_CAP_TICKS;
}

/** The match's side ids in ascending order — the deterministic order modes build triggers over. */
export function sortedSideIds(sides: readonly Side[]): SideId[] {
  return sides.map((s) => s.id).sort();
}

/**
 * Translate a mode's declared requirements into the map validator's
 * {@link MapRequirements}. Symmetry is the caller's (lobby's) call, not the mode's,
 * so it is passed in — defaulting to off.
 */
export function mapRequirementsFor(
  mode: ModeDefinition,
  sides: readonly SideId[],
  requireSymmetry = false,
): MapRequirements {
  return {
    requiredEntityKinds: [...mode.requiredEntityKinds],
    sides: [...sides],
    requireSymmetry,
  };
}
