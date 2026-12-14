import { describe, expect, it } from 'vitest';
import { Rng } from './rng';

describe('Rng', () => {
  it('produces an identical stream for two generators built from the same seed', () => {
    const a = new Rng(12345);
    const b = new Rng(12345);

    for (let i = 0; i < 100; i++) {
      expect(a.next()).toBe(b.next());
    }
  });

  it('produces a different stream for different seeds', () => {
    const a = new Rng(1);
    const b = new Rng(2);

    const streamA = Array.from({ length: 100 }, () => a.next());
    const streamB = Array.from({ length: 100 }, () => b.next());

    expect(streamA).not.toEqual(streamB);
  });

  it('reproduces the exact mulberry32 stream for a fixed seed', () => {
    // Golden values pin the algorithm itself: a change to any constant would
    // still pass the same-seed / different-seed checks (a seed always
    // reproduces itself) yet silently break the bit-identical-across-engines
    // contract that lockstep networking depends on.
    const a = new Rng(1);
    expect([a.next(), a.next(), a.next()]).toEqual([
      0.6270739405881613, 0.002735721180215478, 0.5274470399599522,
    ]);

    // The same golden guarantee for range(), over a zero-crossing span.
    const b = new Rng(1);
    expect([b.range(-2, 2), b.range(-2, 2)]).toEqual([
      0.5082957623526454, -1.989057115279138,
    ]);
  });

  it('returns next() values in the half-open range [0, 1)', () => {
    const rng = new Rng(999);

    for (let i = 0; i < 1000; i++) {
      const v = rng.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('returns range(min, max) values in the half-open range [min, max)', () => {
    const rng = new Rng(7);

    for (let i = 0; i < 1000; i++) {
      const v = rng.range(5, 8);
      expect(v).toBeGreaterThanOrEqual(5);
      expect(v).toBeLessThan(8);
    }
  });

  it('returns exactly min when the range is degenerate (min === max)', () => {
    const rng = new Rng(42);

    for (let i = 0; i < 10; i++) {
      expect(rng.range(3, 3)).toBe(3);
    }
  });

  it('reproduces the continuation of a stream from a captured state', () => {
    const original = new Rng(2024);
    // Advance the original past a few draws, then snapshot its state.
    for (let i = 0; i < 5; i++) original.next();
    const snapshot = original.state;

    // A fresh generator seeded from the captured state must reproduce the
    // original's continuation exactly — the lockstep snapshot/resume property.
    const resumed = new Rng(snapshot);
    for (let i = 0; i < 20; i++) {
      expect(resumed.next()).toBe(original.next());
    }
  });
});
