/**
 * The DOM-free heart of match logging: turns the sim + lockstep + AI hooks into a
 * stream of log events, emitted to a caller-supplied sink. Keeping this off the
 * app boundary (no fetch, no timers, no `import.meta.env`) is what makes the whole
 * pipeline unit-testable — the browser wiring (`src/app/main.ts`) only owns the
 * buffer, the flush transport, and the lifecycle callbacks.
 */

import type { Simulation } from '../core/simulation';
import type { SideId, ParticipantId } from '../core/matchdef';
import type { MoveOrder } from '../input/order';
import { diffEvents, readSim, toSnapshot } from './diff';
import type { SimReadout } from './diff';
import type { LogEvent, RunStartEvent } from './events';

/** Full-board snapshot cadence in executed ticks (~1s at 60fps). */
export const DEFAULT_SNAPSHOT_INTERVAL = 60;

/** The run header fields (everything on `run_start` except its discriminant). */
export type RunStartHeader = Omit<RunStartEvent, 'type'>;

export class MatchLogger {
  private last: SimReadout | null = null;

  constructor(
    private readonly emit: (event: LogEvent) => void,
    private readonly snapshotInterval: number = DEFAULT_SNAPSHOT_INTERVAL,
  ) {}

  /** Emit the run header; call once before the match loop starts. */
  runStart(header: RunStartHeader): void {
    this.emit({ type: 'run_start', ...header });
  }

  /** Emit an applied order (wire this as the lockstep `onTurnApplied` observer). */
  order(tick: number, player: ParticipantId, order: MoveOrder, grabbed: number): void {
    this.emit({
      type: 'order',
      tick,
      player,
      selection: order.selection,
      path: order.path,
      grabbed,
    });
  }

  /** Emit an AI decision trace (wire this as the controller's `onDecision`). */
  decision(tick: number, team: SideId, trace: unknown): void {
    this.emit({ type: 'decision', tick, team, trace });
  }

  /**
   * Observe one executed tick: diff the sim's public state against the previous
   * observation into events, and emit a full-board snapshot every
   * `snapshotInterval` ticks. Call once per executed tick (after `advanceOne`).
   */
  observe(sim: Simulation, tick: number): void {
    const next = readSim(sim);
    if (this.last !== null) {
      for (const event of diffEvents(this.last, next, tick)) this.emit(event);
    }
    if (tick % this.snapshotInterval === 0) this.emit(toSnapshot(next, tick));
    this.last = next;
  }
}
