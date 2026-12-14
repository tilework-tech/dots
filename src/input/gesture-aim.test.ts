import { describe, expect, it } from 'vitest';
import { drawnBends } from '../core/stroke';
import { Gesture } from './gesture';
import type { GestureOptions } from './gesture';

const OPTS: GestureOptions = {
  minGrabRadius: 3, ringGrowthRate: 15, maxGrabRadius: 24, moveThreshold: 2,
  doubleTapWindow: 0.3, doubleTapRadius: 5, tapMaxDuration: 0.25, pathSampleSpacing: 3,
};
/** A touch drag aims this far (world units) above the finger. */
const LIFT = 10;
const above = (p: { x: number; y: number }) => ({ x: p.x, y: p.y - LIFT });

/** Press at the origin, hold, then drag along `points` aiming above the finger; returns the order. */
function aimedDrag(g: Gesture, points: { x: number; y: number }[]) {
  g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
  points.slice(0, -1).forEach((p, k) => g.handle({ phase: 'move', pos: p, aim: above(p), time: 0.5 + k * 0.01 }));
  const last = points[points.length - 1]!;
  return g.handle({ phase: 'up', pos: last, aim: above(last), time: 1 });
}

describe('a touch drag aimed above the finger', () => {
  it('sends the group to the aim point, not under the finger', () => {
    const order = aimedDrag(new Gesture('A', OPTS), [{ x: 20, y: 0 }, { x: 40, y: 0 }, { x: 60, y: 0 }]);
    expect(order!.path[order!.path.length - 1]).toEqual({ x: 60, y: -LIFT });
  });

  it('keeps a straight drag a straight charge, with no bend where the aim lifts off the finger', () => {
    const line = Array.from({ length: 20 }, (_, k) => ({ x: 3 + k * 4, y: 0 }));
    const order = aimedDrag(new Gesture('A', OPTS), line);
    expect(drawnBends(order!.path, [])).toEqual([]);
  });

  it('keeps the real bends of the drawn stroke', () => {
    const elbow = [...Array.from({ length: 10 }, (_, k) => ({ x: 3 + k * 4, y: 0 })), ...Array.from({ length: 10 }, (_, k) => ({ x: 39, y: 4 + k * 4 }))];
    const order = aimedDrag(new Gesture('A', OPTS), elbow);
    const bends = drawnBends(order!.path, []);
    expect(bends).toHaveLength(1);
    expect(bends[0]!.x).toBeCloseTo(39, 0);
    expect(bends[0]!.y).toBeCloseTo(-LIFT, 0);
  });

  it('still holds while the finger stays put, however far above it the aim is', () => {
    const g = new Gesture('A', OPTS);
    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    g.handle({ phase: 'move', pos: { x: 0.5, y: 0 }, aim: above({ x: 0.5, y: 0 }), time: 0.3 });
    expect(g.preview(0.3).path).toEqual([]);
  });

  it('draws its preview line from the grabbed squad', () => {
    const g = new Gesture('A', OPTS);
    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    g.handle({ phase: 'move', pos: { x: 20, y: 0 }, aim: above({ x: 20, y: 0 }), time: 0.5 });
    const preview = g.preview(0.5);
    expect(preview.from).toEqual({ x: 0, y: 0 });
    expect(preview.path[preview.path.length - 1]).toEqual({ x: 20, y: -LIFT });
  });
});
