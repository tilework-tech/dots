/**
 * Stored match recordings: one finished (or cut short) match as replay-log text.
 * A recording is an ordinary match log reduced to what a replay needs — the run
 * header with the full `MatchDefinition`, every applied order at its execute tick,
 * and the reported result — so `parseReplay` and `runReplay` read it unchanged.
 *
 * A recording holds gameplay only. Its header carries the UTC day instead of a
 * time, and nothing that names a room, a seat or a player.
 */

import type { MatchDefinition, ParticipantId, SideId } from '../core/matchdef';
import type { MatchResult } from '../core/simulation';
import type { MoveOrder, Selection } from '../input/order';
import { LOG_VERSION } from './events';
import type { LogEvent, RecordingEnd } from './events';
import { serializeEvents } from './sink';

const DAY_MS = 86_400_000;
/** The longest result reason a report may carry; ruleset trigger ids are short. */
const MAX_REASON_LENGTH = 64;

/** One participant's orders for one execute tick. */
export interface RecordedTurn {
  tick: number;
  player: ParticipantId;
  orders: readonly MoveOrder[];
}

/** A client's account of how its match ended. */
export interface ResultReport extends MatchResult {
  /** The tick the reporting client had reached when it saw the result. */
  tick: number;
}

export interface RecordingInput {
  mode: 'online' | 'solo';
  def: MatchDefinition;
  turns: readonly RecordedTurn[];
  /** The commit the match was played on. */
  build: string;
  /** Any time on the day of the match (epoch ms); only the UTC day is kept. */
  now: number;
  end: RecordingEnd;
  /** How many ticks `turns` covers. */
  ticks: number;
  difficulty?: string | null;
  localTeam?: SideId;
  result?: ResultReport | null;
  desync?: boolean;
}

/** Read an untrusted result report, or `null` when it is not one for this match. */
export function parseResultReport(value: unknown, def: MatchDefinition): ResultReport | null {
  if (typeof value !== 'object' || value === null) return null;
  const { winner, reason, tick } = value as Record<string, unknown>;
  if (winner !== null && !def.sides.some(side => side.id === winner)) return null;
  if (typeof reason !== 'string' || reason.length > MAX_REASON_LENGTH) return null;
  if (!Number.isSafeInteger(tick) || (tick as number) < 0) return null;
  return { winner: winner as SideId | null, reason, tick: tick as number };
}

/** A selection rebuilt from its known fields, so nothing else a client attached is stored. */
function plainSelection(selection: Selection): Selection {
  if (selection.kind === 'ids') return { kind: 'ids', ids: selection.ids.map(Number) };
  if (selection.kind === 'radius') {
    return { kind: 'radius', center: { x: selection.center.x, y: selection.center.y }, radius: selection.radius };
  }
  return { kind: 'all' };
}

/**
 * The recording's replay-log text, or `null` when nobody gave an order. Only the
 * ticks every participant had confirmed are kept: a later turn was never executed.
 */
export function recordingText(input: RecordingInput): string | null {
  const orders: LogEvent[] = [];
  for (const turn of input.turns) {
    if (turn.tick >= input.ticks) continue;
    for (const order of turn.orders) {
      orders.push({
        type: 'order', tick: turn.tick, player: turn.player, selection: plainSelection(order.selection),
        path: order.path.map(({ x, y }) => ({ x, y })), grabbed: 0,
      });
    }
  }
  if (orders.length === 0) return null;
  // Stable: each player's orders within a tick keep the order they were applied in.
  orders.sort((a, b) => (a as { tick: number }).tick - (b as { tick: number }).tick);
  const events: LogEvent[] = [{
    type: 'run_start', runId: 'recording', mode: input.mode, difficulty: input.difficulty ?? null,
    localTeam: input.localTeam ?? input.def.sides[0]!.id, version: LOG_VERSION,
    wallClock: Math.floor(input.now / DAY_MS) * DAY_MS, matchDef: input.def,
    build: input.build, end: input.end, ticks: input.ticks,
    ...(input.desync ? { desync: true } : {}),
  }, ...orders];
  if (input.result) {
    const { winner, reason, tick } = input.result;
    events.push({ type: 'match_end', tick: Math.min(tick, input.ticks), result: { winner, reason } });
  }
  return serializeEvents(events);
}
