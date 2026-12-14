/**
 * The headless replay engine. Because the sim is deterministic lockstep, a log that
 * carries the `MatchDefinition` header and every applied order per tick is a complete
 * replay: rebuild the sim from the header, feed the recorded orders back at their
 * execute ticks, and the run reproduces bit-for-bit. Two modes:
 *
 *  - **playback** — both teams' recorded orders; a faithful re-run (the round-trip
 *    that proves the log captured everything).
 *  - **vs** — one team's recorded orders against a live `AiController` at a chosen
 *    tier; the recorded side is a non-reacting punching bag, so the game diverges
 *    from the original (accepted — this is the "beat anything not reacting" eval).
 *
 * DOM-free; optionally emits a fresh log through the same T2 pipeline.
 */

import { Simulation } from '../core/simulation';
import type { SideId } from '../core/matchdef';
import { cloneMatchDefinition } from '../core/matchdef';
import type { MatchDefinition } from '../core/matchdef';
import type { MoveOrder } from '../input/order';
import { LockstepSession, LOCKSTEP_PLAYERS } from '../net/lockstep';
import { AiController } from '../ai/controller';
import type { Difficulty } from '../ai/difficulty';
import { createMatchSimulation } from '../app/match';
import type { LogEvent, OrderEvent, RunStartEvent } from '../logging/events';
import { MatchLogger } from '../logging/matchLogger';
import type { ReplayLog } from './parse';
import { lastEventTick } from './parse';

const DT = 1 / 60;

export interface ReplayOptions {
  /**
   * When set, the named team plays live at `difficulty` while the other team's
   * recorded orders play back (vs-mode); otherwise both teams play back (playback).
   */
  vs?: { aiTeam: SideId; difficulty: Difficulty };
  /** How many ticks to run; defaults to running through the last recorded order. */
  maxTicks?: number;
  /** Optional sink for a fresh log of the replay itself. */
  onEvent?: (event: LogEvent) => void;
}

export interface ReplayResult {
  sim: Simulation;
  ticks: number;
}

/**
 * The `MatchDefinition` a replay rebuilds its sim from. The header stores the full
 * definition (legacy flat-config headers are migrated to one at parse time, see
 * `parseReplay`), so this just deep-copies it — the sim owns its own state and can
 * never alias the parsed header.
 */
export function matchDefFromHeader(header: RunStartEvent): MatchDefinition {
  const def = cloneMatchDefinition(header.matchDef);
  // JSON has no Infinity: an unlimited match's time limit is logged as `null`.
  if ((def.tuning.timeLimit as number | null) === null) def.tuning.timeLimit = Infinity;
  return def;
}

function orderFrom(event: OrderEvent): MoveOrder {
  return { owner: event.player, selection: event.selection, path: event.path };
}

/**
 * Run a replay to completion (or `maxTicks`), returning the final sim. Feeds each
 * tick's recorded orders per player, except in vs-mode where the live AI supplies
 * its side. Stops when the match resolves or the session stalls.
 */
export function runReplay(replay: ReplayLog, options: ReplayOptions = {}): ReplayResult {
  const def = matchDefFromHeader(replay.header);
  const { sim } = createMatchSimulation(def);

  const logger = options.onEvent ? new MatchLogger(options.onEvent) : null;
  const session = new LockstepSession({
    localPlayer: 'A',
    onTurnApplied: logger === null ? undefined : (t, p, o, g) => logger.order(t, p, o, g),
    onTickAdvanced: logger === null ? undefined : (t) => logger.observe(sim, t),
  });
  if (logger !== null) {
    logger.runStart({ ...replay.header, mode: options.vs ? 'replay-vs' : 'replay', wallClock: 0 });
  }

  const vs = options.vs;
  const ai = vs === undefined ? null : new AiController(vs.aiTeam, { difficulty: vs.difficulty, skirmish: def.modeId !== 'mission' });
  const maxTicks = options.maxTicks ?? lastEventTick(replay) + 1;

  let ticks = 0;
  while (ticks < maxTicks && sim.getMatchResult() === null) {
    const tick = session.currentTick;
    const recorded = replay.ordersByTick.get(tick) ?? [];
    for (const player of LOCKSTEP_PLAYERS) {
      if (vs !== undefined && player === vs.aiTeam) {
        session.receiveTurn({ tick, player, orders: ai!.decideSimulation(sim) });
      } else {
        session.receiveTurn({
          tick,
          player,
          orders: recorded.filter((e) => e.player === player).map(orderFrom),
        });
      }
    }
    if (!session.advanceOne(sim, DT)) break;
    ticks += 1;
  }

  return { sim, ticks };
}
