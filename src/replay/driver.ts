/**
 * The in-browser replay driver: a `MatchDriver` ({queueOrder, runFrame}) so a
 * recorded log runs through the normal render loop. `queueOrder` is a no-op (a
 * replay is not interactive). `runFrame` feeds each executed tick's recorded orders
 * into the session — both teams in playback mode, or recorded-human + live-AI in
 * vs-mode — and stops advancing once the sim resolves or the log's last event tick
 * is passed. DOM-free and deterministic, so it is tested headlessly like every driver.
 */

import type { Simulation } from '../core/simulation';
import type { SideId } from '../core/matchdef';
import type { MoveOrder } from '../input/order';
import { LOCKSTEP_PLAYERS } from '../net/lockstep';
import type { LockstepSession } from '../net/lockstep';
import { AiController } from '../ai/controller';
import type { Difficulty } from '../ai/difficulty';
import type { OrderEvent } from '../logging/events';
import type { ReplayLog } from './parse';
import { lastEventTick } from './parse';
import { matchDefFromHeader } from './engine';

export interface ReplayDriverOptions {
  /** Play the named team live at `difficulty` while the other side plays back (vs-mode). */
  vs?: { aiTeam: SideId; difficulty: Difficulty };
}

function orderFrom(event: OrderEvent): MoveOrder {
  return { owner: event.player, selection: event.selection, path: event.path };
}

export class ReplayDriver {
  private readonly session: LockstepSession;
  private readonly replay: ReplayLog;
  private readonly lastTick: number;
  private readonly ai: AiController | null;
  private readonly aiTeam: SideId | null;

  constructor(session: LockstepSession, replay: ReplayLog, options: ReplayDriverOptions = {}) {
    this.session = session;
    this.replay = replay;
    this.lastTick = lastEventTick(replay);
    this.ai = options.vs === undefined ? null : new AiController(options.vs.aiTeam, { difficulty: options.vs.difficulty, skirmish: matchDefFromHeader(replay.header).modeId !== 'mission' });
    this.aiTeam = options.vs?.aiTeam ?? null;
  }

  /** Replays are not interactive; a queued human order is ignored. */
  queueOrder(_order: MoveOrder): void {
    // no-op
  }

  /** Advance up to `maxTicks` ticks, feeding recorded (or live-AI) orders per tick. */
  runFrame(sim: Simulation, dt: number, maxTicks: number): number {
    let executed = 0;
    while (executed < maxTicks) {
      if (sim.getMatchResult() !== null) break;
      const tick = this.session.currentTick;
      if (tick > this.lastTick) break; // past the log's end — stop
      const recorded = this.replay.ordersByTick.get(tick) ?? [];
      for (const player of LOCKSTEP_PLAYERS) {
        if (this.ai !== null && player === this.aiTeam) {
          this.session.receiveTurn({ tick, player, orders: this.ai.decideSimulation(sim) });
        } else {
          this.session.receiveTurn({
            tick,
            player,
            orders: recorded.filter((e) => e.player === player).map(orderFrom),
          });
        }
      }
      if (!this.session.advanceOne(sim, dt)) break;
      executed += 1;
    }
    return executed;
  }
}
