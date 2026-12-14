import { describe, expect, it } from 'vitest';
import { NavGrid } from './navgrid';
import { generateLayout } from './terrain';
import { createObstacle } from './obstacle';
import { rectFootprint } from './footprint';
import { normalize, vec } from './vec2';

describe('NavGrid occupancy', () => {
  it('marks obstacle interiors blocked and open ground free, inflated by the dot radius', () => {
    const grid = new NavGrid({
      width: 40,
      height: 40,
      obstacles: [createObstacle({ pos: vec(20, 20), radius: 6 })],
    });

    // Dead center of the obstacle is blocked.
    expect(grid.isBlockedAt(vec(20, 20))).toBe(true);
    // Just inside the dot-inflated radius (6 + dotRadius 1 = 7) is still blocked,
    // because a dot's *center* cannot sit there without the dot overlapping.
    expect(grid.isBlockedAt(vec(20, 26.5))).toBe(true);
    // Clear of the inflated radius is free.
    expect(grid.isBlockedAt(vec(20, 30))).toBe(false);
    // Far open ground is free.
    expect(grid.isBlockedAt(vec(5, 5))).toBe(false);
  });

  it('treats a point outside the play area as blocked (solid border)', () => {
    const grid = new NavGrid({ width: 40, height: 40, obstacles: [] });
    expect(grid.isBlockedAt(vec(-1, 20))).toBe(true);
    expect(grid.isBlockedAt(vec(41, 20))).toBe(true);
    expect(grid.isBlockedAt(vec(20, 20))).toBe(false);
  });

  it('agrees with the generator: arena centers free, obstacle interiors blocked', () => {
    const layout = generateLayout({ seed: 1 });
    const grid = new NavGrid({
      width: layout.width,
      height: layout.height,
      obstacles: layout.obstacles.map(createObstacle),
    });
    for (const cp of layout.capturePoints) {
      expect(grid.isBlockedAt(cp.pos)).toBe(false);
    }
    // The center of every generated obstacle must read as blocked.
    for (const obs of layout.obstacles) {
      expect(grid.isBlockedAt(obs.pos)).toBe(true);
    }
  });
});

describe('NavGrid line of sight', () => {
  it('is clear across open ground and blocked straight through an obstacle', () => {
    const grid = new NavGrid({
      width: 40,
      height: 40,
      obstacles: [createObstacle({ pos: vec(20, 20), radius: 6 })],
    });
    // A lane well clear of the obstacle.
    expect(grid.lineOfSight(vec(5, 5), vec(35, 5))).toBe(true);
    // A line driven straight through the obstacle center.
    expect(grid.lineOfSight(vec(5, 20), vec(35, 20))).toBe(false);
  });

  it('is clear through a real choke gap between two wall circles', () => {
    const grid = new NavGrid({
      width: 60,
      height: 30,
      obstacles: [
        createObstacle({ pos: vec(30, 7.5), radius: 6 }),
        createObstacle({ pos: vec(30, 22.5), radius: 6 }),
      ],
    });
    // Down the centerline through the 3-wide gap.
    expect(grid.lineOfSight(vec(5, 15), vec(55, 15))).toBe(true);
    // Off-center, driving into a wall circle.
    expect(grid.lineOfSight(vec(5, 9), vec(55, 9))).toBe(false);
  });

  it('has no sight line to or from a point inside an obstacle', () => {
    const grid = new NavGrid({
      width: 40,
      height: 40,
      obstacles: [createObstacle({ pos: vec(20, 20), radius: 6 })],
    });
    expect(grid.lineOfSight(vec(5, 20), vec(20, 20))).toBe(false); // into cover
    expect(grid.lineOfSight(vec(20, 20), vec(5, 20))).toBe(false); // out of cover
  });
});

describe('NavGrid occupancy — rectangular obstacles', () => {
  it('blocks cells inside a rect footprint (inflated by the dot radius) and frees far cells', () => {
    // A wide, thin rect: halfWidth 12, halfHeight 2, centered at (20,20).
    const grid = new NavGrid({
      width: 40,
      height: 40,
      obstacles: [createObstacle({ pos: vec(20, 20), footprint: rectFootprint(12, 2) })],
    });

    expect(grid.isBlockedAt(vec(20, 20))).toBe(true); // dead center
    expect(grid.isBlockedAt(vec(30, 20))).toBe(true); // 10 out along the long axis, still inside
    expect(grid.isBlockedAt(vec(20, 22.5))).toBe(true); // 0.5 past top face(22), inflated by 1
    expect(grid.isBlockedAt(vec(20, 26))).toBe(false); // 4 above the face, clear
    expect(grid.isBlockedAt(vec(5, 5))).toBe(false); // far open ground
  });

  it('leaves a lane beside a rect clear and blocks a line driven through it', () => {
    const grid = new NavGrid({
      width: 60,
      height: 40,
      obstacles: [createObstacle({ pos: vec(30, 20), footprint: rectFootprint(6, 4) })],
    });
    // A lane well above the rect (top face at y=24).
    expect(grid.lineOfSight(vec(2, 34), vec(58, 34))).toBe(true);
    // Straight through the rect center.
    expect(grid.lineOfSight(vec(2, 20), vec(58, 20))).toBe(false);
  });

  it('blocks along the true orientation of a rotated rect', () => {
    // A long thin rect along the (1,1) diagonal through the grid center.
    const grid = new NavGrid({
      width: 60,
      height: 60,
      obstacles: [
        createObstacle({ pos: vec(30, 30), footprint: rectFootprint(20, 2, normalize(vec(1, 1))) }),
      ],
    });
    const axis = normalize(vec(1, 1));
    // 12 units out along the diagonal axis is still over the rect.
    expect(grid.isBlockedAt(vec(30 + axis.x * 12, 30 + axis.y * 12))).toBe(true);
    // The anti-diagonal (perpendicular) corner is clear.
    const perp = normalize(vec(-1, 1));
    expect(grid.isBlockedAt(vec(30 + perp.x * 12, 30 + perp.y * 12))).toBe(false);
  });
});

describe('NavGrid components', () => {
  /** A 60×40 field split by a wall at x = 30, open (when `gap`) at y 16–24. */
  const split = (gap: boolean) =>
    new NavGrid({
      width: 60,
      height: 40,
      obstacles: gap
        ? [createObstacle({ pos: vec(30, 6), footprint: rectFootprint(2, 8) }), createObstacle({ pos: vec(30, 34), footprint: rectFootprint(2, 8) })]
        : [createObstacle({ pos: vec(30, 20), footprint: rectFootprint(2, 22) })],
    });

  it('tells apart ground a dot cannot get between, and joins ground it can', () => {
    expect(split(false).componentAt(vec(10, 20))).not.toBe(split(false).componentAt(vec(50, 20)));
    const open = split(true);
    expect(open.componentAt(vec(10, 20))).toBe(open.componentAt(vec(50, 20)));
  });

  it('places a point just inside an obstacle’s inflated edge with the ground beside it', () => {
    const grid = split(false);
    // x 27.2 is blocked (the wall at 28..32 inflated by the dot radius) but sits beside open ground on the west.
    expect(grid.isBlockedAt(vec(27.2, 20))).toBe(true);
    expect(grid.componentAt(vec(27.2, 20))).toBe(grid.componentAt(vec(10, 20)));
  });
});

describe('NavGrid.stepsWithin', () => {
  it('counts Chebyshev steps on open ground, up to the limit', () => {
    const grid = new NavGrid({ width: 20, height: 20, obstacles: [], cellSize: 1 });
    const steps = grid.stepsWithin({ x: 10.5, y: 10.5 }, 3);
    expect(steps.get(10 * grid.cols + 10)).toBe(0);
    expect(steps.get(13 * grid.cols + 12)).toBe(3);
    expect(steps.get(10 * grid.cols + 14)).toBeUndefined();
  });

  it('walks round a wall rather than through it', () => {
    const wall = createObstacle({ id: 'w', pos: vec(10, 8), footprint: rectFootprint(0.5, 6, vec(1, 0)) });
    const grid = new NavGrid({ width: 20, height: 20, obstacles: [wall], cellSize: 1, dotRadius: 0 });
    const steps = grid.stepsWithin({ x: 7.5, y: 5.5 }, 40);
    const across = steps.get(5 * grid.cols + 13);
    expect(across).toBeDefined();
    expect(across!).toBeGreaterThan(6);
  });

  it('answers only within the asked reach', () => {
    const grid = new NavGrid({ width: 20, height: 20, obstacles: [], cellSize: 1 });
    const steps = grid.stepsWithin({ x: 10.5, y: 10.5 }, 8);
    expect(steps.get(10 * grid.cols + 14, 3.5)).toBeUndefined();
    expect(steps.get(10 * grid.cols + 13, 3.5)).toBe(3);
    expect(steps.get(10 * grid.cols + 14)).toBe(4);
  });

  it('refuses to read a flood after a newer one', () => {
    const grid = new NavGrid({ width: 20, height: 20, obstacles: [], cellSize: 1 });
    const old = grid.stepsWithin({ x: 2.5, y: 2.5 }, 5);
    grid.stepsWithin({ x: 17.5, y: 17.5 }, 5);
    expect(() => old.get(0)).toThrow();
  });

  it('answers each flood independently when called again', () => {
    const grid = new NavGrid({ width: 20, height: 20, obstacles: [], cellSize: 1 });
    const near = grid.stepsWithin({ x: 2.5, y: 2.5 }, 1);
    expect(near.get(2 * grid.cols + 3)).toBe(1);
    const far = grid.stepsWithin({ x: 17.5, y: 17.5 }, 1);
    expect(far.get(17 * grid.cols + 16)).toBe(1);
  });
});

describe('NavGrid.componentAt labels', () => {
  /** Reference labelling: a cell-by-cell flood, pieces numbered by their first row-major cell. */
  function referenceLabels(blocked: Uint8Array, cols: number, rows: number): Int32Array {
    const labels = new Int32Array(cols * rows).fill(-1);
    let next = 0;
    for (let s = 0; s < labels.length; s++) {
      if (blocked[s] === 1 || labels[s] !== -1) continue;
      const stack = [s];
      labels[s] = next;
      while (stack.length) {
        const i = stack.pop()!;
        const x = i % cols, y = (i - x) / cols;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const j = ny * cols + nx;
          if (blocked[j] === 1 || labels[j] !== -1) continue;
          labels[j] = next;
          stack.push(j);
        }
      }
      next++;
    }
    return labels;
  }

  it('numbers every open piece as a row-major flood would, on random cover', () => {
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (const density of [0.2, 0.45, 0.6]) {
      const grid = new NavGrid({ width: 37, height: 23, obstacles: [], cellSize: 1 });
      for (let i = 0; i < grid.blocked.length; i++) grid.blocked[i] = rand() < density ? 1 : 0;
      const expected = referenceLabels(grid.blocked, grid.cols, grid.rows);
      for (let iy = 0; iy < grid.rows; iy++) {
        for (let ix = 0; ix < grid.cols; ix++) {
          const i = iy * grid.cols + ix;
          if (grid.blocked[i] === 1) continue;
          expect(grid.componentAt({ x: ix + 0.5, y: iy + 0.5 })).toBe(expected[i]);
        }
      }
    }
  });

  it('relabels after scouting reveals cover that splits the ground', () => {
    const wall = createObstacle({ id: 'w', pos: vec(10, 10), footprint: rectFootprint(0.5, 12, vec(1, 0)) });
    const truth = new NavGrid({ width: 20, height: 20, obstacles: [wall], cellSize: 1, dotRadius: 0 });
    const known = NavGrid.unscouted(truth);
    expect(known.componentAt({ x: 2.5, y: 5.5 })).toBe(known.componentAt({ x: 17.5, y: 5.5 }));
    const all = Array.from({ length: truth.cols * truth.rows }, (_, i) => i);
    known.reveal(truth, all, 1, truth.cols);
    expect(known.componentAt({ x: 2.5, y: 5.5 })).not.toBe(known.componentAt({ x: 17.5, y: 5.5 }));
  });
});
