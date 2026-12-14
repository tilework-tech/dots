import { describe, expect, it } from 'vitest';
import { NavGrid } from './navgrid';
import { createObstacle } from './obstacle';
import { OpenSet, planPath } from './pathfind';
import { distance, vec } from './vec2';

function grid(obstacles: { pos: { x: number; y: number }; radius: number }[]): NavGrid {
  return new NavGrid({ width: 40, height: 40, obstacles: obstacles.map(createObstacle) });
}

describe('planPath', () => {
  it('returns a single direct leg when the goal is in plain sight', () => {
    const g = grid([{ pos: vec(20, 5), radius: 6 }]); // off the lane
    const path = planPath(g, vec(5, 25), vec(35, 25));
    expect(path).toHaveLength(1);
    expect(distance(path[0]!, vec(35, 25))).toBeLessThan(1);
  });

  it('routes around a blocking obstacle with a valid any-angle path', () => {
    const g = grid([{ pos: vec(20, 20), radius: 6 }]);
    const start = vec(5, 20);
    const goal = vec(35, 20);
    const path = planPath(g, start, goal);

    // Ends at the goal.
    expect(distance(path[path.length - 1]!, goal)).toBeLessThan(1);
    // Any-angle and sparse — not a staircase of many axis-aligned steps.
    expect(path.length).toBeLessThanOrEqual(3);
    // Every leg has clear line of sight and no waypoint sits in a blocked cell.
    let prev = start;
    for (const wp of path) {
      expect(g.lineOfSight(prev, wp)).toBe(true);
      expect(g.isBlockedAt(wp)).toBe(false);
      prev = wp;
    }
    // It actually went around (deviated off the straight blocked line).
    const maxDev = Math.max(...path.map((wp) => Math.abs(wp.y - 20)));
    expect(maxDev).toBeGreaterThan(3);
  });

  it('snaps a goal that lands inside cover out to a reachable free point', () => {
    const g = grid([{ pos: vec(20, 20), radius: 6 }]);
    const path = planPath(g, vec(5, 20), vec(20, 20)); // goal dead-center in cover
    const end = path[path.length - 1]!;
    expect(g.isBlockedAt(end)).toBe(false);
    // Snapped out to roughly the obstacle surface (radius 6 + dot radius 1 = 7).
    expect(distance(end, vec(20, 20))).toBeGreaterThan(6);
    expect(distance(end, vec(20, 20))).toBeLessThan(9);
  });

  it('leads a walled-off goal through the ground nearest it that can be reached, keeping the goal as the last point', () => {
    // A free pocket at the center, sealed by a ring of obstacles (each inflated to 7,
    // so the ring's outer edge is 15 from the center).
    const g = grid([
      { pos: vec(12, 20), radius: 6 },
      { pos: vec(28, 20), radius: 6 },
      { pos: vec(20, 12), radius: 6 },
      { pos: vec(20, 28), radius: 6 },
    ]);
    const start = vec(2, 20);
    const goal = vec(20, 20);
    const path = planPath(g, start, goal);

    // The goal stays the last point, so the dot goes on when the wall opens.
    expect(distance(path[path.length - 1]!, goal)).toBeLessThan(1);
    const reachable = path.slice(0, -1);
    expect(reachable.length).toBeGreaterThan(0);
    const outside = reachable[reachable.length - 1]!;
    expect(g.componentAt(outside)).toBe(g.componentAt(start));
    expect(distance(outside, goal)).toBeLessThan(15 + 2);
    let prev = start;
    for (const wp of reachable) {
      expect(g.lineOfSight(prev, wp)).toBe(true);
      prev = wp;
    }
  });
});

describe('OpenSet', () => {
  /** A small deterministic LCG so the test needs no randomness. */
  function lcg(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
  }

  it('pops cells in ascending f, then ascending cell index, across interleaved pushes and pops and growth', () => {
    const rand = lcg(7);
    const open = new OpenSet();
    const reference: { idx: number; f: number }[] = [];
    const popped: number[] = [];
    const expected: number[] = [];
    const popOne = (): void => {
      reference.sort((a, b) => a.f - b.f || a.idx - b.idx);
      expected.push(reference.shift()!.idx);
      popped.push(open.pop());
    };
    for (let i = 0; i < 3000; i++) {
      // Coarse f values force many ties, which must fall back to the lower index.
      const entry = { idx: Math.floor(rand() * 500), f: Math.floor(rand() * 40) / 4 };
      open.push(entry.idx, entry.f);
      reference.push(entry);
      if (rand() < 0.3) popOne();
    }
    while (reference.length > 0) popOne();
    expect(open.size).toBe(0);
    expect(popped).toEqual(expected);
  });

  it('starts empty again after clear', () => {
    const open = new OpenSet();
    open.push(3, 1);
    open.push(1, 2);
    open.clear();
    expect(open.size).toBe(0);
    open.push(9, 5);
    expect(open.pop()).toBe(9);
  });
});
