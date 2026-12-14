/**
 * A static occupancy grid over the play area, used to route dots around
 * obstacles. The map is rasterized at `cellSize` (default `dotRadius / 2`, the
 * same resolution the terrain generator validates traversability at), and a cell
 * is blocked iff its center is out of bounds or within `dotRadius` of any
 * obstacle's footprint — the configuration-space (Minkowski) reduction that lets
 * the pathfinder treat a dot as a point (a circle inflates to a larger circle, an
 * oriented rectangle to a rounded rectangle). Built once from the static obstacles
 * and never mutated, so it is safe to share and lockstep-deterministic.
 */

import { DEFAULT_DOT_RADIUS } from './dot';
import type { Obstacle } from './obstacle';
import { freeCells } from './terrain';
import type { Vec2 } from './vec2';

export interface NavGridOptions {
  width: number;
  height: number;
  obstacles: readonly Obstacle[];
  /** Public, full-height setup fence, including on unexplored ground. */
  barrierX?: number;
  /** Radius of the unit that must traverse the map; defaults to `DEFAULT_DOT_RADIUS`. */
  dotRadius?: number;
  /** Raster cell size; defaults to `dotRadius / 2`. */
  cellSize?: number;
}

/** A grid cell address. */
export interface Cell {
  ix: number;
  iy: number;
}

/** The 4-connected steps a flood fill walks. */
const STEPS: readonly (readonly [number, number])[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/** A cell itself first, then its eight neighbours — where an open cell is sought for a point. */
const NEIGHBOURS: readonly (readonly [number, number])[] = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];

/** Walking steps to each cell a {@link NavGrid.stepsWithin} flood reached. */
export interface StepField {
  /**
   * The cell's step count, or `undefined` when it is more than `upTo` (default: the
   * flood's limit) steps away. The flood only spreads as far as it has been asked to.
   */
  get(cell: number, upTo?: number): number | undefined;
}

export class NavGrid {
  readonly width: number;
  readonly height: number;
  readonly cellSize: number;
  readonly cols: number;
  readonly rows: number;
  /** 1 for each blocked cell, row-major (`iy * cols + ix`). Read-only to callers. */
  readonly blocked: Uint8Array;
  private readonly barrierX?: number;
  /** Connected-component label of each free cell (4-connected; -1 when blocked), built on first use. */
  private components: Int32Array | null = null;
  /** Scratch for {@link labels}: the label array and the runs of open cells with their union-find parents. */
  private labelBuffer: Int32Array | null = null;
  private runStart: Int32Array | null = null;
  private runEnd: Int32Array | null = null;
  private runParent: Int32Array | null = null;
  private runLabel: Int32Array | null = null;
  /** Scratch for {@link stepsWithin}: depth and generation stamp per cell, and the flood queue. */
  private stepDepth: Int32Array | null = null;
  private stepStamp: Uint32Array | null = null;
  private stepQueue: Int32Array | null = null;
  private stamp = 0;

  constructor(opts: NavGridOptions) {
    const dotRadius = opts.dotRadius ?? DEFAULT_DOT_RADIUS;
    this.width = opts.width;
    this.height = opts.height;
    this.cellSize = opts.cellSize ?? dotRadius / 2;
    this.cols = Math.max(1, Math.ceil(this.width / this.cellSize));
    this.rows = Math.max(1, Math.ceil(this.height / this.cellSize));
    const free = freeCells(this.width, this.height, opts.obstacles, dotRadius, this.cellSize);
    this.blocked = new Uint8Array(this.cols * this.rows);
    for (let i = 0; i < free.length; i++) this.blocked[i] = free[i] === 1 ? 0 : 1;
    this.barrierX = opts.barrierX;
    if (opts.barrierX !== undefined) {
      for (let col = 0; col < this.cols; col++) {
        if (Math.abs((col + .5) * this.cellSize - opts.barrierX) > dotRadius) continue;
        for (let i = col; i < this.blocked.length; i += this.cols) this.blocked[i] = 1;
      }
    }
  }

  /**
   * The grid a side routes over on a hidden map: shaped like `truth` but open everywhere
   * until {@link reveal} copies in what the side has scouted.
   */
  static unscouted(truth: NavGrid): NavGrid {
    return new NavGrid({ width: truth.width, height: truth.height, obstacles: [], cellSize: truth.cellSize, barrierX: truth.barrierX });
  }

  /**
   * Copy `truth`'s cells inside the given world-space squares (scouted knowledge cells of
   * side `size`, row-major over `cols` columns) into this grid. Returns whether any of them
   * is blocked, i.e. whether routes over this grid may now cross cover.
   */
  reveal(truth: NavGrid, cells: readonly number[], size: number, cols: number): boolean {
    let blockedSeen = false;
    const cs = this.cellSize;
    for (const k of cells) {
      const kx = k % cols;
      const ky = (k - kx) / cols;
      const ix0 = Math.max(0, Math.ceil((kx * size) / cs - 0.5));
      const ix1 = Math.min(this.cols - 1, Math.ceil(((kx + 1) * size) / cs - 0.5) - 1);
      const iy0 = Math.max(0, Math.ceil((ky * size) / cs - 0.5));
      const iy1 = Math.min(this.rows - 1, Math.ceil(((ky + 1) * size) / cs - 0.5) - 1);
      for (let iy = iy0; iy <= iy1; iy++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const i = iy * this.cols + ix;
          const b = truth.blocked[i]!;
          if (b === 1) blockedSeen = true;
          this.blocked[i] = b;
        }
      }
    }
    if (blockedSeen) this.components = null;
    return blockedSeen;
  }

  /** World-space center of a cell. */
  centerOf(ix: number, iy: number): Vec2 {
    return { x: (ix + 0.5) * this.cellSize, y: (iy + 0.5) * this.cellSize };
  }

  /** Cell containing a world point, clamped to the grid. */
  cellOf(p: Vec2): Cell {
    let ix = Math.floor(p.x / this.cellSize);
    let iy = Math.floor(p.y / this.cellSize);
    if (ix < 0) ix = 0;
    else if (ix >= this.cols) ix = this.cols - 1;
    if (iy < 0) iy = 0;
    else if (iy >= this.rows) iy = this.rows - 1;
    return { ix, iy };
  }

  /** Whether a cell is blocked; out-of-bounds cells are blocked (solid border). */
  isBlockedCell(ix: number, iy: number): boolean {
    if (ix < 0 || iy < 0 || ix >= this.cols || iy >= this.rows) return true;
    return this.blocked[iy * this.cols + ix] === 1;
  }

  /**
   * Which connected piece of open ground a world point is on: two points share a label
   * exactly when a dot can walk between them. A point inside an obstacle's inflated edge
   * takes the label of an adjacent open cell; `-1` when there is none. Labels are found
   * once, by flood fill, on first use.
   */
  componentAt(p: Vec2): number {
    const labels = this.labels();
    const c = this.cellOf(p);
    for (const [dx, dy] of NEIGHBOURS) {
      const ix = c.ix + dx;
      const iy = c.iy + dy;
      if (this.isBlockedCell(ix, iy)) continue;
      return labels[iy * this.cols + ix]!;
    }
    return -1;
  }

  /**
   * Label the 4-connected pieces of open ground, numbered in the row-major order of each
   * piece's first cell. Works on runs of open cells in each row (union-find, a run joined
   * to every run it touches in the row above) rather than cell by cell: a hidden map
   * relabels after each scouted piece of cover, so this runs often.
   */
  private labels(): Int32Array {
    if (this.components !== null) return this.components;
    const cols = this.cols;
    const rows = this.rows;
    const blocked = this.blocked;
    const size = cols * rows;
    if (this.labelBuffer === null || this.labelBuffer.length !== size) this.labelBuffer = new Int32Array(size);
    const labels = this.labelBuffer;
    const maxRuns = Math.ceil(cols / 2) * rows;
    if (this.runStart === null || this.runStart.length < maxRuns) {
      this.runStart = new Int32Array(maxRuns);
      this.runEnd = new Int32Array(maxRuns);
      this.runParent = new Int32Array(maxRuns);
      this.runLabel = new Int32Array(maxRuns);
    }
    const start = this.runStart;
    const end = this.runEnd!;
    const parent = this.runParent!;
    const find = (r: number): number => {
      while (parent[r] !== r) {
        parent[r] = parent[parent[r]!]!;
        r = parent[r]!;
      }
      return r;
    };
    let runs = 0;
    let prevFirst = 0;
    let prevEnd = 0;
    for (let y = 0; y < rows; y++) {
      const base = y * cols;
      const first = runs;
      let p = prevFirst;
      let x = 0;
      while (x < cols) {
        while (x < cols && blocked[base + x] === 1) x++;
        if (x >= cols) break;
        const s0 = x;
        while (x < cols && blocked[base + x] !== 1) x++;
        // Absolute cell indices: the run covers [start, end).
        start[runs] = base + s0;
        end[runs] = base + x;
        parent[runs] = runs;
        // Join every run above sharing a column; keep the lower root, so a piece's root is its first run.
        const above = base - cols;
        while (p < prevEnd && end[p]! - above <= s0) p++;
        for (let q = p; q < prevEnd && start[q]! - above < x; q++) {
          const a = find(runs);
          const b = find(q);
          if (a < b) parent[b] = a;
          else if (b < a) parent[a] = b;
        }
        runs++;
      }
      prevFirst = first;
      prevEnd = runs;
    }
    labels.fill(-1);
    // Runs are in row-major order, so each piece is first met at its root and numbered then.
    const label = this.runLabel!;
    let next = 0;
    for (let r = 0; r < runs; r++) {
      const root = find(r);
      label[r] = root === r ? next++ : label[root]!;
      labels.fill(label[r]!, start[r]!, end[r]!);
    }
    this.components = labels;
    return labels;
  }

  /**
   * Walking distance, in steps, from the open cell nearest `from` to every open cell within
   * `maxSteps` of it: a breadth-first flood over the 8-connected grid that never cuts the
   * corner between two blocked cells (as a path can't). Looked up by cell index
   * (`iy * cols + ix`); `undefined` for a cell the flood did not reach. On open ground a
   * cell's step count is its Chebyshev distance from the start; round cover it grows by the
   * detour. The flood spreads lazily, as deep as lookups ask. The result shares one buffer
   * with the grid: read it before the next call (a stale read throws).
   */
  stepsWithin(from: Vec2, maxSteps: number): StepField {
    const start = this.nearestFreeCell(from);
    const c = this.cellOf(start);
    const cols = this.cols;
    const rows = this.rows;
    const size = cols * rows;
    if (this.stepDepth === null || this.stepDepth.length !== size) {
      this.stepDepth = new Int32Array(size);
      this.stepStamp = new Uint32Array(size);
      this.stepQueue = new Int32Array(size);
      this.stamp = 0;
    }
    const depthOf = this.stepDepth;
    const stampOf = this.stepStamp!;
    const queue = this.stepQueue!;
    const blocked = this.blocked;
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp === 0) { stampOf.fill(0); this.stamp = 1; }
    const stamp = this.stamp;
    const first = c.iy * cols + c.ix;
    stampOf[first] = stamp;
    depthOf[first] = 0;
    queue[0] = first;
    let head = 0;
    let tail = 1;
    // Levels 0..`done` are complete: every cell that close has its final step count.
    let done = 0;
    const open = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < cols && y < rows && blocked[y * cols + x] !== 1;
    const expandTo = (level: number): void => {
      if (this.stamp !== stamp) throw new Error('stepsWithin result read after a newer flood');
      while (done < level) {
        while (head < tail && depthOf[queue[head]!] === done) {
          const i = queue[head++]!;
          const ix = i % cols;
          const iy = (i - ix) / cols;
          for (let k = 1; k < NEIGHBOURS.length; k++) {
            const dx = NEIGHBOURS[k]![0];
            const dy = NEIGHBOURS[k]![1];
            const nx = ix + dx;
            const ny = iy + dy;
            if (!open(nx, ny)) continue;
            if (dx !== 0 && dy !== 0 && (!open(ix + dx, iy) || !open(ix, iy + dy))) continue;
            const j = ny * cols + nx;
            if (stampOf[j] === stamp) continue;
            stampOf[j] = stamp;
            depthOf[j] = done + 1;
            queue[tail++] = j;
          }
        }
        done += 1;
        if (head === tail) { done = maxSteps; break; }
      }
    };
    return {
      get: (cell: number, upTo = maxSteps): number | undefined => {
        const level = Math.min(maxSteps, Math.floor(upTo));
        expandTo(level);
        return cell >= 0 && cell < size && stampOf[cell] === stamp && depthOf[cell]! <= level ? depthOf[cell] : undefined;
      },
    };
  }

  /** Whether a world point is out of bounds or inside an inflated obstacle. */
  isBlockedAt(p: Vec2): boolean {
    if (p.x < 0 || p.y < 0 || p.x > this.width || p.y > this.height) return true;
    let ix = Math.floor(p.x / this.cellSize);
    let iy = Math.floor(p.y / this.cellSize);
    if (ix < 0) ix = 0;
    else if (ix >= this.cols) ix = this.cols - 1;
    if (iy < 0) iy = 0;
    else if (iy >= this.rows) iy = this.rows - 1;
    return this.isBlockedCell(ix, iy);
  }

  /**
   * Whether the straight segment `a→b` stays entirely in free space. Samples the
   * segment finely (every half-cell) and rejects it if either endpoint or any
   * sample lands in a blocked cell. Deterministic (integer sample count).
   */
  lineOfSight(a: Vec2, b: Vec2): boolean {
    if (this.isBlockedAt(a) || this.isBlockedAt(b)) return false;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const cs = this.cellSize;
    const steps = Math.ceil((dist / cs) * 2);
    if (steps <= 1) return true;
    const cols = this.cols;
    const maxX = cols - 1;
    const maxY = this.rows - 1;
    const blocked = this.blocked;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      let ix = Math.floor((a.x + dx * t) / cs);
      let iy = Math.floor((a.y + dy * t) / cs);
      if (ix < 0) ix = 0;
      else if (ix > maxX) ix = maxX;
      if (iy < 0) iy = 0;
      else if (iy > maxY) iy = maxY;
      if (blocked[iy * cols + ix] === 1) return false;
    }
    return true;
  }

  /**
   * World-space center of a nearby free cell to `p`. Returns `p`'s own cell
   * center when it is already free; otherwise scans outward in expanding square
   * (Chebyshev) rings and returns, from the first ring that contains any free
   * cell, the one of least Euclidean distance (ties broken by cell index). This is
   * deterministic and near-optimal — a marginally closer cell one ring further out
   * is possible but not chosen — which is fine for snapping a blocked endpoint off
   * cover.
   */
  nearestFreeCell(p: Vec2): Vec2 {
    return this.nearestCellWhere(p, () => true);
  }

  /**
   * World-space center of the cell nearest `p` on the given piece of open ground (a
   * {@link componentAt} label), found the same way as {@link nearestFreeCell}: where a
   * dot on that ground should head for a point it cannot reach.
   */
  nearestCellOn(p: Vec2, component: number): Vec2 {
    const labels = this.labels();
    return this.nearestCellWhere(p, (idx) => labels[idx] === component);
  }

  private nearestCellWhere(p: Vec2, accepts: (idx: number) => boolean): Vec2 {
    const start = this.cellOf(p);
    if (!this.isBlockedCell(start.ix, start.iy) && accepts(start.iy * this.cols + start.ix)) {
      return this.centerOf(start.ix, start.iy);
    }
    const maxR = this.cols + this.rows;
    for (let r = 1; r <= maxR; r++) {
      let best = -1;
      let bestDistSq = Infinity;
      for (let iy = start.iy - r; iy <= start.iy + r; iy++) {
        // Only the ring at Chebyshev distance exactly r: whole top and bottom rows, the two ends of the others.
        const edge = iy === start.iy - r || iy === start.iy + r;
        for (let ix = start.ix - r; ix <= start.ix + r; ix += edge || ix === start.ix + r ? 1 : 2 * r) {
          if (this.isBlockedCell(ix, iy)) continue;
          const idx = iy * this.cols + ix;
          if (!accepts(idx)) continue;
          const c = this.centerOf(ix, iy);
          const ddx = c.x - p.x;
          const ddy = c.y - p.y;
          const dSq = ddx * ddx + ddy * ddy;
          if (dSq < bestDistSq || (dSq === bestDistSq && idx < best)) {
            bestDistSq = dSq;
            best = idx;
          }
        }
      }
      if (best >= 0) {
        const ix = best % this.cols;
        const iy = (best - ix) / this.cols;
        return this.centerOf(ix, iy);
      }
    }
    // No such cell anywhere (degenerate); fall back to the clamped cell center.
    return this.centerOf(start.ix, start.iy);
  }
}
