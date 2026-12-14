import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import { Gesture, SQUAD_SECONDS } from './gesture';
import type { GestureOptions } from './gesture';
import { companiesInRing, hitOwnedUnit, nearestGroup, unitFollower } from './hit-unit';
import { applyMoveOrder, ringIds } from './order';
import type { MoveOrder } from './order';

/** Explicit tuning so tests read against known thresholds, not the defaults. */
const OPTS: GestureOptions = {
  minGrabRadius: 3,
  ringGrowthRate: 15,
  maxGrabRadius: 24,
  moveThreshold: 2,
  doubleTapWindow: 0.3,
  doubleTapRadius: 5,
  tapMaxDuration: 0.25,
  pathSampleSpacing: 3,
};

/** The radius of a radius-selection order (fails loudly if it is a grab-all). */
function radiusOf(order: MoveOrder | null): number {
  expect(order).not.toBeNull();
  const sel = order!.selection;
  expect(sel.kind).toBe('radius');
  return sel.kind === 'radius' ? sel.radius : Number.NaN;
}

/** Drive a full press → drag → release and return the emitted order. */
function grab(
  g: Gesture,
  down: { pos: { x: number; y: number }; time: number },
  lock: { pos: { x: number; y: number }; time: number },
  up: { pos: { x: number; y: number }; time: number },
): MoveOrder | null {
  g.handle({ phase: 'down', pos: down.pos, time: down.time });
  g.handle({ phase: 'move', pos: lock.pos, time: lock.time });
  return g.handle({ phase: 'up', pos: up.pos, time: up.time });
}

describe('Gesture recognition', () => {
  it('issues no order when the press is released without moving', () => {
    const g = new Gesture('A', OPTS);

    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    const order = g.handle({ phase: 'up', pos: { x: 0, y: 0 }, time: 2 });

    // A grab that never routes (no drag) commits nothing.
    expect(order).toBeNull();
  });

  it('commits a drag as a radius order for its team routed to the release point', () => {
    const g = new Gesture('A', OPTS);

    const order = grab(
      g,
      { pos: { x: 0, y: 0 }, time: 0 },
      { pos: { x: 10, y: 0 }, time: 0.1 },
      { pos: { x: 50, y: 20 }, time: 0.2 },
    );

    expect(order).not.toBeNull();
    expect(order!.owner).toBe('A');
    expect(order!.selection.kind).toBe('radius');
    if (order!.selection.kind === 'radius') {
      expect(order!.selection.center).toEqual({ x: 0, y: 0 });
    }
    // The route's final waypoint is exactly the release point.
    expect(order!.path[order!.path.length - 1]).toEqual({ x: 50, y: 20 });
  });

  it('records the finger-drawn curve as ordered waypoints from the grab anchor to the release', () => {
    const g = new Gesture('A', OPTS);

    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    g.handle({ phase: 'move', pos: { x: 5, y: 0 }, time: 0.1 }); // locks the drag
    g.handle({ phase: 'move', pos: { x: 5, y: 10 }, time: 0.2 });
    g.handle({ phase: 'move', pos: { x: 15, y: 10 }, time: 0.3 });
    const order = g.handle({ phase: 'up', pos: { x: 15, y: 10 }, time: 0.4 });

    expect(order).not.toBeNull();
    // The committed route is the drawn polyline in order: it begins at the grab
    // anchor and traces each well-separated point through to the release.
    expect(order!.path).toEqual([
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 5, y: 10 },
      { x: 15, y: 10 },
    ]);
  });

  it('thins closely-spaced samples but keeps the exact start and release points', () => {
    const g = new Gesture('A', OPTS);

    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    g.handle({ phase: 'move', pos: { x: 5, y: 0 }, time: 0.1 }); // locks the drag
    // Two sub-spacing jitters (< pathSampleSpacing of 3) that must not be recorded.
    g.handle({ phase: 'move', pos: { x: 6, y: 0 }, time: 0.2 });
    g.handle({ phase: 'move', pos: { x: 7, y: 0 }, time: 0.3 });
    const order = g.handle({ phase: 'up', pos: { x: 7.5, y: 0 }, time: 0.4 });

    expect(order).not.toBeNull();
    // Only the anchor, the first separated point, and the exact release remain.
    expect(order!.path).toEqual([
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 7.5, y: 0 },
    ]);
  });

  it('grabs a larger ring the longer the press is held before the drag begins', () => {
    const brief = radiusOf(
      grab(
        new Gesture('A', OPTS),
        { pos: { x: 0, y: 0 }, time: 0 },
        { pos: { x: 10, y: 0 }, time: 0.1 },
        { pos: { x: 50, y: 0 }, time: 0.2 },
      ),
    );
    const long = radiusOf(
      grab(
        new Gesture('A', OPTS),
        { pos: { x: 0, y: 0 }, time: 0 },
        { pos: { x: 10, y: 0 }, time: 1 },
        { pos: { x: 50, y: 0 }, time: 1.1 },
      ),
    );

    expect(long).toBeGreaterThan(brief);
    expect(brief).toBeCloseTo(4.5, 10); // 3 + 15 * 0.1
    expect(long).toBeCloseTo(18, 10); // 3 + 15 * 1.0
  });

  it('clamps the grab radius between the minimum and the maximum', () => {
    const instant = radiusOf(
      grab(
        new Gesture('A', OPTS),
        { pos: { x: 0, y: 0 }, time: 0 },
        { pos: { x: 10, y: 0 }, time: 0 },
        { pos: { x: 50, y: 0 }, time: 0.1 },
      ),
    );
    const marathon = radiusOf(
      grab(
        new Gesture('A', OPTS),
        { pos: { x: 0, y: 0 }, time: 0 },
        { pos: { x: 10, y: 0 }, time: 10 },
        { pos: { x: 50, y: 0 }, time: 10.1 },
      ),
    );

    expect(instant).toBeCloseTo(OPTS.minGrabRadius!, 10);
    expect(marathon).toBeCloseTo(OPTS.maxGrabRadius!, 10);
  });

  it('locks the ring radius when the drag starts, so later holding does not grow it', () => {
    const g = new Gesture('A', OPTS);

    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    g.handle({ phase: 'move', pos: { x: 10, y: 0 }, time: 0.1 }); // locks at 4.5
    g.handle({ phase: 'move', pos: { x: 30, y: 0 }, time: 0.5 }); // still dragging
    const order = g.handle({ phase: 'up', pos: { x: 50, y: 0 }, time: 1 });

    // Radius reflects the hold time at drag start (0.1s), not the release time.
    expect(radiusOf(order)).toBeCloseTo(4.5, 10);
  });

  it('treats a sub-threshold finger jitter as no drag and commits nothing', () => {
    const g = new Gesture('A', OPTS);

    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    // Moves less than moveThreshold (2): a shaky finger, not a routing drag.
    g.handle({ phase: 'move', pos: { x: 1, y: 0 }, time: 0.1 });
    const order = g.handle({ phase: 'up', pos: { x: 1, y: 0 }, time: 0.2 });

    expect(order).toBeNull();
  });

  it('grabs the whole army on a double-tap followed by a drag', () => {
    const g = new Gesture('A', OPTS);

    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    g.handle({ phase: 'up', pos: { x: 0, y: 0 }, time: 0.05 }); // first tap
    g.handle({ phase: 'down', pos: { x: 0.5, y: 0 }, time: 0.1 }); // second tap → grab all
    g.handle({ phase: 'move', pos: { x: 30, y: 0 }, time: 0.2 });
    const order = g.handle({ phase: 'up', pos: { x: 30, y: 0 }, time: 0.3 });

    expect(order).not.toBeNull();
    expect(order!.selection.kind).toBe('all');
    expect(order!.path[order!.path.length - 1]).toEqual({ x: 30, y: 0 });
  });

  it('does not treat a slow second press as a double-tap', () => {
    const g = new Gesture('A', OPTS);

    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    g.handle({ phase: 'up', pos: { x: 0, y: 0 }, time: 0.05 }); // first tap
    // Second press well beyond the double-tap window.
    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 1 });
    g.handle({ phase: 'move', pos: { x: 40, y: 0 }, time: 1.1 });
    const order = g.handle({ phase: 'up', pos: { x: 40, y: 0 }, time: 1.2 });

    expect(order).not.toBeNull();
    expect(order!.selection.kind).toBe('radius');
  });

  it('does not treat a distant second tap as a double-tap', () => {
    const g = new Gesture('A', OPTS);

    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    g.handle({ phase: 'up', pos: { x: 0, y: 0 }, time: 0.05 }); // first tap
    // Second press inside the time window but far beyond doubleTapRadius (5).
    g.handle({ phase: 'down', pos: { x: 50, y: 0 }, time: 0.1 });
    g.handle({ phase: 'move', pos: { x: 90, y: 0 }, time: 0.2 });
    const order = g.handle({ phase: 'up', pos: { x: 90, y: 0 }, time: 0.3 });

    expect(order).not.toBeNull();
    expect(order!.selection.kind).toBe('radius');
  });

  it('discards a pending tap on cancel, so a later tap-drag is not a grab-all', () => {
    const g = new Gesture('A', OPTS);

    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    g.handle({ phase: 'up', pos: { x: 0, y: 0 }, time: 0.05 }); // a quick tap...
    g.cancel(); // ...that an interruption (e.g. pointercancel) discards.

    // The very next tap-then-drag must be an ordinary radius grab, because the
    // cancelled tap can no longer count as the first half of a double-tap.
    g.handle({ phase: 'down', pos: { x: 0.5, y: 0 }, time: 0.1 });
    g.handle({ phase: 'move', pos: { x: 30, y: 0 }, time: 0.2 });
    const order = g.handle({ phase: 'up', pos: { x: 30, y: 0 }, time: 0.3 });

    expect(order).not.toBeNull();
    expect(order!.selection.kind).toBe('radius');
  });

  it('previews an inactive gesture, a growing hold, then a locked drag', () => {
    const g = new Gesture('A', OPTS);

    expect(g.preview(0).active).toBe(false);

    g.handle({ phase: 'down', pos: { x: 5, y: 5 }, time: 0 });
    const holding = g.preview(0.1);
    expect(holding.active).toBe(true);
    expect(holding.center).toEqual({ x: 5, y: 5 });
    // A plain hold has no drawn route yet.
    expect(holding.path).toEqual([]);
    // The ring grows the longer it is held.
    expect(g.preview(0.5).radius).toBeGreaterThan(holding.radius);

    g.handle({ phase: 'move', pos: { x: 20, y: 5 }, time: 0.6 }); // start dragging
    const dragging = g.preview(2);
    // The in-progress route tracks out to the live finger position.
    expect(dragging.path[dragging.path.length - 1]).toEqual({ x: 20, y: 5 });
    // Once dragging, the radius is fixed no matter how much later we sample.
    expect(g.preview(5).radius).toBeCloseTo(dragging.radius, 10);
  });

  it('aborts the gesture on cancel without committing an order', () => {
    const g = new Gesture('A', OPTS);

    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    g.handle({ phase: 'move', pos: { x: 20, y: 0 }, time: 0.1 }); // dragging
    g.cancel();

    expect(g.preview(1).active).toBe(false);
  });
});

describe('screen-space touch slop', () => {
  it('starts routes after the same physical distance at different zoom levels', () => {
    for (const unitsPerPixel of [0.2, 2]) {
      const gesture = new Gesture('A');
      gesture.setScreenScale(unitsPerPixel);
      gesture.handle({ phase: 'down', pos: { x: 50, y: 50 }, time: 0 });
      gesture.handle({ phase: 'move', pos: { x: 50 + 7 * unitsPerPixel, y: 50 }, time: 0.1 });
      expect(gesture.preview(0.1).path).toHaveLength(0);
      gesture.handle({ phase: 'move', pos: { x: 50 + 9 * unitsPerPixel, y: 50 }, time: 0.2 });
      expect(gesture.preview(0.2).path.length).toBeGreaterThan(0);
    }
  });
});

describe('frozen ring selection', () => {
  const RING = { minGrabRadius: 5, ringGrowthRate: 0 };
  const make = (id: number, x: number) => createDot({ id, side: 'A', pos: { x, y: 10 } });

  it('keeps every dot that was in the ring when the drag began, even after it walks out', () => {
    const dots = [make(1, 10), make(2, 13), make(3, 40)];
    const g = new Gesture('A', RING, (center, radius) => ringIds(dots, 'A', center, radius));
    g.handle({ phase: 'down', pos: { x: 11, y: 10 }, time: 0 });
    g.handle({ phase: 'move', pos: { x: 16, y: 10 }, time: 0.1 });
    dots[1]!.pos = { x: 70, y: 40 }; // walks out of the ring mid-drag
    dots[2]!.pos = { x: 11, y: 10 }; // walks into it
    const order = g.handle({ phase: 'up', pos: { x: 60, y: 30 }, time: 0.5 });
    expect(applyMoveOrder(dots, order!)).toBe(2);
    expect(dots[0]!.target).not.toBeNull();
    expect(dots[1]!.target).not.toBeNull();
    expect(dots[2]!.target).toBeNull();
  });

  it('takes the ring as it stands when the drag begins, not at the press', () => {
    const dots = [make(1, 10), make(2, 40), make(3, 11)];
    const g = new Gesture('A', RING, (center, radius) => ringIds(dots, 'A', center, radius));
    g.handle({ phase: 'down', pos: { x: 10, y: 10 }, time: 0 });
    dots[1]!.pos = { x: 12, y: 10 }; // arrives while the ring is held
    dots[2]!.pos = { x: 70, y: 40 }; // leaves while the ring is held
    g.handle({ phase: 'move', pos: { x: 15, y: 10 }, time: 0.1 });
    dots[1]!.pos = { x: 70, y: 40 }; // leaves after the drag began
    const order = g.handle({ phase: 'up', pos: { x: 60, y: 30 }, time: 0.5 });
    expect(applyMoveOrder(dots, order!)).toBe(2);
    expect(dots[1]!.target).not.toBeNull();
    expect(dots[2]!.target).toBeNull();
  });

  it('still moves only a pressed unit, or the whole army on a double tap, when rings are frozen', () => {
    const dots = [make(1, 10), make(2, 12), make(3, 80)];
    const g = new Gesture('A', RING, (center, radius) => ringIds(dots, 'A', center, radius));
    g.handle({ phase: 'down', pos: { x: 10, y: 10 }, time: 0, unit: hitOwnedUnit(dots, 'A', { x: 10, y: 10 }) });
    g.handle({ phase: 'move', pos: { x: 15, y: 10 }, time: 0.1 });
    expect(applyMoveOrder(dots, g.handle({ phase: 'up', pos: { x: 60, y: 30 }, time: 0.2 })!)).toBe(1);
    g.handle({ phase: 'down', pos: { x: 10, y: 10 }, time: 1 });
    g.handle({ phase: 'up', pos: { x: 10, y: 10 }, time: 1.1 });
    g.handle({ phase: 'down', pos: { x: 10, y: 10 }, time: 1.2 });
    g.handle({ phase: 'move', pos: { x: 15, y: 10 }, time: 1.25 });
    expect(applyMoveOrder(dots, g.handle({ phase: 'up', pos: { x: 60, y: 30 }, time: 1.3 })!)).toBe(3);
  });

  it('previews the dots frozen at drag start for the selected count', () => {
    const dots = [make(1, 10), make(2, 13)];
    const g = new Gesture('A', RING, (center, radius) => ringIds(dots, 'A', center, radius));
    g.handle({ phase: 'down', pos: { x: 11, y: 10 }, time: 0 });
    g.handle({ phase: 'move', pos: { x: 16, y: 10 }, time: 0.1 });
    dots[1]!.pos = { x: 70, y: 40 };
    expect(g.preview(0.3).ids).toEqual([1, 2]);
  });
});

describe('a drag that grabs nothing', () => {
  const army = () => [
    { ...createDot({ id: 1, side: 'A', pos: { x: 10, y: 0 } }), cohesionGroupId: 7 },
    { ...createDot({ id: 2, side: 'A', pos: { x: 11, y: 1 } }), cohesionGroupId: 7 },
    { ...createDot({ id: 3, side: 'A', pos: { x: 22, y: 0 } }), cohesionGroupId: 7 },
    { ...createDot({ id: 4, side: 'A', pos: { x: 60, y: 0 } }), cohesionGroupId: 9 },
  ];
  const gestureOver = (dots: ReturnType<typeof army>) =>
    new Gesture('A', OPTS, (c, r) => ringIds(dots, 'A', c, r), (p, reach) => nearestGroup(dots, 'A', p, reach));

  it('issues no order when the ring catches no one and no one is near', () => {
    const dots = army();
    const g = gestureOver(dots);
    g.setScreenScale(0.1); // 30 CSS px = 3 world units
    const order = grab(g, { pos: { x: -20, y: 0 }, time: 0 }, { pos: { x: -10, y: 0 }, time: 0.05 }, { pos: { x: 40, y: 0 }, time: 0.3 });
    expect(order).toBeNull();
  });

  it('keeps a ring that caught someone as drawn, without snapping elsewhere', () => {
    const dots = army();
    const g = gestureOver(dots);
    g.setScreenScale(0.5);
    const order = grab(g, { pos: { x: 59, y: 0 }, time: 0 }, { pos: { x: 59, y: 10 }, time: 0.05 }, { pos: { x: 59, y: 40 }, time: 0.3 });
    applyMoveOrder(dots, order!);
    expect(dots.filter(d => d.target !== null).map(d => d.id)).toEqual([4]);
  });

  it('does not snap a press on our own guard onto the formation beside it', () => {
    const dots = [...army(), { ...createDot({ id: 9, side: 'A', pos: { x: 4, y: 0 } }), guard: { post: { x: 4, y: 0 } } } as ReturnType<typeof army>[number]];
    const g = gestureOver(dots);
    g.setScreenScale(0.5);
    expect(grab(g, { pos: { x: 4, y: 0 }, time: 0 }, { pos: { x: 4, y: 10 }, time: 0.05 }, { pos: { x: 4, y: 40 }, time: 0.3 })).toBeNull();
  });

  it('snaps a near miss onto the whole of the closest formation instead of grabbing nothing', () => {
    const dots = army();
    const g = gestureOver(dots);
    g.setScreenScale(0.5); // 30 CSS px = 15 world units
    const order = grab(g, { pos: { x: 2, y: 0 }, time: 0 }, { pos: { x: 2, y: 10 }, time: 0.05 }, { pos: { x: 2, y: 40 }, time: 0.3 });
    expect(order).not.toBeNull();
    applyMoveOrder(dots, order!);
    expect(dots.filter(d => d.target !== null).map(d => d.id)).toEqual([1, 2, 3]);
  });
});

describe('picking up a company', () => {
  /** A company as missions field it: a block of dots about 4 units apart, each its own cohesion group. */
  const block = (firstId: number, x0: number, y0: number, cols: number, rows: number) =>
    Array.from({ length: cols * rows }, (_, k) =>
      ({ ...createDot({ id: firstId + k, side: 'A', pos: { x: x0 + (k % cols) * 4, y: y0 + Math.floor(k / cols) * 4 } }), cohesionGroupId: firstId + k }));
  const FIT = 1 / 3.6; // world units per CSS px for a 400-unit map on a 1440 px screen
  const over = (dots: ReturnType<typeof block>) =>
    new Gesture('A', {}, (c, r) => ringIds(dots, 'A', c, r), (p, reach) => nearestGroup(dots, 'A', p, reach), (c, r) => companiesInRing(dots, 'A', c, r));
  const moved = (dots: ReturnType<typeof block>) => dots.filter(d => d.target !== null).map(d => d.id);

  it('picks up the whole block when a press on its corner is held until the ring is full', () => {
    const company = block(1, 100, 100, 6, 4);
    const dots = [...company, ...block(100, 100, 150, 6, 4)];
    const g = over(dots);
    g.setScreenScale(FIT);
    const order = grab(g, { pos: { x: 99, y: 99 }, time: 0 }, { pos: { x: 90, y: 90 }, time: 1.5 }, { pos: { x: 40, y: 40 }, time: 2 });
    applyMoveOrder(dots, order!);
    expect(moved(dots)).toEqual(company.map(d => d.id));
  });

  it('shows the whole company as selected while the full ring is still held', () => {
    const dots = block(1, 100, 100, 6, 4);
    const g = over(dots);
    g.setScreenScale(FIT);
    g.handle({ phase: 'down', pos: { x: 99, y: 99 }, time: 0 });
    expect(g.preview(1.5).ids).toHaveLength(24);
  });

  it('grows the ring to the same size on screen at any zoom', () => {
    const fullOnScreen = (unitsPerPixel: number) => {
      const g = new Gesture('A');
      g.setScreenScale(unitsPerPixel);
      g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
      return g.preview(5).radius / unitsPerPixel;
    };
    expect(fullOnScreen(FIT)).toBeCloseTo(fullOnScreen(0.12));
    const TOUCH_TARGET_PX = 44; // the smallest comfortable touch target
    expect(fullOnScreen(FIT)).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
  });
});

describe('grabbing the whole army', () => {
  const ARMY = [createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 } }), createDot({ id: 2, side: 'A', pos: { x: 90, y: 0 } })];

  it.each([false, true])('sends the entire army to the second press without dragging (touch: %s)', touch => {
    const g = new Gesture('A');
    g.setScreenScale(0.5);
    g.setNearest(() => ({ ids: [1, 2], starts: [0, 1] }));
    const first = { x: 25, y: 30 };
    const target = { x: 29, y: 30 };
    g.handle({ phase: 'down', pos: first, time: 0, ...(touch ? { touch: true as const } : {}) });
    expect(g.handle({ phase: 'up', pos: first, time: 0.04 })).toBeNull();
    g.handle({ phase: 'down', pos: target, time: 0.18, ...(touch ? { touch: true as const } : {}) });
    const order = g.handle({ phase: 'up', pos: target, time: 0.23, aim: touch ? { x: 20, y: 10 } : target });
    expect(order).toEqual({ owner: 'A', selection: { kind: 'all' }, path: [target] });
    g.handle({ phase: 'down', pos: target, time: 0.35, ...(touch ? { touch: true as const } : {}) });
    expect(g.handle({ phase: 'up', pos: target, time: 0.4 })).toBeNull();
  });

  it('accepts a relaxed double-tap rhythm: a 0.28 s tap and a 0.4 s pause', () => {
    const g = new Gesture('A');
    g.handle({ phase: 'down', pos: { x: 50, y: 50 }, time: 0 });
    g.handle({ phase: 'up', pos: { x: 50, y: 50 }, time: 0.28 });
    const order = grab(g, { pos: { x: 50, y: 50 }, time: 0.68 }, { pos: { x: 60, y: 50 }, time: 0.75 }, { pos: { x: 80, y: 50 }, time: 0.9 });
    expect(order?.selection.kind).toBe('all');
    const slow = new Gesture('A');
    slow.handle({ phase: 'down', pos: { x: 50, y: 50 }, time: 0 });
    slow.handle({ phase: 'up', pos: { x: 50, y: 50 }, time: 0.28 });
    expect(grab(slow, { pos: { x: 50, y: 50 }, time: 1.2 }, { pos: { x: 60, y: 50 }, time: 1.3 }, { pos: { x: 80, y: 50 }, time: 1.4 })?.selection.kind).not.toBe('all');
  });

  it('double-tapping a unit selects the whole army', () => {
    const g = new Gesture('A', OPTS, (c, r) => ringIds(ARMY, 'A', c, r));
    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0 });
    g.handle({ phase: 'up', pos: { x: 0, y: 0 }, time: 0.03 });
    g.handle({ phase: 'down', pos: { x: 0, y: 0 }, time: 0.04, unit: hitOwnedUnit(ARMY, 'A', { x: 0, y: 0 }) });
    g.handle({ phase: 'move', pos: { x: 10, y: 0 }, time: 0.05 });
    const preview = g.preview(0.06);
    expect(preview.kind).toBe('all');
    expect(preview.unitId).toBeUndefined();
    expect(g.handle({ phase: 'up', pos: { x: 30, y: 0 }, time: 0.1 })?.selection.kind).toBe('all');
  });
});

describe('grabbing a company on the move', () => {
  const FIT = 1 / 3.6;
  /** A block of 12 marching east to (400, 100), 4 apart. */
  const marchingBlock = () =>
    Array.from({ length: 12 }, (_, k) => ({
      ...createDot({ id: k + 1, side: 'A', pos: { x: 100 + (k % 4) * 4, y: 100 + Math.floor(k / 4) * 4 } }),
      target: { x: 400 + (k % 4) * 2.2, y: 100 + Math.floor(k / 4) * 2.2 },
      arrived: false,
    }));
  const walk = (dots: ReturnType<typeof marchingBlock>, dx: number) => dots.forEach(d => { d.pos = { x: d.pos.x + dx, y: d.pos.y }; });
  const over = (dots: ReturnType<typeof marchingBlock>) =>
    new Gesture('A', {}, (c, r) => ringIds(dots, 'A', c, r), (p, reach) => nearestGroup(dots, 'A', p, reach), (c, r) => companiesInRing(dots, 'A', c, r), unitFollower(() => dots, 'A'));
  /** The dots an order sent somewhere other than the march's end (every new destination is west of x = 300). */
  const retargeted = (dots: ReturnType<typeof marchingBlock>) => dots.filter(d => d.target!.x < 300).map(d => d.id);

  it('picks up the whole marching block on a full hold though it has walked on past the press', () => {
    const dots = marchingBlock();
    const g = over(dots);
    g.setScreenScale(FIT);
    g.handle({ phase: 'down', pos: { x: 100, y: 100 }, time: 0 });
    walk(dots, 60); // a second of marching takes the block well out of where the press landed
    g.handle({ phase: 'move', pos: { x: 160, y: 140 }, time: 1.1 });
    const order = g.handle({ phase: 'up', pos: { x: 160, y: 200 }, time: 1.4 });
    expect(order).not.toBeNull();
    applyMoveOrder(dots, order!);
    expect(retargeted(dots)).toEqual(dots.map(d => d.id));
  });

  it('draws the held ring around the pressed unit as it marches, not on the ground it left', () => {
    const dots = marchingBlock();
    const g = over(dots);
    g.setScreenScale(FIT);
    g.handle({ phase: 'down', pos: { x: 101, y: 100 }, time: 0 });
    walk(dots, 30);
    expect(g.preview(0.5).center).toEqual({ x: 131, y: 100 });
  });

  it('keeps the ring on the ground pressed when no unit is near the press', () => {
    const dots = marchingBlock();
    const g = over(dots);
    g.setScreenScale(FIT);
    g.handle({ phase: 'down', pos: { x: 100, y: 300 }, time: 0 });
    walk(dots, 30);
    expect(g.preview(0.5).center).toEqual({ x: 100, y: 300 });
  });

  it('leaves the ring where the pressed unit fell if it dies during the hold', () => {
    const dots = marchingBlock();
    const g = over(dots);
    g.setScreenScale(FIT);
    g.handle({ phase: 'down', pos: { x: 100, y: 100 }, time: 0 });
    walk(dots, 10);
    expect(g.preview(0.2).center).toEqual({ x: 110, y: 100 });
    dots[0]!.hp = 0;
    walk(dots, 10);
    expect(g.preview(0.4).center).toEqual({ x: 110, y: 100 });
  });

  it('draws the route from where the finger pressed, not from where the ring has ridden to', () => {
    // The block marched on east while held; the player draws the route back west from their finger.
    const dots = marchingBlock();
    const g = over(dots);
    g.setScreenScale(FIT);
    g.handle({ phase: 'down', pos: { x: 101, y: 100 }, time: 0 });
    walk(dots, 30);
    g.handle({ phase: 'move', pos: { x: 90, y: 100 }, time: 0.3 });
    g.handle({ phase: 'move', pos: { x: 60, y: 100 }, time: 0.4 });
    const order = g.handle({ phase: 'up', pos: { x: 40, y: 100 }, time: 0.5 });
    expect(order!.path[0]).toEqual({ x: 101, y: 100 });
    expect(order!.selection.kind).toBe('ids');
    expect(order!.selection.kind === 'ids' && order!.selection.ids.length).toBeGreaterThan(0);
  });

  it('rides with the unit pressed when zoomed in, not the one nearest the press', () => {
    const dots = marchingBlock();
    const g = over(dots);
    g.setScreenScale(FIT);
    // Pressed on unit 2 (at 104,100) a hair nearer unit 1; held past the single-unit delay.
    g.handle({ phase: 'down', pos: { x: 101.9, y: 100 }, time: 0, unit: { id: 2, radius: dots[1]!.radius } });
    dots[1]!.pos = { x: 104, y: 130 };
    expect(g.preview(0.5).center).toEqual({ x: 101.9, y: 130 });
  });
});

describe('the detachment a held ring would take', () => {
  const block = () => Array.from({ length: 24 }, (_, k) => createDot({ id: k + 1, side: 'A', pos: { x: 100 + (k % 6) * 4, y: 100 + Math.floor(k / 6) * 4 } }));

  it('is shown while the ring grows, and grows with it', () => {
    const dots = block();
    const g = new Gesture('A', {}, (c, r) => ringIds(dots, 'A', c, r), null, (c, r) => companiesInRing(dots, 'A', c, r));
    g.setScreenScale(1 / 3.6);
    g.handle({ phase: 'down', pos: { x: 108, y: 104 }, time: 0 });
    const early = g.preview(0.1).ids ?? [];
    const later = g.preview(0.4).ids ?? [];
    expect(early.length).toBeGreaterThan(0);
    expect(later.length).toBeGreaterThan(early.length);
    expect(later.length).toBeLessThan(24);
    expect(later).toEqual(expect.arrayContaining(early));
  });

  it('is the detachment the drag then moves', () => {
    const dots = block();
    const g = new Gesture('A', {}, (c, r) => ringIds(dots, 'A', c, r), null, (c, r) => companiesInRing(dots, 'A', c, r));
    g.setScreenScale(1 / 3.6);
    g.handle({ phase: 'down', pos: { x: 108, y: 104 }, time: 0 });
    const shown = g.preview(0.4).ids;
    g.handle({ phase: 'move', pos: { x: 108, y: 140 }, time: 0.4 });
    const order = g.handle({ phase: 'up', pos: { x: 108, y: 200 }, time: 0.6 });
    expect(order!.selection).toEqual({ kind: 'ids', ids: shown });
  });
});

describe('a quick touch press on a block at phone fit zoom', () => {
  /** A 6 × 6 block, dots 4 apart, as missions field a company; Kingsgate's fit on an 844 × 390 phone. */
  const block = () => Array.from({ length: 36 }, (_, i) => createDot({ id: i + 1, side: 'A', pos: { x: 100 + (i % 6) * 4, y: 100 + Math.floor(i / 6) * 4 } }));
  const PHONE_FIT = 1.06;
  function press(touch: boolean, at: { x: number; y: number }, dragAt: number): number[] {
    const dots = block();
    const g = new Gesture(
      'A', {},
      (c, r) => ringIds(dots, 'A', c, r),
      (p, reach) => nearestGroup(dots, 'A', p, reach),
      (c, r) => companiesInRing(dots, 'A', c, r),
      unitFollower(() => dots, 'A'),
    );
    g.setScreenScale(PHONE_FIT);
    g.handle({ phase: 'down', pos: at, time: 0, ...(touch ? { touch: true as const } : {}) });
    g.handle({ phase: 'move', pos: { x: at.x + 30, y: at.y }, time: dragAt });
    const order = g.handle({ phase: 'up', pos: { x: at.x + 60, y: at.y }, time: dragAt + 0.2 });
    expect(order?.selection.kind).toBe('ids');
    return order!.selection.kind === 'ids' ? order!.selection.ids : [];
  }
  const middle = { x: 110, y: 110 };

  it('takes only the squad under the finger, so a block can be split', () => {
    for (const at of [0.06, SQUAD_SECONDS * 0.9]) {
      const taken = press(true, middle, at);
      expect(taken.length).toBeGreaterThan(0);
      expect(taken.length).toBeLessThanOrEqual(9);
    }
  });

  it('grows into more of the block once the finger stays down', () => {
    expect(press(true, middle, SQUAD_SECONDS * 4).length).toBeGreaterThan(18);
  });

  it('takes the nearest squad, not its whole company, when the finger just misses the block', () => {
    const taken = press(true, { x: 100, y: 88 }, 0.06);
    expect(taken).toContain(1);
    expect(taken.length).toBeLessThanOrEqual(9);
  });

  it('leaves a mouse press as it was: a quick drag takes the ring it grew from the instant of the press', () => {
    const at = SQUAD_SECONDS * 0.9;
    expect(press(false, middle, at).length).toBeGreaterThan(press(true, middle, at).length);
  });
});

describe('a quick touch press zoomed far in', () => {
  it('takes the squad under the finger, not whole companies, though the full ring is smaller than a squad', () => {
    const dots = Array.from({ length: 36 }, (_, i) => createDot({ id: i + 1, side: 'A', pos: { x: 100 + (i % 6) * 4, y: 100 + Math.floor(i / 6) * 4 } }));
    const g = new Gesture('A', {}, (c, r) => ringIds(dots, 'A', c, r), (p, reach) => nearestGroup(dots, 'A', p, reach), (c, r) => companiesInRing(dots, 'A', c, r), unitFollower(() => dots, 'A'));
    g.setScreenScale(0.04); // the full ring is 4.4 world units across the screen
    g.handle({ phase: 'down', pos: { x: 110, y: 110 }, time: 0, touch: true });
    g.handle({ phase: 'move', pos: { x: 112, y: 110 }, time: 0.05 });
    const order = g.handle({ phase: 'up', pos: { x: 130, y: 110 }, time: 0.2 });
    expect(order?.selection.kind === 'ids' ? order.selection.ids.length : 0).toBeLessThan(36);
  });
});
