import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import { DEFAULT_TUNING } from '../core/index';
import type { Simulation } from '../core/simulation';
import { vec } from '../core/vec2';
import type { MoveOrder } from '../input/order';
import { LockstepSession, NetClient } from '../net/index';
import type { NetMessage, StartMessage, Transport } from '../net/index';
import { checkRecording, parseReplay, runReplay } from '../replay/index';
import { RoomManager } from './room';
import type { Connection, RoomManagerOptions, TimerScheduler } from './room';

const DT = 1 / 60;
const CODE = 'QXZJ';
const tokenA = 'aaaaaaaa-aaaaaaaa-aaaaaaaa';
const tokenB = 'bbbbbbbb-bbbbbbbb-bbbbbbbb';
const BUILD = '0123456789abcdef0123456789abcdef01234567';
/** 2026-12-13T10:20:30Z: the recording keeps the day and drops the time. */
const NOW = Date.UTC(2026, 11, 13, 10, 20, 30);

class Peer implements Connection {
  readonly frames: Array<Record<string, unknown>> = [];
  closed = false;
  private message: (data: string) => void = () => {};
  private disconnected: () => void = () => {};
  send(data: string): void { this.frames.push(JSON.parse(data) as Record<string, unknown>); }
  close(): void { this.closed = true; this.disconnected(); }
  onMessage(listener: (data: string) => void): void { this.message = listener; }
  onClose(listener: () => void): void { this.disconnected = listener; }
  emit(message: unknown): void { this.message(JSON.stringify(message)); }
  drop(): void { this.disconnected(); }
  last(kind: string): Record<string, unknown> | undefined { return this.frames.filter(frame => frame.kind === kind).at(-1); }
}

function finalState(sim: Simulation) {
  return {
    status: sim.getMatchStatus(), result: sim.getMatchResult(), dots: sim.dots,
    points: sim.capturePoints, villages: sim.villages,
    pools: sim.getSides().map(side => sim.getPool(side)),
  };
}

function moveAll(owner: 'A' | 'B', x: number, y: number): MoveOrder {
  return { owner, selection: { kind: 'all' }, path: [vec(x, y)] };
}

/** A two-seat room whose matches end at the two-second buzzer, with both seats running real sims. */
function room(options: RoomManagerOptions = {}) {
  const recordings: string[] = [];
  let now = NOW;
  let seed = 17;
  const timers: Array<{ at: number; live: boolean; callback: () => void }> = [];
  const setTimer: TimerScheduler = (callback, ms) => {
    const timer = { at: now + ms, live: true, callback }; timers.push(timer);
    return () => { timer.live = false; };
  };
  const rooms = new RoomManager({
    nextCode: () => CODE, nextSeed: () => seed++, now: () => now, setTimer,
    tuning: { ...DEFAULT_TUNING, armySize: 6, timeLimit: 2 },
    build: BUILD, onRecording: text => recordings.push(text), ...options,
  });
  const connect = () => { const peer = new Peer(); rooms.connect(peer); return peer; };
  const a = connect(); a.emit({ kind: 'create', protocol: 3, token: tokenA });
  const b = connect(); b.emit({ kind: 'join', code: CODE, protocol: 3, token: tokenB });
  a.emit({ kind: 'begin' });

  function seat(peer: Peer) {
    const start = peer.last('start') as unknown as StartMessage;
    const { sim } = createMatchSimulation(start.def);
    const session = new LockstepSession({
      localPlayer: start.participantId, inputDelay: start.inputDelay, requireConfirmation: start.confirmation,
    });
    let cursor = peer.frames.length;
    const transport: Transport = {
      send(message) { peer.emit(message); },
      receive() {
        const frames = peer.frames.slice(cursor); cursor = peer.frames.length;
        return frames.filter(frame => frame.kind === 'turn') as unknown as NetMessage[];
      },
    };
    const client = new NetClient(session, transport);
    return {
      peer, sim, session, client, matchId: start.matchId!,
      finish(result = sim.getMatchResult()) {
        peer.emit({ kind: 'match-finished', matchId: start.matchId, result: { ...result, tick: session.currentTick } });
      },
    };
  }

  /** Both seats order their armies forward and play `frames` ticks, or to the result when omitted. */
  function play(frames = Infinity) {
    const host = seat(a), guest = seat(b);
    host.client.queueOrder(moveAll('A', 140, 95));
    guest.client.queueOrder(moveAll('B', 180, 105));
    for (let n = 0; n < Math.min(frames, 600) && host.sim.getMatchResult() === null; n++) {
      host.client.runFrame(host.sim, DT, 1);
      guest.client.runFrame(guest.sim, DT, 1);
    }
    return { host, guest };
  }

  return {
    rooms, recordings, a, b, play, seat,
    advance(ms: number) {
      now += ms;
      for (const timer of timers) if (timer.live && timer.at <= now) { timer.live = false; timer.callback(); }
    },
  };
}

describe('online match recordings', () => {
  it('records a finished match once, and the recording replays to the same final board', () => {
    const g = room();
    const { host, guest } = g.play();
    expect(host.sim.getMatchResult()).not.toBeNull();
    host.finish();
    expect(g.recordings).toHaveLength(0);
    guest.finish();
    expect(g.recordings).toHaveLength(1);

    const replay = parseReplay(g.recordings[0]!);
    const played = runReplay(replay);
    expect(finalState(played.sim)).toEqual(finalState(host.sim));
    expect(replay.header).toMatchObject({ mode: 'online', build: BUILD, end: 'finished' });
    expect(checkRecording(g.recordings[0]!)).toMatchObject({ recorded: host.sim.getMatchResult(), matches: true });

    g.a.emit({ kind: 'leave' });
    expect(g.recordings).toHaveLength(1);
  });

  it('keeps room codes, seat tokens and the time of day out of the recording', () => {
    const g = room();
    const { host, guest } = g.play();
    host.finish(); guest.finish();
    const text = g.recordings[0]!;
    expect(text).not.toContain(CODE);
    expect(text).not.toContain(tokenA);
    expect(text).not.toContain(tokenB);
    expect(parseReplay(text).header.wallClock).toBe(Date.UTC(2026, 11, 13));
    expect(text).not.toContain(String(NOW));
  });

  it('records each match of a rematch separately', () => {
    const g = room();
    const first = g.play();
    first.host.finish(); first.guest.finish();
    for (const peer of [g.a, g.b]) peer.emit({ kind: 'rematch', matchId: first.host.matchId });
    const second = g.play();
    expect(second.host.matchId).toBe(first.host.matchId + 1);
    second.host.finish(); second.guest.finish();
    expect(g.recordings).toHaveLength(2);
    for (const text of g.recordings) expect(checkRecording(text).matches).toBe(true);
    expect(g.recordings.map(text => parseReplay(text).header.matchDef.seed)).toEqual([17, 18]);
  });

  it('flags a recording whose two seats report different results', () => {
    const g = room();
    const { host, guest } = g.play();
    host.finish();
    const truth = host.sim.getMatchResult()!;
    guest.finish({ winner: truth.winner === 'A' ? 'B' : 'A', reason: truth.reason });
    expect(parseReplay(g.recordings[0]!).header.desync).toBe(true);
  });

  it.each([
    ['a player leaves', (g: ReturnType<typeof room>) => g.a.emit({ kind: 'leave' }), 'ended'],
    ['a dropped player does not return', (g: ReturnType<typeof room>) => { g.b.drop(); g.advance(60_000); }, 'ended'],
    ['the server shuts down', (g: ReturnType<typeof room>) => g.rooms.shutdown(), 'shutdown'],
  ] as const)('records the unfinished match when %s', (_name, stop, end) => {
    const g = room();
    const { host } = g.play(40);
    stop(g);
    expect(g.recordings).toHaveLength(1);
    const replay = parseReplay(g.recordings[0]!);
    expect(replay.header.end).toBe(end);
    expect(replay.ordersByTick.size).toBeGreaterThan(0);
    // The recording covers every tick both seats had confirmed, so replaying it reaches this seat's board.
    const played = runReplay(replay, { maxTicks: host.session.currentTick });
    expect(finalState(played.sim)).toEqual(finalState(host.sim));
    expect(replay.header.ticks).toBeGreaterThanOrEqual(host.session.currentTick);
    expect(checkRecording(g.recordings[0]!)).toMatchObject({ recorded: null, matches: null });
  });

  it('records a match that hits the history limit', () => {
    const g = room({ maxHistoryBytes: 4000 });
    g.play(200);
    expect(g.a.last('ended')?.reason).toBe('history-limit');
    expect(g.recordings).toHaveLength(1);
    expect(parseReplay(g.recordings[0]!).header.end).toBe('history-limit');
  });

  it('records nothing for a match in which nobody gave an order', () => {
    const g = room();
    const host = g.seat(g.a), guest = g.seat(g.b);
    for (let n = 0; n < 30; n++) { host.client.runFrame(host.sim, DT, 1); guest.client.runFrame(guest.sim, DT, 1); }
    g.a.emit({ kind: 'leave' });
    expect(g.recordings).toHaveLength(0);
  });

  it('counts a seat with a malformed result report as finished and records the other seat\'s result', () => {
    const g = room();
    const { host, guest } = g.play();
    g.a.emit({ kind: 'match-finished', matchId: host.matchId, result: { winner: 'Z'.repeat(5000), reason: 7, tick: -1 } });
    guest.finish();
    expect(g.recordings).toHaveLength(1);
    expect(g.recordings[0]!).not.toContain('ZZZZ');
    expect(checkRecording(g.recordings[0]!).matches).toBe(true);
    expect(parseReplay(g.recordings[0]!).header.desync).toBeUndefined();
  });
});

describe('what a client can put in a recording', () => {
  it('keeps only the order fields the game uses', () => {
    const g = room();
    const delay = (g.a.last('start') as unknown as StartMessage).inputDelay!;
    g.a.emit({ kind: 'turn', command: { tick: delay, player: 'A', note: 'TURNJUNK', orders: [{
      owner: 'A', note: 'ORDERJUNK', selection: { kind: 'all', note: 'SELJUNK' }, path: [{ x: 140, y: 95, note: 'PATHJUNK' }],
    }, {
      owner: 'A', selection: { kind: 'ids', ids: [1, 2], note: 'IDSJUNK' }, path: [{ x: 1, y: 2 }],
    }, {
      owner: 'A', selection: { kind: 'radius', center: { x: 3, y: 4, note: 'CENTERJUNK' }, radius: 5, note: 'RADIUSJUNK' }, path: [{ x: 1, y: 2 }],
    }] } });
    g.b.emit({ kind: 'turn', command: { tick: delay, player: 'B', orders: [] } });
    g.a.emit({ kind: 'leave' });
    expect(g.recordings).toHaveLength(1);
    expect(g.recordings[0]!).not.toContain('JUNK');
    expect(parseReplay(g.recordings[0]!).ordersByTick.get(delay)!.map(order => order.selection)).toEqual([
      { kind: 'all' }, { kind: 'ids', ids: [1, 2] }, { kind: 'radius', center: { x: 3, y: 4 }, radius: 5 },
    ]);
  });

  it('leaves out orders that were sent for a tick the other seat never confirmed', () => {
    const g = room();
    const delay = (g.a.last('start') as unknown as StartMessage).inputDelay!;
    const order = moveAll('A', 140, 95);
    g.a.emit({ kind: 'turn', command: { tick: delay, player: 'A', orders: [order] } });
    g.a.emit({ kind: 'turn', command: { tick: delay + 1, player: 'A', orders: [order] } });
    g.b.emit({ kind: 'turn', command: { tick: delay, player: 'B', orders: [] } });
    g.a.emit({ kind: 'leave' });
    expect([...parseReplay(g.recordings[0]!).ordersByTick.keys()]).toEqual([delay]);
  });

  it('does not let a reported result tick run past the recorded ticks', () => {
    const g = room();
    const { host, guest } = g.play();
    g.a.emit({ kind: 'match-finished', matchId: host.matchId, result: { ...host.sim.getMatchResult(), tick: Number.MAX_SAFE_INTEGER } });
    guest.finish();
    const replay = parseReplay(g.recordings[0]!);
    expect(replay.events.find(e => e.type === 'match_end')).toMatchObject({ tick: replay.header.ticks });
  });
});

describe('checking a recording', () => {
  it('reports a mismatch when the recorded result is not what the orders produce', () => {
    const g = room();
    const { host, guest } = g.play();
    host.finish(); guest.finish();
    const truth = host.sim.getMatchResult()!;
    const wrong = truth.winner === 'A' ? 'B' : 'A';
    const tampered = g.recordings[0]!.split('\n').map(line => {
      if (!line.includes('"match_end"')) return line;
      const event = JSON.parse(line) as { result: { winner: string | null } };
      event.result.winner = wrong;
      return JSON.stringify(event);
    }).join('\n');
    expect(checkRecording(tampered)).toMatchObject({ result: truth, matches: false });
  });
});
