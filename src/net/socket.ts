/**
 * The WebSocket adapter of the net layer: `SocketTransport` implements the
 * `Transport` port over a browser-native `WebSocket`, so a real remote peer plugs
 * into the exact seam the in-process `createLoopbackPair` fills today (Cockburn,
 * Ports & Adapters — one port, a second adapter). It ships each `NetMessage` as a
 * JSON text frame and drains parsed inbound frames through the pull `receive()`
 * model the session expects.
 *
 * It depends only on a self-declared, DOM-free `WebSocketLike` (the members the
 * adapter actually uses), mirroring how the renderer declares `Canvas2D` instead of
 * importing `CanvasRenderingContext2D` — so this file typechecks under the DOM-free
 * base config with the rest of `src/net`. The real browser `WebSocket` satisfies
 * `WebSocketLike` structurally at the app's DOM boundary (one documented cast).
 */

import type { NetMessage, Transport } from './transport';

/** The single WebSocket `readyState` value the adapter needs (WHATWG: OPEN). */
const SOCKET_OPEN = 1;

/** Shared v2 startup window; solo and legacy peers still use two ticks. */
export const ONLINE_INPUT_DELAY = 8;
export type DisconnectReason = 'peer-left' | 'server-restart' | 'connection-lost' | 'connection-replaced';

/** The subset of a `MessageEvent` the adapter reads: the frame payload. */
export interface MessageLike {
  /** The frame data — a string for a text frame; anything else is ignored. */
  data: unknown;
  /** Present on close events at the browser boundary. */
  code?: number;
  reason?: string;
}

/** The subset of `WebSocket` the adapter uses (a real `WebSocket` satisfies it). */
export interface WebSocketLike {
  /** The connection state; the adapter only flushes buffered sends once it is OPEN. */
  readonly readyState: number;
  /** Send one text frame. */
  send(data: string): void;
  /** Subscribe to the socket opening, an inbound message, or the socket closing. */
  addEventListener(type: 'open' | 'message' | 'close', listener: (event: MessageLike) => void): void;
}

/**
 * A `Transport` backed by a single `WebSocketLike`. Outbound messages are
 * serialized with `JSON.stringify` (which snapshots the message immutably at send
 * time — a sender mutating it afterward cannot reach the peer, so no clone is
 * needed) and buffered until the socket is OPEN so an early turn is never dropped.
 * Inbound text frames are parsed and queued; `receive()` drains that queue in
 * arrival order. Malformed or non-string frames are dropped at this system boundary
 * rather than throwing, so ingestion never crashes on a bad frame. It does not
 * validate message *shape* — a valid-JSON, wrong-shape frame is passed through;
 * the rooms server validates simulation inputs for resumable rooms.
 */
export class SocketTransport implements Transport {
  private readonly socket: WebSocketLike;
  /** Parsed inbound messages awaiting the next `receive()` drain. */
  private readonly inbox: NetMessage[] = [];
  /** Serialized outbound frames awaiting an OPEN socket to flush. */
  private readonly outbox: string[] = [];
  /** Set once the socket has opened — the client is connected and can be paired. */
  private opened = false;
  /** Set once this connection closes; the app may reconnect with a new adapter. */
  private closed = false;
  private closeReason: DisconnectReason | null = null;
  private readonly now: () => number;
  private measuring = false;
  private nextProbe = 0;
  private probeId = 0;
  private pendingProbe: { id: number; sentAt: number } | null = null;
  private smoothedRtt: number | null = null;
  private variation = 0;
  private delayMs = 0;

  constructor(socket: WebSocketLike, options: { now?: () => number } = {}) {
    this.socket = socket;
    this.now = options.now ?? (() => Date.now());
    socket.addEventListener('message', (event) => this.ingest(event.data));
    socket.addEventListener('open', () => {
      this.opened = true;
      this.flush();
    });
    socket.addEventListener('close', (event) => {
      this.closed = true;
      this.closeReason = event.code === 1001 ? 'server-restart'
        : event.code === 4001 ? 'peer-left'
        : event.code === 4002 ? 'connection-replaced' : 'connection-lost';
      this.pendingProbe = null;
    });
  }

  /** Serialize and send a message, buffering until the socket is OPEN. */
  send(message: NetMessage): void {
    this.outbox.push(JSON.stringify(message));
    this.flush();
  }

  /** Drain and return every message received since the last call, in arrival order. */
  receive(): NetMessage[] {
    this.probe();
    return this.inbox.splice(0, this.inbox.length);
  }

  /** Begin peer round-trip sampling after the match relay has started. */
  startLatencyMeasurement(): void {
    this.measuring = true;
  }

  /** Grow-only lookahead: peer RTT/2, observed jitter, and three scheduling ticks. */
  inputDelayFor(dt: number): number {
    return Math.max(ONLINE_INPUT_DELAY, Math.min(60, Math.ceil(this.delayMs / (dt * 1000))));
  }

  disconnectReason(): DisconnectReason | null {
    return this.closeReason;
  }

  private probe(): void {
    if (!this.measuring || this.socket.readyState !== SOCKET_OPEN || this.closed) return;
    const now = this.now();
    if (this.pendingProbe !== null && now - this.pendingProbe.sentAt < 5000) return;
    if (now < this.nextProbe) return;
    this.pendingProbe = { id: ++this.probeId, sentAt: now };
    this.nextProbe = now + 1000;
    this.socket.send(JSON.stringify({ kind: 'net-ping', id: this.probeId }));
  }

  /**
   * Whether the socket has opened. Reports "connected to the rooms server, waiting
   * to be paired" for the pre-match lobby. It is event-sourced (true only after an
   * `open` event fires, like {@link isClosed}), so a socket constructed already in
   * `readyState` OPEN that never fires `open` still reads `false`. The flag is
   * monotonic: it stays `true` after a later close (which {@link isClosed} reports).
   */
  isOpen(): boolean {
    return this.opened;
  }

  /** Whether this connection closed. Recovery creates a new socket and adapter. */
  isClosed(): boolean {
    return this.closed;
  }

  /** Flush every buffered frame once the socket is open. */
  private flush(): void {
    if (this.socket.readyState !== SOCKET_OPEN) return;
    for (const frame of this.outbox) this.socket.send(frame);
    this.outbox.length = 0;
  }

  /** Parse one inbound frame and queue it; drop anything that is not a JSON text frame. */
  private ingest(data: unknown): void {
    // Only text frames are handled synchronously: a binary frame arrives as a Blob
    // whose read is async, and awaiting mid-decode is the one way to reorder what
    // TCP delivered in order.
    if (typeof data !== 'string') return;
    let message: NetMessage;
    try {
      message = JSON.parse(data);
    } catch {
      return; // a malformed frame is dropped, never thrown — this is a system boundary
    }
    if (typeof message !== 'object' || message === null) return;
    const control = message as unknown as { kind?: string; id?: number };
    if (control.kind === 'net-ping' || control.kind === 'net-pong') {
      if (!Number.isSafeInteger(control.id) || control.id! < 0) return;
      if (control.kind === 'net-ping') {
        if (this.socket.readyState === SOCKET_OPEN) {
          this.socket.send(JSON.stringify({ kind: 'net-pong', id: control.id }));
        }
      } else if (this.pendingProbe !== null && this.pendingProbe.id === control.id) {
        const sample = this.now() - this.pendingProbe.sentAt;
        this.pendingProbe = null;
        if (sample < 0 || !Number.isFinite(sample)) return;
        if (this.smoothedRtt === null) this.smoothedRtt = sample;
        else {
          this.variation = 0.75 * this.variation + 0.25 * Math.abs(this.smoothedRtt - sample);
          this.smoothedRtt = 0.875 * this.smoothedRtt + 0.125 * sample;
        }
        // Samples travel through the opponent and back, including both relay legs.
        this.delayMs = Math.max(this.delayMs, this.smoothedRtt / 2 + 2 * this.variation + 50);
      }
      return;
    }
    this.inbox.push(message);
  }
}
