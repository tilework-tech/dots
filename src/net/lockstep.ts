/**
 * Deterministic lockstep command scheduling (spec §"Multiplayer"; the networking
 * foundation). The deterministic core already guarantees that two `Simulation`s
 * built the same way and fed the same commands in the same order produce
 * bit-identical results; this layer is what makes "the same commands in the same
 * order" true across peers. It changes *when/where* a `MoveOrder` is applied —
 * from a between-frame write (the input layer's local MVP) to a command
 * scheduled for an agreed future tick and drained deterministically inside the
 * tick loop (Gaffer, "Deterministic Lockstep"; Bettner & Terrano, "1500 Archers
 * on a 28.8").
 *
 * A `LockstepSession` owns the integer tick counter (the core's `step(dt)` is
 * tick-less), buffers each player's `TurnCommand` per tick, and advances the
 * simulation only through *consecutive ready* ticks — a tick is ready once every
 * player's turn (possibly an empty no-op) for it is held. A missing turn stalls
 * the simulation ("Waiting for player…") rather than desyncing. Local input is
 * scheduled `inputDelay` ticks ahead to hide latency, and the first `inputDelay`
 * ticks are pre-seeded empty so play begins before any network round-trip.
 *
 * The layer is DOM-free and transport-agnostic: it depends inward on the core
 * and the input layer only. A `NetClient` (client.ts) drives the session over a
 * `Transport` port (transport.ts) — hands `commitLocalTurn`'s return to the peer
 * and calls `receiveTurn` on inbound messages — so the concrete channel (an
 * in-process loopback today, a WebSocket later) plugs in without touching this.
 */

import type { ParticipantId } from '../core/matchdef';
import { WOUNDED_PACE } from '../core/dot';
import type { Simulation } from '../core/simulation';
import { applyMoveOrder } from '../input/order';
import type { MoveOrder } from '../input/order';
import { cloneMoveOrder, cloneTurnCommand } from './command';
import type { TurnCommand } from './command';

/**
 * The default session roster: the two 1v1 participants. A session drains its
 * roster in a fixed **ascending id** order (not hash-map / arrival order), which
 * is what keeps multi-player command application deterministic across peers. An
 * N-participant match passes its own roster via {@link LockstepOptions.players};
 * this constant is the fallback for the default two-participant match (and the
 * roster the 2-participant replay/arena drivers feed).
 */
export const LOCKSTEP_PLAYERS: readonly ParticipantId[] = ['A', 'B'];

/**
 * Ticks between committing a turn and executing it. The buffer this creates lets
 * a remote turn arrive before its execute tick without stalling. This legacy
 * default stays fixed for solo scheduling and replay checksums. Online peers
 * negotiate a larger startup window and may grow their local send horizons.
 */
export const DEFAULT_INPUT_DELAY = 2;

/** Fired for every applied order (human, AI, or remote) as it is drained. */
export type TurnAppliedObserver = (
  tick: number,
  player: ParticipantId,
  order: MoveOrder,
  grabbed: number,
) => void;

export interface LockstepOptions {
  /** Which participant this peer controls; its committed turns carry this id. */
  localPlayer: ParticipantId;
  /**
   * The full match roster — every participant whose turn each tick must hold
   * before it is ready. Defaults to {@link LOCKSTEP_PLAYERS} (the 1v1 pair). The
   * session stores it sorted ascending and drains/pre-seeds/checks readiness over
   * that sorted order, so command application is deterministic across peers for any
   * participant count. `localPlayer` must be one of these ids.
   */
  players?: readonly ParticipantId[];
  /**
   * Ticks of input delay. Defaults to {@link DEFAULT_INPUT_DELAY}. Must be `>= 1`:
   * it sizes the pre-seeded startup window, so `0` leaves no ready tick to begin on
   * and peers can never start.
   */
  inputDelay?: number;
  /**
   * Optional observer fired for every applied order — the one choke point every
   * human, AI, and remote order passes through (the logging tap). Called inside
   * `advanceOne` with the executing tick, the ordering player, the order, and how
   * many dots it grabbed. The session behaves identically when it is unset.
   */
  onTurnApplied?: TurnAppliedObserver;
  /** Online turns execute only after the room server echoes acceptance. */
  requireConfirmation?: boolean;
  /**
   * Optional observer fired once after each executed tick's `step`, with the tick
   * just run. The logging pipeline uses it to diff the sim's public state per tick
   * and emit periodic snapshots. Unset by default; the session is otherwise unaffected.
   */
  onTickAdvanced?: (tick: number) => void;
}

export class LockstepSession {
  /** The participant this peer controls. */
  readonly localPlayer: ParticipantId;
  /** Ticks between committing a turn and executing it. */
  readonly inputDelay: number;
  /** The match roster, sorted ascending — the deterministic drain/readiness order. */
  private readonly players: readonly ParticipantId[];

  /** The next tick to execute. */
  private tick = 0;
  /** The tick the next locally committed turn is scheduled for. */
  private localTick: number;
  private readonly requireConfirmation: boolean;
  /** Buffered turns: tick → player → that player's orders for the tick. */
  private readonly turns = new Map<number, Map<ParticipantId, MoveOrder[]>>();
  /** Optional per-applied-order observer (the logging tap); undefined by default. */
  private readonly onTurnApplied?: TurnAppliedObserver;
  /** Optional per-executed-tick observer (the logging snapshot/diff tap). */
  private readonly onTickAdvanced?: (tick: number) => void;

  constructor(options: LockstepOptions) {
    this.localPlayer = options.localPlayer;
    this.inputDelay = options.inputDelay ?? DEFAULT_INPUT_DELAY;
    this.players = [...(options.players ?? LOCKSTEP_PLAYERS)].sort();
    if (!this.players.includes(this.localPlayer)) {
      // The local player's turns would be recorded under a key the readiness/drain
      // loops never check, silently dropping its input; fail loud instead.
      throw new Error(`localPlayer '${this.localPlayer}' is not in the roster [${this.players.join(', ')}]`);
    }
    this.onTurnApplied = options.onTurnApplied;
    this.onTickAdvanced = options.onTickAdvanced;
    this.localTick = this.inputDelay;
    this.requireConfirmation = options.requireConfirmation ?? false;
    // Pre-seed the startup window: nobody could have issued input before the
    // match began, so the first `inputDelay` ticks are empty for every participant,
    // letting the sim start before any turn is exchanged.
    for (let t = 0; t < this.inputDelay; t++) {
      for (const player of this.players) this.record(t, player, []);
    }
  }

  /** The next tick that will execute. */
  get currentTick(): number {
    return this.tick;
  }

  /** First local tick not yet committed; used to grow the online send window without gaps. */
  get nextLocalTick(): number {
    return this.localTick;
  }

  /**
   * Commit the local player's orders for the next schedulable tick
   * (`currentTick + inputDelay` at the start, advancing one tick per commit).
   * Records them locally unless confirmation is required, and returns the wire command.
   * Orders are copied, so mutating the caller's originals afterward is safe.
   *
   * Drivers normally commit one local turn per executed tick. Online horizon
   * growth commits additional contiguous turns without changing earlier inputs.
   */
  commitLocalTurn(orders: readonly MoveOrder[]): TurnCommand {
    const tick = this.localTick;
    const stored = orders.map(cloneMoveOrder);
    if (!this.requireConfirmation) this.record(tick, this.localPlayer, stored);
    this.localTick += 1;
    return { tick, player: this.localPlayer, orders: stored.map(cloneMoveOrder) };
  }

  /**
   * Record a turn received from a peer (or a replay). Orders are copied, so the
   * caller may reuse the message afterward. Accepted local history restores the send
   * cursor; echoes for already executed ticks are ignored. The room server owns
   * contiguous acceptance and conflicting-duplicate rejection.
   */
  receiveTurn(turn: TurnCommand): void {
    if (turn.tick < this.tick) return;
    const copy = cloneTurnCommand(turn);
    this.record(copy.tick, copy.player, copy.orders);
    if (copy.player === this.localPlayer) this.localTick = Math.max(this.localTick, copy.tick + 1);
  }

  /** Whether every participant in the roster has committed a turn for `tick`. */
  isReady(tick: number): boolean {
    const byPlayer = this.turns.get(tick);
    if (byPlayer === undefined) return false;
    for (const player of this.players) {
      if (!byPlayer.has(player)) return false;
    }
    return true;
  }

  /**
   * Advance the simulation by exactly one tick if `currentTick` is ready: drain
   * that tick's orders in ascending participant-id order (each participant's orders
   * in submitted order), step the sim, and move to the next tick. Returns whether it
   * stepped — `false` (with nothing changed) when the current tick is missing any
   * participant's turn (the lockstep stall). This is the single-tick unit the net
   * client drives so it can commit one local turn per executed tick.
   */
  advanceOne(sim: Simulation, dt: number): boolean {
    if (!this.isReady(this.tick)) return false;
    const byPlayer = this.turns.get(this.tick)!;
    const paceContext = sim.targetedEscortPace === true
      ? { targetedEscortPace: true as const, woundedPace: sim.woundedPace, payloads: sim.payloads }
      : sim.woundedPace !== WOUNDED_PACE ? { woundedPace: sim.woundedPace } : undefined;
    for (const player of this.players) {
      for (const order of byPlayer.get(player)!) {
        const grabbed = applyMoveOrder(sim.dots, order, (side) => sim.navGridFor(side), paceContext);
        this.onTurnApplied?.(this.tick, player, order, grabbed);
      }
    }
    sim.step(dt);
    this.onTickAdvanced?.(this.tick);
    this.turns.delete(this.tick);
    this.tick += 1;
    return true;
  }

  /**
   * Advance the simulation through every consecutive ready tick, starting at
   * `currentTick`, stopping at the first tick missing any player's turn (the
   * lockstep stall). Returns how many ticks were executed.
   */
  advance(sim: Simulation, dt: number): number {
    let advanced = 0;
    while (this.advanceOne(sim, dt)) advanced += 1;
    return advanced;
  }

  /** Store a player's (already-copied) orders for a tick. */
  private record(tick: number, player: ParticipantId, orders: MoveOrder[]): void {
    let byPlayer = this.turns.get(tick);
    if (byPlayer === undefined) {
      byPlayer = new Map();
      this.turns.set(tick, byPlayer);
    }
    byPlayer.set(player, orders);
  }
}
