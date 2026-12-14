import { describe, expect, it } from 'vitest';
import type { MoveOrder } from '../input/order';
import { linearCpMatchDefinition } from '../core/matchdef';
import type { TurnCommand } from './command';
import type { NetMessage, TurnMessage } from './transport';
import { createLoopbackPair } from './transport';

/** An order that sends every living dot of a team to a world destination. */
function moveAll(team: 'A' | 'B', destination: { x: number; y: number }): MoveOrder {
  return { owner: team, selection: { kind: 'all' }, path: [destination] };
}

/** A turn wire message carrying one player's orders for a tick. */
function turn(tick: number, player: 'A' | 'B', orders: MoveOrder[]): TurnMessage {
  return { kind: 'turn', command: { tick, player, orders } };
}

/** Pull the turn commands out of a drained batch (dropping any non-turn kinds). */
function turnsOf(messages: NetMessage[]): TurnCommand[] {
  return messages.filter((m): m is TurnMessage => m.kind === 'turn').map((m) => m.command);
}

describe('createLoopbackPair', () => {
  it('delivers a message sent on one endpoint to the other, never back to the sender', () => {
    const [a, b] = createLoopbackPair();

    a.send(turn(2, 'A', []));
    // The peer receives it; the sender's own inbox stays empty.
    expect(turnsOf(b.receive()).map((c) => c.player)).toEqual(['A']);
    expect(a.receive()).toEqual([]);

    b.send(turn(2, 'B', []));
    expect(turnsOf(a.receive()).map((c) => c.player)).toEqual(['B']);
    expect(b.receive()).toEqual([]);
  });

  it('queues messages in send order and empties the inbox on each drain', () => {
    const [a, b] = createLoopbackPair();

    a.send(turn(2, 'A', []));
    a.send(turn(3, 'A', []));

    // A single drain returns everything queued since the last drain, in order.
    expect(turnsOf(b.receive()).map((c) => c.tick)).toEqual([2, 3]);
    // The inbox is now empty — a second drain returns nothing.
    expect(b.receive()).toEqual([]);

    a.send(turn(4, 'A', []));
    expect(turnsOf(b.receive()).map((c) => c.tick)).toEqual([4]);
  });

  it('copies a message on send so mutating the original cannot change what the peer drains', () => {
    const [a, b] = createLoopbackPair();
    const order = moveAll('A', { x: 5, y: 0 });
    const message = turn(2, 'A', [order]);

    a.send(message);
    // Mutate the caller's objects after handing them to the transport.
    message.command.tick = 999;
    order.path[0]!.x = 999;

    const received = turnsOf(b.receive());
    expect(received).toHaveLength(1);
    expect(received[0]!.tick).toBe(2);
    expect(received[0]!.orders[0]!.path[0]!.x).toBe(5);
  });

  it('delivers a start handshake message to the peer and copies it on send', () => {
    const [a, b] = createLoopbackPair();
    const def = linearCpMatchDefinition({ seed: 7 });
    const message: NetMessage = { kind: 'start', def, participantId: 'A' };
    const armySize = def.tuning.armySize;

    a.send(message);
    // Mutate the caller's objects (including nested tuning) after handing them over.
    def.seed = 999;
    def.tuning.armySize = 999;

    const received = b.receive();
    expect(received).toHaveLength(1);
    const start = received[0]!;
    expect(start.kind).toBe('start');
    if (start.kind === 'start') {
      expect(start.def.seed).toBe(7);
      expect(start.participantId).toBe('A');
      expect(start.def.tuning.armySize).toBe(armySize);
    }
    // Never delivered back to the sender.
    expect(a.receive()).toEqual([]);
  });
});
