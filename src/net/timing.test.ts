import { describe, expect, it } from 'vitest';
import { Simulation } from '../core/simulation';
import { createDot } from '../core/dot';
import { planSteps, completeSteps } from '../app/loop';
import { NetClient } from './client';
import { LockstepSession } from './lockstep';
import { SocketTransport } from './socket';
import { createLoopbackPair } from './transport';
import type { MessageLike, WebSocketLike } from './socket';

const DT = 1 / 60;

/** Virtual wire: ordered delivery, real socket adapters and clients, no real-time sleeps. */
function network(initialDelay: number | [number, number], frameMs = 1000 / 24, startOffset = 0) {
  let now = 0;
  let delay = initialDelay;
  const events: { at: number; deliver: () => void }[] = [];
  class Socket implements WebSocketLike {
    readyState = 1;
    peer!: Socket;
    constructor(private readonly index: number) {}
    private listeners: ((event: MessageLike) => void)[] = [];
    private lastArrival = 0;
    send(data: string) {
      // Alternating queue delays exercise jitter without violating TCP ordering.
      const at = Math.max(now + (typeof delay === 'number' ? delay : delay[this.index]!) + (events.length % 3) * 3, this.lastArrival);
      this.lastArrival = at;
      events.push({ at, deliver: () => this.peer.emit(data) });
    }
    addEventListener(kind: string, listener: (event: MessageLike) => void) {
      if (kind === 'message') this.listeners.push(listener);
    }
    emit(data: string) { for (const listener of this.listeners) listener({ data }); }
  }
  const a = new Socket(0), b = new Socket(1);
  a.peer = b; b.peer = a;
  const transports = [a, b].map(socket => new SocketTransport(socket, { now: () => now }));
  transports.forEach(t => t.startLatencyMeasurement());
  const applied: { tick: number; player: string; order: unknown }[][] = [[], []];
  const expected: { at: number; order: unknown }[] = [];
  const sessions = ['A', 'B'].map((localPlayer, i) => new LockstepSession({ localPlayer, inputDelay: 8,
    onTurnApplied: (tick, player, order) => applied[i]!.push({ tick, player, order }),
  }));
  const delayOverrides: (number | null)[] = [null, null];
  const clients = sessions.map((session, i) => new NetClient(session, transports[i]!, {
    inputDelay: () => delayOverrides[i] ?? transports[i]!.inputDelayFor(DT),
  }));
  const sims = sessions.map(() => {
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 } }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: { x: 100, y: 0 } }));
    return sim;
  });
  // Public simulation state at a fixed tick is the determinism oracle, even if peers lag.
  const states = [new Map<number, string>(), new Map<number, string>()];
  const debt = [0, 0];
  const totals = [0, 0];
  function frame() {
    now += frameMs;
    for (const event of [...events].sort((x, y) => x.at - y.at)) {
      if (event.at > now) continue;
      events.splice(events.indexOf(event), 1); event.deliver();
    }
    for (let i = 0; i < 2; i++) {
      if (i === 1 && now < startOffset) continue;
      const plan = planSteps(debt[i]!, frameMs / 1000, DT, 8);
      // Queue real orders while the horizon is expanding, including stalled frames.
      if (Math.floor(now / frameMs) % 29 === 0) {
        const order = { owner: i === 0 ? 'A' : 'B', selection: { kind: 'all' as const }, path: [{ x: 20 + now / 1000, y: i * 30 }] };
        clients[i]!.queueOrder(order);
        expected.push({ at: now, order });
      }
      let ran = 0;
      for (let t = 0; t < plan.steps; t++) {
        const count = clients[i]!.runFrame(sims[i]!, DT, 1);
        ran += count;
        if (count) states[i]!.set(sessions[i]!.currentTick, JSON.stringify(sims[i]!.dots));
      }
      debt[i] = completeSteps(plan, ran, DT, 8);
      totals[i]! += ran;
    }
  }
  return { sessions, sims, transports, totals, states, applied, clients, delayOverrides,
    verifyOrders() {
      const tick = Math.min(...sessions.map(s => s.currentTick));
      expect(applied[0]!.filter(o => o.tick < tick)).toEqual(applied[1]!.filter(o => o.tick < tick));
      for (const item of expected.filter(o => o.at < now - 2000)) {
        for (const list of applied) expect(list.filter(o => JSON.stringify(o.order) === JSON.stringify(item.order))).toHaveLength(1);
      }
    },
    run(ms: number) { for (let end = now + ms; now < end;) frame(); },
    setDelay(ms: number) { delay = ms; },
  };
}

describe('online wall-clock pacing through delayed sockets', () => {
  it.each([40, 80, 150])('keeps real time at %i ms peer delivery, with jitter and 24 fps rendering', delay => {
    const net = network(delay);
    net.run(10_000);
    const before = [...net.totals];
    net.run(30_000);
    for (let i = 0; i < 2; i++) {
      const speed = (net.totals[i]! - before[i]!) / 60 / 30;
      expect(speed).toBeGreaterThan(0.98); expect(speed).toBeLessThan(1.02);
    }
    const tick = Math.min(...net.sessions.map(s => s.currentTick));
    expect(net.states[0]!.get(tick)).toBe(net.states[1]!.get(tick));
    net.verifyOrders();
    expect(net.sims[0]!.dots[0]!.pos.x).toBeGreaterThan(0);
  });

  it('recovers real time when latency rises mid-match without losing orders or changing equal-tick state', () => {
    const net = network(40, 1000 / 60, 120);
    net.run(5000);
    net.setDelay(200);
    net.run(10_000);
    const before = [...net.totals];
    net.run(20_000);
    net.verifyOrders();
    for (let i = 0; i < 2; i++) {
      const speed = (net.totals[i]! - before[i]!) / 60 / 20;
      expect(speed).toBeGreaterThan(0.98); expect(speed).toBeLessThan(1.02);
    }
    const tick = Math.min(...net.sessions.map(s => s.currentTick));
    expect(net.states[0]!.get(tick)).toBe(net.states[1]!.get(tick));
  });

  it('sends every intervening local turn even when a stalled frame requests zero ticks', () => {
    const [local, peer] = createLoopbackPair();
    const session = new LockstepSession({ localPlayer: 'A', inputDelay: 8 });
    let delay = 8;
    const client = new NetClient(session, local, { inputDelay: () => delay });
    const sim = new Simulation();
    client.runFrame(sim, DT, 8);
    peer.receive();
    expect(session.currentTick).toBe(8);
    const order = { owner: 'A', selection: { kind: 'all' as const }, path: [{ x: 50, y: 0 }] };
    client.queueOrder(order);
    delay = 20;
    expect(client.runFrame(sim, DT, 0)).toBe(0);
    expect(session.currentTick).toBe(8);
    const turns = peer.receive().filter(message => message.kind === 'turn').map(message => message.command);
    expect(turns.map(turn => turn.tick)).toEqual(Array.from({ length: 12 }, (_, i) => 16 + i));
    expect(turns.every(turn => turn.player === 'A')).toBe(true);
    expect(turns.flatMap(turn => turn.orders)).toEqual([order]);
    expect(session.isReady(8)).toBe(false);
  });

  it('keeps asymmetric relay links in real time', () => {
    const net = network([5, 180]);
    net.run(10_000); const before = [...net.totals];
    net.run(20_000);
    for (let i = 0; i < 2; i++) expect((net.totals[i]! - before[i]!) / 60 / 20).toBeCloseTo(1, 1);
    net.verifyOrders();
  });
});
