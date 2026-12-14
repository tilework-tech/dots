import { defineConfig } from 'vite';

/**
 * Build config for the standalone Node server (`server.ts`). A Vite SSR build
 * resolves the project's extensionless relative imports (which `moduleResolution:
 * "bundler"` allows but `tsc` will not rewrite into runnable Node ESM) and bundles
 * the local source into one runnable file, leaving `ws`, `sirv`, and Node built-ins
 * external so they resolve from the production `dependencies` at runtime.
 *
 * Output: `dist/server/server.js`, run with `node dist/server/server.js` (the
 * package is `"type": "module"`, so the emitted `.js` is ESM).
 */
export default defineConfig({
  build: {
    ssr: 'server.ts',
    outDir: 'dist/server',
    emptyOutDir: true,
    target: 'node20',
    rollupOptions: {
      output: { entryFileNames: 'server.js' },
    },
  },
});
