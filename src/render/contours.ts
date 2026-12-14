/**
 * The lines a mountain is drawn with: the edge of the rock and contour rings inside it.
 * Pure geometry, computed once per change of terrain on a world-unit grid.
 *
 * The edge is the zero level of the rock's signed distance, softened slightly and wobbled
 * inward by a little noise. It never strays more than half a unit outside the real footprint,
 * so every gap a dot can walk through stays open on the map, but a row of equal circles no
 * longer reads as a string of beads. The rings come from a much smoother depth, so a row of
 * beads is ringed as one ridge; they are spaced as a share of the local crest height, so a
 * narrow ridge gets a ring round its crest and a broad massif rings like a contour map.
 */

import type { Obstacle } from '../core/obstacle';
import type { Vec2 } from '../core/vec2';

/** World units per grid cell; interpolation between cell centres keeps the lines smooth. */
const CELL = 1;
/** Cells of grid beyond the map on every side, so edges running off the map close out of sight. */
const PAD = 12;
/** How far outside the rock the signed distance is worked out; beyond, it is this far. */
const OUTSIDE = 6;
/** Blur of the edge (cells), which rounds the notches between pieces. */
const EDGE_BLUR = 2;
/** Most the softened edge may stand outside the footprint: a gap a dot fits through stays open. */
const OVERHANG = 0.5;
/** Most the noise moves the edge inward, and the scale of that noise (world units). */
const WOBBLE = 1.5;
const WOBBLE_SCALE = 18;
/** Blur of the depth the rings follow (cells): smooths out the beads of a row of pieces. */
const RING_BLUR = 3;
/** Rings per crest height, and the least and most depth between rings (world units). */
const RINGS_PER_CREST = 3.5;
/** Share of the crest height above which no ring is drawn, clear of ripples along a crest. */
const TOP_RING = 0.8;
const MIN_SPACING = 3;
const MAX_SPACING = 9;
/** How far (in rings) noise moves the rings in and out, and its scale (world units). */
const RING_WANDER = 0.8;
const RING_WANDER_SCALE = 14;
const FAR = 1e20;

export interface MountainLines {
  /** Closed loops (first point repeated last) round the drawn rock; nested loops are holes. */
  outline: Vec2[][];
  /** Contour lines inside the rock. */
  rings: Vec2[][];
}

interface Grid {
  cols: number;
  rows: number;
  values: Float64Array;
}

/** Whether an obstacle is drawn as rock (cliffs and mountains). */
function isRock(o: Obstacle): boolean {
  return o.inactive !== true && (o.appearance === 'rock' || o.appearance === undefined);
}

/** Signed distance (positive inside) from a point to one footprint. */
function footprintDepth(o: Obstacle, x: number, y: number): number {
  const fp = o.footprint;
  const dx = x - o.pos.x, dy = y - o.pos.y;
  if (fp.kind === 'circle') return fp.radius - Math.hypot(dx, dy);
  const u = Math.abs(dx * fp.axis.x + dy * fp.axis.y) - fp.halfWidth;
  const v = Math.abs(-dx * fp.axis.y + dy * fp.axis.x) - fp.halfHeight;
  return -(Math.hypot(Math.max(u, 0), Math.max(v, 0)) + Math.min(Math.max(u, v), 0));
}

/** In-place 1D squared distance transform (Felzenszwalb & Huttenlocher) of `f` with stride. */
function transform1d(f: Float64Array, start: number, stride: number, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -FAR;
  z[1] = FAR;
  for (let q = 1; q < n; q++) {
    const fq = f[start + q * stride]!;
    let s = (fq + q * q - (f[start + v[k]! * stride]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    while (s <= z[k]!) {
      k--;
      s = (fq + q * q - (f[start + v[k]! * stride]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = FAR;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    const dq = q - v[k]!;
    d[q] = dq * dq + f[start + v[k]! * stride]!;
  }
  for (let q = 0; q < n; q++) f[start + q * stride] = d[q]!;
}

/** Each rock cell's distance (cells) to the nearest open cell centre. */
function depthTransform(rock: Uint8Array, cols: number, rows: number): Float64Array {
  const f = new Float64Array(cols * rows);
  for (let i = 0; i < f.length; i++) f[i] = rock[i] === 1 ? FAR : 0;
  const n = Math.max(cols, rows);
  const d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let c = 0; c < cols; c++) transform1d(f, c, cols, rows, d, v, z);
  for (let r = 0; r < rows; r++) transform1d(f, r * cols, 1, cols, d, v, z);
  for (let i = 0; i < f.length; i++) f[i] = Math.sqrt(f[i]!);
  return f;
}

/** In place, a 1D blur of the `n` values from `start` (with `stride`), clamped at both ends. */
function blurLine(f: Float64Array, start: number, stride: number, n: number, kernel: Float64Array, line: Float64Array): void {
  const radius = (kernel.length - 1) / 2;
  for (let i = 0; i < n; i++) line[i] = f[start + i * stride]!;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    if (i >= radius && i + radius < n) {
      for (let k = 0; k < kernel.length; k++) sum += kernel[k]! * line[i - radius + k]!;
    } else {
      for (let k = 0; k < kernel.length; k++) sum += kernel[k]! * line[Math.min(n - 1, Math.max(0, i - radius + k))]!;
    }
    f[start + i * stride] = sum;
  }
}

/** A separable Gaussian blur of `values`, clamped at the grid's border. */
function blur({ cols, rows, values }: Grid, sigma: number): Float64Array {
  const radius = Math.ceil(sigma * 3);
  const kernel = new Float64Array(2 * radius + 1);
  let total = 0;
  for (let k = -radius; k <= radius; k++) total += kernel[k + radius] = Math.exp(-(k * k) / (2 * sigma * sigma));
  for (let k = 0; k < kernel.length; k++) kernel[k]! /= total;
  const out = Float64Array.from(values);
  const line = new Float64Array(Math.max(cols, rows));
  for (let r = 0; r < rows; r++) blurLine(out, r * cols, 1, cols, kernel, line);
  for (let c = 0; c < cols; c++) blurLine(out, c, cols, rows, kernel, line);
  return out;
}

/**
 * In place, the greatest of the `n` values from `start` (with `stride`) within `half` of each:
 * van Herk–Gil-Werman, in blocks of the window's size, a few comparisons a cell at any width.
 */
function widenLine(f: Float64Array, start: number, stride: number, n: number, half: number, line: Float64Array, ahead: Float64Array, behind: Float64Array): void {
  const size = 2 * half + 1;
  for (let i = 0; i < n; i++) line[i] = f[start + i * stride]!;
  for (let i = 0; i < n; i++) ahead[i] = i % size === 0 ? line[i]! : Math.max(ahead[i - 1]!, line[i]!);
  for (let i = n - 1; i >= 0; i--) behind[i] = i === n - 1 || (i + 1) % size === 0 ? line[i]! : Math.max(behind[i + 1]!, line[i]!);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half), hi = Math.min(n - 1, i + half);
    const sameBlock = Math.floor(lo / size) === Math.floor(hi / size);
    f[start + i * stride] = !sameBlock ? Math.max(behind[lo]!, ahead[hi]!) : lo % size === 0 ? ahead[hi]! : behind[lo]!;
  }
}

/** The greatest of `values` within `half` cells (a square window) of each cell. */
function widenMax({ cols, rows, values }: Grid, half: number): Float64Array {
  const out = Float64Array.from(values);
  const n = Math.max(cols, rows);
  const line = new Float64Array(n), ahead = new Float64Array(n), behind = new Float64Array(n);
  for (let r = 0; r < rows; r++) widenLine(out, r * cols, 1, cols, half, line, ahead, behind);
  for (let c = 0; c < cols; c++) widenLine(out, c, cols, rows, half, line, ahead, behind);
  return out;
}

/**
 * The local thickness of `depth`: at each cell, the deepest point whose own depth reaches
 * it — the crest height of the mass the cell lies on (Hildebrand & Rüegsegger). Bounded from
 * below with a ladder of square windows: a window's deepest point covers the cell whenever its
 * depth is at least the window's reach.
 */
function crestHeight(grid: Grid): Float64Array {
  const out = Float64Array.from(grid.values);
  let widened = grid.values;
  let half = 0;
  for (const step of [1, 1, 2, 4, 8, 16]) {
    widened = widenMax({ ...grid, values: widened }, step);
    half += step;
    const reach = half * Math.SQRT2 * CELL;
    for (let i = 0; i < out.length; i++) if (widened[i]! >= reach && widened[i]! > out[i]!) out[i] = widened[i]!;
  }
  return out;
}

/** A lattice point's value in [0, 1], hashed from its coordinates. */
function corner(i: number, j: number): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Smooth value noise in [0, 1] from position alone. */
function noise(x: number, y: number): number {
  const i = Math.floor(x), j = Math.floor(y);
  const fx = x - i, fy = y - j;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const top = corner(i, j) + (corner(i + 1, j) - corner(i, j)) * sx;
  const bottom = corner(i, j + 1) + (corner(i + 1, j + 1) - corner(i, j + 1)) * sx;
  return top + (bottom - top) * sy;
}

/**
 * The lines where `field` crosses `level`, chained from marching squares into polylines.
 * Closed lines repeat their first point last.
 */
function trace({ cols, rows, values }: Grid, level: number): Vec2[][] {
  const points = new Map<number, Vec2>();
  const links = new Map<number, number[]>();
  const point = (c: number, r: number): Vec2 => ({ x: (c - PAD + 0.5) * CELL, y: (r - PAD + 0.5) * CELL });
  const crossing = (key: number, c0: number, r0: number, c1: number, r1: number): number => {
    if (!points.has(key)) {
      const v0 = values[r0 * cols + c0]!, v1 = values[r1 * cols + c1]!;
      const t = (level - v0) / (v1 - v0);
      const p = point(c0, r0), q = point(c1, r1);
      points.set(key, { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
    return key;
  };
  const link = (a: number, b: number): void => {
    const fromA = links.get(a), fromB = links.get(b);
    if (fromA) fromA.push(b); else links.set(a, [b]);
    if (fromB) fromB.push(a); else links.set(b, [a]);
  };
  for (let r = 0; r + 1 < rows; r++) {
    for (let c = 0; c + 1 < cols; c++) {
      const tl = values[r * cols + c]!, tr = values[r * cols + c + 1]!;
      const br = values[(r + 1) * cols + c + 1]!, bl = values[(r + 1) * cols + c]!;
      // Most squares lie wholly to one side of the level.
      if ((tl >= level) === (tr >= level) && (tr >= level) === (br >= level) && (br >= level) === (bl >= level)) continue;
      const v = [tl, tr, br, bl];
      const above = v.map((x) => x >= level);
      // Edges in order top, right, bottom, left; each keyed by the grid edge it lies on.
      const edges: (number | undefined)[] = [
        above[0] !== above[1] ? crossing(2 * (r * cols + c), c, r, c + 1, r) : undefined,
        above[1] !== above[2] ? crossing(2 * (r * cols + c + 1) + 1, c + 1, r, c + 1, r + 1) : undefined,
        above[3] !== above[2] ? crossing(2 * ((r + 1) * cols + c), c, r + 1, c + 1, r + 1) : undefined,
        above[0] !== above[3] ? crossing(2 * (r * cols + c) + 1, c, r, c, r + 1) : undefined,
      ];
      const cut = edges.filter((e): e is number => e !== undefined);
      if (cut.length === 2) link(cut[0]!, cut[1]!);
      else {
        // A saddle: the centre decides which pair of opposite corners is joined.
        const centreAbove = (v[0]! + v[1]! + v[2]! + v[3]!) / 4 >= level;
        if (centreAbove === above[0]) { link(edges[0]!, edges[1]!); link(edges[2]!, edges[3]!); }
        else { link(edges[3]!, edges[0]!); link(edges[1]!, edges[2]!); }
      }
    }
  }
  const lines: Vec2[][] = [];
  const seen = new Set<number>();
  const walk = (start: number): void => {
    const line: Vec2[] = [points.get(start)!];
    seen.add(start);
    let previous = -1, current = start;
    for (;;) {
      const next = links.get(current)!.find((k) => k !== previous && (!seen.has(k) || (k === start && line.length > 2)));
      if (next === undefined) break;
      line.push(points.get(next)!);
      if (next === start) break;
      seen.add(next);
      previous = current;
      current = next;
    }
    lines.push(line);
  };
  // Open lines first, from an end, so none is walked from its middle.
  for (const [key, to] of links) if (to.length === 1 && !seen.has(key)) walk(key);
  for (const key of links.keys()) if (!seen.has(key)) walk(key);
  return lines;
}

/** Chaikin corner cutting: rounds a polyline, moving it by at most a fifth of a cell. */
function smooth(line: Vec2[]): Vec2[] {
  const isClosed = line.length > 2 && line[0] === line[line.length - 1];
  const out: Vec2[] = isClosed ? [] : [line[0]!];
  for (let i = 0; i + 1 < line.length; i++) {
    const p = line[i]!, q = line[i + 1]!;
    out.push({ x: p.x * 0.75 + q.x * 0.25, y: p.y * 0.75 + q.y * 0.25 });
    out.push({ x: p.x * 0.25 + q.x * 0.75, y: p.y * 0.25 + q.y * 0.75 });
  }
  if (isClosed) out.push(out[0]!);
  else out.push(line[line.length - 1]!);
  return out;
}

/** The drawn edge of the active rock among `obstacles` and the contour rings inside it. */
export function mountainLines(obstacles: readonly Obstacle[], world: { width: number; height: number }): MountainLines {
  const rocks = obstacles.filter(isRock);
  if (rocks.length === 0) return { outline: [], rings: [] };
  const mapCols = Math.ceil(world.width / CELL), mapRows = Math.ceil(world.height / CELL);
  const cols = mapCols + 2 * PAD, rows = mapRows + 2 * PAD;

  // Exact signed distance to the union over the map, out to OUTSIDE beyond the rock.
  const onMap = new Float64Array(mapCols * mapRows).fill(-OUTSIDE);
  for (const o of rocks) {
    const reach = (o.footprint.kind === 'circle' ? o.footprint.radius : Math.hypot(o.footprint.halfWidth, o.footprint.halfHeight)) + OUTSIDE;
    const c0 = Math.max(0, Math.floor((o.pos.x - reach) / CELL)), c1 = Math.min(mapCols - 1, Math.ceil((o.pos.x + reach) / CELL));
    const r0 = Math.max(0, Math.floor((o.pos.y - reach) / CELL)), r1 = Math.min(mapRows - 1, Math.ceil((o.pos.y + reach) / CELL));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const i = r * mapCols + c;
        onMap[i] = Math.max(onMap[i]!, Math.min(footprintDepth(o, (c + 0.5) * CELL, (r + 0.5) * CELL), OUTSIDE * 4));
      }
    }
  }
  // Off the map reads as the nearest cell on it, so rock runs on out of sight; the grid's
  // outermost cells are open, so every edge closes beyond the map.
  const signed = new Float64Array(cols * rows);
  const rock = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const border = r === 0 || c === 0 || r === rows - 1 || c === cols - 1;
      const v = border ? -OUTSIDE : onMap[Math.min(mapRows - 1, Math.max(0, r - PAD)) * mapCols + Math.min(mapCols - 1, Math.max(0, c - PAD))]!;
      signed[r * cols + c] = v;
      rock[r * cols + c] = v > 0 ? 1 : 0;
    }
  }
  if (!rock.includes(1)) return { outline: [], rings: [] };
  // Deep inside, the union is deeper than any one piece: take the distance to open ground.
  const depth = depthTransform(rock, cols, rows);
  for (let i = 0; i < signed.length; i++) if (rock[i] === 1) signed[i] = Math.max(signed[i]!, (depth[i]! - 1) * CELL);

  const grid = { cols, rows, values: signed };
  const edge = blur(grid, EDGE_BLUR);
  for (let i = 0; i < edge.length; i++) edge[i] = Math.min(edge[i]!, signed[i]! + OVERHANG);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = (c - PAD + 0.5) * CELL, y = (r - PAD + 0.5) * CELL;
      const border = r === 0 || c === 0 || r === rows - 1 || c === cols - 1;
      // The blur spreads deep rock onto the border; keep it open so every edge closes.
      if (border) edge[r * cols + c] = -OUTSIDE;
      else edge[r * cols + c]! -= WOBBLE * (0.65 * noise(x / WOBBLE_SCALE, y / WOBBLE_SCALE) + 0.35 * noise(x / 7 + 31, y / 7 + 17));
    }
  }
  const outline = trace({ cols, rows, values: edge }, 0).map((loop) => smooth(smooth(loop)));

  // Rings follow the smooth depth, never closer to the drawn edge than their level.
  const smoothDepth = blur(grid, RING_BLUR);
  const crest = blur({ cols, rows, values: crestHeight({ cols, rows, values: smoothDepth }) }, 2);
  const ringField = new Float64Array(cols * rows);
  let top = 0;
  for (let i = 0; i < ringField.length; i++) {
    const height = Math.max(crest[i]!, 0.25);
    const spacing = Math.min(MAX_SPACING, Math.max(MIN_SPACING, height / RINGS_PER_CREST));
    const shares = Math.max(1, height / spacing);
    const x = ((i % cols) - PAD + 0.5) * CELL, y = (Math.floor(i / cols) - PAD + 0.5) * CELL;
    const share = Math.max(0, Math.min(Math.min(smoothDepth[i]!, edge[i]!) / height / TOP_RING, 1));
    // The wander dies away at the edge and on the flat top, so it never breaks a ring there.
    const wander = RING_WANDER * Math.sin(Math.PI * share) * (noise(x / RING_WANDER_SCALE + 53, y / RING_WANDER_SCALE + 11) - 0.5);
    ringField[i] = Math.min(smoothDepth[i]!, edge[i]!) < 0 ? Math.min(smoothDepth[i]!, edge[i]!) : share * shares + wander;
    if (ringField[i]! > top) top = ringField[i]!;
  }
  const rings: Vec2[][] = [];
  for (let level = 1; level <= top; level++) {
    for (const line of trace({ cols, rows, values: ringField }, level)) rings.push(smooth(line));
  }
  return { outline, rings };
}
