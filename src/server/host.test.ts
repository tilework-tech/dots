import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { RoomManager } from './room';
import { attachRooms } from './host';

/** Resolve once the socket opens; reject if it errors first (e.g. upgrade refused). */
function opened(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

/** Resolve with the next inbound JSON frame on `ws` that satisfies `match`. */
function nextMessage(ws: WebSocket, match: (m: { kind?: string }) => boolean): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const onMessage = (data: unknown): void => {
      const parsed = JSON.parse(String(data)) as Record<string, unknown>;
      if (match(parsed)) {
        ws.off('message', onMessage);
        resolve(parsed);
      }
    };
    ws.on('message', onMessage);
  });
}

/** Boot a room server on an ephemeral port and return its port + a teardown. */
async function bootServer(rooms: RoomManager): Promise<{ port: number; stop: () => Promise<void> }> {
  const server = createServer();
  attachRooms(server, rooms);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('standalone room server', () => {
  it('runs the create/join/begin handshake over real WebSockets and starts both peers', async () => {
    const rooms = new RoomManager({ nextSeed: () => 999, nextCode: () => 'AAAA' });
    const { port, stop } = await bootServer(rooms);

    const hostWs = new WebSocket(`ws://localhost:${port}/game`);
    await opened(hostWs);
    hostWs.send(JSON.stringify({ kind: 'create' }));
    const created = await nextMessage(hostWs, (m) => m.kind === 'created');
    expect(created.code).toBe('AAAA');

    const guestWs = new WebSocket(`ws://localhost:${port}/game`);
    await opened(guestWs);
    guestWs.send(JSON.stringify({ kind: 'join', code: 'AAAA' }));
    await nextMessage(guestWs, (m) => m.kind === 'joined');
    await nextMessage(hostWs, (m) => m.kind === 'peer-joined');

    hostWs.send(JSON.stringify({ kind: 'begin' }));
    const startHost = await nextMessage(hostWs, (m) => m.kind === 'start');
    const startGuest = await nextMessage(guestWs, (m) => m.kind === 'start');
    // Both peers get the shared definition (same seed) with their own participant id —
    // the deterministic handshake.
    expect(startHost.participantId).toBe('A');
    expect(startGuest.participantId).toBe('B');
    expect((startHost.def as { seed: number }).seed).toBe(999);
    expect((startGuest.def as { seed: number }).seed).toBe(999);

    hostWs.close();
    guestWs.close();
    await stop();
  });

  it('rejects a WebSocket upgrade on any path other than /game', async () => {
    const { port, stop } = await bootServer(new RoomManager());

    const stray = new WebSocket(`ws://localhost:${port}/not-game`);
    const rejected = await new Promise<boolean>((resolve) => {
      stray.once('open', () => resolve(false));
      stray.once('error', () => resolve(true));
    });

    expect(rejected).toBe(true);
    await stop();
  });
});
