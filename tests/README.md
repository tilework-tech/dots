# Browser checks

These scripts exercise the production app and browser Canvas API with Playwright. The terrain checks use Python; the portrait and touch-loupe checks use Node through the existing headed browser. Use an environment where the relevant Playwright package and Chromium are already installed; no new application dependency is required.

Start `npm run dev -- --host 127.0.0.1 --port 5173`, then run:

```sh
python tests/terrain-browser.py
python tests/terrain-cache.py
python tests/terrain-feedback.py
/tmp/dots-e2e/venv/bin/python tests/wall-browser.py
```

The scripts wait for the page's `load` event, not `networkidle`: the development-only match log posts every 500 ms, so a running match never goes network-idle.

`DOTS_TEST_URL` overrides the local server URL. `HEADED=1` runs the mission checks in a visible browser when a display is available. Screenshots are written to `/tmp/terrain-*.png` for visual comparison with the moodboard.

To run the wall checks in a visible browser using the existing virtual environment and display:

```sh
HEADED=1 DISPLAY=:1 /tmp/dots-e2e/venv/bin/python tests/wall-browser.py
```

The mission checks cover shipped scenarios at DPR 1 and 2, fit/zoom, transparent asset decoding and missing-art fallback. The cache regression covers water removal/restoration while obstacle membership changes inside the same array. The feedback regression verifies sharp cliff edges and cached/fresh drawing equivalence after camera changes, resize and atlas loading; it also checks overhead bridge geometry through the production rendering boundary. Vitest covers map loading, structure layering/state/orientation and selective region overlays.

The wall regression checks real browser Canvas pixels for transverse cap joints, a uniform top surface across wall thickness, matching appearance without raster assets, continuous overlapping circular/rectangular caps, and exposed ground in authored gate openings. It then opens Castle, Pass and Hillfort at DPR 1 and 2, captures fit and zoom views in `/tmp/walls-*.png`, and checks for browser errors.

## Music

Run `node tests/music.mjs` against the dev server. It checks that the two menus share a Music choice across reloads, that Sound remains independent and that the browser test downloads no music.

## Quick Start

Run `node tests/quick-start.mjs` against the dev server with a headed browser listening on CDP. It checks default focus and Enter, then clicks Quick Start after changing the setup. It reads the match replay header to verify the game settings and checks that the saved choices survive.

## War table links

Run `node tests/menu-links.mjs` against the dev server with a headed browser listening on CDP. Set `DOTS_TEST_URL` or `DOTS_CDP_URL` to override the defaults. The check covers placement on a short landscape screen, keyboard order, accessible names, destinations, new tabs and visibility through setup and match entry.

## Campaign character portraits

`character-portraits.mjs` uses `playwright-core` to connect to a running Chromium browser through CDP at `http://127.0.0.1:9222` (`DOTS_CDP_URL` can override it). With the dev server running on port 5173, run:

```sh
node tests/character-portraits.mjs
```

To check a built GitHub Pages preview served on port 4173, including its asset-path prefix, run:

```sh
DOTS_TEST_URL=http://127.0.0.1:4173/projects-dots/ node tests/character-portraits.mjs
```

The check exercises desktop and emulated iPhone 13 portrait/landscape views: briefing cast selection, enemy labels, portrait loading and dimensions, file-size budgets, missing-image captions, orientation, scrolling and mission launch. Screenshots and the result JSON are written to `.local/pr-proof/`.

## Touch loupe fog

With the dev server running on port 5173 and a running Chromium browser available through CDP, run:

```sh
node tests/thumb-fog.mjs
```

`DOTS_TEST_URL` and `DOTS_CDP_URL` override the app and CDP URLs. The script opens its own page in the existing browser, emulates a landscape phone, and draws an ordinary touch route into undiscovered ground. It compares a magnified loupe pixel with the opaque fog canvas to check that terrain stays hidden beneath the fog. It writes `probes/proof-thumb/phone-fog-loupe.png` and closes its page when finished.

## Order boxes and whole-army gestures

`whole-army-dismiss.mjs` plays the Hunt on desktop and a landscape phone. It checks that continuing an order never sends troops or counts as the first click of a double-click. It also checks that two presses send one order, that the reading pause holds play and that a drag survives an incoming order. Set `DOTS_CDP_URL` to use a running Chrome instance, or `DOTS_CHROME` to choose a local executable.

```sh
DOTS_TEST_URL=http://127.0.0.1:5173/ node tests/whole-army-dismiss.mjs
```

## Dialogue box closes

`dialogue-box-closes.mjs` taps through Pass's opening order on a landscape phone and checks the box goes silent and the veil lifts when nothing else is queued to say. It used to stay up reading "Tap to continue" while play ran. With the dev server on port 5173: `node tests/dialogue-box-closes.mjs` (`DOTS_CHROME` overrides the Chrome path).

## Match HUD

Both checks connect to Chrome on port 9222 and the game on port 5173 by default. Override the endpoints with `DOTS_CDP_URL` and `DOTS_TEST_URL`.

- `node tests/match-hud.mjs` checks the Domination score bars, ☰ controls, outside dismissal, Escape, the paused clock, Resume and Leave match. It also works against a static preview.
- `node tests/match-pause.mjs` requires the Vite dev server for the simulation clock and online rooms. It checks drag cancellation and key repeat, campaign dialogue priority, solo pause and resume, and continued play with the menu open in a two-player room.

## Browser analytics

Connect to a running Chrome instance on port 9222 or set `DOTS_CDP_URL` to its debugging endpoint. Run the following from the repository root.

```sh
VITE_POSTHOG_KEY=local-test npm run build:web && node tests/analytics.mjs
```

[The check](analytics.mjs) serves the built game from disk through Playwright and intercepts PostHog requests. It checks event counts and privacy, opt-outs and menu use when the SDK is blocked. No live site or local server is required. Set `window.__DOTS_NO_ANALYTICS__ = true` before navigation in other browser checks.
