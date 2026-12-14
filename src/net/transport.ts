/**
 * The transport port of the net layer: a `Transport` is a swappable message
 * channel that carries `NetMessage`s between peers. The `LockstepSession` owns all
 * scheduling; the transport stays dumb — it ships opaque messages and knows
 * nothing about ticks or readiness — so a WebSocket, an in-process loopback, or a
 * relay all satisfy the same port (Cockburn, Ports & Adapters). Messages are
 * ingested by pulling `receive()` at one fixed point per frame, which keeps
 * ingestion ordered and single-threaded relative to the tick loop (a push callback
 * that awaits mid-decode is the one way to reorder what TCP delivered in order).
 */

import { cloneMatchDefinition } from '../core/matchdef';
import type { MatchDefinition, ParticipantId } from '../core/matchdef';
import { cloneTurnCommand } from './command';
import type { TurnCommand } from './command';

/** One player's committed orders for a single tick, on the wire. */
export interface TurnMessage {
  /** Discriminant: this message carries a turn command. */
  kind: 'turn';
  /** The player's orders for the tick this turn executes on. */
  command: TurnCommand;
}

/**
 * The match-start handshake: everything a peer needs to build its deterministic
 * simulation before any turn is exchanged. Each client receives its own `start`
 * carrying its own `participantId`; both share the same `MatchDefinition` (the
 * single serializable spine — seed, sides, participants, tuning), from which each
 * peer builds a bit-identical simulation. A peer's side is looked up from the
 * definition's participant list (a side may hold several participants), so the
 * controller id — not the side — is what identifies the peer.
 */
export interface StartMessage {
  /** Discriminant: this message starts the match. */
  kind: 'start';
  /** The shared match definition every peer rebuilds its simulation from. */
  def: MatchDefinition;
  /** The participant this peer controls; its committed turns carry this id. */
  participantId: ParticipantId;
  /** Negotiated startup window. Absent on legacy servers, which seed two ticks. */
  inputDelay?: number;
  /** Room-local match identity; recovery retains it and a rematch advances it. */
  matchId?: number;
  /** Resumable rooms echo accepted turns to both participants. */
  confirmation?: boolean;
  /** Frozen canonical history and the first incomplete tick for reconstruction. */
  resume?: { turns: TurnCommand[]; tick: number; generation: number };
}

/**
 * A message crossing the transport. A `kind`-tagged union so later commits can add
 * a desync-check (`sync`) message without reworking the port.
 */
export type NetMessage = TurnMessage | StartMessage;

/** A swappable message channel to a peer. */
export interface Transport {
  /** Send a message to the peer. Fire-and-forget; the message is copied on send. */
  send(message: NetMessage): void;
  /** Drain and return every message received since the last call, in arrival order. */
  receive(): NetMessage[];
}

/** Deep-copy a start message (its `def` is deep-copied so peers never alias it). */
function cloneStartMessage(message: StartMessage): StartMessage {
  return { ...message, def: cloneMatchDefinition(message.def),
    ...(message.resume ? { resume: { ...message.resume, turns: message.resume.turns.map(cloneTurnCommand) } } : {}),
  };
}

/**
 * Deep-copy a wire message so a sender mutating it after `send` cannot reach the
 * peer. Dispatches on `message.kind` so every arm of the union is copied.
 */
function cloneMessage(message: NetMessage): NetMessage {
  if (message.kind === 'start') return cloneStartMessage(message);
  return { kind: 'turn', command: cloneTurnCommand(message.command) };
}

/**
 * Two cross-wired in-process transports: whatever one endpoint sends the other
 * receives on its next drain (never the sender itself). A real transport for
 * local / hot-seat play, and the seam that drives the loopback demo and tests. It
 * is queued, not synchronous — delivery becomes visible on the next `receive()`,
 * exactly like a socket, so there is no re-entrancy while a sim is mid-step.
 */
export function createLoopbackPair(): [Transport, Transport] {
  const inboxA: NetMessage[] = [];
  const inboxB: NetMessage[] = [];
  const drain = (inbox: NetMessage[]): NetMessage[] => inbox.splice(0, inbox.length);
  const a: Transport = {
    send: (message) => {
      inboxB.push(cloneMessage(message));
    },
    receive: () => drain(inboxA),
  };
  const b: Transport = {
    send: (message) => {
      inboxA.push(cloneMessage(message));
    },
    receive: () => drain(inboxB),
  };
  return [a, b];
}
