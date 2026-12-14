import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import { Simulation } from '../core/simulation';
import { vec } from '../core/vec2';
import type { MoveOrder } from '../input/order';
import { DEFAULT_INPUT_DELAY, LockstepSession } from './lockstep';

const DT = 1 / 60;

/** An order that sends every living dot of a team to a world destination. */
function moveAll(team: 'A' | 'B', destination: { x: number; y: number }): MoveOrder {
  return { owner: team, selection: { kind: 'all' }, path: [destination] };
}

/** A move order for an arbitrary participant (owner id), sending all its dots to a point. */
function moveFor(owner: string, destination: { x: number; y: number }): MoveOrder {
  return { owner, selection: { kind: 'all' }, path: [destination] };
}

describe('LockstepSession', () => {
  it('advances the input-delay startup window immediately, then stalls with no turns', () => {
    const session = new LockstepSession({ localPlayer: 'A', inputDelay: 2 });
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(100, 0) }));

    // The first `inputDelay` ticks are pre-seeded empty, so the sim starts before
    // any turn is exchanged.
    const advanced = session.advance(sim, DT);
    expect(advanced).toBe(2);
    expect(session.currentTick).toBe(2);
    expect(sim.dots[0]!.pos.x).toBeGreaterThan(0); // the two startup ticks stepped the sim

    // No turns have been committed for tick 2, so the session must not advance.
    expect(session.advance(sim, DT)).toBe(0);
    expect(session.currentTick).toBe(2);
  });

  it('honors the configured input delay for scheduling and startup, defaulting to DEFAULT_INPUT_DELAY', () => {
    // A non-default delay must drive both the scheduling offset and the length of
    // the pre-seeded startup window — proving the option is read, not hardcoded.
    const custom = new LockstepSession({ localPlayer: 'A', inputDelay: 3 });
    const first = custom.commitLocalTurn([]);
    expect(first.tick).toBe(3); // currentTick (0) + inputDelay (3)
    expect(first.player).toBe('A');
    expect(custom.commitLocalTurn([]).tick).toBe(4); // one tick per commit

    const simCustom = new Simulation();
    simCustom.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(100, 0) }));
    // The remote turns for tick 3 onward never arrive, so only the three
    // pre-seeded startup ticks run before the session stalls.
    expect(custom.advance(simCustom, DT)).toBe(3);

    // Omitting the delay falls back to a default-length startup window.
    const defaulted = new LockstepSession({ localPlayer: 'A' });
    const simDefault = new Simulation();
    simDefault.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(100, 0) }));
    expect(defaulted.advance(simDefault, DT)).toBe(DEFAULT_INPUT_DELAY);
  });

  it('advanceOne executes exactly one ready tick and reports whether it stepped', () => {
    const session = new LockstepSession({ localPlayer: 'A', inputDelay: 2 });
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(100, 0) }));

    // The two pre-seeded startup ticks are ready; advanceOne runs them one at a time.
    expect(session.advanceOne(sim, DT)).toBe(true);
    expect(session.currentTick).toBe(1);
    expect(session.advanceOne(sim, DT)).toBe(true);
    expect(session.currentTick).toBe(2);

    // The two true steps actually advanced the sim (not just the tick counter).
    const restingX = sim.dots[0]!.pos.x;
    expect(restingX).toBeGreaterThan(0);

    // Tick 2 has no turns yet, so advanceOne must not step the sim.
    expect(session.advanceOne(sim, DT)).toBe(false);
    expect(session.currentTick).toBe(2);
    expect(sim.dots[0]!.pos.x).toBe(restingX);
  });

  it('stalls when a remote turn is missing and resumes when it arrives', () => {
    const session = new LockstepSession({ localPlayer: 'A', inputDelay: 2 });
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(100, 0) }));

    session.advance(sim, DT); // run the startup window → currentTick 2
    expect(session.currentTick).toBe(2);

    // Local player commits tick 2, but the remote player's tick 2 is missing.
    const local = session.commitLocalTurn([]);
    expect(local.tick).toBe(2);
    expect(session.advance(sim, DT)).toBe(0);
    expect(session.currentTick).toBe(2);

    // The remote turn arrives → the session resumes.
    session.receiveTurn({ tick: 2, player: 'B', orders: [] });
    expect(session.advance(sim, DT)).toBe(1);
    expect(session.currentTick).toBe(3);
  });

  it('defers an order until its execute tick while intervening ticks run', () => {
    const session = new LockstepSession({ localPlayer: 'A', inputDelay: 2 });
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) })); // no target: holds position

    session.advance(sim, DT); // startup ticks 0,1 → currentTick 2
    expect(session.currentTick).toBe(2);

    // Queue three empty local turns, then the order — scheduling it for tick 5.
    session.commitLocalTurn([]); // tick 2
    session.commitLocalTurn([]); // tick 3
    session.commitLocalTurn([]); // tick 4
    session.commitLocalTurn([moveAll('A', vec(50, 0))]); // tick 5

    // Feed the remote turns one tick at a time; the order must stay un-applied
    // through every tick before its scheduled tick 5.
    for (let tick = 2; tick <= 4; tick++) {
      session.receiveTurn({ tick, player: 'B', orders: [] });
      session.advance(sim, DT);
      expect(sim.dots[0]!.target).toBeNull();
      expect(session.currentTick).toBe(tick + 1);
    }

    // The scheduled tick arrives → the order applies.
    session.receiveTurn({ tick: 5, player: 'B', orders: [] });
    session.advance(sim, DT);
    expect(sim.dots[0]!.target).toEqual({ x: 50, y: 0 });
    expect(session.currentTick).toBe(6);
  });

  it('drains both players orders within a single tick', () => {
    const session = new LockstepSession({ localPlayer: 'A', inputDelay: 2 });
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(10, 0) }));

    session.advance(sim, DT); // startup
    session.commitLocalTurn([moveAll('A', vec(50, 0))]);
    session.receiveTurn({ tick: 2, player: 'B', orders: [moveAll('B', vec(-50, 0))] });
    session.advance(sim, DT);

    expect(sim.dots.find((d) => d.id === 1)!.target).toEqual({ x: 50, y: 0 });
    expect(sim.dots.find((d) => d.id === 2)!.target).toEqual({ x: -50, y: 0 });
  });

  it('copies a committed order so later mutation of the caller order cannot move dots', () => {
    const session = new LockstepSession({ localPlayer: 'A', inputDelay: 2 });
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));

    session.advance(sim, DT); // startup
    // A ring selection centered on the dot, sending it to (50, 0).
    const order: MoveOrder = {
      owner: 'A',
      selection: { kind: 'radius', center: { x: 0, y: 0 }, radius: 5 },
      path: [{ x: 50, y: 0 }],
    };
    session.commitLocalTurn([order]);
    session.receiveTurn({ tick: 2, player: 'B', orders: [] });
    // Mutate the caller's order in place after committing: drag the ring off the
    // dot and move the destination. Neither must reach the scheduled command.
    if (order.selection.kind === 'radius') order.selection.center.x = 999;
    order.path[0]!.x = 999;

    session.advance(sim, DT);
    // The dot was still grabbed by the submit-time ring and sent to the
    // submit-time destination.
    expect(sim.dots[0]!.target).toEqual({ x: 50, y: 0 });
  });

  it('copies a received order so later mutation of the caller order cannot move dots', () => {
    const session = new LockstepSession({ localPlayer: 'A', inputDelay: 2 });
    const sim = new Simulation();
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(0, 0) }));

    session.advance(sim, DT); // startup
    session.commitLocalTurn([]); // local player has nothing to do this tick
    const order = moveAll('B', { x: -50, y: 0 });
    session.receiveTurn({ tick: 2, player: 'B', orders: [order] });
    order.path[0]!.x = 999; // mutate after the turn was received

    session.advance(sim, DT);
    expect(sim.dots[0]!.target).toEqual({ x: -50, y: 0 });
  });

  it('keeps two peers bit-identical when they exchange the same turns through a relay', () => {
    /** An identical starting clash: two A dots and two B dots closing on each other. */
    function build(): Simulation {
      const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1 });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(10, 0) }));
      sim.addDot(createDot({ id: 2, side: 'A', pos: vec(0, 2), target: vec(10, 0) }));
      sim.addDot(createDot({ id: 3, side: 'B', pos: vec(10, 0), target: vec(0, 0) }));
      sim.addDot(createDot({ id: 4, side: 'B', pos: vec(10, 2), target: vec(0, 0) }));
      return sim;
    }

    const peerA = new LockstepSession({ localPlayer: 'A', inputDelay: 2 });
    const peerB = new LockstepSession({ localPlayer: 'B', inputDelay: 2 });
    const simA = build();
    const simB = build();

    const TURNS = 90;
    for (let t = 0; t < TURNS; t++) {
      // Orders each peer decides locally; the other only ever learns them over the wire.
      const aOrders = t === 10 ? [moveAll('A', vec(10, 10))] : [];
      const bOrders = t === 20 ? [moveAll('B', vec(0, -10))] : [];
      const aTurn = peerA.commitLocalTurn(aOrders);
      const bTurn = peerB.commitLocalTurn(bOrders);
      // Relay: each committed turn is delivered to the OTHER peer.
      peerB.receiveTurn(aTurn);
      peerA.receiveTurn(bTurn);
      peerA.advance(simA, DT);
      peerB.advance(simB, DT);
    }

    // Both peers executed exactly the same ticks.
    expect(peerA.currentTick).toBe(peerB.currentTick);
    expect(peerA.currentTick).toBeGreaterThan(0);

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

    // Non-triviality guard: the relayed A order actually retargeted the A dots
    // into a formation clustered on the drawn point.
    const survivingA = simA.dots.filter((d) => d.side === 'A');
    expect(survivingA.length).toBeGreaterThan(0);
    expect(
      survivingA.every(
        (d) => d.target !== null && Math.abs(d.target.x - 10) <= 3 && Math.abs(d.target.y - 10) <= 3,
      ),
    ).toBe(true);
  });

  it('reports every applied order to the observer with tick, player, and grab count in drain order', () => {
    const applied: Array<{ tick: number; player: string; grabbed: number; kind: string }> = [];
    const session = new LockstepSession({
      localPlayer: 'A',
      inputDelay: 2,
      onTurnApplied: (tick, player, order, grabbed) => {
        applied.push({ tick, player, grabbed, kind: order.selection.kind });
      },
    });
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(10, 0) }));

    session.advance(sim, DT); // pre-seeded startup ticks carry no orders → no observer calls
    expect(applied).toEqual([]);

    session.commitLocalTurn([moveAll('A', vec(50, 0))]); // one A dot grabbed
    session.receiveTurn({ tick: 2, player: 'B', orders: [moveAll('B', vec(-50, 0))] }); // one B dot
    session.advance(sim, DT);

    // Both orders reported on tick 2, A before B (the fixed drain order), each grabbing one dot.
    expect(applied).toEqual([
      { tick: 2, player: 'A', grabbed: 1, kind: 'all' },
      { tick: 2, player: 'B', grabbed: 1, kind: 'all' },
    ]);
  });

  it('reports each executed tick to the tick observer, in order, once per step', () => {
    const ticks: number[] = [];
    const session = new LockstepSession({
      localPlayer: 'A',
      inputDelay: 2,
      onTickAdvanced: (tick) => ticks.push(tick),
    });
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));

    // Run the two startup ticks, then one more committed tick.
    session.advance(sim, DT);
    session.commitLocalTurn([]);
    session.receiveTurn({ tick: 2, player: 'B', orders: [] });
    session.advance(sim, DT);

    expect(ticks).toEqual([0, 1, 2]);
  });

  it('rejects a local participant that is not in the match roster', () => {
    // A localPlayer outside the roster would have its turns recorded under a key the
    // readiness/drain loops never check — silently dropping its input and letting ticks
    // advance without it. The session must reject this loudly at construction.
    expect(() => new LockstepSession({ localPlayer: 'D', players: ['A', 'B', 'C'] })).toThrow();
  });

  it('drains three participants orders in ascending id order within a tick, regardless of roster or arrival order', () => {
    const applied: Array<{ tick: number; player: string }> = [];
    // The roster is deliberately given out of ascending order.
    const session = new LockstepSession({
      localPlayer: 'A',
      players: ['C', 'A', 'B'],
      inputDelay: 2,
      onTurnApplied: (tick, player) => applied.push({ tick, player }),
    });
    const sim = new Simulation({ sides: ['A', 'B', 'C'] });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(10, 0) }));
    sim.addDot(createDot({ id: 3, side: 'C', pos: vec(20, 0) }));

    session.advance(sim, DT); // pre-seeded startup ticks carry no orders → no observer calls
    expect(applied).toEqual([]);

    // Local A commits; the two remotes arrive out of ascending order (C before B).
    session.commitLocalTurn([moveFor('A', vec(50, 0))]);
    session.receiveTurn({ tick: 2, player: 'C', orders: [moveFor('C', vec(50, 20))] });
    session.receiveTurn({ tick: 2, player: 'B', orders: [moveFor('B', vec(-50, 0))] });
    session.advance(sim, DT);

    // Applied in ascending participant id order A, B, C — not roster order, not arrival order.
    expect(applied).toEqual([
      { tick: 2, player: 'A' },
      { tick: 2, player: 'B' },
      { tick: 2, player: 'C' },
    ]);
  });

  it('stalls until every one of three participants has committed a turn, then resumes', () => {
    const session = new LockstepSession({ localPlayer: 'A', players: ['A', 'B', 'C'], inputDelay: 2 });
    const sim = new Simulation({ sides: ['A', 'B', 'C'] });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(100, 0) }));

    session.advance(sim, DT); // run the startup window → currentTick 2
    expect(session.currentTick).toBe(2);
    const restingX = sim.dots[0]!.pos.x;

    // A and B are ready for tick 2, but the third participant C is missing.
    session.commitLocalTurn([]); // A
    session.receiveTurn({ tick: 2, player: 'B', orders: [] });
    expect(session.advance(sim, DT)).toBe(0);
    expect(session.currentTick).toBe(2);
    expect(sim.dots[0]!.pos.x).toBe(restingX); // no state change while stalled

    // The third participant's turn arrives → the session resumes exactly one tick.
    session.receiveTurn({ tick: 2, player: 'C', orders: [] });
    expect(session.advance(sim, DT)).toBe(1);
    expect(session.currentTick).toBe(3);
    expect(sim.dots[0]!.pos.x).toBeGreaterThan(restingX);
  });

  it('keeps three peers bit-identical when each relays its own turns to the other two', () => {
    /** Three far-apart dots, one per side, that never fight — isolating movement determinism. */
    function build(): Simulation {
      const sim = new Simulation({ sides: ['A', 'B', 'C'] });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(30, 0) }));
      sim.addDot(createDot({ id: 2, side: 'B', pos: vec(0, 20), target: vec(30, 20) }));
      sim.addDot(createDot({ id: 3, side: 'C', pos: vec(0, 40), target: vec(30, 40) }));
      return sim;
    }

    const roster = ['A', 'B', 'C'];
    const peerA = new LockstepSession({ localPlayer: 'A', players: roster, inputDelay: 2 });
    const peerB = new LockstepSession({ localPlayer: 'B', players: roster, inputDelay: 2 });
    const peerC = new LockstepSession({ localPlayer: 'C', players: roster, inputDelay: 2 });
    const simA = build();
    const simB = build();
    const simC = build();

    const TURNS = 90;
    for (let t = 0; t < TURNS; t++) {
      // Each peer decides its own orders locally; the others only learn them over the relay.
      const aTurn = peerA.commitLocalTurn(t === 10 ? [moveFor('A', vec(10, 10))] : []);
      const bTurn = peerB.commitLocalTurn(t === 20 ? [moveFor('B', vec(0, -10))] : []);
      const cTurn = peerC.commitLocalTurn(t === 30 ? [moveFor('C', vec(-10, 0))] : []);
      // Full relay: each committed turn is delivered to the OTHER two peers.
      peerB.receiveTurn(aTurn);
      peerC.receiveTurn(aTurn);
      peerA.receiveTurn(bTurn);
      peerC.receiveTurn(bTurn);
      peerA.receiveTurn(cTurn);
      peerB.receiveTurn(cTurn);
      peerA.advance(simA, DT);
      peerB.advance(simB, DT);
      peerC.advance(simC, DT);
    }

    // All three peers executed exactly the same ticks.
    expect(peerA.currentTick).toBe(peerB.currentTick);
    expect(peerB.currentTick).toBe(peerC.currentTick);
    expect(peerA.currentTick).toBeGreaterThan(0);

    // The three simulations are bit-identical, dot for dot.
    for (const sim of [simB, simC]) {
      expect(sim.dots.map((d) => d.id)).toEqual(simA.dots.map((d) => d.id));
      for (const a of simA.dots) {
        const other = sim.dots.find((d) => d.id === a.id)!;
        expect(other.pos.x).toBe(a.pos.x);
        expect(other.pos.y).toBe(a.pos.y);
        expect(other.vel.x).toBe(a.vel.x);
        expect(other.vel.y).toBe(a.vel.y);
        expect(other.hp).toBe(a.hp);
        expect(other.target).toEqual(a.target);
      }
    }

    // Non-triviality: every relayed order actually retargeted its dot on every peer.
    for (const sim of [simA, simB, simC]) {
      expect(sim.dots.find((d) => d.id === 1)!.target).toEqual({ x: 10, y: 10 });
      expect(sim.dots.find((d) => d.id === 2)!.target).toEqual({ x: 0, y: -10 });
      expect(sim.dots.find((d) => d.id === 3)!.target).toEqual({ x: -10, y: 0 });
    }
  });
});
