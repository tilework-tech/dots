/**
 * Any-angle path planning over a {@link NavGrid}. An 8-connected A* search finds
 * a grid route, then a line-of-sight **string-pull** collapses it to a short list
 * of world-space waypoints that cut straight diagonals across open space ("go up
 * and over" rather than a staircase of axis-aligned steps). String-pulling an A*
 * path yields the same any-angle result as Theta* but does no line-of-sight work
 * inside the search — only on the final (short) path — which keeps planning cheap
 * enough to run per unit at order time.
 *
 * Deterministic and lockstep-safe: integer cell indices, a fixed 8-neighbour
 * order, an open set ordered by (f, then cell index), corner-cutting between two
 * blocked diagonals disallowed, and only `sqrt`/dot math. Start or goal inside
 * cover (or out of bounds) is snapped to the nearest free cell, so a usable path
 * is always returned. A goal on ground the start cannot reach is searched for only
 * as far as the nearest reachable cell; by default the goal is then kept as the
 * path's last point (a scripted march presses on at a shut gate and walks through
 * when it opens), while a *settling* plan ends there (a move order comes to rest as
 * near as it can get).
 */

import { NavGrid } from './navgrid';
import type { Vec2 } from './vec2';

const SQRT2_MINUS_1 = Math.SQRT2 - 1;

/**
 * Heuristic weight for the A* search. Greater than 1 makes the search greedier —
 * it explores far fewer cells (much cheaper per unit at order time) at the cost of
 * a slightly non-shortest grid route, which the subsequent string-pull smooths
 * away, so the visible path is unaffected. Deterministic.
 */
const HEURISTIC_WEIGHT = 1.6;

function dist(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Octile distance (in world units) between two cells: the exact obstacle-free
 * 8-connected distance. A tighter admissible A* heuristic than straight-line
 * Euclidean on a grid, so the search explores far fewer cells.
 */
function octile(ax: number, ay: number, bx: number, by: number, cellSize: number): number {
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  return cellSize * (dx > dy ? dx + SQRT2_MINUS_1 * dy : dy + SQRT2_MINUS_1 * dx);
}

// 8-connected neighbour offsets in a fixed order (determinism).
const NEIGHBOR_DX = [1, -1, 0, 0, 1, 1, -1, -1] as const;
const NEIGHBOR_DY = [0, 0, 1, -1, 1, -1, 1, -1] as const;

/**
 * Binary min-heap of cell indices keyed by f, ties broken by lower cell index.
 * (f, index) is a total order, so the pop sequence is fully determined by the pushes.
 */
export class OpenSet {
  private idxs = new Int32Array(256);
  private fs = new Float64Array(256);
  size = 0;
  clear(): void {
    this.size = 0;
  }
  push(idx: number, f: number): void {
    if (this.size === this.idxs.length) {
      const idxs = new Int32Array(this.size * 2);
      idxs.set(this.idxs);
      this.idxs = idxs;
      const fs = new Float64Array(this.size * 2);
      fs.set(this.fs);
      this.fs = fs;
    }
    const idxs = this.idxs;
    const fs = this.fs;
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pf = fs[parent]!;
      const pi = idxs[parent]!;
      if (f < pf || (f === pf && idx < pi)) {
        idxs[i] = pi;
        fs[i] = pf;
        i = parent;
      } else break;
    }
    idxs[i] = idx;
    fs[i] = f;
  }
  pop(): number {
    const idxs = this.idxs;
    const fs = this.fs;
    const top = idxs[0]!;
    const n = --this.size;
    if (n > 0) {
      const lastIdx = idxs[n]!;
      const lastF = fs[n]!;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        let c = l;
        let cf = fs[l]!;
        let ci = idxs[l]!;
        if (r < n) {
          const rf = fs[r]!;
          const ri = idxs[r]!;
          if (rf < cf || (rf === cf && ri < ci)) {
            c = r;
            cf = rf;
            ci = ri;
          }
        }
        if (cf < lastF || (cf === lastF && ci < lastIdx)) {
          idxs[i] = ci;
          fs[i] = cf;
          i = c;
        } else break;
      }
      idxs[i] = lastIdx;
      fs[i] = lastF;
    }
    return top;
  }
}

/**
 * Per-grid reusable search scratch. `gScore`/`cameFrom` are valid for cell `i`
 * only when `seenGen[i] === gen`; a per-search `gen` bump resets the whole grid in
 * O(1) instead of reallocating (order-time planning runs once per grabbed unit).
 */
interface Scratch {
  gScore: Float64Array;
  cameFrom: Int32Array;
  seenGen: Int32Array;
  closedGen: Int32Array;
  gen: number;
  open: OpenSet;
}

const scratchByGrid = new WeakMap<NavGrid, Scratch>();

function getScratch(grid: NavGrid): Scratch {
  const n = grid.cols * grid.rows;
  let s = scratchByGrid.get(grid);
  if (s === undefined || s.gScore.length !== n) {
    s = {
      gScore: new Float64Array(n),
      cameFrom: new Int32Array(n),
      seenGen: new Int32Array(n),
      closedGen: new Int32Array(n),
      gen: 0,
      open: new OpenSet(),
    };
    scratchByGrid.set(grid, s);
  }
  return s;
}

/**
 * Any-angle route from `start` to `goal`. A goal inside cover is snapped out to the
 * nearest free cell. A goal on ground `start` cannot reach is led to through the
 * reachable cell nearest it; with `settle` the route ends there, otherwise the goal
 * stays the last point so the dot goes on if the way opens.
 */
export function planPath(grid: NavGrid, start: Vec2, goal: Vec2, settle = false): Vec2[] {
  const startWorld: Vec2 = { x: start.x, y: start.y };
  const goalWorld: Vec2 = grid.isBlockedAt(goal)
    ? grid.nearestFreeCell(goal)
    : { x: goal.x, y: goal.y };
  const startCellSrc = grid.isBlockedAt(startWorld)
    ? grid.nearestFreeCell(startWorld)
    : startWorld;
  // A goal on ground the start cannot reach (walled off) is searched for only as far as
  // the nearest point that can be reached, so the search never floods the whole grid in
  // vain. Unless the route settles there, the goal stays the last point, so the dot goes on
  // if the way opens.
  const home = grid.componentAt(startCellSrc);
  if (home !== -1 && grid.componentAt(goalWorld) !== home) {
    const near = searchPath(grid, startWorld, startCellSrc, grid.nearestCellOn(goal, home));
    return settle ? near : [...near, goalWorld];
  }
  return searchPath(grid, startWorld, startCellSrc, goalWorld);
}

/** Any-angle A* from `startWorld` (searched from the free point `startCellSrc`) to the free point `goalWorld`. */
function searchPath(grid: NavGrid, startWorld: Vec2, startCellSrc: Vec2, goalWorld: Vec2): Vec2[] {
  // Direct shot: no waypoints needed, end exactly at the goal.
  if (grid.lineOfSight(startWorld, goalWorld)) return [goalWorld];

  const cols = grid.cols;
  const rows = grid.rows;
  const blocked = grid.blocked;
  const startCell = grid.cellOf(startCellSrc);
  const goalCell = grid.cellOf(goalWorld);
  const startIdx = startCell.iy * cols + startCell.ix;
  const goalIdx = goalCell.iy * cols + goalCell.ix;
  const gIx = goalCell.ix;
  const gIy = goalCell.iy;
  const cs = grid.cellSize;

  const s = getScratch(grid);
  s.gen += 1;
  const gen = s.gen;
  const { gScore, cameFrom, seenGen, closedGen, open } = s;
  open.clear();

  gScore[startIdx] = 0;
  seenGen[startIdx] = gen;
  cameFrom[startIdx] = startIdx;
  open.push(startIdx, HEURISTIC_WEIGHT * octile(startCell.ix, startCell.iy, gIx, gIy, cs));

  let reached = false;
  while (open.size > 0) {
    const cur = open.pop();
    if (cur === goalIdx) {
      reached = true;
      break;
    }
    if (closedGen[cur] === gen) continue;
    closedGen[cur] = gen;

    const cix = cur % cols;
    const ciy = (cur - cix) / cols;
    const curX = (cix + 0.5) * cs;
    const curY = (ciy + 0.5) * cs;
    const curG = gScore[cur]!;

    for (let k = 0; k < 8; k++) {
      const dx = NEIGHBOR_DX[k]!;
      const dy = NEIGHBOR_DY[k]!;
      const nx = cix + dx;
      const ny = ciy + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || blocked[ny * cols + nx] === 1) continue;
      // Disallow cutting the corner between two blocked cells on a diagonal move
      // (both side cells are in bounds once the diagonal one is).
      if (dx !== 0 && dy !== 0) {
        if (blocked[ciy * cols + nx] === 1 || blocked[ny * cols + cix] === 1) continue;
      }
      const nIdx = ny * cols + nx;
      if (closedGen[nIdx] === gen) continue;
      const nX = (nx + 0.5) * cs;
      const nY = (ny + 0.5) * cs;
      const tentative = curG + dist(curX, curY, nX, nY);
      if (seenGen[nIdx] !== gen || tentative < gScore[nIdx]!) {
        gScore[nIdx] = tentative;
        cameFrom[nIdx] = cur;
        seenGen[nIdx] = gen;
        open.push(nIdx, tentative + HEURISTIC_WEIGHT * octile(nx, ny, gIx, gIy, cs));
      }
    }
  }

  if (!reached) return [goalWorld]; // unreachable (should not happen on a valid map)

  // Reconstruct the cell chain, then map to world points with the real endpoints.
  const chain: number[] = [];
  let c = goalIdx;
  while (c !== startIdx) {
    chain.push(c);
    c = cameFrom[c]!;
  }
  chain.push(startIdx);
  chain.reverse(); // [start, ..., goal]

  const pts: Vec2[] = [startWorld];
  for (let i = 1; i < chain.length - 1; i++) {
    const ci = chain[i]!;
    pts.push(grid.centerOf(ci % cols, (ci - (ci % cols)) / cols));
  }
  pts.push(goalWorld);

  // String-pull: from each kept point, jump to the furthest point still visible.
  const out: Vec2[] = [pts[0]!];
  let i = 0;
  while (i < pts.length - 1) {
    let j = pts.length - 1;
    while (j > i + 1 && !grid.lineOfSight(pts[i]!, pts[j]!)) j--;
    out.push(pts[j]!);
    i = j;
  }
  return out.slice(1); // drop the start; the dot is already there
}

/**
 * Thread a route (a list of stops walked in order from `from`) around the obstacles.
 * A leg with clear line of sight is kept exactly as given; a blocked leg is replaced
 * with an any-angle {@link planPath} to that leg's stop, which also snaps a stop that
 * lands inside cover out to a reachable point. With `settle`, a stop on ground that
 * cannot be reached is replaced by the reachable point nearest it (see {@link planPath}).
 * Returns the routed stops (fresh copies).
 */
export function threadRoute(grid: NavGrid, from: Vec2, route: readonly Vec2[], settle = false): Vec2[] {
  const routed: Vec2[] = [];
  let cur: Vec2 = from;
  for (const p of route) {
    // `lineOfSight` already reports false when `p` itself is blocked, so a clear
    // sight-line means the leg can be kept exactly as given.
    if (grid.lineOfSight(cur, p)) {
      routed.push({ x: p.x, y: p.y });
      cur = p;
    } else {
      const legs = planPath(grid, cur, p, settle);
      for (const w of legs) routed.push(w);
      cur = legs[legs.length - 1]!;
    }
  }
  return routed;
}
