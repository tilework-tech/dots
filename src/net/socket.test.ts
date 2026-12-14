import { describe, expect, it } from 'vitest';
import type { TurnMessage } from './transport';
import { SocketTransport } from './socket';
import type { MessageLike, WebSocketLike } from './socket';

/** WHATWG WebSocket readyState values used by the mock. */
const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 3;

/**
 * A recording mock socket: it satisfies the adapter's minimal `WebSocketLike`,
 * captures every outbound frame in `sent`, and lets a test synchronously deliver
 * an inbound frame (`emit`) or fire the open transition (`open`) — so the transport
 * is exercised with no real WebSocket and no browser.
 */
class MockSocket implements WebSocketLike {
  readyState: number;
  readonly sent: string[] = [];
  private readonly openListeners: Array<(event: MessageLike) => void> = [];
  private readonly messageListeners: Array<(event: MessageLike) => void> = [];
  private readonly closeListeners: Array<(event: MessageLike) => void> = [];

  constructor(readyState: number = OPEN) {
    this.readyState = readyState;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  addEventListener(type: 'open' | 'message' | 'close', listener: (event: MessageLike) => void): void {
    if (type === 'open') this.openListeners.push(listener);
    else if (type === 'close') this.closeListeners.push(listener);
    else this.messageListeners.push(listener);
  }

  /** Test-only: deliver an inbound frame synchronously to every message listener. */
  emit(data: unknown): void {
    for (const listener of this.messageListeners) listener({ data });
  }

  /** Test-only: transition to OPEN and fire the open event. */
  open(): void {
    this.readyState = OPEN;
    for (const listener of this.openListeners) listener({ data: undefined });
  }

  /** Test-only: transition to CLOSED and fire the close event. */
  emitClose(code?: number, reason?: string): void {
    this.readyState = CLOSED;
    for (const listener of this.closeListeners) listener({ data: undefined, code, reason });
  }
}

/** A turn wire message carrying one player's (here empty) orders for a tick. */
function turn(tick: number, player: 'A' | 'B'): TurnMessage {
  return { kind: 'turn', command: { tick, player, orders: [] } };
}

describe('SocketTransport', () => {
  it('serializes an outbound message as a JSON text frame on the socket', () => {
    const socket = new MockSocket(OPEN);
    const transport = new SocketTransport(socket);

    transport.send(turn(2, 'A'));

    expect(socket.sent).toHaveLength(1);
    expect(JSON.parse(socket.sent[0]!)).toEqual(turn(2, 'A'));
  });

  it('buffers sends issued before the socket opens, then flushes them in order once open', () => {
    const socket = new MockSocket(CONNECTING);
    const transport = new SocketTransport(socket);

    transport.send(turn(2, 'A'));
    transport.send(turn(3, 'A'));
    // Nothing may cross the wire while the socket is still connecting.
    expect(socket.sent).toEqual([]);

    socket.open();
    // Both buffered frames flush, in the order they were sent — no turn is lost.
    expect(socket.sent.map((f) => JSON.parse(f).command.tick)).toEqual([2, 3]);

    // A later send goes out immediately, and the already-flushed frames are not re-sent.
    transport.send(turn(4, 'A'));
    expect(socket.sent.map((f) => JSON.parse(f).command.tick)).toEqual([2, 3, 4]);
  });

  it('drains an inbound frame through receive() exactly once', () => {
    const socket = new MockSocket(OPEN);
    const transport = new SocketTransport(socket);

    socket.emit(JSON.stringify(turn(5, 'B')));

    const received = transport.receive();
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(turn(5, 'B'));
    // The queue is now empty — a second drain returns nothing.
    expect(transport.receive()).toEqual([]);
  });

  it('preserves arrival order across multiple inbound frames', () => {
    const socket = new MockSocket(OPEN);
    const transport = new SocketTransport(socket);

    socket.emit(JSON.stringify(turn(1, 'B')));
    socket.emit(JSON.stringify(turn(2, 'B')));
    socket.emit(JSON.stringify(turn(3, 'B')));

    const ticks = transport.receive().map((m) => (m.kind === 'turn' ? m.command.tick : -1));
    expect(ticks).toEqual([1, 2, 3]);
  });

  it('drops a malformed or non-string inbound frame without breaking the receive loop', () => {
    const socket = new MockSocket(OPEN);
    const transport = new SocketTransport(socket);

    socket.emit('{ not valid json'); // a malformed text frame
    socket.emit({ payload: 'not a string' }); // a non-string (binary/Blob-like) frame
    socket.emit(JSON.stringify(turn(9, 'A'))); // a valid frame still arrives afterward

    const received = transport.receive();
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(turn(9, 'A'));
  });

  it('serializes eagerly at send time, so mutating a buffered message before it flushes cannot change it', () => {
    // The socket is still connecting, so the send is buffered. If the transport
    // serialized lazily at flush time, mutating the message before open would leak
    // into the wire; serializing eagerly at send captures the value at that instant.
    const socket = new MockSocket(CONNECTING);
    const transport = new SocketTransport(socket);
    const message = turn(2, 'A');

    transport.send(message);
    message.command.tick = 999; // mutate the caller's object before the socket opens
    socket.open(); // now the buffered frame flushes

    expect(socket.sent).toHaveLength(1);
    expect(JSON.parse(socket.sent[0]!).command.tick).toBe(2);
  });

  it('flips from open to closed when the socket fires a close event', () => {
    const socket = new MockSocket(OPEN);
    const transport = new SocketTransport(socket);

    // Live before the disconnect...
    expect(transport.isClosed()).toBe(false);

    socket.emitClose();

    // ...and reports closed once the peer is gone.
    expect(transport.isClosed()).toBe(true);
  });

  it('still drains an already-received frame after the socket closes', () => {
    const socket = new MockSocket(OPEN);
    const transport = new SocketTransport(socket);

    socket.emit(JSON.stringify(turn(7, 'B')));
    socket.emitClose();

    // A frame that arrived before the disconnect is still drained afterward —
    // the app keeps draining a closed transport so buffered final turns are not
    // lost (the close only stops the sim once those turns run out).
    expect(transport.receive()).toEqual([turn(7, 'B')]);
  });

  it('flips from not-open to open when the socket fires an open event', () => {
    const socket = new MockSocket(CONNECTING);
    const transport = new SocketTransport(socket);

    // Still connecting to the rooms server — the pre-match UI shows "connecting".
    expect(transport.isOpen()).toBe(false);

    socket.open();

    // Connected and waiting to be paired — the pre-match UI shows "waiting".
    expect(transport.isOpen()).toBe(true);
  });

  it('reports open from the open event, not merely a readyState of OPEN', () => {
    // A socket whose readyState is already OPEN but that never fired an `open`
    // event is not reported open: isOpen() tracks the event edge (like
    // isClosed()), so the flag is race-free with the app's per-frame polling.
    const socket = new MockSocket(OPEN);
    const transport = new SocketTransport(socket);

    expect(transport.isOpen()).toBe(false);
  });

  it('keeps isOpen() true after a later close, while isClosed() becomes true', () => {
    const socket = new MockSocket(CONNECTING);
    const transport = new SocketTransport(socket);

    socket.open();
    socket.emitClose();

    // Both flags are monotonic: the socket did open, and it is now also closed —
    // the pre-match phase mapping lets "closed" take precedence over "opened".
    expect(transport.isOpen()).toBe(true);
    expect(transport.isClosed()).toBe(true);
  });
});


describe('online latency and disconnects', () => {
  it('measures only matched peer echoes, smooths jitter, and caps extreme input latency', () => {
    let now = 0;
    const socket = new MockSocket();
    const transport = new SocketTransport(socket, { now: () => now });
    transport.startLatencyMeasurement();
    const sample = (rtt: number) => {
      transport.receive();
      const ping = JSON.parse(socket.sent.at(-1)!);
      now += rtt;
      socket.emit(JSON.stringify({ kind: 'net-pong', id: ping.id }));
      now += 1000;
    };
    sample(160);
    const stable = transport.inputDelayFor(1 / 60);
    expect(stable).toBeGreaterThanOrEqual(8);
    expect(stable).toBeLessThanOrEqual(10);
    sample(170); sample(150);
    expect(transport.inputDelayFor(1 / 60)).toBeLessThanOrEqual(12);
    socket.emit(JSON.stringify({ kind: 'net-pong', id: -5 }));
    expect(transport.receive()).toEqual([]);
    sample(400);
    expect(transport.inputDelayFor(1 / 60)).toBeGreaterThan(stable);
    const increased = transport.inputDelayFor(1 / 60);
    socket.emit(JSON.stringify({ kind: 'net-pong', id: -5 }));
    expect(transport.inputDelayFor(1 / 60)).toBe(increased);
    sample(4000);
    expect(transport.inputDelayFor(1 / 60)).toBe(60);
  });

  it('echoes peer timing probes immediately without leaking them into simulation input', () => {
    const socket = new MockSocket();
    const transport = new SocketTransport(socket);
    socket.emit(JSON.stringify({ kind: 'net-ping', id: 42 }));
    expect(JSON.parse(socket.sent[0]!)).toEqual({ kind: 'net-pong', id: 42 });
    expect(transport.receive()).toEqual([]);
  });

  it.each([
    [1001, 'server shutting down', 'server-restart'],
    [4001, 'opponent disconnected', 'peer-left'],
    [4002, 'connection replaced', 'connection-replaced'],
    [1006, '', 'connection-lost'],
  ])('distinguishes close code %i from other causes', (code, reason, expected) => {
    const socket = new MockSocket();
    const transport = new SocketTransport(socket);
    socket.emitClose(code, reason);
    expect(transport.disconnectReason()).toBe(expected);
  });
});
