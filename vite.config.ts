import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import { RoomManager } from './src/server/index';
import { attachRooms, nodeScheduler } from './src/server/host';
import { appendLog, listLogs, readLog } from './src/logging/store';

// The project root holds index.html, which loads src/app/main.ts. Vitest keeps
// its own standalone vitest.config.ts (node environment, no DOM), so the test
// run is unaffected by this browser build config. The web bundle goes to
// dist/web so it never collides with the tsc library emit (dist/core, ...).

/**
 * Dev-server plugin: run the private-rooms server on the same port as Vite by
 * claiming only WebSocket upgrades to `/game` (see {@link attachRooms}). Vite's own
 * HMR socket claims the HMR path, and any non-`/game` upgrade is left for it. The
 * adapter and upgrade wiring are shared with the standalone production server
 * (`server.ts`) through `src/server/host.ts`, so there is one copy.
 */
function roomServerPlugin(): Plugin {
  return {
    name: 'dots-room-server',
    configureServer(server) {
      const rooms = new RoomManager({ setTimer: nodeScheduler });
      // Co-hosted with Vite's HMR upgrade handler: only claim `/game`, and leave
      // every other upgrade (HMR) for Vite rather than destroying it.
      if (server.httpServer) attachRooms(server.httpServer, rooms, { rejectOtherPaths: false });
    },
  };
}

/** Directory match logs are appended to (git-ignored), under the worktree root. */
const LOG_DIR = resolve(process.cwd(), 'logs');

/**
 * Dev-server plugin: a tiny disk log sink so matches are observable and replayable
 * during local development. `configureServer` never runs in the production build,
 * so this endpoint is inherently dev-only. Registered before Vite's internal
 * middlewares so `/__log*` is answered here rather than by the SPA HTML fallback.
 *
 * - `POST /__log/<runId>`  append the JSONL request body to `logs/<runId>.jsonl`
 * - `GET  /__log`          list the `.jsonl` log files
 * - `GET  /__log/<file>`   serve one log file
 *
 * All path-safety and byte shaping live in `src/logging` (sink/store); this only
 * plumbs HTTP. A bad run id / filename is a 400 / 404, never a traversal.
 */
function logSinkPlugin(): Plugin {
  return {
    name: 'dots-log-sink',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0]!;
        if (url !== '/__log' && !url.startsWith('/__log/')) return next();

        if (req.method === 'GET' && url === '/__log') {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(listLogs(LOG_DIR)));
          return;
        }

        const name = decodeURIComponent(url.slice('/__log/'.length));

        if (req.method === 'POST') {
          const chunks: Buffer[] = [];
          req.on('data', (c: Buffer) => chunks.push(c));
          req.on('end', () => {
            const ok = appendLog(LOG_DIR, name, Buffer.concat(chunks).toString('utf8'));
            res.statusCode = ok ? 204 : 400;
            res.end();
          });
          req.on('error', () => {
            res.statusCode = 500;
            res.end();
          });
          return;
        }

        if (req.method === 'GET') {
          const contents = readLog(LOG_DIR, name);
          if (contents === null) {
            res.statusCode = 404;
            res.end();
            return;
          }
          res.setHeader('content-type', 'application/x-ndjson');
          res.end(contents);
          return;
        }

        next();
      });
    },
  };
}

/**
 * Public base path. Defaults to `/` for the dev server and the standalone server;
 * the GitHub Pages build (`npm run build:pages`) serves from the project subpath.
 */
const BASE = process.env.VITE_BASE ?? '/';

export default defineConfig({
  base: BASE,
  plugins: [roomServerPlugin(), logSinkPlugin()],
  build: {
    outDir: 'dist/web',
    rollupOptions: { input: { game: resolve(process.cwd(), 'index.html'), moodboard: resolve(process.cwd(), 'moodboard.html') } },
  },
});
