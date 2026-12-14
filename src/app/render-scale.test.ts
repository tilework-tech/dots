import { describe, expect, it } from 'vitest';
import { RenderScale, SLOW_FRAME_MS, TOUCH_SCALE_CAP, WINDOW_FRAMES, baseRenderScale } from './render-scale';

function run(scale: RenderScale, frames: number, intervalMs: number, start = 0): number {
  let t = start;
  let drops = 0;
  for (let i = 0; i < frames; i++) {
    if (scale.frame(t, 3, true)) drops += 1;
    t += intervalMs;
  }
  return drops;
}

describe('baseRenderScale', () => {
  it('caps a touch screen at the touch cap', () => {
    expect(baseRenderScale(3, true)).toBe(TOUCH_SCALE_CAP);
    expect(baseRenderScale(1.25, true)).toBe(1.25);
  });

  it('keeps the full device ratio for a fine pointer', () => {
    expect(baseRenderScale(2, false)).toBe(2);
  });

  it('treats a missing ratio as 1', () => {
    expect(baseRenderScale(0, false)).toBe(1);
  });
});

describe('RenderScale', () => {
  it('holds the scale while frames are fast', () => {
    const scale = new RenderScale();
    expect(run(scale, WINDOW_FRAMES * 5, 16.7)).toBe(0);
    expect(scale.scale(3, true)).toBe(TOUCH_SCALE_CAP);
  });

  it('steps down once per slow window, never below one CSS pixel', () => {
    const scale = new RenderScale();
    const drops = run(scale, WINDOW_FRAMES * 20 + 1, SLOW_FRAME_MS + 10);
    expect(scale.scale(3, true)).toBe(1);
    expect(drops).toBe(2);
  });

  it('never lowers a display whose own ratio is below one', () => {
    const scale = new RenderScale();
    run(scale, WINDOW_FRAMES * 10, 40);
    expect(scale.scale(0.75, false)).toBe(0.75);
  });

  it('ignores stalls such as a hidden tab', () => {
    const scale = new RenderScale();
    expect(run(scale, WINDOW_FRAMES * 3, 1000)).toBe(0);
    expect(scale.scale(3, true)).toBe(TOUCH_SCALE_CAP);
  });

  it('starts a fresh window after restart', () => {
    const scale = new RenderScale();
    run(scale, WINDOW_FRAMES - 1, 30);
    scale.restart();
    expect(run(scale, WINDOW_FRAMES - 1, 30, 10_000)).toBe(0);
  });
});
