import { describe, expect, it } from 'vitest';
import { chain, clumps, valueNoise } from './organic';
import type { Circle } from './organic';
import { circleFootprint, createObstacle, floodReachable, rectFootprint } from '../core/index';
import { freeCells } from '../core/terrain';

const W = 200;
const H = 120;
const WEST = { x: 20, y: 60 };
const EAST = { x: 180, y: 60 };

function obstaclesOf(circles: readonly Circle[]) {
  return circles.map((c) => createObstacle({ pos: { x: c.x, y: c.y }, footprint: circleFootprint(c.r) }));
}

/** Whether a dot of `dotRadius` gets from the west side to the east side past the circles. */
function passable(circles: readonly Circle[], dotRadius = 1): boolean {
  return floodReachable(W, H, obstaclesOf(circles), [WEST, EAST], dotRadius, 0.5);
}

/** Whether a dot gets across the circles within a band `half` either side of `y` (walls fence the band). */
function passableAt(circles: readonly Circle[], y: number, half = 10, dotRadius = 1): boolean {
  const band = [
    createObstacle({ pos: { x: W / 2, y: y - half - 1 }, footprint: rectFootprint(W, 1) }),
    createObstacle({ pos: { x: W / 2, y: y + half + 1 }, footprint: rectFootprint(W, 1) }),
  ];
  return floodReachable(W, H, [...obstaclesOf(circles), ...band], [{ x: 20, y }, { x: 180, y }], dotRadius, 0.5);
}

/** A north–south barrier across the middle of the test box. */
const BARRIER = { path: [{ x: 100, y: -10 }, { x: 100, y: H + 10 }], radius: [4, 9] as [number, number], meander: 0.2 };

/** How many separate masses the circles form (overlapping circles join). */
function masses(circles: readonly Circle[]): number {
  const parent = circles.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < circles.length; i++) {
    for (let j = i + 1; j < circles.length; j++) {
      const a = circles[i]!;
      const b = circles[j]!;
      if (Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r) parent[find(i)] = find(j);
    }
  }
  return new Set(circles.map((_, i) => find(i))).size;
}

describe('valueNoise', () => {
  it('is reproducible from its seed and differs between seeds', () => {
    const a = valueNoise(7);
    const b = valueNoise(7);
    const c = valueNoise(8);
    const points = Array.from({ length: 50 }, (_, i) => ({ x: i * 0.37, y: i * 0.91 }));
    expect(points.map((p) => a(p.x, p.y))).toEqual(points.map((p) => b(p.x, p.y)));
    expect(points.map((p) => a(p.x, p.y))).not.toEqual(points.map((p) => c(p.x, p.y)));
  });

  it('stays in [0, 1) and changes smoothly', () => {
    const n = valueNoise(3);
    for (let i = 0; i < 400; i++) {
      const x = i * 0.113;
      const y = i * 0.057;
      const v = n(x, y);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      expect(Math.abs(n(x + 0.01, y) - v)).toBeLessThan(0.05);
    }
    const spread = Array.from({ length: 400 }, (_, i) => n(i * 1.7, i * 0.9));
    expect(Math.max(...spread) - Math.min(...spread)).toBeGreaterThan(0.5);
  });
});

describe('chain', () => {
  it('is reproducible from its seed', () => {
    expect(chain({ seed: 5, ...BARRIER })).toEqual(chain({ seed: 5, ...BARRIER }));
    expect(chain({ seed: 5, ...BARRIER })).not.toEqual(chain({ seed: 6, ...BARRIER }));
  });

  it('bars the way from one side to the other when it has no gaps', () => {
    for (const seed of [1, 2, 3, 4]) {
      const circles = chain({ seed, ...BARRIER });
      expect(passable(circles)).toBe(false);
      for (const c of circles) {
        expect(c.r).toBeGreaterThanOrEqual(BARRIER.radius[0]);
        expect(c.r).toBeLessThanOrEqual(BARRIER.radius[1]);
      }
    }
  });

  it('wanders off the straight line between its control points but stays near it', () => {
    for (const seed of [9, 10, 11]) {
      const offsets = chain({ seed, ...BARRIER }).map((c) => Math.abs(c.x - 100));
      expect(Math.max(...offsets)).toBeGreaterThan(6);
      expect(Math.max(...offsets)).toBeLessThan(40);
    }
  });

  it('opens each gap at about the width asked for', () => {
    for (const seed of [1, 2, 3, 4]) {
      const narrow = chain({ seed, ...BARRIER, gaps: [{ at: 0.5, width: 5 }] });
      expect(passable(narrow, 1)).toBe(true);
      expect(passable(narrow, 4)).toBe(false);
      const wide = chain({ seed, ...BARRIER, gaps: [{ at: 0.5, width: 16 }] });
      expect(passable(wide, 6)).toBe(true);
      expect(passable(wide, 10)).toBe(false);
    }
  });

  it('keeps a gap at its width where the chain winds hard', () => {
    const winding = { ...BARRIER, path: [{ x: 100, y: -10 }, { x: 110, y: 40 }, { x: 90, y: 80 }, { x: 100, y: H + 10 }], meander: 0.3 };
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      for (const near of [{ x: 104, y: 25 }, { x: 100, y: 60 }, { x: 95, y: 95 }]) {
        const circles = chain({ seed, ...winding, gaps: [{ near, width: 16 }] });
        expect(passable(circles, 6.5)).toBe(true);
        expect(passable(circles, 9)).toBe(false);
      }
    }
  });

  it('opens a gap about its fraction of the way along', () => {
    for (const seed of [1, 2, 3]) {
      for (const at of [0.2, 0.8]) {
        const circles = chain({ seed, ...BARRIER, gaps: [{ at, width: 8 }] });
        const expected = -10 + at * (H + 20);
        expect(passableAt(circles, expected, 12)).toBe(true);
        expect(passableAt(circles, expected < H / 2 ? expected + 40 : expected - 40, 12)).toBe(false);
      }
    }
  });
  it('can be strung loosely, fewer pieces standing apart, and still bar a dot while the gaps stay under its width', () => {
    const hedge = { path: BARRIER.path, radius: [2, 3] as [number, number], meander: 0.1 };
    for (const seed of [1, 2, 3]) {
      const tight = chain({ seed, ...hedge });
      const loose = chain({ seed, ...hedge, step: 2.2 });
      expect(loose.length).toBeLessThan(tight.length / 2);
      expect(passable(loose)).toBe(false);
      // The pieces stand apart: a far smaller dot slips between them, but not through the tight chain.
      expect(passable(loose, 0.2)).toBe(true);
      expect(passable(tight, 0.2)).toBe(false);
    }
  });

  it('opens a gap at the point of the chain nearest a place', () => {
    for (const seed of [1, 2, 3]) {
      for (const y of [30, 75]) {
        const circles = chain({ seed, ...BARRIER, gaps: [{ near: { x: 100, y }, width: 8 }] });
        expect(passableAt(circles, y)).toBe(true);
        expect(passableAt(circles, y + 30)).toBe(false);
      }
    }
  });

  it('refuses gaps that overlap, a gap it cannot open at its width, and pieces with no size or spacing', () => {
    expect(() => chain({ seed: 1, ...BARRIER, gaps: [{ at: 0.3, width: 40 }, { at: 0.35, width: 4 }] })).toThrow(/overlap/);
    expect(() => chain({ seed: 1, ...BARRIER, gaps: [{ at: 1, width: 8 }] })).toThrow(/gap/);
    expect(() => chain({ seed: 1, ...BARRIER, radius: [0, 5] })).toThrow(/radius/);
    expect(() => chain({ seed: 1, ...BARRIER, step: 0 })).toThrow(/step/);
  });
});

describe('clumps', () => {
  const AREA = { x0: 10, y0: 10, x1: 190, y1: 110 };
  const WOODS = { area: AREA, spacing: 7, scale: 45, threshold: 0.55, radius: [3, 8] as [number, number] };

  it('is reproducible from its seed', () => {
    expect(clumps({ seed: 4, ...WOODS })).toEqual(clumps({ seed: 4, ...WOODS }));
    expect(clumps({ seed: 4, ...WOODS })).not.toEqual(clumps({ seed: 5, ...WOODS }));
  });

  it('keeps every piece centred inside its area and clear of the keep-out circles', () => {
    const keepOut = [{ x: 100, y: 60, r: 20 }, { x: 40, y: 30, r: 12 }];
    const intrudes = (c: Circle) => keepOut.some((k) => Math.hypot(c.x - k.x, c.y - k.y) < k.r + c.r);
    expect([1, 2, 3].some((seed) => clumps({ seed, ...WOODS }).some(intrudes))).toBe(true);
    for (const seed of [1, 2, 3]) {
      const pieces = clumps({ seed, ...WOODS, keepOut });
      expect(pieces.length).toBeGreaterThan(10);
      for (const c of pieces) {
        expect(c.x).toBeGreaterThanOrEqual(AREA.x0);
        expect(c.x).toBeLessThanOrEqual(AREA.x1);
        expect(c.y).toBeGreaterThanOrEqual(AREA.y0);
        expect(c.y).toBeLessThanOrEqual(AREA.y1);
        for (const k of keepOut) expect(Math.hypot(c.x - k.x, c.y - k.y)).toBeGreaterThanOrEqual(k.r + c.r);
      }
    }
  });

  it('grows several separate stands with open ground winding between them', () => {
    for (const seed of [1, 2, 3]) {
      const woods = clumps({ seed, ...WOODS, keepOut: [{ ...WEST, r: 3 }, { ...EAST, r: 3 }] });
      expect(masses(woods)).toBeGreaterThanOrEqual(3);
      expect(passable(woods)).toBe(true);
      const radii = woods.map((c) => c.r);
      for (const r of radii) {
        expect(r).toBeGreaterThanOrEqual(WOODS.radius[0]);
        expect(r).toBeLessThanOrEqual(WOODS.radius[1]);
      }
      expect(Math.max(...radii) - Math.min(...radii)).toBeGreaterThan(2.5);
    }
  });

  it('refuses a sample spacing that would never advance', () => {
    expect(() => clumps({ seed: 1, ...WOODS, spacing: 0 })).toThrow(/spacing/);
  });

  it('grows more ground cover as the threshold drops', () => {
    for (const seed of [1, 2, 3]) {
      const cover = (threshold: number) =>
        freeCells(W, H, obstaclesOf(clumps({ seed, ...WOODS, threshold })), 0, 0.5).filter((v) => v === 0).length;
      expect(cover(0.4)).toBeGreaterThan(cover(0.55) * 1.3);
    }
  });
});
