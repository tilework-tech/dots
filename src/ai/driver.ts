/**
 * The single-player driver: it runs one local match of the human against the AI
 * with no server and no second `Simulation`. It mirrors `NetClient` (net/client.ts)
 * but replaces "receive the peer's turn from a socket" with "ask the brain for the
 * AI team's orders," and drops the send. Reusing `LockstepSession` this way keeps
 * order application byte-identical to online play (the human is drained first, then
 * the AI, in the fixed player order), so single-player rides the same deterministic
 * rails as multiplayer.
 *
 * Each executed tick: commit the human's queued orders as their team, snapshot the
 * board when a decision is due and ask for the AI team's orders, record them for the same
 * scheduled tick, then advance the sim one tick. The brain is asked every tick but
 * only issues fresh orders on its own cadence, so between cycles the AI's dots keep
 * executing their last orders. An empty AI turn is still recorded every tick, so the
 * lockstep clock never stalls.
 */

import type { Simulation } from '../core/simulation';
import type { MoveOrder } from '../input/order';
import type { ParticipantId } from '../core/matchdef';
import type { LockstepSession } from '../net/lockstep';
import type { AiController } from './controller';

export class SinglePlayerDriver {
  private readonly session: LockstepSession;
  private readonly controller: AiController;
  /** The team the brain commands (the one the human does not). */
  private readonly aiTeam: ParticipantId;
  /** Human orders awaiting the next committed tick. */
  private pending: MoveOrder[] = [];

  constructor(session: LockstepSession, controller: AiController) {
    this.session = session;
    this.controller = controller;
    this.aiTeam = session.localPlayer === 'A' ? 'B' : 'A';
  }

  /** Queue a human order to be committed with the next executed tick's turn. */
  queueOrder(order: MoveOrder): void {
    this.pending.push(order);
  }

  /**
   * Advance the match up to `maxTicks` ready ticks. For each: commit the human's
   * queued orders, produce the AI team's orders from the brain, record them for the
   * same tick, and step once. Returns how many ticks executed (`maxTicks` unless the
   * session has no ready tick, which for a self-contained single-player session only
   * happens before the pre-seeded startup window is consumed).
   */
  runFrame(sim: Simulation, dt: number, maxTicks: number): number {
    let executed = 0;
    while (executed < maxTicks && this.session.isReady(this.session.currentTick)) {
      const humanTurn = this.session.commitLocalTurn(this.pending);
      this.pending = [];

      const aiOrders = this.controller.decideSimulation(sim);
      this.session.receiveTurn({ tick: humanTurn.tick, player: this.aiTeam, orders: aiOrders });

      this.session.advanceOne(sim, dt);
      executed += 1;
    }
    return executed;
  }
}
