import { describe, expect, it } from 'vitest';
import { capturePointsOf } from '../core/index';
import {
  DEFAULT_PLAYGROUND_STATE,
  applyPlaygroundTap,
  generatePlaygroundView,
} from './playground';
import type { PlaygroundState } from './playground';

describe('applyPlaygroundTap', () => {
  it('selects a theme without triggering a launch or a reseed', () => {
    const result = applyPlaygroundTap(DEFAULT_PLAYGROUND_STATE, { kind: 'theme', theme: 'harbor' });

    expect(result.state.theme).toBe('harbor');
    expect(result.action).toEqual({ kind: 'none' });
  });

  it('steps the seed up and down deterministically', () => {
    const base: PlaygroundState = { theme: 'freight-yard', seed: 10, overlay: 'off' };

    const up = applyPlaygroundTap(base, { kind: 'seed-step', delta: 1 });
    const down = applyPlaygroundTap(base, { kind: 'seed-step', delta: -1 });

    expect(up.state.seed).toBe(11);
    expect(up.action).toEqual({ kind: 'none' });
    expect(down.state.seed).toBe(9);
  });

  it('defers a random reseed to the shell without inventing a seed itself', () => {
    const base: PlaygroundState = { theme: 'freight-yard', seed: 10, overlay: 'off' };

    const result = applyPlaygroundTap(base, { kind: 'seed-random' });

    // The reducer stays pure/deterministic: it reports the intent and leaves the seed
    // untouched, so the impure random draw lives in the DOM shell.
    expect(result.action).toEqual({ kind: 'reseed-random' });
    expect(result.state.seed).toBe(10);
  });

  it('cycles the inspection overlay off -> footprints -> passability -> off', () => {
    const s0: PlaygroundState = { theme: 'freight-yard', seed: 10, overlay: 'off' };

    const s1 = applyPlaygroundTap(s0, { kind: 'overlay' }).state;
    const s2 = applyPlaygroundTap(s1, { kind: 'overlay' }).state;
    const s3 = applyPlaygroundTap(s2, { kind: 'overlay' }).state;

    expect(s1.overlay).toBe('footprints');
    expect(s2.overlay).toBe('passability');
    expect(s3.overlay).toBe('off');
  });

  it('reports a play intent without changing the state', () => {
    const base: PlaygroundState = { theme: 'harbor', seed: 3, overlay: 'passability' };

    const result = applyPlaygroundTap(base, { kind: 'play' });

    expect(result.action).toEqual({ kind: 'play' });
    expect(result.state).toEqual(base);
  });

  it('does not mutate the state it is given', () => {
    const before: PlaygroundState = { theme: 'freight-yard', seed: 42, overlay: 'off' };

    applyPlaygroundTap(before, { kind: 'theme', theme: 'harbor' });
    applyPlaygroundTap(before, { kind: 'seed-step', delta: 1 });
    applyPlaygroundTap(before, { kind: 'overlay' });

    expect(before).toEqual({ theme: 'freight-yard', seed: 42, overlay: 'off' });
  });
});

describe('generatePlaygroundView', () => {
  it('runs the theme-aware generator for the state theme and seed', () => {
    const view = generatePlaygroundView({ theme: 'harbor', seed: 7, overlay: 'off' });

    expect(view.result.ok).toBe(true);
    if (view.result.ok) {
      // The adapter fed the state's theme through, and a real generation ran. Generator
      // determinism is the core generator's own contract (generate.test.ts).
      expect(view.result.theme).toBe('harbor');
      expect(capturePointsOf(view.result.map).length).toBeGreaterThan(0);
    }
  });
});
