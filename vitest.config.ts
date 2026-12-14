import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.ts', 'design/trailer/**/*.test.ts'],
    setupFiles: ['./vitest.setup.ts'],
    // The closed-loop AI and arena tests step a real simulation for up to two match-minutes,
    // which under a loaded parallel run outlasts the 5 s default.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/core/**', 'src/render/**', 'src/input/**', 'src/net/**', 'src/server/**', 'src/app/**', 'src/ai/**', 'src/menu/**', 'src/logging/**', 'src/replay/**', 'src/campaign/**', 'src/modes/**'],
      // The DOM boundary (canvas/pointer/rAF/WebSocket wiring) is not unit-tested; its
      // pure inputs — menu model, layout/hit-testing, and every renderer — are covered
      // in their own modules. `src/logging/store.ts` is dev-server fs glue driven by
      // the Vite plugin; it is exercised by store.test.ts but not the browser build.
      exclude: ['src/app/main.ts', 'src/app/hud-dom.ts', 'src/app/campaign-dom.ts', 'src/app/fx-controls-dom.ts', 'src/app/dialogue-dom.ts', 'src/app/music.ts', 'src/app/audio.ts'],
      reporter: ['text', 'html'],
    },
  },
});
