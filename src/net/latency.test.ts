import { expect, it } from 'vitest';
import { RoomManager } from '../server/room';
import type { Connection } from '../server/room';
import { createLoopbackPair } from './transport';
import type { StartMessage } from './transport';
import { linearCpMatchDefinition } from '../core/matchdef';

it.each([[2, 2, 8], [2, 1, 2], [1, 2, 2]])('negotiates compatible startup for host v%i / guest v%i', (hostVersion, guestVersion, expected) => {
  function connection() {
    let deliver = (_: string) => {};
    const frames: { kind: string; inputDelay?: number }[] = [];
    const conn: Connection = { send: raw => frames.push(JSON.parse(raw)), close() {}, onMessage: cb => { deliver = cb; }, onClose() {} };
    return { conn, frames, send: (message: object) => deliver(JSON.stringify(message)) };
  }
  const rooms = new RoomManager({ nextCode: () => 'ABCD' });
  const host = connection(), guest = connection();
  rooms.connect(host.conn); rooms.connect(guest.conn);
  host.send({ kind: 'create', protocol: hostVersion });
  guest.send({ kind: 'join', code: 'ABCD', protocol: guestVersion });
  host.send({ kind: 'begin' });
  for (const peer of [host, guest]) expect(peer.frames.find(f => f.kind === 'start')!.inputDelay ?? 2).toBe(expected);
});

it('preserves the negotiated startup delay across a loopback handshake', () => {
  const [a, b] = createLoopbackPair();
  const start: StartMessage = { kind: 'start', def: linearCpMatchDefinition({ seed: 7 }), participantId: 'A', inputDelay: 8 };
  a.send(start);
  expect((b.receive()[0] as StartMessage).inputDelay).toBe(8);
});
