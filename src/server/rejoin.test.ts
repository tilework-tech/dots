import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { RoomManager } from './room';
import type { Connection, RoomManagerOptions, TimerScheduler } from './room';
import { attachRooms } from './host';
import type { SkirmishModeId } from '../core/skirmish-modes';
import type { TurnCommand } from '../net/command';
import { LockstepSession, NetClient } from '../net/index';
import type { NetMessage, StartMessage, Transport } from '../net/index';
import { Simulation } from '../core/simulation';
import { createDot } from '../core/dot';
import { vec } from '../core/vec2';
import type { MoveOrder } from '../input/order';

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

function clock() {
  let now = 10_000;
  const timers: Array<{ at: number; live: boolean; callback: () => void }> = [];
  const setTimer: TimerScheduler = (callback, ms) => {
    const timer = { at: now + ms, live: true, callback }; timers.push(timer);
    return () => { timer.live = false; };
  };
  return { now: () => now, setTimer, advance(ms: number) {
    now += ms;
    for (const timer of timers) if (timer.live && timer.at <= now) { timer.live = false; timer.callback(); }
  } };
}
const tokenA = 'aaaaaaaa-aaaaaaaa-aaaaaaaa';
const tokenB = 'bbbbbbbb-bbbbbbbb-bbbbbbbb';
function game(options: RoomManagerOptions = {}, modeId?: SkirmishModeId) {
  const time = clock();
  const rooms = new RoomManager({ nextCode: () => 'ABCD', nextSeed: () => 83, setTimer: time.setTimer, now: time.now, ...options });
  const connect = () => { const peer = new Peer(); rooms.connect(peer); return peer; };
  const a = connect(); a.emit({ kind: 'create', protocol: 3, token: tokenA, modeId });
  const b = connect(); b.emit({ kind: 'join', code: 'ABCD', protocol: 3, token: tokenB });
  a.emit({ kind: 'begin' });
  const delay = a.last('start')?.inputDelay as number;
  const turn = (peer: Peer, player: string, tick: number, orders: unknown[] = []) => peer.emit({ kind: 'turn', command: { player, tick, orders } });
  const resume = (token: string) => { const peer = connect(); peer.emit({ kind: 'resume', code: 'abcd', token }); return peer; };
  return { a, b, connect, time, delay, turn, resume };
}
function recovery(peer: Peer) { return peer.last('start')?.resume as { tick: number; generation: number; turns: TurnCommand[] }; }
function ready(peer: Peer): void { peer.emit({ kind: 'resume-ready', generation: recovery(peer).generation }); }

describe('resumable lockstep rooms', () => {
  it.each(['A', 'B'])('preserves the match and seat when %s reloads', player => {
    const g = game();
    const leaver = player === 'A' ? g.a : g.b;
    const survivor = player === 'A' ? g.b : g.a;
    const original = leaver.last('start'); expect(original).toBeDefined(); leaver.drop();
    expect(survivor.closed).toBe(false);
    expect(survivor.last('waiting')).toEqual({ kind: 'waiting', participantId: player, deadline: 70_000, remainingMs: 60_000 });
    const returning = g.resume(player === 'A' ? tokenA : tokenB);
    expect(returning.last('start')).toMatchObject({ def: original?.def, participantId: player, inputDelay: g.delay, confirmation: true });
    expect(recovery(returning).tick).toBe(g.delay);
    ready(returning); expect(survivor.last('continued')).toBeUndefined(); ready(survivor);
    expect(survivor.last('continued')).toEqual(returning.last('continued'));
    g.time.advance(60_000); expect(survivor.closed).toBe(false);
  });

  it('acknowledges accepted immutable turns and returns the common contiguous frontier', () => {
    const g = game();
    g.turn(g.a, 'A', g.delay); g.turn(g.a, 'A', g.delay + 1); g.turn(g.b, 'B', g.delay);
    expect(g.a.last('turn')).toEqual(g.b.last('turn'));
    expect(g.a.frames.filter(f => f.kind === 'turn')).toHaveLength(3);
    g.a.drop();
    g.turn(g.b, 'B', g.delay + 1);
    const returning = g.resume(tokenA);
    expect(recovery(returning).tick).toBe(g.delay + 2);
    expect(recovery(returning).turns).toHaveLength(4);
    expect(recovery(g.b)).toEqual(recovery(returning));
    const generation = recovery(returning).generation;
    g.turn(g.b, 'B', g.delay + 2);
    ready(returning); ready(g.b);
    g.turn(returning, 'A', g.delay + 2); g.turn(g.b, 'B', g.delay + 2);
    expect(g.b.last('continued')).toEqual({ kind: 'continued', generation });
    expect(returning.last('turn')?.command).toMatchObject({ player: 'B', tick: g.delay + 2 });
  });

  it('rejects forged identities, gaps, unsafe ticks and malformed orders without poisoning recovery', () => {
    const g = game();
    g.turn(g.a, 'B', g.delay); g.turn(g.a, 'A', g.delay + 1);
    g.turn(g.a, 'A', Number.MAX_SAFE_INTEGER + 1);
    g.a.emit({ kind: 'turn', command: { player: 'A', tick: g.delay, orders: {} } });
    g.turn(g.a, 'A', g.delay - 1);
    expect(g.b.frames.filter(f => f.kind === 'turn')).toHaveLength(0);
    g.turn(g.a, 'A', g.delay);
    g.a.drop(); const returning = g.resume(tokenA);
    expect(recovery(returning).turns).toEqual([{ player: 'A', tick: g.delay, orders: [] }]);
  });

  it('reacknowledges duplicate turns but never replaces an accepted turn with conflicting orders', () => {
    const g = game();
    g.turn(g.a, 'A', g.delay); g.turn(g.a, 'A', g.delay);
    g.turn(g.a, 'A', g.delay, [{ owner: 'A', selection: { kind: 'all' }, path: [{ x: 1, y: 2 }] }]);
    g.a.drop(); const returning = g.resume(tokenA);
    expect(recovery(returning).turns).toEqual([{ player: 'A', tick: g.delay, orders: [] }]);
    expect(g.b.frames.filter(f => f.kind === 'turn')).toHaveLength(2);
  });

  it('relays timing probes unchanged without recording simulation inputs', () => {
    const g = game();
    g.a.emit({ kind: 'net-ping', id: 7 });
    expect(g.b.last('net-ping')).toEqual({ kind: 'net-ping', id: 7 });
    g.b.emit({ kind: 'net-pong', id: 7 });
    expect(g.a.last('net-pong')).toEqual({ kind: 'net-pong', id: 7 });
    g.a.drop(); const returning = g.resume(tokenA);
    expect(recovery(returning).turns).toEqual([]);
  });

  it('freezes accepted history until both replay acknowledgments arrive', () => {
    const g = game(); g.a.drop(); const a = g.resume(tokenA);
    g.turn(g.b, 'B', g.delay); ready(a);
    a.drop(); const a2 = g.resume(tokenA);
    expect(recovery(a2).turns).toEqual([]);
    expect(recovery(a2).tick).toBe(g.delay);
  });

  it('rejects malformed orders inside arrays before they enter immutable history', () => {
    const g = game();
    for (const orders of [[null], [{ owner: 'A', selection: { kind: 'all' }, path: [{ x: 'bad', y: 1 }] }]]) {
      g.turn(g.a, 'A', g.delay, orders);
    }
    expect(g.b.last('turn')).toBeUndefined();
    g.turn(g.a, 'A', g.delay);
    expect(g.b.last('turn')?.command).toMatchObject({ orders: [] });
  });

  it('denies guessed credentials while keeping both players connected', () => {
    const g = game(); const intruder = g.resume('not-the-seat-token');
    expect(intruder.last('error')?.reason).toBe('resume-denied');
    expect(g.a.closed).toBe(false); expect(g.b.closed).toBe(false);
  });

  it('replaces a stale connection without letting its close or frames end the room', () => {
    const g = game(); const replacement = g.resume(tokenA);
    expect(g.a.closed).toBe(true); g.a.drop();
    ready(replacement); ready(g.b);
    g.turn(g.a, 'A', g.delay); expect(g.b.last('turn')).toBeUndefined();
    g.turn(replacement, 'A', g.delay); expect(g.b.last('turn')?.command).toMatchObject({ player: 'A' });
    expect(g.b.closed).toBe(false);
  });

  it('keeps the original deadline through recovery retries and ends truthfully at expiry', () => {
    const g = game(); g.a.drop(); g.time.advance(30_000);
    const replacement = g.resume(tokenA); replacement.drop();
    expect(g.b.last('waiting')?.deadline).toBe(70_000);
    g.time.advance(29_999); expect(g.b.closed).toBe(false);
    g.time.advance(1); expect(g.b.last('ended')?.reason).toBe('peer-left'); expect(g.b.closed).toBe(true);
    const tooLate = g.resume(tokenA); expect(tooLate.last('ended')?.reason).toBe('peer-left');
  });

  it('expires even if both connections return but replay readiness never completes', () => {
    const g = game(); g.a.drop(); const returning = g.resume(tokenA); ready(returning);
    g.time.advance(60_000);
    expect(returning.last('ended')?.reason).toBe('peer-left'); expect(g.b.closed).toBe(true);
  });

  it('handles simultaneous drops and ignores readiness from a stale recovery generation', () => {
    const g = game(); g.a.drop(); g.b.drop();
    const a = g.resume(tokenA); expect(a.last('waiting')?.participantId).toBe('B');
    const b = g.resume(tokenB); const oldGeneration = recovery(a).generation;
    a.drop(); const a2 = g.resume(tokenA);
    expect(recovery(a2).generation).toBeGreaterThan(oldGeneration);
    b.emit({ kind: 'resume-ready', generation: oldGeneration }); ready(a2);
    expect(b.last('continued')).toBeUndefined(); ready(b);
    expect(a2.last('continued')).toEqual(b.last('continued'));
  });

  it('ends immediately on an explicit leave', () => {
    const g = game(); g.a.emit({ kind: 'leave' });
    expect(g.b.last('ended')?.reason).toBe('peer-left'); expect(g.b.closed).toBe(true);
    expect(g.resume(tokenA).last('ended')?.reason).toBe('peer-left');
  });

  it.each(['attack-defend', 'escort'] as const)('accepts both full %s legs including setup and overtime', modeId => {
    const g = game({}, modeId);
    const { def } = g.a.last('start') as unknown as StartMessage;
    const { setupTicks, roundTicks, overtimeTicks } = def.ruleset!.assault!;
    const end = g.delay + 2 * (setupTicks + roundTicks + overtimeTicks);
    for (let tick = g.delay; tick < end && !g.a.closed; tick++) {
      g.a.frames.length = g.b.frames.length = 0;
      for (const owner of ['A', 'B'] as const) {
        const orders: MoveOrder[] = tick % 60 === 0
          ? [{ owner, selection: { kind: 'all' }, path: [vec(160, 100)] }] : [];
        g.turn(owner === 'A' ? g.a : g.b, owner, tick, orders);
      }
    }
    for (const peer of [g.a, g.b]) {
      expect(peer.last('ended')).toBeUndefined();
      expect(peer.last('turn')?.command).toMatchObject({ tick: end - 1, player: 'B' });
    }
  });

  it('ends truthfully when the bounded input history is exhausted', () => {
    const g = game({ maxHistoryBytes: 1 }); g.turn(g.a, 'A', g.delay);
    expect(g.b.last('ended')?.reason).toBe('history-limit'); expect(g.b.closed).toBe(true);
    expect(g.resume(tokenA).last('ended')?.reason).toBe('history-limit');
  });

  it.each(['A', 'B'] as const)('continues deterministic real lockstep after %s rejoins with outstanding accepted orders', player => {
    const g = game();
    const dt = 1 / 60;
    const build = () => {
      const sim = new Simulation({ attackDamagePerSecond: 0 });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
      sim.addDot(createDot({ id: 2, side: 'B', pos: vec(20, 0) }));
      return sim;
    };
    const move = (owner: 'A' | 'B', x: number): MoveOrder => ({ owner, selection: { kind: 'all' }, path: [vec(x, 10)] });
    const driver = (peer: Peer, localPlayer: 'A' | 'B', restored = false) => {
      const session = new LockstepSession({ localPlayer, inputDelay: g.delay, requireConfirmation: true });
      const sim = build();
      if (restored) {
        const snapshot = recovery(peer);
        for (const command of snapshot.turns) session.receiveTurn(command);
        while (session.currentTick < snapshot.tick) expect(session.advanceOne(sim, dt)).toBe(true);
      }
      let cursor = peer.frames.length;
      const transport: Transport = {
        send(message) { peer.emit(message); },
        receive() {
          const frames = peer.frames.slice(cursor); cursor = peer.frames.length;
          return frames.filter(frame => frame.kind === 'turn') as unknown as NetMessage[];
        },
      };
      return { session, sim, client: new NetClient(session, transport) };
    };
    let a = driver(g.a, 'A'); let b = driver(g.b, 'B');
    a.client.queueOrder(move('A', 40)); b.client.queueOrder(move('B', -20));
    for (let n = 0; n < 25; n++) { a.client.runFrame(a.sim, dt, 1); b.client.runFrame(b.sim, dt, 1); }
    // These orders have been accepted ahead of the execution frontier at reload.
    a.client.queueOrder(move('A', 70)); b.client.queueOrder(move('B', -50));
    a.client.runFrame(a.sim, dt, 1); b.client.runFrame(b.sim, dt, 1);
    a.client.queueOrder(move('A', 75)); a.client.runFrame(a.sim, dt, 1);
    (player === 'A' ? g.a : g.b).drop();
    const replacement = g.resume(player === 'A' ? tokenA : tokenB);
    const peerA = player === 'A' ? replacement : g.a;
    const peerB = player === 'B' ? replacement : g.b;
    const preReloadOrders = recovery(replacement).turns.filter(turn => turn.orders.length > 0);
    expect(preReloadOrders).toHaveLength(5);
    expect(preReloadOrders.some(turn => turn.tick >= recovery(replacement).tick)).toBe(true);
    a = driver(peerA, 'A', true); b = driver(peerB, 'B', true);
    ready(peerA); ready(peerB);
    a.client.queueOrder(move('A', 100)); b.client.queueOrder(move('B', -80));
    for (let n = 0; n < 30; n++) { a.client.runFrame(a.sim, dt, 1); b.client.runFrame(b.sim, dt, 1); }
    a.client.runFrame(a.sim, dt, 0); b.client.runFrame(b.sim, dt, 0);
    expect(a.session.currentTick).toBe(b.session.currentTick);
    expect(a.sim.dots).toEqual(b.sim.dots);
    const finalTick = a.session.currentTick;
    expect(finalTick).toBeGreaterThan(50);
    peerA.drop(); const snapshotPeer = g.resume(tokenA);
    const control = new LockstepSession({ localPlayer: 'A', inputDelay: g.delay });
    const controlSim = build();
    for (const command of recovery(snapshotPeer).turns) control.receiveTurn(command);
    while (control.currentTick < finalTick) expect(control.advanceOne(controlSim, dt)).toBe(true);
    expect(a.sim.dots).toEqual(controlSim.dots);
    expect(a.sim.dots[0]!.target?.x).toBeGreaterThan(90);
    expect(a.sim.dots[1]!.target?.x).toBeLessThan(-70);
  });

  it('keeps legacy disconnect behavior when only one client has rejoin credentials', () => {
    const time = clock(); const rooms = new RoomManager({ nextCode: () => 'ABCD', setTimer: time.setTimer });
    const a = new Peer(); const b = new Peer(); rooms.connect(a); rooms.connect(b);
    a.emit({ kind: 'create', protocol: 3, token: tokenA }); b.emit({ kind: 'join', code: 'ABCD', protocol: 2 }); a.emit({ kind: 'begin' });
    expect(a.last('start')?.confirmation).not.toBe(true);
    a.drop(); expect(b.closed).toBe(true);
  });
});

it('detects a silent network loss with WebSocket ping heartbeats', async () => {
  const server = createServer();
  const rooms = new RoomManager();
  const wss = attachRooms(server, rooms, { heartbeatIntervalMs: 30 });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/game`, { autoPong: false });
  try {
    await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    const close = await new Promise<number>(resolve => ws.once('close', resolve));
    expect(close).toBe(1006);
  } finally {
    ws.terminate(); wss.close(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
