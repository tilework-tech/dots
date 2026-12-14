import { describe, expect, it } from 'vitest';
import { marchAlong, pathLength } from './march';

const path = [[0, 0], [100, 0], [100, 50]] as const;

describe('a column marching along a road', () => {
  it('measures a road end to end', () => {
    expect(pathLength(path)).toBe(150);
  });

  it('puts every dot on the road, the leader ahead and the rest behind at the spacing', () => {
    const dots = marchAlong(path, { count: 4, spacing: 10, speed: 20 }, 2);
    expect(dots).toHaveLength(4);
    expect(dots[0]).toEqual({ x: 40, y: 0 });
    expect(dots[1]).toEqual({ x: 30, y: 0 });
    expect(dots[3]).toEqual({ x: 10, y: 0 });
  });

  it('turns the corner', () => {
    const [leader] = marchAlong(path, { count: 1, spacing: 10, speed: 10 }, 12);
    expect(leader).toEqual({ x: 100, y: 20 });
  });

  it('walks the road again from the start once the column has marched off its end', () => {
    const options = { count: 3, spacing: 10, speed: 10 };
    const cycle = (150 + 3 * 10) / 10;
    expect(marchAlong(path, options, 1.5)).toEqual(marchAlong(path, options, 1.5 + cycle));
  });

  it('drops dots that are not on the road yet, or have marched off it', () => {
    expect(marchAlong(path, { count: 5, spacing: 10, speed: 10 }, 0.5)).toHaveLength(1);
    expect(marchAlong(path, { count: 3, spacing: 10, speed: 10 }, 16)).toHaveLength(2);
  });
});
