import { createMatchSimulation, matchFog } from '../app/match';
import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import { Simulation } from '../core/simulation';
import { vec } from '../core/vec2';
import type { MoveOrder } from '../input/order';
import { LockstepSession, NetClient, SocketTransport } from '../net/index';
import type { MessageLike, StartMessage, WebSocketLike } from '../net/index';
import { LOG_VERSION, MatchLogger, serializeEvents } from '../logging/index';
import type { LogEvent } from '../logging/events';
import { parseReplay, runReplay } from '../replay/index';
import { SOLO_MODES } from '../menu/menu';
import { DEFAULT_TUNING } from '../core/index';
import { RoomManager } from './index';
import type { Connection } from './index';

const DT = 1 / 60;

/** An order that sends every living dot of a team to a world destination. */
function moveAll(team: 'A' | 'B', destination: { x: number; y: number }): MoveOrder {
  return { owner: team, selection: { kind: 'all' }, path: [destination] };
}

/**
 * A recording mock connection: it satisfies the room manager's minimal
 * `Connection` port, captures every frame the server sends in `sent`, tracks
 * whether the server closed it, and lets a test synchronously deliver an inbound
 * frame (`emit`) or simulate the peer disconnecting (`drop`) — so the manager is
 * exercised with no real socket and no `ws`.
 */
class MockConnection implements Connection {
  readonly sent: string[] = [];
  private readonly messageListeners: Array<(data: string) => void> = [];
  private readonly closeListeners: Array<() => void> = [];
  private isClosed = false;

  /** Whether this connection has been closed (by the server or a drop). */
  get closed(): boolean {
    return this.isClosed;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.markClosed();
  }

  onMessage(listener: (data: string) => void): void {
    this.messageListeners.push(listener);
  }

  onClose(listener: () => void): void {
    this.closeListeners.push(listener);
  }

  /** Test-only: deliver an inbound frame from this peer to every message listener. */
  emit(data: string): void {
    for (const listener of this.messageListeners) listener(data);
  }

  /** Test-only: simulate this peer disconnecting from its own side. */
  drop(): void {
    this.markClosed();
  }

  /** Fire the close listeners exactly once, mirroring a socket's single 'close'. */
  private markClosed(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    for (const listener of this.closeListeners) listener();
  }
}

/** Every frame the server sent this connection, parsed from JSON. */
function frames(conn: MockConnection): Array<{ kind?: string; [k: string]: unknown }> {
  return conn.sent.map((f) => JSON.parse(f) as { kind?: string });
}

/** The one frame of a given kind the server sent this connection, or undefined. */
function frameOf(conn: MockConnection, kind: string): { kind?: string; [k: string]: unknown } | undefined {
  return frames(conn).find((m) => m.kind === kind);
}

/** True when the server sent this connection a frame of the given kind. */
function received(conn: MockConnection, kind: string): boolean {
  return frameOf(conn, kind) !== undefined;
}

/** The match-start frame a peer received once the host began. */
function startOf(conn: MockConnection): StartMessage {
  return frameOf(conn, 'start') as unknown as StartMessage;
}

/** Deliver a control frame from a client to the server. */
function send(conn: MockConnection, message: object): void {
  conn.emit(JSON.stringify(message));
}

/** Host a fresh room and return its minted code. */
function host(rooms: RoomManager): { conn: MockConnection; code: string } {
  const conn = new MockConnection();
  rooms.connect(conn);
  send(conn, { kind: 'create' });
  const code = frameOf(conn, 'created')!.code as string;
  return { conn, code };
}

/**
 * A controllable scheduler for the room manager's idle reaper: it records each
 * scheduled callback and fires those whose delay has elapsed when the test advances
 * time — so idle-timeout behaviour is exercised deterministically, with no real
 * timers.
 */
function makeClock(): { setTimer: (fn: () => void, ms: number) => () => void; advance: (ms: number) => void } {
  const tasks: Array<{ at: number; fn: () => void; live: boolean }> = [];
  let now = 0;
  return {
    setTimer: (fn, ms) => {
      const task = { at: now + ms, fn, live: true };
      tasks.push(task);
      return () => {
        task.live = false;
      };
    },
    advance: (ms) => {
      now += ms;
      for (const task of tasks) {
        if (task.live && task.at <= now) {
          task.live = false;
          task.fn();
        }
      }
    },
  };
}

/**
 * A connected client/server socket pair modelling the two ends of one real
 * WebSocket connection: what the client `send`s arrives as an inbound frame on
 * the server-side `Connection`, and what the server sends arrives as a `message`
 * event on the client-side `WebSocketLike`. Lets the full stack (RoomManager +
 * SocketTransport + NetClient) run end-to-end with no real socket.
 */
function createConnectedPair(): { clientSocket: WebSocketLike; serverConn: Connection } {
  const clientMessageListeners: Array<(event: MessageLike) => void> = [];
  const serverMessageListeners: Array<(data: string) => void> = [];
  const serverCloseListeners: Array<() => void> = [];

  const clientSocket: WebSocketLike = {
    readyState: 1, // OPEN
    send: (data: string) => {
      for (const listener of serverMessageListeners) listener(data);
    },
    addEventListener: (type, listener) => {
      if (type === 'message') clientMessageListeners.push(listener);
    },
  };
  const serverConn: Connection = {
    send: (data: string) => {
      for (const listener of clientMessageListeners) listener({ data });
    },
    close: () => {
      for (const listener of serverCloseListeners) listener();
    },
    onMessage: (listener) => {
      serverMessageListeners.push(listener);
    },
    onClose: (listener) => {
      serverCloseListeners.push(listener);
    },
  };
  return { clientSocket, serverConn };
}

describe('RoomManager', () => {
  it('mints a shareable code for a host and starts no match yet', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const conn = new MockConnection();

    rooms.connect(conn);
    send(conn, { kind: 'create' });

    expect(frameOf(conn, 'created')!.code).toBe('ABCD');
    expect(received(conn, 'start')).toBe(false);
  });

  it('admits a second player who joins by code and tells the host, without starting the match', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);
    const guest = new MockConnection();

    rooms.connect(guest);
    send(guest, { kind: 'join', code });

    expect(received(guest, 'joined')).toBe(true);
    expect(received(hostConn, 'peer-joined')).toBe(true);
    // Joining fills the room but does not start play — the host must press begin.
    expect(received(guest, 'start')).toBe(false);
    expect(received(hostConn, 'start')).toBe(false);
  });

  it('starts the match for both peers when the host begins, sharing seed and tuning with distinct participant ids', () => {
    const tuning = { ...DEFAULT_TUNING, armySize: 12, timeLimit: 300 };
    const rooms = new RoomManager({ tuning, nextSeed: () => 12345, nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });

    send(hostConn, { kind: 'begin' });

    const startA = startOf(hostConn);
    const startB = startOf(guest);
    expect(startA.kind).toBe('start');
    expect(startB.kind).toBe('start');
    expect(startA.def.seed).toBe(12345);
    expect(startB.def.seed).toBe(12345);
    // The fixed map plays with the default villages on top of the room's tuning.
    const { villages, ...rest } = startA.def.tuning;
    expect(rest).toEqual(tuning);
    expect(villages?.sites.length).toBe(4);
    expect(startB.def.tuning).toEqual(startA.def.tuning);
    // The host is participant A, the joiner participant B (deterministic assignment).
    expect(startA.participantId).toBe('A');
    expect(startB.participantId).toBe('B');
  });

  it('rejects a join for a code that was never created', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const guest = new MockConnection();

    rooms.connect(guest);
    send(guest, { kind: 'join', code: 'ZZZZ' });

    expect(frameOf(guest, 'error')!.reason).toBe('not-found');
    expect(received(guest, 'start')).toBe(false);
    expect(guest.closed).toBe(false);
  });

  it('rejects a join to a room that already has two players', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });
    const third = new MockConnection();

    rooms.connect(third);
    send(third, { kind: 'join', code });

    expect(frameOf(third, 'error')!.reason).toBe('full');
    // The existing pair is undisturbed by the rejected third player.
    expect(hostConn.closed).toBe(false);
    expect(guest.closed).toBe(false);
  });

  it('rejects a join to a match that has already begun', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });
    send(hostConn, { kind: 'begin' });
    const late = new MockConnection();

    rooms.connect(late);
    send(late, { kind: 'join', code });

    expect(frameOf(late, 'error')!.reason).toBe('started');
    expect(received(late, 'start')).toBe(false);
    // The running pair is undisturbed by the rejected latecomer.
    expect(hostConn.closed).toBe(false);
    expect(guest.closed).toBe(false);
  });

  it('treats a begin before an opponent joins as a harmless no-op, leaving the room usable', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);

    send(hostConn, { kind: 'begin' });

    expect(received(hostConn, 'start')).toBe(false);
    expect(received(hostConn, 'error')).toBe(false);

    // The premature begin did not poison the room: a real join then begin still starts.
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });
    send(hostConn, { kind: 'begin' });
    expect(received(hostConn, 'start')).toBe(true);
    expect(received(guest, 'start')).toBe(true);
  });

  it('does not let the joining player start the match', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });

    send(guest, { kind: 'begin' });

    expect(received(guest, 'start')).toBe(false);
    expect(received(hostConn, 'start')).toBe(false);
  });

  it('joins are case-insensitive so a link typed in any case still reaches the room', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn } = host(rooms);
    const guest = new MockConnection();

    rooms.connect(guest);
    send(guest, { kind: 'join', code: 'abcd' });

    expect(received(guest, 'joined')).toBe(true);
    expect(received(hostConn, 'peer-joined')).toBe(true);
  });

  it('gives concurrently created rooms distinct codes even when the generator repeats one', () => {
    const codes = ['AAAA', 'AAAA', 'BBBB'];
    let i = 0;
    const rooms = new RoomManager({ nextCode: () => codes[i++]! });
    const host1 = host(rooms);
    const host2 = host(rooms);

    expect(host1.code).toBe('AAAA');
    expect(host2.code).toBe('BBBB');

    // A join addressed to the second room reaches only its host.
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code: 'BBBB' });
    expect(received(host2.conn, 'peer-joined')).toBe(true);
    expect(received(host1.conn, 'peer-joined')).toBe(false);
  });

  it('refuses a create rather than crashing when the code space is exhausted', () => {
    // A generator that only ever offers one code: the second room can never be minted.
    const rooms = new RoomManager({ nextCode: () => 'AAAA' });
    const first = new MockConnection();
    rooms.connect(first);
    send(first, { kind: 'create' });
    expect(frameOf(first, 'created')!.code).toBe('AAAA');

    const second = new MockConnection();
    rooms.connect(second);
    send(second, { kind: 'create' });

    // No free code is available; the manager closes that one connection instead of
    // throwing (which, inside the socket message handler, would take the server down).
    expect(received(second, 'created')).toBe(false);
    expect(second.closed).toBe(true);
  });

  it('relays a frame verbatim between the two peers once the match has begun, never echoing to the sender', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });
    send(hostConn, { kind: 'begin' });

    hostConn.emit('from-host');
    guest.emit('from-guest');

    expect(guest.sent).toContain('from-host');
    expect(hostConn.sent).not.toContain('from-host');
    expect(hostConn.sent).toContain('from-guest');
    expect(guest.sent).not.toContain('from-guest');
  });

  it('does not relay data frames before the match has begun', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });

    // Before begin there is no live relay: a stray data frame is not forwarded.
    guest.emit('early-from-guest');
    hostConn.emit('early-from-host');

    expect(hostConn.sent).not.toContain('early-from-guest');
    expect(guest.sent).not.toContain('early-from-host');
  });

  it('ignores malformed or unknown control frames without crashing', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const stray = new MockConnection();
    rooms.connect(stray);

    expect(() => stray.emit('not-json{')).not.toThrow();
    expect(() => send(stray, { kind: 'bogus' })).not.toThrow();
    expect(stray.sent).toEqual([]);
  });

  it('mints a usable code with its default generator when none is injected', () => {
    const rooms = new RoomManager();
    const hostConn = new MockConnection();
    rooms.connect(hostConn);
    send(hostConn, { kind: 'create' });
    const code = frameOf(hostConn, 'created')!.code as string;

    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });

    expect(received(guest, 'joined')).toBe(true);
    expect(received(hostConn, 'peer-joined')).toBe(true);
  });

  it('runs concurrent rooms independently, never crossing frames between them', () => {
    const codes = ['AAAA', 'BBBB'];
    let i = 0;
    const rooms = new RoomManager({ nextCode: () => codes[i++]! });

    const h1 = host(rooms);
    const g1 = new MockConnection();
    rooms.connect(g1);
    send(g1, { kind: 'join', code: 'AAAA' });
    send(h1.conn, { kind: 'begin' });

    const h2 = host(rooms);
    const g2 = new MockConnection();
    rooms.connect(g2);
    send(g2, { kind: 'join', code: 'BBBB' });
    send(h2.conn, { kind: 'begin' });

    h1.conn.emit('room-1-frame');
    h2.conn.emit('room-2-frame');

    expect(g1.sent).toContain('room-1-frame');
    expect(g2.sent).not.toContain('room-1-frame');
    expect(g2.sent).toContain('room-2-frame');
    expect(g1.sent).not.toContain('room-2-frame');
  });

  it('destroys the room when the host leaves before the match begins, so the code no longer joins', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });

    hostConn.drop();

    // The abandoned joiner is closed with the room.
    expect(guest.closed).toBe(true);
    // The code is gone: a fresh joiner is rejected.
    const later = new MockConnection();
    rooms.connect(later);
    send(later, { kind: 'join', code });
    expect(frameOf(later, 'error')!.reason).toBe('not-found');
  });

  it('frees the code when a lone host disconnects before anyone joins', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);

    hostConn.drop();

    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });
    expect(frameOf(guest, 'error')!.reason).toBe('not-found');
  });

  it('reverts to waiting when the joiner leaves before the match begins, keeping the room joinable', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);
    const first = new MockConnection();
    rooms.connect(first);
    send(first, { kind: 'join', code });

    first.drop();

    expect(received(hostConn, 'peer-left')).toBe(true);
    // A new player can still take the vacated slot.
    const second = new MockConnection();
    rooms.connect(second);
    send(second, { kind: 'join', code });
    expect(received(second, 'joined')).toBe(true);
  });

  it('closes the remaining peer when one disconnects after the match has begun', () => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });
    send(hostConn, { kind: 'begin' });

    hostConn.drop();

    expect(guest.closed).toBe(true);
  });

  it('reaps a room that is created but never begun after the idle timeout, freeing its code', () => {
    const clock = makeClock();
    const rooms = new RoomManager({ nextCode: () => 'ABCD', idleTimeoutMs: 1000, setTimer: clock.setTimer });
    const { conn: hostConn, code } = host(rooms);

    clock.advance(999);
    expect(hostConn.closed).toBe(false); // not reaped before the window elapses

    clock.advance(1);

    expect(hostConn.closed).toBe(true);
    const later = new MockConnection();
    rooms.connect(later);
    send(later, { kind: 'join', code });
    expect(frameOf(later, 'error')!.reason).toBe('not-found');
  });

  it('reaps a full room that never begins, closing both players', () => {
    const clock = makeClock();
    const rooms = new RoomManager({ nextCode: () => 'ABCD', idleTimeoutMs: 1000, setTimer: clock.setTimer });
    const { conn: hostConn, code } = host(rooms);
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });

    clock.advance(1000);

    expect(hostConn.closed).toBe(true);
    expect(guest.closed).toBe(true);
  });

  it('does not reap a room once its match has begun', () => {
    const clock = makeClock();
    const rooms = new RoomManager({ nextCode: () => 'ABCD', idleTimeoutMs: 1000, setTimer: clock.setTimer });
    const { conn: hostConn, code } = host(rooms);
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code });
    send(hostConn, { kind: 'begin' });

    clock.advance(10_000);

    // The match survives the idle window: the relay still carries a frame.
    hostConn.emit('still-playing');
    expect(guest.sent).toContain('still-playing');
    expect(guest.closed).toBe(false);
  });

  it('keeps two peers bit-identical while their turns cross a real socket stack through the relay', () => {
    /** An identical starting clash: two A dots and two B dots closing on each other. */
    function build(): Simulation {
      const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1 });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(10, 0) }));
      sim.addDot(createDot({ id: 2, side: 'A', pos: vec(0, 2), target: vec(10, 0) }));
      sim.addDot(createDot({ id: 3, side: 'B', pos: vec(10, 0), target: vec(0, 0) }));
      sim.addDot(createDot({ id: 4, side: 'B', pos: vec(10, 2), target: vec(0, 0) }));
      return sim;
    }

    const rooms = new RoomManager({ nextSeed: () => 777, nextCode: () => 'RM' });
    const a = createConnectedPair();
    const b = createConnectedPair();
    const transportA = new SocketTransport(a.clientSocket);
    const transportB = new SocketTransport(b.clientSocket);

    // Drive the create / join / begin handshake over the real socket pair.
    rooms.connect(a.serverConn);
    a.clientSocket.send(JSON.stringify({ kind: 'create' }));
    rooms.connect(b.serverConn);
    b.clientSocket.send(JSON.stringify({ kind: 'join', code: 'RM' }));
    a.clientSocket.send(JSON.stringify({ kind: 'begin' }));

    const clientA = new NetClient(new LockstepSession({ localPlayer: 'A', inputDelay: 2 }), transportA);
    const clientB = new NetClient(new LockstepSession({ localPlayer: 'B', inputDelay: 2 }), transportB);
    const simA = build();
    const simB = build();

    const ROUNDS = 90;
    for (let r = 0; r < ROUNDS; r++) {
      if (r === 10) clientA.queueOrder(moveAll('A', vec(10, 10)));
      if (r === 20) clientB.queueOrder(moveAll('B', vec(0, -10)));
      clientA.runFrame(simA, DT, 1);
      clientB.runFrame(simB, DT, 1);
    }

    // The two simulations, driven only by turns that crossed the relay, are bit-identical.
    expect(simA.dots.map((d) => d.id)).toEqual(simB.dots.map((d) => d.id));
    for (const dotA of simA.dots) {
      const dotB = simB.dots.find((d) => d.id === dotA.id)!;
      expect(dotA.pos.x).toBe(dotB.pos.x);
      expect(dotA.pos.y).toBe(dotB.pos.y);
      expect(dotA.vel.x).toBe(dotB.vel.x);
      expect(dotA.vel.y).toBe(dotB.vel.y);
      expect(dotA.hp).toBe(dotB.hp);
      expect(dotA.target).toEqual(dotB.target);
    }

    // Non-triviality guard, both directions: A's order reached peer B and B's order
    // reached peer A over the relay (a one-directional relay would fail one of these).
    const aOnB = simB.dots.filter((d) => d.side === 'A');
    expect(aOnB.length).toBeGreaterThan(0);
    expect(
      aOnB.every((d) => d.target !== null && Math.abs(d.target.x - 10) <= 3 && Math.abs(d.target.y - 10) <= 3),
    ).toBe(true);
    const bOnA = simA.dots.filter((d) => d.side === 'B');
    expect(bOnA.length).toBeGreaterThan(0);
    expect(
      bOnA.every((d) => d.target !== null && Math.abs(d.target.x - 0) <= 3 && Math.abs(d.target.y - -10) <= 3),
    ).toBe(true);
  });
});


describe('online skirmishes', () => {
  function finalState(sim: Simulation) {
    return {
      status: sim.getMatchStatus(), result: sim.getMatchResult(), dots: sim.dots,
      points: sim.capturePoints, villages: sim.villages, flags: sim.flags, payloads: sim.payloads,
      pools: sim.getSides().map(side => sim.getPool(side)),
    };
  }

  it.each(SOLO_MODES)('finishes %s identically on both seats and in the replay', modeId => {
    const rooms = new RoomManager({
      nextCode: () => 'ABCD', nextSeed: () => 17,
      tuning: { ...DEFAULT_TUNING, armySize: 6, timeLimit: 2 },
    });
    const log: LogEvent[] = [];
    const logger = new MatchLogger(event => log.push(event));
    function seat() {
      const { clientSocket, serverConn } = createConnectedPair();
      const transport = new SocketTransport(clientSocket);
      rooms.connect(serverConn);
      return {
        send: (frame: object) => clientSocket.send(JSON.stringify(frame)),
        start() {
          const start = transport.receive().find(m => m.kind === 'start')!;
          const { def, participantId, inputDelay, confirmation } = start;
          expect(def.modeId).toBe(modeId);
          const { sim } = createMatchSimulation(def);
          const session = new LockstepSession({
            localPlayer: participantId, inputDelay, requireConfirmation: confirmation,
            onTurnApplied: participantId === 'A' ? (t, p, o, g) => logger.order(t, p, o, g) : undefined,
          });
          return { def, session, sim, client: new NetClient(session, transport) };
        },
      };
    }
    const host = seat(), guest = seat();
    host.send({ kind: 'create', protocol: 3, token: 'aaaaaaaa-aaaaaaaa', modeId });
    guest.send({ kind: 'join', protocol: 3, token: 'bbbbbbbb-bbbbbbbb', code: 'ABCD' });
    host.send({ kind: 'begin' });
    const a = host.start(), b = guest.start();
    logger.runStart({ runId: 'online', mode: 'online', difficulty: null, localTeam: 'A',
      version: LOG_VERSION, wallClock: 0, matchDef: a.def });
    let round = 0;
    for (let tick = 0; tick < 4200 && !a.sim.getMatchResult(); tick++) {
      const current = a.sim.getMatchStatus().assault?.round ?? 1;
      if (round !== current) {
        round = current;
        const leg = a.sim.getMatchStatus().assault;
        if (leg) {
          expect(leg.setupTicks).toBe(1800);
          expect(finalState(b.sim)).toEqual(finalState(a.sim));
        }
        a.client.queueOrder(moveAll('A', vec(leg ? (round === 1 ? 300 : 20) : 140, 95)));
        b.client.queueOrder(moveAll('B', vec(leg ? (round === 1 ? 20 : 300) : 180, 105)));
      }
      a.client.runFrame(a.sim, DT, 1);
      b.client.runFrame(b.sim, DT, 1);
      const leg = a.sim.getMatchStatus().assault;
      if (leg?.setupTicks === 1 || leg?.setupTicks === 0 && a.sim.getMatchStatus().timers[0]?.remainingTicks === 120) {
        expect(finalState(b.sim)).toEqual(finalState(a.sim));
        const x = a.def.ruleset!.assault!.barrierX!;
        for (const d of a.sim.dots) {
          expect(d.side === leg.attacker ? d.pos.x + d.radius <= x : d.pos.x - d.radius >= x).toBe(true);
          expect(d.hp).toBe(d.maxHp);
        }
        const grid = a.sim.navGridFor('A')!;
        expect(grid.componentAt(a.sim.getSpawn('A')) === grid.componentAt(a.sim.getSpawn('B'))).toBe(leg.setupTicks === 0);
      }
    }
    expect(a.sim.getMatchResult()).not.toBeNull();
    expect(b.session.currentTick).toBe(a.session.currentTick);
    expect(finalState(b.sim)).toEqual(finalState(a.sim));
    const replay = parseReplay(serializeEvents(log));
    expect([...replay.ordersByTick.values()].flat().map(o => o.player)).toEqual(
      modeId === 'attack-defend' || modeId === 'escort' ? ['A', 'B', 'A', 'B'] : ['A', 'B'],
    );
    const played = runReplay(replay, { maxTicks: a.session.currentTick });
    expect(played.ticks).toBe(a.session.currentTick);
    expect(finalState(played.sim)).toEqual(finalState(a.sim));
  });
});

describe('ended room recovery', () => {
  it.each(['host', 'guest'])('tells both peers the match ended when the %s reloads', leaver => {
    const rooms = new RoomManager({ nextCode: () => 'ABCD' });
    const { conn: hostConn, code } = host(rooms);
    const guest = new MockConnection(); rooms.connect(guest);
    send(guest, { kind: 'join', code }); send(hostConn, { kind: 'begin' });
    (leaver === 'host' ? hostConn : guest).drop();
    const survivor = leaver === 'host' ? guest : hostConn;
    expect(frameOf(survivor, 'ended')?.reason).toBe('peer-left');
    const returning = new MockConnection(); rooms.connect(returning);
    send(returning, { kind: 'join', code: code.toLowerCase() });
    expect(frameOf(returning, 'ended')?.reason).toBe('peer-left');
    expect(received(returning, 'error')).toBe(false);
  });

  it('expires ended-room records and reserves their codes until expiry', () => {
    const clock = makeClock();
    let nextCode = 'ABCD';
    const rooms = new RoomManager({ nextCode: () => nextCode, setTimer: clock.setTimer });
    const { conn, code } = host(rooms);
    const guest = new MockConnection(); rooms.connect(guest);
    send(guest, { kind: 'join', code }); send(conn, { kind: 'begin' }); guest.drop();
    nextCode = 'ABCD';
    const blocked = new MockConnection(); rooms.connect(blocked); send(blocked, { kind: 'create' });
    expect(blocked.closed).toBe(true);
    clock.advance(5 * 60_000);
    const returning = new MockConnection(); rooms.connect(returning);
    send(returning, { kind: 'join', code });
    expect(frameOf(returning, 'error')?.reason).toBe('not-found');
    const reopened = host(rooms);
    expect(reopened.code).toBe('ABCD');
  });
});

describe('RoomManager reinforcements setting', () => {
  function room(reinforcements?: unknown) {
    const rooms = new RoomManager({ nextSeed: () => 12345, nextCode: () => 'ABCD' });
    const hostConn = new MockConnection();
    rooms.connect(hostConn);
    send(hostConn, reinforcements === undefined ? { kind: 'create' } : { kind: 'create', reinforcements });
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code: 'ABCD' });
    return { hostConn, guest };
  }

  it('echoes the host\'s choice, shows it to the joiner before the start, and stamps it into both peers\' match', () => {
    const { hostConn, guest } = room('unlimited');
    expect(frameOf(hostConn, 'created')!.reinforcements).toBe('unlimited');
    expect(frameOf(guest, 'joined')!.reinforcements).toBe('unlimited');
    send(hostConn, { kind: 'begin' });
    for (const peer of [hostConn, guest]) {
      expect(startOf(peer).def.tuning.unlimitedReinforcements).toBe(true);
    }
    expect(startOf(hostConn).def).toEqual(startOf(guest).def);
  });

  it('plays a numbered choice at that pool for both sides', () => {
    const { hostConn, guest } = room(250);
    send(hostConn, { kind: 'begin' });
    expect(startOf(guest).def.tuning.reinforcementPool).toBe(250);
    expect(startOf(guest).def.tuning.unlimitedReinforcements).toBeUndefined();
  });

  it('keeps the server\'s skirmish default of 100 for a client that names no choice or an unknown one', () => {
    for (const value of [undefined, 'lots', 1_000_000]) {
      const { hostConn, guest } = room(value);
      expect(frameOf(guest, 'joined')!.reinforcements).toBeUndefined();
      send(hostConn, { kind: 'begin' });
      expect(startOf(guest).def.tuning.reinforcementPool).toBe(100);
      expect(startOf(guest).def.tuning.unlimitedReinforcements).toBeUndefined();
    }
  });
});

describe('RoomManager map and fog setting', () => {
  function room(setup: Record<string, unknown>) {
    const rooms = new RoomManager({ nextSeed: () => 12345, nextCode: () => 'ABCD' });
    const hostConn = new MockConnection();
    rooms.connect(hostConn);
    send(hostConn, { kind: 'create', ...setup });
    const guest = new MockConnection();
    rooms.connect(guest);
    send(guest, { kind: 'join', code: 'ABCD' });
    return { hostConn, guest };
  }

  it.each([{}, { map: { seed: 17 } }])('starts both peers on the same two-leg Attack/Defend course %j', setup => {
    const { hostConn, guest } = room({ ...setup, modeId: 'attack-defend', villages: 0 });
    send(hostConn, { kind: 'begin' });
    const def = startOf(guest).def;
    expect(def).toEqual(startOf(hostConn).def);
    expect(matchFog(def)).toBe('map' in setup ? 'hidden' : 'known');
    expect(def.participants.every(p => p.kind === 'human')).toBe(true);
    for (const peer of [hostConn, guest]) {
      const { def, participantId } = startOf(peer);
      const { sim } = createMatchSimulation(def);
      expect(sim.getMatchStatus().assault?.attacker).toBe('A');
      expect(sim.getSpawn('B').x).toBeGreaterThan(230);
      for (const p of sim.capturePoints) p.owner = 'A';
      for (let i = 0; i <= def.ruleset!.assault!.setupTicks; i++) sim.step(DT);
      expect(sim.getMatchStatus().assault?.attacker).toBe('B');
      const army = sim.dots.filter(dot => dot.side === participantId);
      expect(army.length).toBeGreaterThan(0);
      expect(army.every(dot => participantId === 'A' ? dot.pos.x > 220 : dot.pos.x < 30)).toBe(true);
    }
  });

  it.each(['attack-defend', 'escort'])('%s sends every wave from its role edge on both peers and both legs', modeId => {
    const { hostConn, guest } = room({ modeId, villages: 2 });
    send(hostConn, { kind: 'begin' });
    const peers = [hostConn, guest].map(conn => {
      const { def, participantId } = startOf(conn);
      def.tuning.respawnDelay = .05;
      def.tuning.reinforcementPool = 5;
      def.ruleset!.assault!.setupTicks = 1;
      def.ruleset!.assault!.roundTicks = 20;
      const { sim, world } = createMatchSimulation(def);
      return { sim, world, session: new LockstepSession({ localPlayer: participantId }) };
    });
    const [a, b] = peers;
    function step() {
      for (const { sim, session } of peers) {
        for (const player of ['A', 'B']) session.receiveTurn({ tick: session.currentTick, player, orders: [] });
        session.advanceOne(sim, DT);
      }
      expect(b!.sim.dots).toEqual(a!.sim.dots);
      expect(b!.sim.getMatchStatus()).toEqual(a!.sim.getMatchStatus());
    }
    for (const attacker of ['A', 'B']) {
      step();
      for (const { sim, world } of peers) {
        for (const d of sim.dots) expect(d.side === attacker ? d.pos.x < 35 : d.pos.x > world.width * .7).toBe(true);
      }
      for (let wave = 0; wave < 2; wave++) {
        if (wave === 1 && modeId === 'escort') for (const { sim } of peers) sim.payloads[0]!.progress = 3600;
        const ids = new Set(a!.sim.dots.map(d => d.id));
        for (const { sim } of peers) {
          for (const side of ['A', 'B']) for (const d of sim.dots.filter(d => d.side === side).slice(0, 2)) d.hp = 0;
        }
        let count = 0;
        for (let t = 0; t < 5; t++) {
          step();
          for (const d of a!.sim.dots) {
            if (ids.has(d.id)) continue;
            ids.add(d.id);
            count++;
            const dest = d.waypoints.at(-1) ?? d.target!;
            expect(d.side === attacker ? d.pos.x < 0 : d.pos.x > a!.world.width).toBe(true);
            expect(d.side === attacker ? dest.x < 70 : dest.x > a!.world.width * .7).toBe(true);
          }
        }
        expect(count).toBe(4);
      }
      if (modeId === 'escort') {
        if (attacker === 'A') step();
        for (const { sim } of peers) sim.dots.find(d => d.side !== attacker)!.hp = 0;
        step();
        expect(a!.sim.getMatchStatus().assault!.results.at(-1)).toEqual({
          side: attacker, progress: a!.sim.payloads[0]!.progressTicks, ticks: attacker === 'A' ? 12 : 11,
        });
      } else {
        for (let i = 0; i < 10; i++) step();
      }
    }
    if (modeId === 'escort') {
      expect(a!.sim.getMatchResult()?.winner).toBe('B');
      expect(a!.sim.payloads[0]!.pos).toEqual(a!.sim.payloads[0]!.path.at(-1));
    }
  });

  it.each([undefined, 'mission', 'koth-satellites', 'unknown'])('defaults %s to Control Points', modeId => {
    const { hostConn, guest } = room({ modeId });
    send(hostConn, { kind: 'begin' });
    expect(startOf(guest).def.modeId).toBe('linear-cp');
  });

  it('plays the host\'s random map from its seed for both peers, with villages, under the host\'s fog', () => {
    const { hostConn, guest } = room({ map: { seed: 4821 }, fog: 'known' });
    expect(frameOf(hostConn, 'created')).toMatchObject({ map: { seed: 4821 }, fog: 'known' });
    expect(frameOf(guest, 'joined')).toMatchObject({ map: { seed: 4821 }, fog: 'known' });
    send(hostConn, { kind: 'begin' });
    const def = startOf(guest).def;
    expect(def).toEqual(startOf(hostConn).def);
    expect(def.seed).toBe(4821);
    expect(def.tuning.maxSpeed).toBe(11);
    expect(def.map?.presentation?.id.startsWith('procedural-')).toBe(true);
    expect(def.tuning.villages?.sites.length).toBe(4);
    expect(def.fog).toBe('known');
  });

  it('hides a random map by default and shows a fixed one', () => {
    const random = room({ map: { seed: 9 } });
    send(random.hostConn, { kind: 'begin' });
    expect(matchFog(startOf(random.guest).def)).toBe('hidden');
    const fixed = room({});
    send(fixed.hostConn, { kind: 'begin' });
    expect(matchFog(startOf(fixed.guest).def)).toBe('known');
  });

  it('places the host\'s village count on a fixed or a random map, and tells the joiner', () => {
    for (const [setup, count] of [[{}, 4], [{ villages: 8 }, 8], [{ villages: 2, map: { seed: 9 } }, 2], [{ villages: 0 }, 0]] as const) {
      const { hostConn, guest } = room(setup);
      if ('villages' in setup) expect(frameOf(guest, 'joined')!.villages).toBe(setup.villages);
      send(hostConn, { kind: 'begin' });
      expect(startOf(guest).def.tuning.villages?.sites.length ?? 0).toBe(count);
    }
  });

  it('plays the default villages for a count that is not offered', () => {
    const { hostConn, guest } = room({ villages: 3 });
    expect(frameOf(guest, 'joined')!.villages).toBeUndefined();
    send(hostConn, { kind: 'begin' });
    expect(startOf(guest).def.tuning.villages?.sites.length).toBe(4);
  });

  it('drops a malformed map or fog', () => {
    const { hostConn, guest } = room({ map: { seed: 'x' }, fog: 'dark' });
    expect(frameOf(guest, 'joined')!.map).toBeUndefined();
    expect(frameOf(guest, 'joined')!.fog).toBeUndefined();
    send(hostConn, { kind: 'begin' });
    expect(startOf(guest).def.seed).toBe(12345);
  });
});
