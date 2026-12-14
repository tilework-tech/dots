/**
 * Terrain density metrics for a skirmish map: how much of the ground shapes a fight.
 *
 * Every measure works on a raster of `cell` world units:
 * - `obstacle`: share of the map inside an active obstacle footprint.
 * - `cover`, `height`, `slow`, `concealed`: share of the walkable map inside a region with that ground.
 * - `terrain`: share of the map that is obstacle or any ground (the overall density).
 * - `sightline`: mean open distance from walkable ground in 16 directions until an obstacle
 *   that blocks sight (everything but water and reeds) or the map edge, capped at `SIGHT_CAP`.
 * - per base→objective pair, `routes`: how many distinct ways lead there (each found route
 *   bars a band `ROUTE_BAND` wide round itself before the next is sought, and a route counts
 *   only while it is at most `ROUTE_DETOUR` times as long as the first), and `chokes`: how many
 *   separate narrows (open width under `CHOKE_GAP`) the least-choked of those routes passes.
 *
 * A base is a side's spawn zone; its contested objectives are the capture points it does not
 * own at the start and the other sides' flag homes. On an escort map the bases are the course's
 * two ends and the objectives the cart's checkpoints and goal.
 *
 * Deterministic and DOM-free: the procedural generator uses the same checks for its hard
 * constraints, and `probes/density-audit.ts` prints them for every map.
 */

import { footprintBlocksPoint, footprintBoundingRadius } from '../footprint';
import { capturePointsOf, flagsOf, obstaclesOf, payloadsOf, regionsOf, spawnZonesOf } from '../map';
import type { MapData } from '../map';
import { payloadPosition } from '../payload';
import { pointInRegion } from '../flag';
import { DEFAULT_DOT_RADIUS } from '../dot';
import type { Vec2 } from '../vec2';

/** Raster cell size in world units. */
export const DENSITY_CELL = 2;
/** Open width (world units) under which a stretch of route is a choke: about eight dots abreast. */
export const CHOKE_GAP = 18;
/** Width of the band round a found route that the next route may not use. */
export const ROUTE_BAND = 24;
/** A further route counts only while at most this many times as long as the first. */
export const ROUTE_DETOUR = 2;
/** Most routes sought per pair. */
export const MAX_ROUTES = 4;
/** Sightlines stop counting beyond this distance. */
export const SIGHT_CAP = 160;
/** Appearances that do not block sight. */
const SEE_THROUGH: ReadonlySet<string> = new Set(['water', 'reeds', 'pier']);

export interface PairMetrics {
  side: string;
  objective: string;
  routes: number;
  chokes: number;
}

export interface DensityMetrics {
  obstacle: number;
  cover: number;
  height: number;
  slow: number;
  concealed: number;
  terrain: number;
  sightline: number;
  pairs: PairMetrics[];
  /** Fewest routes over every pair. */
  minRoutes: number;
  /** Fewest chokes over every pair. */
  minChokes: number;
}

interface Raster {
  cols: number;
  rows: number;
  cell: number;
  /** 1 where the cell centre is inside an obstacle footprint (no clearance). */
  solid: Uint8Array;
  /** 1 where the cell centre blocks sight. */
  opaque: Uint8Array;
  /** 1 where a dot's centre may stand (configuration space). */
  free: Uint8Array;
  /** Distance (world units) from the cell centre to the nearest solid cell or map edge. */
  clearance: Float32Array;
}

function rasterize(map: MapData, cell: number): Raster {
  const cols = Math.ceil(map.bounds.width / cell);
  const rows = Math.ceil(map.bounds.height / cell);
  const solid = new Uint8Array(cols * rows);
  const opaque = new Uint8Array(cols * rows);
  const free = new Uint8Array(cols * rows).fill(1);
  for (const o of obstaclesOf(map)) {
    if (o.inactive === true) continue;
    const reach = footprintBoundingRadius(o.footprint) + DEFAULT_DOT_RADIUS + cell;
    const x0 = Math.max(0, Math.floor((o.pos.x - reach) / cell));
    const x1 = Math.min(cols - 1, Math.floor((o.pos.x + reach) / cell));
    const y0 = Math.max(0, Math.floor((o.pos.y - reach) / cell));
    const y1 = Math.min(rows - 1, Math.floor((o.pos.y + reach) / cell));
    const blocksSight = !SEE_THROUGH.has(o.appearance ?? '');
    for (let iy = y0; iy <= y1; iy++) {
      const py = (iy + 0.5) * cell;
      for (let ix = x0; ix <= x1; ix++) {
        const px = (ix + 0.5) * cell;
        const i = iy * cols + ix;
        if (footprintBlocksPoint(o.footprint, o.pos, px, py, 0)) {
          solid[i] = 1;
          if (blocksSight) opaque[i] = 1;
        }
        if (footprintBlocksPoint(o.footprint, o.pos, px, py, DEFAULT_DOT_RADIUS)) free[i] = 0;
      }
    }
  }
  return { cols, rows, cell, solid, opaque, free, clearance: distanceField(solid, cols, rows, cell) };
}

/** Chamfer (3-4) distance to the nearest solid cell, the map edge counting as solid. */
function distanceField(solid: Uint8Array, cols: number, rows: number, cell: number): Float32Array {
  const big = 1e9;
  const d = new Float32Array(cols * rows);
  for (let iy = 0; iy < rows; iy++) {
    for (let ix = 0; ix < cols; ix++) {
      const edge = Math.min(ix + 0.5, iy + 0.5, cols - ix - 0.5, rows - iy - 0.5) * 3;
      d[iy * cols + ix] = solid[iy * cols + ix] === 1 ? 0 : Math.min(big, edge);
    }
  }
  const relax = (i: number, j: number, w: number): void => {
    const v = d[j]! + w;
    if (v < d[i]!) d[i] = v;
  };
  for (let iy = 0; iy < rows; iy++) {
    for (let ix = 0; ix < cols; ix++) {
      const i = iy * cols + ix;
      if (ix > 0) relax(i, i - 1, 3);
      if (iy > 0) {
        relax(i, i - cols, 3);
        if (ix > 0) relax(i, i - cols - 1, 4);
        if (ix < cols - 1) relax(i, i - cols + 1, 4);
      }
    }
  }
  for (let iy = rows - 1; iy >= 0; iy--) {
    for (let ix = cols - 1; ix >= 0; ix--) {
      const i = iy * cols + ix;
      if (ix < cols - 1) relax(i, i + 1, 3);
      if (iy < rows - 1) {
        relax(i, i + cols, 3);
        if (ix < cols - 1) relax(i, i + cols + 1, 4);
        if (ix > 0) relax(i, i + cols - 1, 4);
      }
    }
  }
  for (let i = 0; i < d.length; i++) d[i] = (d[i]! / 3) * cell;
  return d;
}

/** A binary min-heap of cell indices keyed by cost, on typed arrays. */
class Heap {
  private items = new Int32Array(1024);
  private keys = new Float64Array(1024);
  size = 0;
  push(item: number, key: number): void {
    if (this.size === this.items.length) {
      const items = new Int32Array(this.size * 2);
      items.set(this.items);
      this.items = items;
      const keys = new Float64Array(this.size * 2);
      keys.set(this.keys);
      this.keys = keys;
    }
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p]! <= key) break;
      this.items[i] = this.items[p]!;
      this.keys[i] = this.keys[p]!;
      i = p;
    }
    this.items[i] = item;
    this.keys[i] = key;
  }
  /** The smallest key (valid until the next pop). */
  get topKey(): number {
    return this.keys[0]!;
  }
  pop(): number {
    const top = this.items[0]!;
    const n = --this.size;
    const item = this.items[n]!;
    const key = this.keys[n]!;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= n) break;
      const r = l + 1;
      const m = r < n && this.keys[r]! < this.keys[l]! ? r : l;
      if (this.keys[m]! >= key) break;
      this.items[i] = this.items[m]!;
      this.keys[i] = this.keys[m]!;
      i = m;
    }
    this.items[i] = item;
    this.keys[i] = key;
    return top;
  }
}

const STEPS: readonly (readonly [number, number, number])[] = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
];

/** Nearest free cell to a point (spiral search), or -1. */
function freeCellNear(r: Raster, p: Vec2, usable: Uint8Array): number {
  const cx = Math.min(r.cols - 1, Math.max(0, Math.floor(p.x / r.cell)));
  const cy = Math.min(r.rows - 1, Math.max(0, Math.floor(p.y / r.cell)));
  for (let rad = 0; rad < 12; rad++) {
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== rad) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= r.cols || y >= r.rows) continue;
        if (usable[y * r.cols + x] === 1) return y * r.cols + x;
      }
    }
  }
  return -1;
}

/**
 * The cheapest route from `from` to `to` over usable cells, preferring open ground (a step
 * costs more the closer it runs to an obstacle), as a list of cell indices; null if none.
 */
function route(r: Raster, usable: Uint8Array, from: number, to: number): number[] | null {
  const n = r.cols * r.rows;
  const cost = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const heap = new Heap();
  const tx = to % r.cols;
  const ty = (to - tx) / r.cols;
  // A* with straight-line distance, which never overestimates (every step costs at least its length).
  const h = (x: number, y: number): number => Math.sqrt((x - tx) * (x - tx) + (y - ty) * (y - ty));
  cost[from] = 0;
  heap.push(from, 0);
  while (heap.size > 0) {
    const f = heap.topKey;
    const i = heap.pop();
    if (i === to) break;
    const c = cost[i]!;
    const ix = i % r.cols;
    const iy = (i - ix) / r.cols;
    if (f > c + h(ix, iy) + 1e-9) continue;
    for (const [dx, dy, len] of STEPS) {
      const x = ix + dx;
      const y = iy + dy;
      if (x < 0 || y < 0 || x >= r.cols || y >= r.rows) continue;
      const j = y * r.cols + x;
      if (usable[j] !== 1) continue;
      if (dx !== 0 && dy !== 0 && (usable[iy * r.cols + x] !== 1 || usable[y * r.cols + ix] !== 1)) continue;
      const tight = Math.max(0, 1 - r.clearance[j]! / 12);
      const v = c + len * (1 + 3 * tight);
      if (v < cost[j]!) {
        cost[j] = v;
        prev[j] = i;
        heap.push(j, v + h(x, y));
      }
    }
  }
  if (!Number.isFinite(cost[to]!)) return null;
  const out: number[] = [];
  for (let i = to; i !== -1; i = prev[i]!) out.push(i);
  return out.reverse();
}

function centre(r: Raster, i: number): Vec2 {
  const ix = i % r.cols;
  return { x: (ix + 0.5) * r.cell, y: ((i - ix) / r.cols + 0.5) * r.cell };
}

function lengthOf(r: Raster, path: readonly number[]): number {
  let len = 0;
  for (let k = 1; k < path.length; k++) {
    const a = centre(r, path[k - 1]!);
    const b = centre(r, path[k]!);
    len += Math.hypot(a.x - b.x, a.y - b.y);
  }
  return len;
}

/** Separate narrows along a route, ignoring the ends (`skipFrom`, `skipTo` world units round each end). */
function chokesOn(r: Raster, path: readonly number[], skipFrom: number, skipTo: number): number {
  const start = centre(r, path[0]!);
  const end = centre(r, path[path.length - 1]!);
  let count = 0;
  let inNarrow = false;
  let sinceNarrow = Infinity;
  let prev = start;
  for (const i of path) {
    const p = centre(r, i);
    const step = Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
    if (Math.hypot(p.x - start.x, p.y - start.y) < skipFrom || Math.hypot(p.x - end.x, p.y - end.y) < skipTo) {
      inNarrow = false;
      continue;
    }
    const narrow = 2 * r.clearance[i]! < CHOKE_GAP;
    if (narrow) {
      if (!inNarrow && sinceNarrow >= 6) count++;
      inNarrow = true;
      sinceNarrow = 0;
    } else {
      inNarrow = false;
      sinceNarrow += step;
    }
  }
  return count;
}

interface Objective {
  id: string;
  pos: Vec2;
  /** How far round the objective its own ground reaches (not counted as a choke). */
  reach: number;
}

function objectivesFor(map: MapData, side: string): Objective[] {
  const out: Objective[] = [];
  for (const p of capturePointsOf(map)) if (p.owner !== side) out.push({ id: p.id, pos: p.pos, reach: p.radius + 4 });
  for (const f of flagsOf(map)) if (f.side !== side) out.push({ id: f.id, pos: f.home, reach: f.radius + 8 });
  return out;
}

/**
 * The escort course is the same in both legs, so its bases are the course's ends: the cart's
 * start (the attacker's) and its goal (the defender's), each measured to every checkpoint and
 * to the far end.
 */
function cartPairs(map: MapData): { side: string; base: { pos: Vec2; radius: number }; objective: Objective }[] {
  const out: { side: string; base: { pos: Vec2; radius: number }; objective: Objective }[] = [];
  for (const cart of payloadsOf(map)) {
    const marks = [...cart.checkpoints, cart.progressTicks].map((m, k) => ({ id: `${cart.id}@${k}`, pos: payloadPosition(cart.path, m / cart.progressTicks), reach: cart.radius }));
    const start = { pos: cart.path[0]!, radius: 12 };
    const goal = { pos: cart.path[cart.path.length - 1]!, radius: 12 };
    for (const m of marks) out.push({ side: 'attacker', base: start, objective: m });
    for (const m of marks.slice(0, -1)) out.push({ side: 'defender', base: goal, objective: m });
  }
  return out;
}

/** Routes and chokes from one base to one objective. */
function measurePair(r: Raster, base: { pos: Vec2; radius: number }, objective: Objective): { routes: number; chokes: number } {
  const usable = r.free.slice();
  const from = freeCellNear(r, base.pos, usable);
  const to = freeCellNear(r, objective.pos, usable);
  if (from < 0 || to < 0) return { routes: 0, chokes: 0 };
  const first = route(r, usable, from, to);
  if (first === null) return { routes: 0, chokes: 0 };
  const limit = lengthOf(r, first) * ROUTE_DETOUR;
  const startP = centre(r, from);
  const endP = centre(r, to);
  const keepFrom = base.radius + 6;
  const keepTo = objective.reach + 4;
  const found: number[][] = [first];
  while (found.length < MAX_ROUTES) {
    const last = found[found.length - 1]!;
    const band = ROUTE_BAND / 2;
    const reach = Math.ceil(band / r.cell);
    for (const i of last) {
      const ix = i % r.cols;
      const iy = (i - ix) / r.cols;
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          if ((dx * dx + dy * dy) * r.cell * r.cell > band * band) continue;
          const x = ix + dx;
          const y = iy + dy;
          if (x < 0 || y < 0 || x >= r.cols || y >= r.rows) continue;
          const p = centre(r, y * r.cols + x);
          if (Math.hypot(p.x - startP.x, p.y - startP.y) < keepFrom || Math.hypot(p.x - endP.x, p.y - endP.y) < keepTo) continue;
          usable[y * r.cols + x] = 0;
        }
      }
    }
    const next = route(r, usable, from, to);
    if (next === null || lengthOf(r, next) > limit) break;
    found.push(next);
  }
  const chokes = Math.min(...found.map((p) => chokesOn(r, p, keepFrom, keepTo)));
  return { routes: found.length, chokes };
}

function sightline(r: Raster): number {
  const dirs: Vec2[] = [];
  for (let k = 0; k < 16; k++) dirs.push({ x: Math.cos((k * Math.PI) / 8), y: Math.sin((k * Math.PI) / 8) });
  const width = r.cols * r.cell;
  const height = r.rows * r.cell;
  let total = 0;
  let n = 0;
  for (let y = 4; y < height; y += 8) {
    for (let x = 4; x < width; x += 8) {
      const i = Math.floor(y / r.cell) * r.cols + Math.floor(x / r.cell);
      if (r.free[i] !== 1) continue;
      for (const d of dirs) {
        let t = 0;
        for (; t < SIGHT_CAP; t += 1) {
          const px = x + d.x * t;
          const py = y + d.y * t;
          if (px < 0 || py < 0 || px >= width || py >= height) break;
          if (r.opaque[Math.floor(py / r.cell) * r.cols + Math.floor(px / r.cell)] === 1) break;
        }
        total += t;
        n++;
      }
    }
  }
  return n === 0 ? 0 : total / n;
}

function pairsOf(map: MapData, r: Raster): PairMetrics[] {
  const pairs: PairMetrics[] = [];
  for (const { side, base, objective } of cartPairs(map)) pairs.push({ side, objective: objective.id, ...measurePair(r, base, objective) });
  if (payloadsOf(map).length > 0) return pairs;
  for (const zone of spawnZonesOf(map)) {
    for (const objective of objectivesFor(map, zone.side)) {
      const m = measurePair(r, zone, objective);
      pairs.push({ side: zone.side, objective: objective.id, ...m });
    }
  }
  return pairs;
}

/**
 * Routes and chokes for every base→objective pair only. Uses no trigonometry, so every
 * engine computes the same answer (the generator checks its hard constraints with it).
 */
export function measureRoutes(map: MapData, cell = DENSITY_CELL): PairMetrics[] {
  return pairsOf(map, rasterize(map, cell));
}

/** Every density measure for one map. */
export function measureDensity(map: MapData, cell = DENSITY_CELL): DensityMetrics {
  const r = rasterize(map, cell);
  const n = r.cols * r.rows;
  const regions = regionsOf(map);
  const share = { cover: 0, height: 0, slow: 0, concealed: 0, terrain: 0 };
  let solid = 0;
  for (let i = 0; i < n; i++) {
    if (r.solid[i] === 1) {
      solid++;
      share.terrain++;
      continue;
    }
    const p = centre(r, i);
    let any = false;
    const seen = { cover: false, height: false, slow: false, concealed: false };
    for (const g of regions) {
      if (g.ground === undefined && g.concealed !== true) continue;
      if (!pointInRegion(p, g)) continue;
      if (g.ground !== undefined) seen[g.ground] = true;
      if (g.concealed === true) seen.concealed = true;
      any = true;
    }
    if (seen.cover) share.cover++;
    if (seen.height) share.height++;
    if (seen.slow) share.slow++;
    if (seen.concealed) share.concealed++;
    if (any) share.terrain++;
  }
  const pairs = pairsOf(map, r);
  return {
    obstacle: solid / n,
    cover: share.cover / n,
    height: share.height / n,
    slow: share.slow / n,
    concealed: share.concealed / n,
    terrain: share.terrain / n,
    sightline: sightline(r),
    pairs,
    minRoutes: pairs.length ? Math.min(...pairs.map((p) => p.routes)) : 0,
    minChokes: pairs.length ? Math.min(...pairs.map((p) => p.chokes)) : 0,
  };
}
