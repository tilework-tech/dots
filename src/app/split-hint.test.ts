import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import type { Dot } from '../core/dot';
import { splitHintDue } from './split-hint';

/** A 3 × 3 block of `side`'s soldiers, dots 4 apart, its corner at (x, y). */
function block(firstId: number, x: number, y: number, side = 'A'): Dot[] {
  return Array.from({ length: 9 }, (_, i) => createDot({ id: firstId + i, side, pos: { x: x + (i % 3) * 4, y: y + Math.floor(i / 3) * 4 } }));
}

describe('the one-time selection hint', () => {
  it('is due when a mission starts the player with two or more groups', () => {
    expect(splitHintDue([...block(1, 10, 10), ...block(20, 80, 10)], 'A', false)).toBe(true);
  });

  it('is not due for one group, however big', () => {
    expect(splitHintDue([...block(1, 10, 10), ...block(20, 22, 10)], 'A', false)).toBe(false);
  });

  it('is due for a mission whose orders split one block into groups', () => {
    for (const mission of ['saltfen', 'corran', 'castle', 'hillfort', 'ravensburg']) {
      expect(splitHintDue(block(1, 10, 10), 'A', false, mission)).toBe(true);
    }
    expect(splitHintDue(block(1, 10, 10), 'A', false, 'outpost')).toBe(false);
  });

  it('is not shown over the Hunt, whose characters teach splitting step by step', () => {
    expect(splitHintDue([...block(1, 10, 10), ...block(20, 80, 10)], 'A', false, 'hunt')).toBe(false);
  });

  it('is not due once it has been shown', () => {
    expect(splitHintDue(block(1, 10, 10), 'A', true, 'castle')).toBe(false);
    expect(splitHintDue([...block(1, 10, 10), ...block(20, 80, 10)], 'A', true)).toBe(false);
  });

  it('counts only groups the player can order: not the enemy, civilians or units that take no orders', () => {
    const wagon = createDot({ id: 50, side: 'A', role: 'civilian', pos: { x: 80, y: 10 } });
    const guard = createDot({ id: 51, side: 'A', pos: { x: 80, y: 60 }, guard: { post: { x: 80, y: 60 }, radius: 5 } });
    expect(splitHintDue([...block(1, 10, 10), ...block(20, 80, 80, 'B'), wagon, guard], 'A', false)).toBe(false);
  });
});
