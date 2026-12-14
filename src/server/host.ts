/**
 * The Node I/O boundary of the rooms server: the glue that adapts a real `ws`
 * socket to the pure {@link Connection} port and mounts a {@link RoomManager} on a
 * `node:http` server, claiming only WebSocket upgrades to `/game`. It is shared by
 * both hosts of the room server — the standalone production entry (`server.ts`) and
 * the Vite dev-server plugin (`vite.config.ts`) — so the adapter exists in exactly
 * one place.
 *
 * Like the rest of `src/server` this file imports its Node dependencies as modules
 * (`ws`, `node:http`, `node:timers`, `node:url`) rather than reaching for Node
 * globals, so it type-checks under the same DOM-free config as the pure core. It is
 * deliberately *not* re-exported by the pure `index.ts` barrel, so the browser
 * bundle never pulls `ws` in.
 */

import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import type { Server } from 'node:http';
import { setTimeout as nodeSetTimeout, clearTimeout as nodeClearTimeout, setInterval as nodeSetInterval, clearInterval as nodeClearInterval } from 'node:timers';
import { URL } from 'node:url';
import type { Connection, RoomManager, TimerScheduler } from './room';

/**
 * The real idle-reaper scheduler backed by Node timers. Injected into a
 * {@link RoomManager} at the boundary so the pure layer never names a timer global.
 */
export const nodeScheduler: TimerScheduler = (callback, ms) => {
  const id = nodeSetTimeout(callback, ms);
  return () => nodeClearTimeout(id);
};

/**
 * Adapt a real `ws` socket to the room manager's DOM/Node-free {@link Connection}
 * port. A `ws` socket is an `EventEmitter`: an `'error'` emitted with no listener
 * throws uncaught and takes the server down, so we close on error and let the
 * following `'close'` drive teardown. `ws` v8 delivers a `Buffer` on `'message'`;
 * it is normalized to the string the relay forwards.
 */
export function toConnection(ws: WebSocket): Connection {
  ws.on('error', () => ws.close());
  return {
    send: (data) => {
      if (ws.readyState === ws.OPEN) ws.send(data);
    },
    close: (code, reason) => ws.close(code, reason),
    onMessage: (listener) => ws.on('message', (data) => listener(data.toString())),
    onClose: (listener) => ws.on('close', () => listener()),
  };
}

/** Where the room server listens and how it treats upgrades to other paths. */
export interface AttachRoomsOptions {
  /** The WebSocket path the room server claims. Defaults to `/game`. */
  path?: string;
  /** Ping period; silent peers are terminated after one unanswered interval. */
  heartbeatIntervalMs?: number;
  /**
   * Whether to destroy an upgrade whose path is not {@link AttachRoomsOptions.path}.
   * `true` (default) for a standalone server that owns the port — an unknown path is
   * an invalid client, so reject it. `false` when co-hosting with another upgrade
   * handler (Vite's HMR socket): return without destroying so that handler still
   * receives its own upgrades.
   */
  rejectOtherPaths?: boolean;
}

/**
 * Mount the rooms server on an existing `node:http` server: attach a
 * `noServer`-mode `WebSocketServer` and hand it only the upgrades whose path is
 * {@link AttachRoomsOptions.path}. An upgrade on another path is destroyed (a
 * standalone server) or left for a co-hosted handler (the Vite dev server). Returns
 * the `WebSocketServer` so a caller can close it on shutdown.
 */
export function attachRooms(server: Server, rooms: RoomManager, options: AttachRoomsOptions = {}): WebSocketServer {
  const path = options.path ?? '/game';
  const rejectOtherPaths = options.rejectOtherPaths ?? true;
  const wss = new WebSocketServer({ noServer: true });
  const alive = new Set<WebSocket>();
  wss.on('connection', (ws) => {
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    ws.on('close', () => alive.delete(ws));
    rooms.connect(toConnection(ws));
  });
  const heartbeat = nodeSetInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.delete(ws)) ws.terminate();
      else ws.ping();
    }
  }, options.heartbeatIntervalMs ?? 10_000);
  heartbeat.unref();
  wss.on('close', () => nodeClearInterval(heartbeat));
  server.on('close', () => nodeClearInterval(heartbeat));
  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url ?? '/', 'ws://localhost');
    if (pathname !== path) {
      if (rejectOtherPaths) socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  return wss;
}
