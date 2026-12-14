/**
 * The log event vocabulary: every record a match can emit, as plain
 * JSON-serializable objects discriminated by `type`. Because the simulation is
 * deterministic lockstep, a log carrying the run header (the full
 * `MatchDefinition`) plus every applied order per tick is a complete replay — so
 * this vocabulary is both the observability stream and the replay format.
 * `run_start.wallClock` is the ONLY wall-clock field anywhere, so two runs of the
 * same definition diff cleanly.
 */

import type { MatchDefinition, SideId, ParticipantId } from '../core/matchdef';
import type { Vec2 } from '../core/vec2';
import type { MatchResult } from '../core/simulation';
import type { Selection } from '../input/order';

/**
 * Log schema version; bumped only if the event shapes change incompatibly. v2
 * replaced the flat `seed + config` run header with the full `MatchDefinition`
 * (see {@link RunStartEvent} / {@link LegacyRunStartEvent}).
 */
export const LOG_VERSION = 2;

/** One dot's state in a snapshot: id, team, position, health. */
export interface DotSnapshot {
  id: number;
  team: SideId;
  x: number;
  y: number;
  hp: number;
}

/** One capture point's state in a snapshot: latched owner, active capturer, progress. */
export interface PointSnapshot {
  owner: SideId | null;
  capturingSide: SideId | null;
  progress: number;
}

/**
 * The run header: the full serialized `MatchDefinition` (seed, sides, participants,
 * tuning, ruleset, mode) — everything needed to rebuild the exact sim a replay
 * re-runs — plus the launch `mode`, the viewing peer's `localTeam`, and the log
 * `version`. `wallClock` (epoch ms) is the sole non-deterministic field.
 */
export interface RunStartEvent {
  type: 'run_start';
  runId: string;
  mode: string;
  difficulty: string | null;
  localTeam: SideId;
  version: number;
  wallClock: number;
  matchDef: MatchDefinition;
  /** Stored recordings only: the commit the match was played on. A recording replays exactly only on that build. */
  build?: string;
  /** Stored recordings only: why the recording stops. */
  end?: RecordingEnd;
  /** Stored recordings only: how many ticks the recorded orders cover. */
  ticks?: number;
  /** Stored recordings only: the two seats reported different results. */
  desync?: boolean;
}

/** Why a stored recording stops: the match resolved, or it was cut short. */
export type RecordingEnd = 'finished' | 'ended' | 'history-limit' | 'shutdown' | 'quit';

/**
 * The pre-v2 run header: a flat `seed` + a six-number `config` record instead of a
 * `matchDef`. Retained only so the migration ({@link migrateRunStart}) can read the
 * 34 recorded `logs/*.jsonl` written before the header carried a `MatchDefinition`.
 */
export interface LegacyRunStartEvent {
  type: 'run_start';
  runId: string;
  mode: string;
  seed: number;
  difficulty: string | null;
  localTeam: SideId;
  version: number;
  wallClock: number;
  config: Record<string, number>;
}

/** An applied move order, tapped at the single lockstep choke point (human or AI). */
export interface OrderEvent {
  type: 'order';
  tick: number;
  player: ParticipantId;
  selection: Selection;
  path: Vec2[];
  grabbed: number;
}

/** The AI's full decision trace for one evaluation cycle (shape owned by `src/ai`). */
export interface DecisionEvent {
  type: 'decision';
  tick: number;
  team: SideId;
  trace: unknown;
}

/** A capture point's ownership flip, with the progress at the moment of the diff. */
export interface CaptureEvent {
  type: 'capture';
  tick: number;
  point: number;
  from: SideId | null;
  to: SideId | null;
  progress: number;
}

/** A dot leaving play (its health hit zero). */
export interface DeathEvent {
  type: 'death';
  tick: number;
  id: number;
  team: SideId;
  x: number;
  y: number;
}

/** A fresh reinforcement entering play at its team's spawn anchor. */
export interface RespawnEvent {
  type: 'respawn';
  tick: number;
  id: number;
  team: SideId;
  x: number;
  y: number;
}

/** A team's reinforcement budget changing. */
export interface PoolEvent {
  type: 'pool';
  tick: number;
  team: SideId;
  remaining: number;
}

/** A periodic full-board read-out, so a stuck dot is visible even between orders. */
export interface SnapshotEvent {
  type: 'snapshot';
  tick: number;
  dots: DotSnapshot[];
  points: PointSnapshot[];
}

/** The match resolving. */
export interface MatchEndEvent {
  type: 'match_end';
  tick: number;
  result: MatchResult;
}

/** The full event union appended to a match's JSONL log. */
export type LogEvent =
  | RunStartEvent
  | OrderEvent
  | DecisionEvent
  | CaptureEvent
  | DeathEvent
  | RespawnEvent
  | PoolEvent
  | SnapshotEvent
  | MatchEndEvent;
