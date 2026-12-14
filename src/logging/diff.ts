/**
 * Turning the simulation's public state into log events. The sim exposes no
 * event callbacks, so — like `runMatch` already does when it polls
 * `getMatchResult` — the logger reads a cheap snapshot of public state each tick
 * and diffs consecutive read-outs into capture / death / respawn / pool /
 * match_end events. `readSim` is the read-out; `diffEvents` is the comparison.
 * Both are pure and deterministic (events emitted in a fixed order).
 */

import type { SideId } from '../core/matchdef';
import { Simulation } from '../core/simulation';
import type { MatchResult } from '../core/simulation';
import type {
  DotSnapshot,
  LogEvent,
  PointSnapshot,
  SnapshotEvent,
} from './events';

/** A cheap read-out of the sim's public state, the unit `diffEvents` compares. */
export interface SimReadout {
  dots: DotSnapshot[];
  points: PointSnapshot[];
  pools: Record<SideId, number>;
  result: MatchResult | null;
}

/** The two lane sides whose pools are diffed into `pool` events (Slice L generalizes). */
const TEAMS: readonly SideId[] = ['A', 'B'];

/** Read the sim's public state into a plain, JSON-serializable read-out. */
export function readSim(sim: Simulation): SimReadout {
  return {
    dots: sim.dots.map((d) => ({ id: d.id, team: d.side, x: d.pos.x, y: d.pos.y, hp: d.hp })),
    points: sim.capturePoints.map((p) => ({
      owner: p.owner,
      capturingSide: p.capturingSide,
      progress: p.captureProgress,
    })),
    pools: { A: sim.getPool('A'), B: sim.getPool('B') },
    result: sim.getMatchResult(),
  };
}

/** Package a read-out as a periodic snapshot event. */
export function toSnapshot(readout: SimReadout, tick: number): SnapshotEvent {
  return { type: 'snapshot', tick, dots: readout.dots, points: readout.points };
}

/**
 * Diff two consecutive read-outs into the events that occurred between them. A
 * point that changed owner emits a capture; a dot id that vanished emits a death;
 * a new dot id emits a respawn; a changed pool emits a pool event; the result
 * first becoming non-null emits a match_end. Position changes are NOT events
 * (those are captured by snapshots). Events are ordered captures → deaths →
 * respawns → pools → match_end, each sub-ordered by index/id, so a quiet tick
 * yields `[]` and identical inputs always yield identical output.
 */
export function diffEvents(prev: SimReadout, next: SimReadout, tick: number): LogEvent[] {
  const events: LogEvent[] = [];

  const points = Math.min(prev.points.length, next.points.length);
  for (let i = 0; i < points; i++) {
    const a = prev.points[i]!;
    const b = next.points[i]!;
    if (a.owner !== b.owner) {
      events.push({ type: 'capture', tick, point: i, from: a.owner, to: b.owner, progress: b.progress });
    }
  }

  const prevIds = new Set(prev.dots.map((d) => d.id));
  const nextIds = new Set(next.dots.map((d) => d.id));
  for (const d of prev.dots) {
    if (!nextIds.has(d.id)) {
      events.push({ type: 'death', tick, id: d.id, team: d.team, x: d.x, y: d.y });
    }
  }
  for (const d of next.dots) {
    if (!prevIds.has(d.id)) {
      events.push({ type: 'respawn', tick, id: d.id, team: d.team, x: d.x, y: d.y });
    }
  }

  for (const team of TEAMS) {
    if (prev.pools[team] !== next.pools[team]) {
      events.push({ type: 'pool', tick, team, remaining: next.pools[team] ?? 0 });
    }
  }

  if (prev.result === null && next.result !== null) {
    events.push({ type: 'match_end', tick, result: next.result });
  }

  return events;
}
