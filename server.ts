/**
 * Standalone production entry for the private-rooms server: one Node process that
 * serves the built single-page app (`dist/web`) over HTTP and hosts the `/game`
 * WebSocket rooms, intended to run on a single instance behind a Caddy reverse
 * proxy (see DEPLOY.md). It composes the same pieces the Vite dev plugin uses — a
 * `RoomManager` and the `src/server/host.ts` boundary — plus a static file server.
 *
 * Rooms live in this process's memory, so every peer of a room must reach the same
 * process. That is correct for a single instance; scaling to multiple instances
 * would need sticky routing or a shared store (deliberately out of scope).
 *
 * This is a Node I/O entry (like `vite.config.ts`): it is not part of the browser
 * bundle and is type-checked under `tsconfig.server.json` with Node globals.
 */

import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import sirv from 'sirv';
import { RoomManager } from './src/server/index';
import { attachRooms, nodeScheduler } from './src/server/host';
import { createRecordingStore } from './src/server/recording-store';

/** The port to listen on; overridable so the reverse proxy can reach a fixed internal port. */
const PORT = Number(process.env.PORT ?? 8080);
/** The built SPA directory (`npm run build:web`), resolved from the launch cwd. */
const WEB_DIR = process.env.WEB_DIR ?? resolve(process.cwd(), 'dist/web');

// `single: true` serves index.html for any unmatched non-asset route, so the SPA's
// deep-links (a shared `?room=CODE` link is a query on `/`, but this keeps history
// routing working too) resolve to the app instead of a 404.
const serveStatic = sirv(WEB_DIR, { single: true, etag: true });

const server = createServer((req, res) => {
  serveStatic(req, res, () => {
    res.statusCode = 404;
    res.end('Not found');
  });
});

/** The deployed commit (the deploy writes it beside the SPA); a local build has none. */
function readBuild(): string {
  try {
    return readFileSync(resolve(WEB_DIR, 'version.txt'), 'utf8').trim() || 'dev';
  } catch {
    return 'dev';
  }
}

// Matches are recorded only where a bucket is configured, which is the deployment's choice.
const bucket = process.env.RECORDINGS_BUCKET;
const recordings = bucket ? createRecordingStore({ bucket }) : null;

const rooms = new RoomManager({
  setTimer: nodeScheduler,
  build: readBuild(),
  onRecording: recordings === null ? undefined : text => recordings.save('online', text),
});
const wss = attachRooms(server, rooms);

server.listen(PORT, () => {
  console.log(`dots rooms server listening on http://localhost:${PORT} (WebSocket path /game, static ${WEB_DIR})`);
});

/**
 * Graceful shutdown on a termination signal: stop accepting new connections, tell
 * every live WebSocket peer the server is going away (close code 1001), and exit
 * once the HTTP server drains and the matches in play are recorded — with a hard 5s
 * backstop so a stuck socket or write cannot hang the process.
 */
function shutdown(signal: string): void {
  console.log(`${signal} received; shutting down`);
  setTimeout(() => process.exit(0), 5000).unref();
  rooms.shutdown();
  for (const client of wss.clients) client.close(1001, 'server shutting down');
  const closed = new Promise<void>(done => server.close(() => done()));
  void Promise.all([closed, recordings?.idle()]).then(() => process.exit(0));
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
