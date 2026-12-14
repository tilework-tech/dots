/**
 * Parse a match JSONL log into a replayable structure: the run header (the full
 * `MatchDefinition`, enough to rebuild the sim), the applied orders bucketed by
 * execute tick, and the raw event list. A crash-truncated final line is tolerated
 * (the shared tolerant line parser skips it), so a log flushed mid-match still
 * replays. The header is migrated to the current format on load, so a legacy log
 * (flat `seed + config`) and a current log both yield a `MatchDefinition`-carrying
 * header downstream.
 */

import type { LegacyRunStartEvent, LogEvent, OrderEvent, RunStartEvent } from '../logging/events';
import { migrateRunStart } from '../logging/migrate';
import { parseLogText } from '../logging/sink';

export interface ReplayLog {
  header: RunStartEvent;
  /** Applied orders keyed by the tick they executed on. */
  ordersByTick: Map<number, OrderEvent[]>;
  events: LogEvent[];
}

/** Parse JSONL replay text; throws only when the run header is absent. */
export function parseReplay(text: string): ReplayLog {
  const events = parseLogText(text);
  const raw = events.find((e): e is RunStartEvent => e.type === 'run_start');
  if (raw === undefined) throw new Error('replay log has no run_start header');
  const header = migrateRunStart(raw as RunStartEvent | LegacyRunStartEvent);

  const ordersByTick = new Map<number, OrderEvent[]>();
  for (const event of events) {
    if (event.type !== 'order') continue;
    const list = ordersByTick.get(event.tick);
    if (list === undefined) ordersByTick.set(event.tick, [event]);
    else list.push(event);
  }
  return { header, ordersByTick, events };
}

/** The last tick any order executed on (-1 when the log holds no orders). */
export function lastOrderTick(replay: ReplayLog): number {
  let last = -1;
  for (const tick of replay.ordersByTick.keys()) if (tick > last) last = tick;
  return last;
}

/** The last tick any timestamped event carries — the log's end (0 when only the header). */
export function lastEventTick(replay: ReplayLog): number {
  let last = 0;
  for (const event of replay.events) {
    if ('tick' in event && event.tick > last) last = event.tick;
  }
  return last;
}
