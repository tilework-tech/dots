/**
 * What one side knows of the ground on a hidden-map match: a sticky "scouted" flag per
 * cell, raised for every cell within sight of one of the side's units and never cleared.
 * The simulation owns one per side and updates it each step from the side's own units,
 * so it is part of the deterministic state (lockstep and replays rebuild it exactly) and
 * the AI and the pathfinder read the same knowledge the fog shows the player.
 *
 * A unit scouts a disc round the centre of the cell it stands in. The disc for a cell is
 * stamped only the first time any of the side's units stands there (it can never reveal
 * more later), so the per-step cost is one lookup per unit. The disc's radius is the
 * fog's sight plus a cell's diagonal, so every cell the fog shows as in sight is scouted.
 */

import type { Vec2 } from './vec2';

/** Sight radius of a unit, in world units (the fog's vision radius). */
export const SCOUT_RADIUS = 26;
/** Knowledge cell size, in world units (the fog's cell size). */
export const KNOWLEDGE_CELL = 2;

export class SideKnowledge {
  readonly cols: number;
  readonly rows: number;
  readonly cellSize: number;
  /** 1 for each scouted cell, row-major (`row * cols + col`). Read-only to callers. */
  readonly scouted: Uint8Array;
  /** Cells scouted since the last {@link drainFresh}, in the order they were scouted. */
  private fresh: number[] = [];
  /** Cells whose sight disc is already stamped. */
  private readonly stamped: Uint8Array;
  /** Relative offsets (dx, dy pairs, in cells) of the standard sight disc. */
  private readonly disc: Int16Array;
  /** How many cells are scouted. */
  count = 0;

  constructor(world: { width: number; height: number }, cellSize = KNOWLEDGE_CELL, radius = SCOUT_RADIUS) {
    this.cellSize = cellSize;
    this.cols = Math.max(1, Math.ceil(world.width / cellSize));
    this.rows = Math.max(1, Math.ceil(world.height / cellSize));
    this.scouted = new Uint8Array(this.cols * this.rows);
    this.stamped = new Uint8Array(this.cols * this.rows);
    this.disc = discOffsets(radius + cellSize * Math.SQRT2, cellSize);
  }

  /** Forget the last leg in place, retaining the fog renderer’s reference to the cells. */
  reset(): void {
    this.scouted.fill(0);
    this.stamped.fill(0);
    this.fresh.length = 0;
    this.count = 0;
  }

  /** The cell index of a world point, clamped to the grid. */
  indexOf(p: Vec2): number {
    const col = Math.max(0, Math.min(this.cols - 1, Math.floor(p.x / this.cellSize)));
    const row = Math.max(0, Math.min(this.rows - 1, Math.floor(p.y / this.cellSize)));
    return row * this.cols + col;
  }

  /** Whether the side has scouted the ground at a world point. */
  knows(p: Vec2): boolean {
    return this.scouted[this.indexOf(p)] === 1;
  }

  /** Whether any (`some`) or every (`every`) cell a circle's bounding box covers is scouted. */
  knowsCircle(center: Vec2, radius: number, mode: 'some' | 'every'): boolean {
    const c0 = Math.max(0, Math.floor((center.x - radius) / this.cellSize));
    const c1 = Math.min(this.cols - 1, Math.floor((center.x + radius) / this.cellSize));
    const r0 = Math.max(0, Math.floor((center.y - radius) / this.cellSize));
    const r1 = Math.min(this.rows - 1, Math.floor((center.y + radius) / this.cellSize));
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        const known = this.scouted[row * this.cols + col] === 1;
        if (mode === 'some' && known) return true;
        if (mode === 'every' && !known) return false;
      }
    }
    return mode === 'every';
  }

  /** A unit standing at `p` sees round it. */
  see(p: Vec2): void {
    const i = this.indexOf(p);
    if (this.stamped[i] === 1) return;
    this.stamped[i] = 1;
    const col = i % this.cols;
    const row = (i - col) / this.cols;
    const disc = this.disc;
    for (let k = 0; k < disc.length; k += 2) this.mark(col + disc[k]!, row + disc[k + 1]!);
  }

  /** Scout a circle of any radius (a lookout's reach). */
  seeCircle(center: Vec2, radius: number): void {
    const c0 = Math.max(0, Math.floor((center.x - radius) / this.cellSize));
    const c1 = Math.min(this.cols - 1, Math.floor((center.x + radius) / this.cellSize));
    const r0 = Math.max(0, Math.floor((center.y - radius) / this.cellSize));
    const r1 = Math.min(this.rows - 1, Math.floor((center.y + radius) / this.cellSize));
    for (let row = r0; row <= r1; row++) {
      const dy = (row + 0.5) * this.cellSize - center.y;
      for (let col = c0; col <= c1; col++) {
        const dx = (col + 0.5) * this.cellSize - center.x;
        if (dx * dx + dy * dy <= radius * radius) this.mark(col, row);
      }
    }
  }

  /** Scout the whole map (a lookout that sees everything). */
  seeAll(): void {
    for (let row = 0; row < this.rows; row++) for (let col = 0; col < this.cols; col++) this.mark(col, row);
  }

  /** The cells scouted since the last call, oldest first; the list is handed over and reset. */
  drainFresh(): number[] {
    const out = this.fresh;
    this.fresh = [];
    return out;
  }

  private mark(col: number, row: number): void {
    if (col < 0 || row < 0 || col >= this.cols || row >= this.rows) return;
    const i = row * this.cols + col;
    if (this.scouted[i] === 1) return;
    this.scouted[i] = 1;
    this.count++;
    this.fresh.push(i);
  }
}

/** The (dx, dy) cell offsets whose centres lie within `radius` of a cell centre. */
function discOffsets(radius: number, cellSize: number): Int16Array {
  const reach = Math.ceil(radius / cellSize);
  const out: number[] = [];
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      if ((dx * cellSize) ** 2 + (dy * cellSize) ** 2 <= radius * radius) out.push(dx, dy);
    }
  }
  return Int16Array.from(out);
}
