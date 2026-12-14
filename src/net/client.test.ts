import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import { Simulation } from '../core/simulation';
import { vec } from '../core/vec2';
import type { MoveOrder } from '../input/order';
import { NetClient } from './client';
import { LockstepSession } from './lockstep';
import { createLoopbackPair } from './transport';

const DT = 1 / 60;

/** An order that sends every living dot of a team to a world destination. */
function moveAll(team: 'A' | 'B', destination: { x: number; y: number }): MoveOrder {
  return { owner: team, selection: { kind: 'all' }, path: [destination] };
}

describe('NetClient', () => {
  it('keeps two peers bit-identical while they exchange turns over a loopback transport', () => {
    /** An identical starting clash: two A dots and two B dots closing on each other. */
    function build(): Simulation {
      const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1 });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(10, 0) }));
      sim.addDot(createDot({ id: 2, side: 'A', pos: vec(0, 2), target: vec(10, 0) }));
      sim.addDot(createDot({ id: 3, side: 'B', pos: vec(10, 0), target: vec(0, 0) }));
      sim.addDot(createDot({ id: 4, side: 'B', pos: vec(10, 2), target: vec(0, 0) }));
      return sim;
    }

    const [transportA, transportB] = createLoopbackPair();
    const sessionA = new LockstepSession({ localPlayer: 'A', inputDelay: 2 });
    const sessionB = new LockstepSession({ localPlayer: 'B', inputDelay: 2 });
    const clientA = new NetClient(sessionA, transportA);
    const clientB = new NetClient(sessionB, transportB);
    const simA = build();
    const simB = build();

    // Each peer decides its orders locally; the other only learns them over the wire.
    // One tick per frame keeps the queued one-frame delivery delay inside the input
    // delay, so both peers stay on the same tick every round.
    const ROUNDS = 90;
    for (let r = 0; r < ROUNDS; r++) {
      if (r === 10) clientA.queueOrder(moveAll('A', vec(10, 10)));
      if (r === 20) clientB.queueOrder(moveAll('B', vec(0, -10)));
      clientA.runFrame(simA, DT, 1);
      clientB.runFrame(simB, DT, 1);
    }

    // Both peers executed exactly the same ticks.
    expect(sessionA.currentTick).toBe(sessionB.currentTick);
    expect(sessionA.currentTick).toBeGreaterThan(0);

    // The two simulations are bit-identical.
    expect(simA.dots.map((d) => d.id)).toEqual(simB.dots.map((d) => d.id));
    for (const a of simA.dots) {
      const b = simB.dots.find((d) => d.id === a.id)!;
      expect(a.pos.x).toBe(b.pos.x);
      expect(a.pos.y).toBe(b.pos.y);
      expect(a.vel.x).toBe(b.vel.x);
      expect(a.vel.y).toBe(b.vel.y);
      expect(a.hp).toBe(b.hp);
      expect(a.target).toEqual(b.target);
    }

    // Non-triviality guard: the A order actually retargeted the A dots on both
    // sims, into a formation clustered on the drawn point.
    const survivingA = simA.dots.filter((d) => d.side === 'A');
    expect(survivingA.length).toBeGreaterThan(0);
    expect(
      survivingA.every(
        (d) => d.target !== null && Math.abs(d.target.x - 10) <= 3 && Math.abs(d.target.y - 10) <= 3,
      ),
    ).toBe(true);
  });

  it('carries a local order to the peer over the transport (the peer applies what it never issued)', () => {
    // A single A dot per sim, no combat: the peer's copy can only be retargeted by
    // an order that crossed the transport, never by a local write.
    function build(): Simulation {
      const sim = new Simulation();
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) })); // no target: holds position
      return sim;
    }

    const [transportA, transportB] = createLoopbackPair();
    const clientA = new NetClient(new LockstepSession({ localPlayer: 'A', inputDelay: 2 }), transportA);
    const clientB = new NetClient(new LockstepSession({ localPlayer: 'B', inputDelay: 2 }), transportB);
    const simA = build();
    const simB = build();

    // Before any order, the peer's dot holds position.
    clientA.runFrame(simA, DT, 1);
    clientB.runFrame(simB, DT, 1);
    expect(simB.dots[0]!.target).toBeNull();

    clientA.queueOrder(moveAll('A', vec(50, 0)));
    for (let r = 0; r < 20; r++) {
      clientA.runFrame(simA, DT, 1);
      clientB.runFrame(simB, DT, 1);
    }

    // The peer (B), which never issued the order, applied it to its own copy.
    expect(simB.dots[0]!.target).toEqual({ x: 50, y: 0 });
  });

  it('sends a turn every executed tick even with no local orders, so the peer never stalls on silence', () => {
    // Only client A runs. It advances the pre-seeded startup window and must emit a
    // turn (with empty orders) for each tick it executes, or a peer could not tell
    // "did nothing" from "not yet arrived".
    const [transportA, transportB] = createLoopbackPair();
    const client = new NetClient(new LockstepSession({ localPlayer: 'A', inputDelay: 2 }), transportA);
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));

    const executed = client.runFrame(sim, DT, 10);

    // It ran the two pre-seeded ticks, then stalled with no remote turns.
    expect(executed).toBe(2);
    // The peer end received one turn per executed tick, each an empty no-op.
    const delivered = transportB.receive();
    expect(delivered).toHaveLength(2);
    expect(delivered.every((m) => m.kind === 'turn' && m.command.player === 'A')).toBe(true);
    expect(delivered.every((m) => m.kind === 'turn' && m.command.orders.length === 0)).toBe(true);
  });

  it('retains an order queued during a stalled frame and applies it once the session resumes', () => {
    // A user can queue a move while the game is stalled ("Waiting for player…");
    // the order must survive the stall and be sent on the first frame that advances.
    const [transportA] = createLoopbackPair();
    const session = new LockstepSession({ localPlayer: 'A', inputDelay: 2 });
    const client = new NetClient(session, transportA);
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) })); // no target: holds position

    // Run the startup window, then stall — no remote turns for tick 2 onward.
    client.runFrame(sim, DT, 10);
    expect(session.currentTick).toBe(2);

    // Queue an order during the stall; a frame that still cannot advance must not drop it.
    client.queueOrder(moveAll('A', vec(50, 0)));
    expect(client.runFrame(sim, DT, 10)).toBe(0);
    expect(sim.dots[0]!.target).toBeNull();

    // The remote turns arrive → the retained order is committed and applied.
    for (let tick = 2; tick <= 8; tick++) session.receiveTurn({ tick, player: 'B', orders: [] });
    for (let frame = 0; frame < 6; frame++) client.runFrame(sim, DT, 10);
    expect(sim.dots[0]!.target).toEqual({ x: 50, y: 0 });
  });

  it('advances at most maxTicks ready ticks per frame, running the rest on later frames', () => {
    const [transportA] = createLoopbackPair();
    const session = new LockstepSession({ localPlayer: 'A', inputDelay: 2 });
    const client = new NetClient(session, transportA);
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));

    // Make several future ticks satisfiable by supplying the remote player's turns.
    for (let tick = 2; tick <= 6; tick++) session.receiveTurn({ tick, player: 'B', orders: [] });

    // Many ticks are ready, but a single frame runs no more than the cap.
    const first = client.runFrame(sim, DT, 3);
    expect(first).toBe(3);
    expect(session.currentTick).toBe(3);

    // The remaining ready ticks execute on the next frame.
    const second = client.runFrame(sim, DT, 3);
    expect(second).toBeGreaterThan(0);
    expect(session.currentTick).toBeGreaterThan(3);
  });
});
