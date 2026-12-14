import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import type { Dot } from '../core/dot';
import { Gesture } from './gesture';
import { unitFollower } from './hit-unit';
import { NEAREST_CURVE, NEAREST_TICKS, nearestCount, nearestHeld, rankNearest } from './nearest-grab';
import type { NearestRanking } from './nearest-grab';

const at = (id: number, x: number, y = 10, role?: 'civilian'): Dot => createDot({ id, side: 'A', pos: { x, y }, ...(role ? { role } : {}) });
/** A row of `n` men 4 apart starting at x, ids from `first`. */
const block = (first: number, n: number, x: number, y = 10): Dot[] => Array.from({ length: n }, (_, i) => at(first + i, x + 4 * i, y));
const ranking = (n: number): NearestRanking => ({ ids: Array.from({ length: n }, (_, i) => i + 1), starts: [0] });

describe('nearest-first ranking', () => {
  it('ranks the owner’s orderable men by distance from the press', () => {
    const dots = [at(1, 50), at(2, 10), at(3, 30), { ...at(4, 12), owner: 'B' }, { ...at(5, 11), hp: 0 }, createDot({ id: 6, side: 'A', pos: { x: 11, y: 10 }, scripted: true })];
    expect(rankNearest(dots, 'A', { x: 9, y: 10 }, 2, 'unit').ids).toEqual([2, 3, 1]);
  });

  it('ranks distant troops without including unpressed civilians', () => {
    const dots = [at(1, 50, 10, 'civilian'), at(2, 10), at(3, 14)];
    expect(rankNearest(dots, 'A', { x: 90, y: 10 }, 2, 'company').ids).toEqual([3, 2]);
  });

  it('leaves civilians out unless the press starts on one', () => {
    const dots = [at(1, 10, 10, 'civilian'), at(2, 14), at(3, 40)];
    expect(rankNearest(dots, 'A', { x: 30, y: 10 }, 2, 'unit').ids).toEqual([3, 2]);
    expect(rankNearest(dots, 'A', { x: 10, y: 10 }, 2, 'unit').ids).toEqual([1, 2, 3]);
  });

  it('in company order finishes a begun company before the next, even when the next is closer', () => {
    // Company A runs right from x=10; company B stands just below the press, past A's far end.
    const a = block(1, 4, 10);
    const b = block(11, 2, 12, 19);
    const r = rankNearest([...a, ...b], 'A', { x: 10, y: 13 }, 2, 'company');
    expect(r.ids).toEqual([1, 2, 3, 4, 11, 12]);
    expect(r.starts).toEqual([0, 4]);
    expect(rankNearest([...a, ...b], 'A', { x: 10, y: 13 }, 2, 'unit').ids.slice(0, 3)).toEqual([1, 2, 11]);
  });
});

describe('nearest-first growth', () => {
  it('starts with the curve’s start and only grows, to all', () => {
    const r = ranking(100);
    expect(nearestCount(r, 0)).toBe(NEAREST_CURVE.start);
    let last = 0;
    for (let t = 0; t < 6; t += 0.01) {
      const n = nearestCount(r, t);
      expect(n).toBeGreaterThanOrEqual(last);
      last = n;
    }
    expect(last).toBe(100);
  });

  it('never pauses on a tick: the count leaves each tick within a frame or two', () => {
    const r = ranking(100);
    const counts = new Map<number, number>();
    for (let t = 0; t < 3; t += 0.005) counts.set(nearestCount(r, t), (counts.get(nearestCount(r, t)) ?? 0) + 0.005);
    for (const tick of NEAREST_TICKS.slice(1)) expect(counts.get(tick) ?? 0).toBeLessThan(0.05);
  });

  it('grows faster the longer the hold', () => {
    const r = ranking(1000);
    const gained = (from: number) => nearestCount(r, from + 0.2) - nearestCount(r, from);
    expect(gained(1)).toBeGreaterThan(gained(0.4));
    expect(gained(0.4)).toBeGreaterThan(gained(0));
  });

  it('ends at all and takes no one from an empty ranking', () => {
    expect(nearestCount(ranking(10), 10)).toBe(10);
    expect(nearestCount({ ids: [], starts: [] }, 1)).toBe(0);
    expect(nearestHeld(ranking(10), 0)).toEqual([1, 2]);
  });
});

describe('nearest-first gesture (touch and mouse)', () => {
  const army = [...block(1, 12, 10), ...block(21, 12, 10, 30)];
  const press = (x: number, touch: boolean, dots = army) => {
    const g = new Gesture('A', { panBeforeHold: true }, null, null, null, unitFollower(() => dots, 'A'));
    g.setScreenScale(0.25);
    g.setNearest(pos => rankNearest(dots, 'A', pos, 2, 'company'));
    g.handle({ phase: 'down', pos: { x, y: 10 }, time: 0, ...(touch ? { touch: true as const } : {}) });
    return g;
  };
  const move = (g: Gesture, time: number) => g.handle({ phase: 'move', pos: { x: 100, y: 60 }, time });
  const release = (g: Gesture) => g.handle({ phase: 'up', pos: { x: 110, y: 60 }, time: 1 });

  describe.each([false, true])('pan or order (touch: %s)', touch => {
    it.each([10, 12, 60, 150])('pans before the indicator even over troops at x=%s', x => {
      const g = press(x, touch);
      expect(g.previewForFrame(0.05).active).toBe(false);
      move(g, 0.15);
      expect(g.panning).toBe(true);
      expect(g.previewForFrame(0.5).active).toBe(false);
      expect(release(g)).toBeNull();
    });

    it('pans if the delay elapsed but the indicator has not been drawn', () => {
      const g = press(10, touch);
      expect(g.previewForFrame(0.199).active).toBe(false);
      expect(g.preview(0.25).active).toBe(false);
      move(g, 0.26);
      expect(g.panning).toBe(true);
      expect(release(g)).toBeNull();
    });

    it.each([10, 12, 60, 150])('orders the first visible pair even from empty ground at x=%s', x => {
      const g = press(x, touch);
      g.handle({ phase: 'move', pos: { x: x + 1, y: 10 }, time: 0.1 });
      const pair = x < 50 ? [1, 2] : [12, 11];
      expect(g.previewForFrame(0.2)).toMatchObject({ active: true, ids: pair });
      move(g, 0.25);
      expect(g.panning).toBe(false);
      expect(g.previewForFrame(0.8).ids).toEqual(pair);
      expect(release(g)?.selection).toEqual({ kind: 'ids', ids: pair });
    });

    it('grows from the first visible frame and locks the last displayed count', () => {
      const g = press(10, touch);
      expect(g.previewForFrame(0.27).nearest?.count).toBe(2);
      expect(g.previewForFrame(0.47).nearest?.count).toBe(4);
      const shown = g.previewForFrame(0.79);
      expect(shown.nearest?.count).toBe(12);
      move(g, 0.85);
      expect(release(g)?.selection).toEqual({ kind: 'ids', ids: block(1, 12, 10).map(d => d.id) });
    });

    it('still sends the whole army on a second quick press and drag', () => {
      const g = press(150, touch);
      const pos = { x: 150, y: 10 };
      g.handle({ phase: 'up', pos, time: 0.1 });
      g.handle({ phase: 'down', pos, time: 0.3, ...(touch ? { touch: true as const } : {}) });
      move(g, 0.35);
      expect(release(g)?.selection).toEqual({ kind: 'all' });
    });
  });

  it('replaces fallen and scripted troops before locking the order', () => {
    const dots = block(1, 4, 10);
    const g = press(10, true, dots);
    expect(g.previewForFrame(0.2).ids).toEqual([1, 2]);
    dots[0]!.hp = 0;
    dots[1]!.scripted = true;
    move(g, 0.25);
    expect(release(g)?.selection).toEqual({ kind: 'ids', ids: [3, 4] });
  });

  it('takes one if alone and eventually every available troop', () => {
    expect(press(10, true, [at(1, 10)]).previewForFrame(0.2).ids).toEqual([1]);
    const g = press(10, true);
    expect(g.previewForFrame(0.2).nearest).toEqual({ count: 2, total: 24, ticks: [2, 6, 12, 18] });
    expect(g.previewForFrame(2).ids).toHaveLength(24);
  });

  it('sends no order when no troops can be selected', () => {
    const g = press(10, true, []);
    expect(g.previewForFrame(0.2).ids).toEqual([]);
    move(g, 0.25);
    expect(release(g)).toBeNull();
  });
});
