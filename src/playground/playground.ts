/**
 * The generation-playground decision model (spec §"Generation playground"): a pure
 * reducer mapping a tapped control to the next playground state, plus a deterministic
 * adapter that turns a state into an inspectable generation view. Like the main-menu
 * model (`../menu/menu.ts`) it holds no geometry and performs no side effects — the
 * impure DOM shell (`app/main.ts`) owns the random reseed and the launch — so it is
 * trivially unit-testable. Screen geometry, hit-testing, and drawing live in
 * `render/playground.ts`.
 *
 * The playground's only game type is 5CP (the sole themed mode in this scope); the
 * developer picks the theme and steps the seed, and the deterministic
 * {@link generatePlaygroundView} runs the theme-aware generator so the seed shown is
 * exactly the seed the generator was fed — the "preview == play" guarantee.
 */

import { generate5cp } from '../core/index';
import type { Generate5cpResult, Theme } from '../core/index';

/** Which inspection overlay the preview draws over the map. */
export type OverlayMode = 'off' | 'footprints' | 'passability';

/** The playground's selectable inputs: the themed vocabulary, the map seed, and the overlay. */
export interface PlaygroundState {
  theme: Theme;
  seed: number;
  overlay: OverlayMode;
}

/** The overlay cycle order, stepped by the single overlay control. */
const OVERLAY_CYCLE: readonly OverlayMode[] = ['off', 'footprints', 'passability'];

/**
 * A fresh playground: the first theme, seed 1, no overlay. Frozen because it is a
 * shared module constant — callers hold it as their initial state and the reducer only
 * ever returns fresh states, so nothing should mutate it in place.
 */
export const DEFAULT_PLAYGROUND_STATE: PlaygroundState = Object.freeze({
  theme: 'freight-yard',
  seed: 1,
  overlay: 'off',
});

/**
 * A tappable playground control: pick a theme, step the seed, ask for a fresh random
 * seed, cycle the inspection overlay, or play the previewed map. The output of
 * hit-testing (`render/playground.ts`) and the input to {@link applyPlaygroundTap}.
 */
export type PlaygroundRegion =
  | { kind: 'theme'; theme: Theme }
  | { kind: 'seed-step'; delta: number }
  | { kind: 'seed-random' }
  | { kind: 'overlay' }
  | { kind: 'play' };

/**
 * What a resolved tap asks the DOM shell to do beyond the pure state change: nothing,
 * draw a fresh random seed (the shell owns the impure `Math.random`), or launch the
 * currently-previewed map. Keeping the impure work as an intent leaves the reducer
 * pure and deterministic.
 */
export type PlaygroundAction =
  | { kind: 'none' }
  | { kind: 'reseed-random' }
  | { kind: 'play' };

/**
 * Apply a resolved tap. A theme / seed-step / overlay tap re-selects in place
 * (action `none`, the playground stays open); a random-seed or play tap changes no
 * state here and defers the impure work to the shell. The input state is never mutated.
 */
export function applyPlaygroundTap(
  state: PlaygroundState,
  region: PlaygroundRegion,
): { state: PlaygroundState; action: PlaygroundAction } {
  switch (region.kind) {
    case 'theme':
      return { state: { ...state, theme: region.theme }, action: { kind: 'none' } };
    case 'seed-step':
      return { state: { ...state, seed: state.seed + region.delta }, action: { kind: 'none' } };
    case 'overlay': {
      const next = OVERLAY_CYCLE[(OVERLAY_CYCLE.indexOf(state.overlay) + 1) % OVERLAY_CYCLE.length]!;
      return { state: { ...state, overlay: next }, action: { kind: 'none' } };
    }
    case 'seed-random':
      return { state, action: { kind: 'reseed-random' } };
    case 'play':
      return { state, action: { kind: 'play' } };
  }
}

/** A playground frame: the state it was generated from and the generation result to inspect. */
export interface PlaygroundView {
  state: PlaygroundState;
  result: Generate5cpResult;
}

/**
 * Run the theme-aware 5CP generator for a state, producing the view the playground
 * renders. Deterministic: the same state always yields the same result, so what is
 * previewed is exactly what "Play this map" launches from the same seed.
 */
export function generatePlaygroundView(state: PlaygroundState): PlaygroundView {
  return { state, result: generate5cp({ theme: state.theme, seed: state.seed }) };
}
