/**
 * Organic terrain for authored campaign maps — seeded, deterministic shapes built
 * only from circles (the one obstacle shape that reads as natural ground): a
 * noisy chain of overlapping circles for a river or a broken ridge, with gaps
 * (fords, saddles) of a chosen clear width, and noise-masked clumps for woods,
 * reed beds and scattered rock.
 *
 * These run in generator scripts, never at match time: a generator writes the map
 * JSON once and the JSON is what ships, so only the generator has to be
 * reproducible (same seed → same output, on this machine). Coordinates and radii
 * come out rounded to half units.
 */

import { Rng } from '../core/rng';
import type { Vec2 } from '../core/vec2';

export interface Circle {
  x: number;
  y: number;
  r: number;
}

const half = (v: number): number => Math.round(v * 2) / 2;

function hash(ix: number, iy: number, seed: number): number {
  let t = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ Math.imul(seed, 0x9e3779b1);
  t = Math.imul(t ^ (t >>> 15), 0x85ebca6b);
  t = Math.imul(t ^ (t >>> 13), 0xc2b2ae35);
  return ((t ^ (t >>> 16)) >>> 0) / 4294967296;
}

function lattice(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const top = hash(xi, yi, seed) + (hash(xi + 1, yi, seed) - hash(xi, yi, seed)) * u;
  const bottom = hash(xi, yi + 1, seed) + (hash(xi + 1, yi + 1, seed) - hash(xi, yi + 1, seed)) * u;
  return top + (bottom - top) * v;
}

/**
 * Smooth fractal value noise in [0, 1): three octaves of a hashed integer lattice
 * with smoothstep blending. Features are about one unit across (scale the inputs
 * to size them); a step of 0.01 changes the value by well under 0.05.
 */
export function valueNoise(seed: number): (x: number, y: number) => number {
  return (x, y) =>
    (lattice(x, y, seed) + 0.5 * lattice(2 * x, 2 * y, seed + 1) + 0.25 * lattice(4 * x, 4 * y, seed + 2)) / 1.75;
}

/**
 * A gap in a chain, placed either `at` a fraction of the chain's length (0 = the
 * first control point) or at the chain's nearest point to `near` (where a road
 * meets the river). `width` is the clear width between the circles either side.
 */
export type ChainGap = { at: number; width: number } | { near: Vec2; width: number };

export interface ChainOptions {
  seed: number;
  /** Control points, first to last; the chain wanders between them. */
  path: readonly Vec2[];
  /** Circle radius range; the radius drifts along the chain with slow noise. */
  radius: readonly [number, number];
  /**
   * How far the chain wanders off its control polyline, as a fraction of each
   * segment's length: the first bend is half to all of `meander` × segment length
   * to a random side, each finer bend half the one before.
   */
  meander: number;
  gaps?: readonly ChainGap[];
  /**
   * Distance between neighbouring centres as a multiple of the local radius
   * (default 0.6 — heavily overlapping, watertight). Above 2 the pieces stand
   * apart (a hedgerow of shrubs); the chain still bars a dot only while each gap
   * stays narrower than the dot, so keep `step` × largest radius − the two radii
   * under a dot's diameter.
   */
  step?: number;
}

/** Midpoint displacement: each segment split at a midpoint shifted to a random side, finer and finer. */
function wander(path: readonly Vec2[], meander: number, rng: Rng): Vec2[] {
  let points = path.map((p) => ({ x: p.x, y: p.y }));
  let amp = meander;
  for (let level = 0; level < 5; level++) {
    const next: Vec2[] = [points[0]!];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const side = rng.next() < 0.5 ? -1 : 1;
      const shift = side * amp * (0.5 + 0.5 * rng.next());
      next.push({ x: (a.x + b.x) / 2 - dy * shift, y: (a.y + b.y) / 2 + dx * shift }, b);
    }
    points = next;
    amp /= 2;
  }
  return points;
}

/**
 * A noisy chain of overlapping circles along `path` — a river's banks-to-banks
 * water, or a broken ridge's rock. The chain is watertight (no dot slips between
 * neighbouring circles) except at its gaps, where the circles either side stop
 * `width` apart and thin down towards the gap, the way a river shallows at a ford.
 * Throws on pieces with no size or spacing, on gaps that overlap, and on a gap
 * that would run off an end of the chain.
 */
export function chain(opts: ChainOptions): Circle[] {
  const rng = new Rng(opts.seed);
  const noise = valueNoise(opts.seed);
  const [rMin, rMax] = opts.radius;
  if (!(rMin > 0 && rMax >= rMin && Number.isFinite(rMax))) throw new Error(`chain radius [${rMin}, ${rMax}] is not a positive range`);
  const step = opts.step ?? 0.6;
  if (!(step > 0 && Number.isFinite(step))) throw new Error(`chain step ${step} is not positive`);
  const line = wander(opts.path, opts.meander, rng);
  const lengths = [0];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    lengths.push(lengths[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const total = lengths[lengths.length - 1]!;
  const pointAt = (s: number): Vec2 => {
    let i = 1;
    while (i < lengths.length - 1 && lengths[i]! < s) i++;
    const a = line[i - 1]!;
    const b = line[i]!;
    const span = lengths[i]! - lengths[i - 1]!;
    const t = span === 0 ? 0 : Math.min(1, Math.max(0, (s - lengths[i - 1]!) / span));
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  };

  const nearest = (q: Vec2): number => {
    let best = Infinity;
    let at = 0;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!;
      const b = line[i]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2));
      const d = Math.hypot(a.x + dx * t - q.x, a.y + dy * t - q.y);
      if (d < best) {
        best = d;
        at = lengths[i - 1]! + t * (lengths[i]! - lengths[i - 1]!);
      }
    }
    return at;
  };
  const wanted = (opts.gaps ?? [])
    .map((g) => ({ centre: 'near' in g ? nearest(g.near) : g.at * total, width: g.width }))
    .sort((a, b) => a.centre - b.centre);
  wanted.forEach((g, i) => {
    if (g.centre - g.width / 2 < 0 || g.centre + g.width / 2 > total) {
      throw new Error(`chain gap of width ${g.width} at ${g.centre.toFixed(1)} runs off an end of the chain`);
    }
    const next = wanted[i + 1];
    if (next !== undefined && g.centre + g.width / 2 > next.centre - next.width / 2) {
      throw new Error(`chain gaps at ${g.centre.toFixed(1)} and ${next.centre.toFixed(1)} overlap`);
    }
  });

  /** The chain with each gap spanning `halves[i]` of arc either side of its centre; each circle keeps its arc position. */
  const build = (halves: readonly number[]): (Circle & { s: number })[] => {
    const gaps = wanted.map((g, i) => ({ from: g.centre - halves[i]!, to: g.centre + halves[i]! }));
    const toGap = (s: number): number =>
      gaps.reduce((best, g) => Math.min(best, Math.abs(s - g.from), Math.abs(s - g.to)), Infinity);
    const radiusAt = (s: number): number => {
      const r = rMin + (rMax - rMin) * noise(s / (4 * rMax), 0.5);
      const shallows = Math.min(1, toGap(s) / (2 * rMax));
      return rMin + (r - rMin) * shallows;
    };

    // The solid stretches between gaps; a stretch that ends at a gap stops at its edge.
    const stretches: { from: number; to: number; openStart: boolean; openEnd: boolean }[] = [];
    let start = 0;
    let openStart = true;
    for (const g of gaps) {
      stretches.push({ from: start, to: g.from, openStart, openEnd: false });
      start = g.to;
      openStart = false;
    }
    stretches.push({ from: start, to: total, openStart, openEnd: true });

    const out: (Circle & { s: number })[] = [];
    const place = (s: number, r: number): void => {
      const p = pointAt(s);
      out.push({ x: half(p.x), y: half(p.y), r: Math.min(rMax, Math.max(rMin, half(r))), s });
    };
    for (const st of stretches) {
      if (st.to <= st.from) continue;
      let s = st.openStart ? st.from : st.from + radiusAt(st.from);
      const last = st.openEnd ? st.to : st.to - radiusAt(st.to);
      if (s > last) {
        place((st.from + st.to) / 2, Math.min(radiusAt((st.from + st.to) / 2), (st.to - st.from) / 2));
        continue;
      }
      for (;;) {
        place(s, radiusAt(s));
        if (s >= last) break;
        s = Math.min(last, s + step * radiusAt(s));
      }
    }
    return out;
  };

  /** Clear width across a gap: the narrowest edge-to-edge distance between nearby circles either side of it. */
  const clearance = (circles: readonly (Circle & { s: number })[], centre: number): number => {
    const reach = 4 * rMax;
    const before = circles.filter((c) => c.s < centre && c.s > centre - reach);
    const after = circles.filter((c) => c.s > centre && c.s < centre + reach);
    let best = Infinity;
    for (const a of before) for (const b of after) best = Math.min(best, Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r);
    return best;
  };

  // A winding chain brings the banks either side of a gap closer than the arc between
  // them, so each gap's arc span is widened until its straight-line clearance is right.
  const halves = wanted.map((g) => g.width / 2);
  let circles = build(halves);
  for (let round = 0; round < 40; round++) {
    let settled = true;
    wanted.forEach((g, i) => {
      const miss = g.width - clearance(circles, g.centre);
      if (Math.abs(miss) > 0.25) {
        settled = false;
        halves[i] = Math.max(0, halves[i]! + miss * 0.4);
      }
    });
    if (settled) break;
    circles = build(halves);
  }
  const out: Circle[] = circles.map(({ x, y, r }) => ({ x, y, r }));
  return out;
}

export interface ClumpOptions {
  seed: number;
  /** Where the pieces are centred. */
  area: { x0: number; y0: number; x1: number; y1: number };
  /** Grid step of the jittered sample points — about a piece's diameter. */
  spacing: number;
  /** Size of the stands: the noise mask's feature size in world units. */
  scale: number;
  /** Noise level above which ground is covered; lower grows more cover. */
  threshold: number;
  /** Piece radius range; most pieces are small, a few large, smaller at a stand's ragged edge. */
  radius: readonly [number, number];
  /** Circles no piece may touch (clearings, roads, posts). */
  keepOut?: readonly Circle[];
}

/**
 * Irregular stands — woods, reed beds, rock fields — where a low-frequency noise
 * mask is high: jittered sample points kept above `threshold`, with skewed radii
 * and a thinned, ragged edge, so the open ground between stands winds and varies
 * in width instead of running in straight lanes. Throws on a spacing that would never advance.
 */
export function clumps(opts: ClumpOptions): Circle[] {
  const rng = new Rng(opts.seed);
  const noise = valueNoise(opts.seed ^ 0x5bd1e995);
  const { x0, y0, x1, y1 } = opts.area;
  const [rMin, rMax] = opts.radius;
  if (!(opts.spacing > 0 && Number.isFinite(opts.spacing))) throw new Error(`clumps spacing ${opts.spacing} is not positive`);
  const out: Circle[] = [];
  for (let gy = y0; gy <= y1; gy += opts.spacing) {
    for (let gx = x0; gx <= x1; gx += opts.spacing) {
      const x = half(gx + (rng.next() - 0.5) * opts.spacing * 0.9);
      const y = half(gy + (rng.next() - 0.5) * opts.spacing * 0.9);
      const size = rng.next();
      const keep = rng.next();
      if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      const n = noise(x / opts.scale, y / opts.scale);
      if (n < opts.threshold) continue;
      const edge = Math.min(1, (n - opts.threshold) / 0.08);
      if (keep > 0.35 + 0.65 * edge) continue;
      const r = Math.min(rMax, Math.max(rMin, half(rMin + (rMax - rMin) * size * size * (0.4 + 0.6 * edge))));
      if (opts.keepOut?.some((k) => Math.hypot(x - k.x, y - k.y) < k.r + r)) continue;
      out.push({ x, y, r });
    }
  }
  return out;
}
