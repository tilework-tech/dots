/**
 * The lockstep client driver: `NetClient` binds a `LockstepSession` to a
 * `Transport`, turning the offline scheduler into real networked play. Each frame
 * it drains inbound peer turns into the session, then — for every simulation tick
 * it executes — commits the local player's orders for a future tick and sends that
 * turn to the peer (an empty turn when there is nothing to do, so the peer can tell
 * "did nothing" from "not yet arrived"). Committing exactly one local turn per
 * executed tick maintains the local schedule ahead of the sim; online drivers
 * can grow that window by committing additional contiguous local turns
 * (Bettner & Terrano, "1500 Archers on a 28.8"; Gaffer, "Deterministic Lockstep").
 */

import type { Simulation } from '../core/simulation';
import type { MoveOrder } from '../input/order';
import type { LockstepSession } from './lockstep';
import type { Transport } from './transport';

export class NetClient {
  private readonly session: LockstepSession;
  private readonly transport: Transport;
  /** Local orders awaiting the next turn this client commits. */
  private pending: MoveOrder[] = [];
  private readonly inputDelay?: () => number;

  constructor(session: LockstepSession, transport: Transport, options: { inputDelay?: () => number } = {}) {
    this.session = session;
    this.transport = transport;
    this.inputDelay = options.inputDelay;
  }

  /** Queue a local order for the next committed turn, including horizon growth. */
  queueOrder(order: MoveOrder): void {
    this.pending.push(order);
  }

  /**
   * Drive the simulation one frame: ingest the peer's turns, then advance up to
   * `maxTicks` consecutive ready ticks. For each executed tick it commits the local
   * player's orders (draining any queued onto the first, then empty turns) and
   * broadcasts that turn. Returns how many ticks executed — fewer than `maxTicks`
   * when the session stalls on a missing turn. `maxTicks` bounds catch-up so a
   * rendered frame is never starved (the spiral-of-death cap). Online horizon
   * growth can send additional turns even when maxTicks is zero; it never steps
   * the simulation or fills in a remote input.
   */
  runFrame(sim: Simulation, dt: number, maxTicks: number): number {
    for (const message of this.transport.receive()) {
      if (message.kind === 'turn') this.session.receiveTurn(message.command);
    }

    // Growth commits every intervening local turn. Remote input is never inferred,
    // and already committed orders keep their execution ticks on both peers.
    const requested = this.inputDelay?.() ?? this.session.inputDelay;
    const delay = Number.isFinite(requested)
      ? Math.max(this.session.inputDelay, Math.min(60, Math.ceil(requested)))
      : this.session.inputDelay;
    while (this.session.nextLocalTick < this.session.currentTick + delay) this.commit();

    let executed = 0;
    while (executed < maxTicks && this.session.isReady(this.session.currentTick)) {
      this.commit();
      this.session.advanceOne(sim, dt);
      executed += 1;
    }
    return executed;
  }

  private commit(): void {
    const command = this.session.commitLocalTurn(this.pending);
    this.pending = [];
    this.transport.send({ kind: 'turn', command });
  }
}
