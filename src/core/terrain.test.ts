import { describe, expect, it } from 'vitest';
import { floodReachable, freeCells, generateLayout, generateMapData, isFreePoint, validateLayout } from './terrain';
import { createObstacle } from './obstacle';
import { circleFootprint, rectFootprint } from './footprint';
import { Rng } from './rng';
import { Simulation } from './simulation';
import { createDot, DEFAULT_DOT_RADIUS } from './dot';
import type { CreateObstacleParams } from './obstacle';
import { footprintBoundingRadius } from './footprint';
import { validateMap } from './validate';
import { distance, vec } from './vec2';
import { getMode } from '../modes/registry';
import { mapRequirementsFor } from '../modes/mode';

/** Adjacent center-to-center gaps along the axis, front to back. */
function gaps(xs: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < xs.length; i++) out.push(xs[i]! - xs[i - 1]!);
  return out;
}

describe('generateLayout', () => {
  it('produces exactly five points owned A, A, neutral, B, B in order', () => {
    const layout = generateLayout({ seed: 1 });

    expect(layout.capturePoints).toHaveLength(5);
    const owners = layout.capturePoints.map((p) => p.owner);
    expect(owners).toEqual(['A', 'A', null, 'B', 'B']);
  });

  it('is 180-degree rotationally symmetric about MID for every seed', () => {
    for (const seed of [1, 2, 3, 77, 100, 9999]) {
      const points = generateLayout({ seed }).capturePoints;
      const mid = points[2]!;

      // Mirrored arenas share a radius.
      expect(points[0]!.radius).toBe(points[4]!.radius);
      expect(points[1]!.radius).toBe(points[3]!.radius);

      // Each point and its mirror are equidistant from MID along the axis.
      expect(mid.pos.x - points[0]!.pos.x).toBeCloseTo(points[4]!.pos.x - mid.pos.x, 10);
      expect(mid.pos.x - points[1]!.pos.x).toBeCloseTo(points[3]!.pos.x - mid.pos.x, 10);

      // Mirrored gaps match: gap(P1->P2) == gap(P4->P5), gap(P2->MID) == gap(MID->P4).
      const g = gaps(points.map((p) => p.pos.x));
      expect(g[0]!).toBeCloseTo(g[3]!, 10);
      expect(g[1]!).toBeCloseTo(g[2]!, 10);

      // All points sit on MID's centerline.
      for (const p of points) expect(p.pos.y).toBe(mid.pos.y);
    }
  });

  it('places MID at the center of the map', () => {
    const layout = generateLayout({ seed: 5 });
    const mid = layout.capturePoints[2]!;

    expect(mid.pos.x).toBe(layout.width / 2);
    expect(mid.pos.y).toBe(layout.height / 2);
  });

  it('orders the points strictly along the long axis', () => {
    const xs = generateLayout({ seed: 314 }).capturePoints.map((p) => p.pos.x);

    for (let i = 1; i < xs.length; i++) {
      expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
    }
  });

  it('never lets adjacent arenas overlap', () => {
    for (const seed of [1, 2, 3, 100, 9999]) {
      const points = generateLayout({ seed }).capturePoints;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!;
        const b = points[i]!;
        expect(distance(a.pos, b.pos)).toBeGreaterThan(a.radius! + b.radius!);
      }
    }
  });

  it('keeps every arena inside the map bounds', () => {
    for (const seed of [1, 2, 3, 100, 9999]) {
      const layout = generateLayout({ seed });
      for (const p of layout.capturePoints) {
        expect(p.pos.x - p.radius!).toBeGreaterThanOrEqual(0);
        expect(p.pos.x + p.radius!).toBeLessThanOrEqual(layout.width);
        expect(p.pos.y - p.radius!).toBeGreaterThanOrEqual(0);
        expect(p.pos.y + p.radius!).toBeLessThanOrEqual(layout.height);
      }
    }
  });

  it('draws radii and gaps within the configured bounds', () => {
    const bounds = {
      minGap: 40,
      maxGap: 41,
      minArenaRadius: 8,
      maxArenaRadius: 9,
    };
    for (const seed of [1, 2, 3, 100, 9999]) {
      const points = generateLayout({ seed, ...bounds }).capturePoints;
      for (const p of points) {
        expect(p.radius!).toBeGreaterThanOrEqual(bounds.minArenaRadius);
        expect(p.radius!).toBeLessThanOrEqual(bounds.maxArenaRadius);
      }
      for (const g of gaps(points.map((p) => p.pos.x))) {
        expect(g).toBeGreaterThanOrEqual(bounds.minGap);
        expect(g).toBeLessThanOrEqual(bounds.maxGap);
      }
    }
  });

  it('is deterministic: the same seed yields an identical layout', () => {
    const a = generateLayout({ seed: 2718 });
    const b = generateLayout({ seed: 2718 });

    expect(a.width).toBe(b.width);
    expect(a.height).toBe(b.height);
    for (let i = 0; i < a.capturePoints.length; i++) {
      const pa = a.capturePoints[i]!;
      const pb = b.capturePoints[i]!;
      expect(pa.pos.x).toBe(pb.pos.x);
      expect(pa.pos.y).toBe(pb.pos.y);
      expect(pa.radius).toBe(pb.radius);
      expect(pa.owner).toBe(pb.owner);
    }
  });

  it('varies the layout for different seeds', () => {
    const a = generateLayout({ seed: 1 });
    const b = generateLayout({ seed: 2 });

    const xsA = a.capturePoints.map((p) => p.pos.x);
    const xsB = b.capturePoints.map((p) => p.pos.x);
    const radiiA = a.capturePoints.map((p) => p.radius);
    const radiiB = b.capturePoints.map((p) => p.radius);

    // Both the spacing and the arena sizing must be seed-driven.
    expect(xsA).not.toEqual(xsB);
    expect(radiiA).not.toEqual(radiiB);
  });

  it('returns independent point vectors that do not alias each other', () => {
    const points = generateLayout({ seed: 8 }).capturePoints;

    expect(points[0]!.pos).not.toBe(points[4]!.pos);
    points[0]!.pos.x = -1000;
    expect(points[4]!.pos.x).not.toBe(-1000);
  });

  it('feeds a Simulation, deriving owners and capture progress from the starting control', () => {
    const layout = generateLayout({ seed: 55 });
    const sim = new Simulation({ capturePoints: layout.capturePoints });

    // The generated arenas survive into the simulation unchanged...
    expect(sim.capturePoints.map((p) => p.pos.x)).toEqual(
      layout.capturePoints.map((p) => p.pos.x),
    );
    expect(sim.capturePoints.map((p) => p.radius)).toEqual(
      layout.capturePoints.map((p) => p.radius),
    );
    // ...and the starting control drives ownership and the capture progress
    // the capture and match systems read.
    expect(sim.capturePoints.map((p) => p.owner)).toEqual(layout.capturePoints.map((p) => p.owner));
    expect(sim.capturePoints.map((p) => p.captureProgress)).toEqual([0, 0, 0, 0, 0]);
  });
});

const DOT_DIAMETER = 2 * DEFAULT_DOT_RADIUS;
const SEEDS = [1, 2, 3, 77, 100, 9999];

/**
 * For an adjacent capture-point pair, the two wall obstacles that straddle the
 * centerline at the pair's midpoint (the choke): the nearest obstacle above the
 * centerline and the nearest below, among those sitting at the pair's midpoint x.
 */
function chokeWalls(
  obstacles: CreateObstacleParams[],
  midX: number,
  cy: number,
): { above: CreateObstacleParams | null; below: CreateObstacleParams | null } {
  const atMid = obstacles.filter((o) => Math.abs(o.pos.x - midX) < 1e-6);
  let above: CreateObstacleParams | null = null;
  let below: CreateObstacleParams | null = null;
  for (const o of atMid) {
    if (o.pos.y > cy && (above === null || o.pos.y < above.pos.y)) above = o;
    if (o.pos.y < cy && (below === null || o.pos.y > below.pos.y)) below = o;
  }
  return { above, below };
}

describe('generateLayout obstacles', () => {
  it('leaves a dot room to pass the wall between every adjacent pair, through its gap and round both ends', () => {
    for (const seed of SEEDS) {
      const layout = generateLayout({ seed });
      const cy = layout.height / 2;
      const xs = layout.capturePoints.map((p) => p.pos.x);

      for (let i = 1; i < xs.length; i++) {
        const midX = (xs[i - 1]! + xs[i]!) / 2;
        const { above, below } = chokeWalls(layout.obstacles, midX, cy);
        expect(above).not.toBeNull();
        expect(below).not.toBeNull();

        const gap = (above!.pos.y - above!.radius!) - (below!.pos.y + below!.radius!);
        const topFlank = layout.height - (above!.pos.y + above!.radius!);
        const bottomFlank = below!.pos.y - below!.radius!;
        for (const opening of [gap, topFlank, bottomFlank]) expect(opening).toBeGreaterThanOrEqual(DOT_DIAMETER);
      }
    }
  });

  it('is 180-degree rotationally symmetric: every obstacle has a mirror about MID', () => {
    for (const seed of SEEDS) {
      const layout = generateLayout({ seed });
      const { width, height, obstacles } = layout;
      expect(obstacles.length).toBeGreaterThan(0);

      for (const o of obstacles) {
        const hasMirror = obstacles.some(
          (m) =>
            Math.abs(m.pos.x - (width - o.pos.x)) < 1e-6 &&
            Math.abs(m.pos.y - (height - o.pos.y)) < 1e-6 &&
            m.radius === o.radius,
        );
        expect(hasMirror).toBe(true);
      }
    }
  });

  it('never places an obstacle overlapping a capture arena', () => {
    for (const seed of SEEDS) {
      const layout = generateLayout({ seed });
      for (const o of layout.obstacles) {
        for (const p of layout.capturePoints) {
          expect(distance(o.pos, p.pos)).toBeGreaterThan(o.radius! + p.radius!);
        }
      }
    }
  });

  it('is deterministic: the same seed yields identical obstacles', () => {
    const a = generateLayout({ seed: 2718 }).obstacles;
    const b = generateLayout({ seed: 2718 }).obstacles;

    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) {
      expect(a[i]!.pos.x).toBe(b[i]!.pos.x);
      expect(a[i]!.pos.y).toBe(b[i]!.pos.y);
      expect(a[i]!.radius).toBe(b[i]!.radius);
    }
  });
});

describe('validateLayout', () => {
  it('accepts every generated layout: all five arenas are mutually reachable', () => {
    for (const seed of SEEDS) {
      expect(validateLayout(generateLayout({ seed }))).toBe(true);
    }
  });

  it('rejects a layout whose obstacles seal a corridor between arenas', () => {
    // Five arenas on a line; a wall of stacked obstacles seals the P2->P3 gap
    // (x = 40) across the full height, without covering any arena center.
    const width = 100;
    const height = 20;
    const cy = height / 2;
    const capturePoints = [10, 30, 50, 70, 90].map((x) => ({
      pos: vec(x, cy),
      radius: 3,
      owner: null,
    }));
    const wall: CreateObstacleParams[] = [
      { pos: vec(40, 5), radius: 6 },
      { pos: vec(40, 15), radius: 6 },
    ];

    // Without the sealing wall, the arenas are all reachable ...
    expect(
      validateLayout({ width, height, capturePoints, obstacles: [] }),
    ).toBe(true);
    // ... and the wall is what breaks connectivity.
    expect(
      validateLayout({ width, height, capturePoints, obstacles: wall }),
    ).toBe(false);
  });

  it('rejects a corridor left open but narrower than the traversing unit', () => {
    // The only path between P2 (x=30) and P3 (x=50) is a geometric gap of width
    // 1.5 between two obstacles at x=40 — open, but too narrow for a dot of
    // diameter 2 to fit through.
    const width = 100;
    const height = 20;
    const cy = height / 2;
    const capturePoints = [10, 30, 50, 70, 90].map((x) => ({
      pos: vec(x, cy),
      radius: 3,
      owner: null,
    }));
    const narrowGate: CreateObstacleParams[] = [
      { pos: vec(40, cy - 5.75), radius: 5 }, // rim at y = 9.25
      { pos: vec(40, cy + 5.75), radius: 5 }, // rim at y = 10.75 -> gap [9.25, 10.75], width 1.5
    ];
    const layout = { width, height, capturePoints, obstacles: narrowGate };

    // A full-sized dot (diameter 2) cannot squeeze the 1.5-wide gap ...
    expect(validateLayout(layout)).toBe(false);
    // ... but a small enough unit passes the very same opening.
    expect(validateLayout(layout, { dotRadius: 0.3 })).toBe(true);
  });
});

describe('generateLayout obstacles feed a Simulation', () => {
  const DT = 1 / 60;

  it('lets a dot thread the generated choke between every adjacent arena pair', () => {
    for (const seed of [1, 42]) {
      const layout = generateLayout({ seed });

      for (let pair = 1; pair < layout.capturePoints.length; pair++) {
        const sim = new Simulation({
          capturePoints: layout.capturePoints,
          obstacles: layout.obstacles,
        });
        const from = layout.capturePoints[pair - 1]!.pos;
        const to = layout.capturePoints[pair]!.pos;
        const dot = sim.addDot(
          createDot({
            id: 1,
            side: 'A',
            pos: vec(from.x, from.y),
            target: vec(to.x, to.y),
          }),
        );

        let minClearance = Infinity;
        for (let i = 0; i < 1500; i++) {
          sim.step(DT);
          for (const o of sim.obstacles) {
            minClearance = Math.min(
              minClearance,
              distance(dot.pos, o.pos) - (footprintBoundingRadius(o.footprint) + dot.radius),
            );
          }
        }

        // Threaded the choke and arrived at the next arena ...
        expect(distance(dot.pos, to)).toBeLessThan(1);
        // ... without ever penetrating a wall obstacle.
        expect(minClearance).toBeGreaterThanOrEqual(-0.05);
      }
    }
  });
});

const SIDES: ['A', 'B'] = ['A', 'B'];
const GEN_SEEDS = [1, 2, 3, 77, 100, 9999];

/**
 * The mode-aware `MapData` generator. Behavior is asserted through the real
 * `validateMap` verdict for each real mode (via `mapRequirementsFor(getMode(...))`)
 * — a caller-observable outcome — never by inspecting the produced map's shape.
 */
describe('generateMapData', () => {
  it('generates a valid asymmetric linear map for attack-defend', () => {
    const map = generateMapData({ seed: 7, layout: 'linear', symmetry: 'none' });
    const req = mapRequirementsFor(getMode('attack-defend'), SIDES, false);
    expect(validateMap(map, req)).toEqual({ ok: true });
  });

  it('honors the declared symmetry — an asymmetric map is rejected by a symmetric mode', () => {
    const map = generateMapData({ seed: 7, layout: 'linear', symmetry: 'none' });
    const result = validateMap(map, mapRequirementsFor(getMode('linear-cp'), SIDES, true));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('symmetryDeclaration');
  });

  it('is deterministic — the same seed produces an identical map', () => {
    expect(generateMapData({ seed: 42, layout: 'linear' })).toEqual(
      generateMapData({ seed: 42, layout: 'linear' }),
    );
    expect(generateMapData({ seed: 42, layout: 'scattered' })).toEqual(
      generateMapData({ seed: 42, layout: 'scattered' }),
    );
  });

  it('varies the layout with the seed', () => {
    expect(generateMapData({ seed: 1, layout: 'linear' })).not.toEqual(
      generateMapData({ seed: 2, layout: 'linear' }),
    );
  });

  it('emits capture points, so a flag/region mode rejects it as missing entities', () => {
    const map = generateMapData({ seed: 7, layout: 'central' });
    const result = validateMap(map, mapRequirementsFor(getMode('ctf'), SIDES));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('missingEntityKind');
  });

  it('produces valid maps for every point layout across many seeds', () => {
    for (const seed of GEN_SEEDS) {
      expect(
        validateMap(
          generateMapData({ seed, layout: 'linear' }),
          mapRequirementsFor(getMode('linear-cp'), SIDES, true),
        ),
      ).toEqual({ ok: true });
      expect(
        validateMap(
          generateMapData({ seed, layout: 'central' }),
          mapRequirementsFor(getMode('koth'), SIDES, true),
        ),
      ).toEqual({ ok: true });
      expect(
        validateMap(
          generateMapData({ seed, layout: 'scattered' }),
          mapRequirementsFor(getMode('domination'), SIDES, true),
        ),
      ).toEqual({ ok: true });
    }
  });
});

describe('freeCells', () => {
  /** A deterministic mix of circles and rotated rects, some hanging off the map. */
  function mixedObstacles(count: number): ReturnType<typeof createObstacle>[] {
    const rng = new Rng(11);
    const out: ReturnType<typeof createObstacle>[] = [];
    for (let i = 0; i < count; i++) {
      const pos = { x: rng.range(-10, 130), y: rng.range(-10, 90) };
      out.push(
        i % 3 === 0
          ? createObstacle({ pos, footprint: rectFootprint(rng.range(0.5, 9), rng.range(0.5, 4), { x: rng.range(-1, 1), y: rng.range(-1, 1) }) })
          : createObstacle({ pos, footprint: circleFootprint(rng.range(0.3, 8)) }),
      );
    }
    return out;
  }

  it.each([
    [1, 0.5],
    [0, 0.5],
    [4, 0.5],
    [1, 1.3],
    [4, 1.3],
  ])('marks exactly the cells whose centre is a free point (dot radius %d, cell %d)', (dotRadius, cellSize) => {
    const width = 120.3;
    const height = 80.2;
    const obstacles = mixedObstacles(60);
    const free = freeCells(width, height, obstacles, dotRadius, cellSize);
    const nx = Math.ceil(width / cellSize);
    const ny = Math.ceil(height / cellSize);
    expect(free.length).toBe(nx * ny);
    let mismatches = 0;
    let blocked = 0;
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const expected = isFreePoint((ix + 0.5) * cellSize, (iy + 0.5) * cellSize, width, height, obstacles, dotRadius) ? 1 : 0;
        if (free[iy * nx + ix] !== expected) mismatches++;
        if (expected === 0) blocked++;
      }
    }
    expect(blocked).toBeGreaterThan(nx * ny * 0.1);
    expect(mismatches).toBe(0);
  });

});

describe('floodReachable', () => {
  it('a wall across the map separates the targets; a gap wider than a dot reconnects them', () => {
    const targets = [{ x: 10, y: 40 }, { x: 90, y: 40 }];
    const wallWithGap = (gap: number) => [
      createObstacle({ pos: { x: 50, y: (40 - gap / 2 - 40) / 2 }, footprint: rectFootprint(1, (40 - gap / 2 + 40) / 2) }),
      createObstacle({ pos: { x: 50, y: (40 + gap / 2 + 120) / 2 }, footprint: rectFootprint(1, (120 - 40 - gap / 2) / 2) }),
    ];
    expect(floodReachable(100, 80, wallWithGap(0), targets, 1, 0.5)).toBe(false);
    expect(floodReachable(100, 80, wallWithGap(1.4), targets, 1, 0.5)).toBe(false);
    expect(floodReachable(100, 80, wallWithGap(2.6), targets, 1, 0.5)).toBe(true);
  });
});
