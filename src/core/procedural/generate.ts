/**
 * Seeded procedural skirmish maps (prototype): dense countryside in the pencil look —
 * fields bounded by hedgerows, stone walls and wood belts with gates, woods, scrub,
 * ridges with crags, marsh, villages, and a brook on each side with a bridge and a ford.
 *
 * Attack/Defend trades roles on the same fortified course. Other terrain is generated for the west half and rotated 180° about
 * the centre for the east half (`symmetry: 'rot180'`), and the objectives of each mode are
 * placed the same way. Deterministic: the map is a pure function of `(modeId, seed, size)` using
 * only `+ - * /`, `Math.sqrt`, `Math.floor` and integer hashing (no trigonometry, no
 * `Math.random`), so every client builds the identical map from the seed.
 *
 * Hard constraints, checked on every attempt: the map passes the match validator (every
 * objective, spawn and region reachable by a dot), no walkable pocket is cut off, and every
 * base on a mirrored map has at least two routes and two chokes to each contested objective
 * ({@link measureRoutes}). A failed attempt rerolls from a derived seed; after
 * {@link MAX_ATTEMPTS} the best attempt is kept.
 */

import { expandLayout, sideScale } from './size';
import type { MapSize } from './size';
import { Rng } from '../rng';
import { createCapturePoint } from '../capture';
import { createFlag } from '../flag';
import { createObstacle } from '../obstacle';
import { createPayload } from '../payload';
import { payloadPosition } from '../payload';
import { footprintBlocksPoint, footprintBoundingRadius, rectFootprint } from '../footprint';
import type { Footprint } from '../footprint';
import { MAP_DATA_VERSION } from '../map';
import type { MapData, MapScenery } from '../map';
import type { Entity, Ground, Region } from '../entities';
import { NavGrid } from '../navgrid';
import { validateMap } from '../validate';
import type { Vec2 } from '../vec2';
import { measureRoutes } from './density';

export const PROC_WIDTH = 320;
export const PROC_HEIGHT = 200;
/** Prefix of every procedural map's presentation id. */
export const PROCEDURAL_ID_PREFIX = 'procedural-';
/** Rerolls tried before the best attempt is kept. */
export const MAX_ATTEMPTS = 40;
/** Attempts from this one on skip the field interiors (woods, villages, ridges, marsh, scrub). */
export const SPARSE_AFTER = 24;
/** Soft cap on obstacles (the phone target); an attempt over it scores lower. */
export const MAX_OBSTACLES = 560;
/** Escort cart contact radius on procedural maps (the lane is kept this clear). */
export const PROC_CART_RADIUS = 7;

const W = PROC_WIDTH;
const H = PROC_HEIGHT;
const CELL = 2;
const COLS = W / CELL;
const ROWS = H / CELL;

/** Whether a map came from {@link proceduralMap}. */
export function isProceduralMap(map: MapData | undefined): boolean {
  return map?.presentation?.id.startsWith(PROCEDURAL_ID_PREFIX) === true;
}

/** Replays carry the fully built map, including its dimensions. */
export function proceduralScale(map: MapData): number {
  return isProceduralMap(map) ? map.bounds.width / PROC_WIDTH : 1;
}

// ---------------------------------------------------------------- numbers

const q8 = (v: number): number => Math.round(v * 8) / 8;
const rot = (p: Vec2): Vec2 => ({ x: W - p.x, y: H - p.y });
const dist = (a: Vec2, b: Vec2): number => Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y));
const inWest = (p: Vec2): boolean => p.x < W / 2 || (p.x === W / 2 && p.y < H / 2);

function hash(seed: number, a: number, b: number, c = 0): number {
  let t = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x1b873593) ^ Math.imul(seed | 0, 0x9e3779b1);
  t = Math.imul(t ^ (t >>> 15), 0x85ebca6b);
  t = Math.imul(t ^ (t >>> 13), 0xc2b2ae35);
  return ((t ^ (t >>> 16)) >>> 0) / 4294967296;
}

function noise(seed: number): (x: number, y: number) => number {
  const lattice = (x: number, y: number): number => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const top = hash(seed, xi, yi) + (hash(seed, xi + 1, yi) - hash(seed, xi, yi)) * u;
    const bottom = hash(seed, xi, yi + 1) + (hash(seed, xi + 1, yi + 1) - hash(seed, xi, yi + 1)) * u;
    return top + (bottom - top) * v;
  };
  return (x, y) => (lattice(x, y) + 0.5 * lattice(2 * x + 17, 2 * y + 31)) / 1.5;
}

function unit(x: number, y: number): Vec2 {
  const len = Math.sqrt(x * x + y * y);
  return len === 0 ? { x: 1, y: 0 } : { x: x / len, y: y / len };
}

// ---------------------------------------------------------------- the half-map being built

interface Piece {
  pos: Vec2;
  footprint: Footprint;
  appearance: string;
  tag: string;
}

interface Patch {
  pos: Vec2;
  radius?: number;
  width?: number;
  height?: number;
  ground?: Ground;
  concealed?: true;
  tag: string;
}

interface Clear {
  pos: Vec2;
  r: number;
}

interface Half {
  pieces: Piece[];
  patches: Patch[];
  scenery: MapScenery[];
}

const circle = (pos: Vec2, r: number, appearance: string, tag: string): Piece => ({ pos, footprint: { kind: 'circle', radius: r }, appearance, tag });

// ---------------------------------------------------------------- objectives per mode

interface Layout {
  /** The whole map's objective entities and spawn zones (already symmetric). */
  entities: Entity[];
  /** Ground kept clear of obstacles, over the whole map. */
  clear: Clear[];
  /** The cart's lane, kept clear by `PROC_CART_RADIUS` (escort only). */
  lane?: Vec2[];
  /** Brook crossing that the cart's lane needs (escort only), by y at the brook. */
  scenery: MapScenery[];
}

function spawnPair(sy: number): Entity[] {
  const a = { x: 22, y: sy };
  const b = rot(a);
  return [
    { kind: 'spawnZone', id: 'spawn-A', pos: a, radius: 12, side: 'A' },
    { kind: 'spawnZone', id: 'spawn-B', pos: b, radius: 12, side: 'B' },
  ];
}

function spawnClear(sy: number): Clear[] {
  const a = { x: 22, y: sy };
  const out: Clear[] = [{ pos: a, r: 24 }, { pos: { x: 4, y: sy }, r: 24 }, { pos: { x: 4, y: sy - 18 }, r: 14 }, { pos: { x: 4, y: sy + 18 }, r: 14 }];
  return [...out, ...out.map((c) => ({ pos: rot(c.pos), r: c.r }))];
}

/** A single west-to-east course. Each approach has a tight road gate and two longer flank routes. */
function attackDefend(seed: number, rng: Rng, scale: number): MapData {
  const roll = (lo: number, hi: number) => Math.round(rng.range(lo, hi));
  const bend = rng.range(0, 1) < 0.5 ? 1 : -1;
  const points = [
    { x: roll(66, 74), y: 100 + bend * roll(12, 32) },
    { x: roll(160, 168), y: 100 - bend * roll(16, 39) },
    { x: roll(255, 265), y: roll(68, 132) },
  ];
  const start = { x: 16, y: points[0]!.y + roll(-10, 10) };
  const rear = { x: points[2]!.x + 12, y: points[2]!.y };
  const entities: Entity[] = [
    { kind: 'spawnZone', id: 'spawn-A', side: 'A', pos: start, radius: 12 },
    { kind: 'spawnZone', id: 'spawn-B', side: 'B', pos: rear, radius: 12 },
  ];
  const road: Vec2[] = [{ x: 0, y: start.y }, start];
  for (const [i, pos] of points.entries()) {
    const id = `cp-${i}`;
    entities.push(createCapturePoint({ id, pos, radius: 11, owner: 'B', capturableBy: ['A'],
      lockOnCapture: true, requires: { A: [i === 0 ? id : `cp-${i - 1}`] } }));
    const x = pos.x - (i === 0 ? 27 : roll(30, 40));
    const y = pos.y + roll(-8, 8);
    road.push({ x, y }, pos);
    // The gaps stay open across the full width of a company. The ground just
    // beyond the gate commands the approach, with a higher last line at the keep.
    const gates = i === 0 ? [y - 34, y, y + 34] : [roll(20, 35), y, H - roll(20, 35)];
    let top = 0;
    for (const [j, bottom] of [...gates.map(g => g - 7 / scale), H].entries()) {
      const half = (bottom - top) / 2;
      entities.push(createObstacle({ id: `wall-${i}-${j}`, pos: { x, y: top + half },
        footprint: rectFootprint(1.5, half), appearance: 'stone-wall' }));
      top = bottom + 14 / scale;
    }
    entities.push({ kind: 'region', id: `post-${i}`, shape: 'circle', pos: { x: pos.x + 6, y: pos.y }, radius: 13, ground: 'cover' });
    for (const [j, gate] of gates.entries()) {
      entities.push({ kind: 'region', id: `bank-${i}-${j}`, shape: 'circle',
        pos: { x: x + 11, y: gate }, radius: 9, ground: i > 0 && j === 1 ? 'height' : 'cover' });
    }
    // Break up the open fields between lines without blocking the road or flank gates.
    for (const side of [-1, 1]) {
      const centre = { x: pos.x + roll(-6, 9), y: pos.y + side * roll(35, 50) };
      entities.push({ kind: 'region', id: `wood-${i}-${side}`, shape: 'circle', pos: centre,
        radius: 15, ground: 'cover', concealed: true });
      for (let n = 0; n < 8; n++) {
        entities.push(createObstacle({ id: `trees-${i}-${side}-${n}`, appearance: 'woods',
          pos: { x: centre.x + (n < 4 ? -10 : 10), y: centre.y + (n % 4) * 5 - 8 + roll(-1, 1) }, radius: roll(3, 4) }));
      }
    }
  }
  entities.push({ kind: 'region', id: 'keep', shape: 'circle', pos: rear, radius: 16, ground: 'height' });
  road.push({ x: W, y: rear.y });
  return {
    version: MAP_DATA_VERSION, bounds: { width: W, height: H }, symmetry: 'none', entities,
    presentation: { id: `${PROCEDURAL_ID_PREFIX}attack-defend-${seed}`, name: `Procedural ${seed}`,
      description: `Procedurally generated countryside (prototype), seed ${seed}.`,
      scenery: [{ kind: 'road', points: road, width: 6 }] },
  };
}

function layoutFor(modeId: string, rng: Rng): Layout {
  const C = { x: W / 2, y: H / 2 };
  const j = (a: number, b: number): number => q8(rng.range(a, b));
  const pointClear = (p: Vec2, r: number): Clear[] => [{ pos: p, r: r + 7 }, { pos: rot(p), r: r + 7 }];
  switch (modeId) {
    case 'linear-cp': {
      const p0 = { x: 42, y: q8(100 + j(-10, 10)) };
      const p1 = { x: j(112, 120), y: q8(100 + j(-34, 34)) };
      const pts = [p0, p1, C, rot(p1), rot(p0)];
      const owners = ['A', 'A', null, 'B', 'B'] as const;
      return {
        entities: [
          ...pts.map((pos, i) => createCapturePoint({ id: `cp-${i}`, pos, radius: 11, owner: owners[i]! }) as Entity),
          ...spawnPair(p0.y),
        ],
        clear: [...spawnClear(p0.y), ...pointClear(p0, 11), ...pointClear(p1, 11), { pos: C, r: 18 }],
        scenery: [],
      };
    }
    case 'koth': {
      const sy = j(80, 120);
      return {
        entities: [createCapturePoint({ id: 'hill', pos: C, radius: 13, owner: null, requires: { A: ['hill'], B: ['hill'] } }), ...spawnPair(sy)],
        clear: [...spawnClear(sy), { pos: C, r: 20 }],
        scenery: [],
      };
    }
    case 'koth-satellites': {
      // Hill in the centre; each side gets a small post on each flank, nearer its own base, by the
      // edge road its reinforcements take while it holds the post.
      const sy = j(80, 120);
      const north = { x: j(120, 134), y: j(30, 40) };
      const south = { x: j(120, 134), y: j(160, 170) };
      const sats = [north, south, rot(south), rot(north)];
      const names = SATELLITE_NAMES;
      const roads: MapScenery[] = sats.map((p) => ({ kind: 'road', points: [{ x: p.x, y: p.y < H / 2 ? 0 : H }, { ...p }], width: 4 }));
      const labels: MapScenery[] = sats.map((p, i) => ({ kind: 'label', text: names[i]!, pos: { x: q8(p.x + 11), y: q8(p.y < H / 2 ? p.y + 12 : p.y - 12) } }));
      const roadClear = (p: Vec2): Clear[] => [0.25, 0.5, 0.75].map((t) => ({ pos: { x: p.x, y: q8(p.y * (1 - t) + (p.y < H / 2 ? 0 : H) * t) }, r: 6 }));
      return {
        entities: [
          createCapturePoint({ id: 'hill', pos: C, radius: 13, owner: null, requires: { A: ['hill'], B: ['hill'] } }),
          ...sats.map((pos, i) => createCapturePoint({ id: `sat-${i}`, pos, radius: SATELLITE_RADIUS, owner: null, requires: { A: [`sat-${i}`], B: [`sat-${i}`] } }) as Entity),
          ...spawnPair(sy),
        ],
        clear: [...spawnClear(sy), { pos: C, r: 20 }, ...sats.flatMap((p) => [{ pos: p, r: SATELLITE_RADIUS + 7 }, ...roadClear(p)])],
        scenery: [...roads, ...labels],
      };
    }
    case 'domination': {
      const top = rng.next() < 0.5;
      const p0 = { x: j(116, 124), y: top ? j(42, 66) : j(134, 158) };
      const pts = [p0, C, rot(p0)];
      const sy = j(88, 112);
      return {
        entities: [...pts.map((pos, i) => createCapturePoint({ id: `cp-${i}`, pos, radius: 11, owner: null, requires: { A: [`cp-${i}`], B: [`cp-${i}`] } }) as Entity), ...spawnPair(sy)],
        clear: [...spawnClear(sy), ...pointClear(p0, 11), { pos: C, r: 18 }],
        scenery: [],
      };
    }
    case 'escort': {
      const y0 = j(60, 140);
      const a = [{ x: 35, y: y0 }, { x: j(100, 112), y: j(45, 155) }, { x: j(128, 140), y: j(60, 140) }];
      const path = [...a, C, ...a.map(rot).reverse()];
      return {
        entities: [
          createPayload({ id: 'cart', path, side: 'A', progressTicks: 4909, radius: PROC_CART_RADIUS, rollbackPerTick: 1, rollbackGraceTicks: 300, checkpoints: [1636, 3273] }),
          ...spawnPair(y0),
          { kind: 'region', id: 'keep', shape: 'circle', pos: rot({ x: 22, y: y0 }), radius: 19, ground: 'height' },
          { kind: 'region', id: 'redoubt', shape: 'circle', pos: rot(a[1]!), radius: 16, ground: 'cover' },
          { kind: 'region', id: 'ridge', shape: 'circle', pos: rot(a[2]!), radius: 13, ground: 'height' },
        ],
        clear: [...spawnClear(y0), { pos: C, r: 14 }],
        lane: path,
        scenery: [{ kind: 'road', points: path.map((p) => ({ ...p })), width: 6 }],
      };
    }
    case 'ctf': {
      const home = { x: j(40, 46), y: j(84, 116) };
      const sy = q8(home.y + j(-14, 14));
      return {
        entities: [
          { kind: 'region', id: 'base-A', shape: 'circle', pos: home, radius: 12 },
          createFlag({ id: 'flag-A', side: 'A', home, goalRegionId: 'base-B', radius: 3 }),
          { kind: 'region', id: 'base-B', shape: 'circle', pos: rot(home), radius: 12 },
          createFlag({ id: 'flag-B', side: 'B', home: rot(home), goalRegionId: 'base-A', radius: 3 }),
          ...spawnPair(sy),
        ],
        clear: [...spawnClear(sy), { pos: home, r: 16 }, { pos: rot(home), r: 16 }, { pos: C, r: 10 }],
        scenery: [],
      };
    }
    default:
      throw new Error(`no procedural layout for mode '${modeId}'`);
  }
}

// ---------------------------------------------------------------- fields (a symmetric, noisy Voronoi)

const FIELD_COLS = 3;
const FIELD_ROWS = 4;
const NSEED = FIELD_COLS * FIELD_ROWS;

type FieldKind = 'pasture' | 'wood' | 'scrub' | 'ridge' | 'marsh' | 'village';
type EdgeKind = 'open' | 'hedge' | 'wall' | 'belt';

interface Fields {
  label: Int32Array;
  seeds: Vec2[];
}

const twin = (k: number): number => (k < NSEED ? k + NSEED : k - NSEED);

function fields(seed: number): Fields {
  const rng = new Rng(seed ^ 0x51ed);
  const seeds: Vec2[] = [];
  const cw = W / 2 / FIELD_COLS;
  const ch = H / FIELD_ROWS;
  for (let r = 0; r < FIELD_ROWS; r++) {
    for (let c = 0; c < FIELD_COLS; c++) {
      seeds.push({ x: (c + 0.5 + rng.range(-0.35, 0.35)) * cw, y: (r + 0.5 + rng.range(-0.35, 0.35)) * ch });
    }
  }
  for (let k = 0; k < NSEED; k++) seeds.push(rot(seeds[k]!));
  // A warped Voronoi: each point is pushed about by smooth noise before its nearest seed is found,
  // so field boundaries wander like hedges rather than running ruler-straight.
  const nx = noise(seed ^ 0x7a11);
  const ny = noise(seed ^ 0x2b2b);
  const label = new Int32Array(COLS * ROWS);
  for (let iy = 0; iy < ROWS; iy++) {
    for (let ix = 0; ix < COLS; ix++) {
      const p = { x: (ix + 0.5) * CELL, y: (iy + 0.5) * CELL };
      const west = inWest(p);
      const q = west ? p : rot(p);
      const wx = q.x + 26 * (nx(q.x / 34, q.y / 34) - 0.5);
      const wy = q.y + 26 * (ny(q.x / 34, q.y / 34) - 0.5);
      let best = 0;
      let bestD = Infinity;
      for (let k = 0; k < seeds.length; k++) {
        const d = (wx - seeds[k]!.x) * (wx - seeds[k]!.x) + (wy - seeds[k]!.y) * (wy - seeds[k]!.y);
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      }
      label[iy * COLS + ix] = west ? best : twin(best);
    }
  }
  return { label, seeds };
}

function fieldKind(seed: number, k: number): FieldKind {
  const c = Math.min(k, twin(k));
  const v = hash(seed, 101, c);
  if (v < 0.12) return 'pasture';
  if (v < 0.38) return 'wood';
  if (v < 0.54) return 'scrub';
  if (v < 0.72) return 'ridge';
  if (v < 0.84) return 'marsh';
  return 'village';
}

function edgeKind(seed: number, a: number, b: number): EdgeKind {
  const key = (x: number, y: number): number => Math.min(x, y) * 64 + Math.max(x, y);
  const c = Math.min(key(a, b), key(twin(a), twin(b)));
  const v = hash(seed, 202, c);
  if (v < 0.16) return 'open';
  if (v < 0.58) return 'hedge';
  if (v < 0.78) return 'wall';
  return 'belt';
}

// ---------------------------------------------------------------- building the west half

const center = (i: number): Vec2 => ({ x: ((i % COLS) + 0.5) * CELL, y: (Math.floor(i / COLS) + 0.5) * CELL });

function boundaries(seed: number, f: Fields, half: Half, rng: Rng): void {
  const edges = new Map<number, number[]>();
  for (let iy = 0; iy < ROWS; iy++) {
    for (let ix = 0; ix < COLS; ix++) {
      const i = iy * COLS + ix;
      if (!inWest(center(i))) continue;
      const l = f.label[i]!;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const x = ix + dx;
        const y = iy + dy;
        if (x < 0 || y < 0 || x >= COLS || y >= ROWS) continue;
        const m = f.label[y * COLS + x]!;
        if (m === l) continue;
        const key = Math.min(l, m) * 64 + Math.max(l, m);
        const list = edges.get(key) ?? [];
        if (list[list.length - 1] !== i) list.push(i);
        edges.set(key, list);
        break;
      }
    }
  }
  const keys = [...edges.keys()].sort((a, b) => a - b);
  for (const key of keys) {
    const a = Math.floor(key / 64);
    const b = key % 64;
    const kind = edgeKind(seed, a, b);
    if (kind === 'open') continue;
    const cells = edges.get(key)!.map(center);
    if (cells.length < 3) continue;
    // Order the cells along the edge's main direction.
    let mx = 0;
    let my = 0;
    for (const p of cells) {
      mx += p.x;
      my += p.y;
    }
    mx /= cells.length;
    my /= cells.length;
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    for (const p of cells) {
      sxx += (p.x - mx) * (p.x - mx);
      sxy += (p.x - mx) * (p.y - my);
      syy += (p.y - my) * (p.y - my);
    }
    let d = unit(1, 0.3);
    for (let k = 0; k < 8; k++) d = unit(sxx * d.x + sxy * d.y, sxy * d.x + syy * d.y);
    const t = (p: Vec2): number => (p.x - mx) * d.x + (p.y - my) * d.y;
    const ordered = cells.map((p, i) => ({ p, t: t(p), i })).sort((u, v) => u.t - v.t || u.i - v.i);
    const t0 = ordered[0]!.t;
    const t1 = ordered[ordered.length - 1]!.t;
    const length = t1 - t0;
    // Gates: one on a short edge, two on a long one; a few long edges are left solid.
    const solid = length > 40 && rng.next() < 0.14;
    const gates: { t: number; w: number }[] = [];
    if (!solid) {
      const count = length < 34 ? 1 : 2;
      for (let g = 0; g < count; g++) {
        const lo = t0 + (length * g) / count;
        const span = length / count;
        gates.push({ t: lo + span * rng.range(0.25, 0.75), w: rng.range(8, 13) });
      }
    }
    const inGate = (tt: number, r: number): boolean => gates.some((g) => Math.abs(tt - g.t) < g.w / 2 + r);
    const normal = { x: -d.y, y: d.x };
    const spacing = kind === 'hedge' ? 4 : kind === 'belt' ? 6 : 8;
    let last: Vec2 | null = null;
    let lastT = -Infinity;
    const picks: { p: Vec2; t: number }[] = [];
    for (const o of ordered) {
      if (last !== null && dist(o.p, last) < spacing) continue;
      picks.push(o);
      last = o.p;
      lastT = o.t;
    }
    void lastT;
    if (kind === 'wall') {
      for (let k = 1; k < picks.length; k++) {
        const u = picks[k - 1]!;
        const v = picks[k]!;
        if (inGate(u.t, 1) || inGate(v.t, 1) || dist(u.p, v.p) > spacing * 2) continue;
        const mid = { x: (u.p.x + v.p.x) / 2, y: (u.p.y + v.p.y) / 2 };
        const ax = unit(v.p.x - u.p.x, v.p.y - u.p.y);
        half.pieces.push({ pos: mid, footprint: rectFootprint(dist(u.p, v.p) / 2 + 0.9, 1.1, ax), appearance: 'stone-wall', tag: 'wall' });
      }
    } else {
      for (const o of picks) {
        const r = kind === 'hedge' ? rng.range(2.5, 3) : rng.range(4, 5.4);
        if (inGate(o.t, r)) continue;
        half.pieces.push(circle(o.p, r, 'woods', kind));
      }
    }
    // Ground beside hedges and walls covers whoever stands there.
    if (kind !== 'belt') {
      for (let k = 1; k < picks.length; k += 4) {
        const o = picks[k]!;
        if (inGate(o.t, 3)) continue;
        for (const s of [-1, 1]) half.patches.push({ pos: { x: o.p.x + normal.x * 5.5 * s, y: o.p.y + normal.y * 5.5 * s }, radius: 4.5, ground: 'cover', tag: 'edge-cover' });
      }
    }
  }
}

/** The satellites' radius (the hill's is 13): a post for a handful of men. */
export const SATELLITE_RADIUS = 9;
/** Satellite names, in layout order: west-north, west-south, east-north, east-south. */
const SATELLITE_NAMES = ['Beacon Farm', 'Mill Cross', 'Tollgate', 'Chapel Lane'];

const VILLAGE_NAMES = ['Ashby', 'Brockley', 'Coldharbour', 'Dunmere', 'Elstow', 'Fernhill', 'Gorsey', 'Hatherden', 'Ivyford', 'Kettleby', 'Larkbarrow', 'Marden', 'Netherby', 'Oakhanger', 'Pellow', 'Quarley', 'Rushden', 'Sallowfield', 'Thrup', 'Wickham'];

function fills(seed: number, f: Fields, half: Half, rng: Rng): void {
  const byLabel = new Map<number, Vec2[]>();
  for (let i = 0; i < f.label.length; i++) {
    const p = center(i);
    if (!inWest(p)) continue;
    const l = f.label[i]!;
    const list = byLabel.get(l) ?? [];
    list.push(p);
    byLabel.set(l, list);
  }
  const n = noise(seed ^ 0x3c3c);
  const labels = [...byLabel.keys()].sort((a, b) => a - b);
  const firstName = Math.floor(hash(seed, 303, 0) * VILLAGE_NAMES.length);
  let villages = 0;
  for (const l of labels) {
    const cells = byLabel.get(l)!;
    if (cells.length < 40) continue;
    const kind = fieldKind(seed, l);
    let cx = 0;
    let cy = 0;
    for (const p of cells) {
      cx += p.x;
      cy += p.y;
    }
    const mid = { x: cx / cells.length, y: cy / cells.length };
    const at = (): Vec2 => cells[Math.floor(rng.next() * cells.length)]!;
    const tag = `${kind}-${l}`;
    switch (kind) {
      case 'pasture': {
        const copse = at();
        for (let k = 0; k < 5; k++) half.pieces.push(circle({ x: copse.x + rng.range(-6, 6), y: copse.y + rng.range(-6, 6) }, rng.range(3, 4.2), 'woods', tag));
        for (let k = 0; k < 3; k++) half.pieces.push(circle(at(), rng.range(2, 3), 'woods', tag));
        break;
      }
      case 'wood':
        for (const p of cells) {
          if ((Math.floor(p.x / CELL) % 4) !== 0 || (Math.floor(p.y / CELL) % 4) !== 0) continue;
          if (n(p.x / 26, p.y / 26) > 0.44) half.pieces.push(circle({ x: p.x + rng.range(-1, 1), y: p.y + rng.range(-1, 1) }, rng.range(4.2, 5.6), 'woods', tag));
        }
        for (let k = 0; k < 2; k++) half.patches.push({ pos: at(), radius: rng.range(7, 10), ground: 'cover', tag });
        break;
      case 'scrub':
        for (let k = 0; k < 3; k++) half.patches.push({ pos: at(), radius: rng.range(9, 13), ground: 'cover', concealed: true, tag });
        for (let k = 0; k < 4; k++) half.pieces.push(circle(at(), rng.range(1.8, 2.6), 'woods', tag));
        break;
      case 'ridge': {
        const d = unit(rng.range(-1, 1), rng.range(-1, 1));
        const nrm = { x: -d.y, y: d.x };
        const side = rng.next() < 0.5 ? -1 : 1;
        for (let s = -40; s <= 40; s += 9) {
          const p = { x: mid.x + d.x * s, y: mid.y + d.y * s };
          if (!cells.some((c) => dist(c, p) < 2)) continue;
          const r = rng.range(10, 13);
          half.patches.push({ pos: p, radius: r, ground: 'height', tag });
          if ((s / 9) % 2 === 0) half.pieces.push(circle({ x: p.x + nrm.x * side * (r + 1), y: p.y + nrm.y * side * (r + 1) }, rng.range(2.2, 3.6), 'rock', tag));
        }
        break;
      }
      case 'marsh':
        for (let k = 0; k < 3; k++) half.patches.push({ pos: at(), radius: rng.range(8, 12), ground: 'slow', tag });
        for (let k = 0; k < 6; k++) half.pieces.push(circle(at(), rng.range(1.5, 2.4), 'reeds', tag));
        break;
      case 'village': {
        const axes = [unit(1, 0), unit(0, 1), unit(1, 0.35), unit(-0.35, 1)];
        const ax = axes[Math.floor(rng.next() * axes.length)]!;
        const ay = { x: -ax.y, y: ax.x };
        for (let u = -1; u <= 1; u++) {
          for (let v = -1; v <= 1; v++) {
            if (u === 0 && v === 0) continue;
            if (rng.next() < 0.3) continue;
            const p = { x: mid.x + ax.x * u * 13 + ay.x * v * 12 + rng.range(-1.5, 1.5), y: mid.y + ax.y * u * 13 + ay.y * v * 12 + rng.range(-1.5, 1.5) };
            if (!cells.some((c) => dist(c, p) < 2)) continue;
            half.pieces.push({ pos: p, footprint: rectFootprint(rng.range(3.5, 5.5), rng.range(2.5, 3.8), u === 0 ? ay : ax), appearance: 'warehouse', tag });
          }
        }
        // Only the field that owns its seed names its village, so a village straddling the middle is named once.
        if (l < NSEED) half.scenery.push({ kind: 'label', text: VILLAGE_NAMES[(firstName + 2 * villages++) % VILLAGE_NAMES.length]!, pos: { x: mid.x, y: mid.y - 22 } });
        break;
      }
    }
  }
}

interface Brook {
  water: Piece[];
  crossings: { pos: Vec2; gap: number; kind: 'bridge' | 'ford' }[];
}

/**
 * Two lines across the whole map in front of each base — a hedgerow, a stone wall or a wood
 * belt, wobbling top to bottom — each with two or three gates. Everything beyond them is
 * reached through at least two chokes, whichever way a side goes.
 */
function lines(seed: number, half: Half, rng: Rng, clear: readonly Clear[], scale: number): { path: Vec2[]; gates: Vec2[] }[] {
  const out: { path: Vec2[]; gates: Vec2[] }[] = [];
  const n = noise(seed ^ 0x1e1e);
  const kinds: EdgeKind[] = ['hedge', 'wall', 'belt'];
  let previous: ((y: number) => number) | null = null;
  [[64, 70], [86, 92]].forEach(([lo, hi], li) => {
    const x0 = rng.range(lo!, hi!);
    const kind = kinds[Math.floor(rng.next() * kinds.length)]!;
    // The line wanders, but bends round any clearing (a base, a point) rather than through it.
    const xAt = (y: number): number => {
      let x = x0 + 22 * (n(li * 5.3, y / 34) - 0.5);
      for (const c of clear) {
        const dy = y - c.pos.y;
        if (c.pos.x > W / 2 || Math.abs(dy) >= c.r + 6) continue;
        const reach = Math.sqrt((c.r + 6) * (c.r + 6) - dy * dy);
        if (c.pos.x < x0) x = Math.max(x, c.pos.x + reach);
        else x = Math.min(x, c.pos.x - reach);
      }
      // The second line keeps a field's width behind the first, so their two chokes stay two.
      return before === null ? x : Math.max(x, before(y) + 20);
    };
    const before = previous;
    previous = xAt;
    const count = 3;
    const gates: { y: number; w: number }[] = [];
    for (let g = 0; g < count; g++) gates.push({ y: ((g + rng.range(0.3, 0.7)) * H) / count, w: (scale === 1 ? rng.range(9, 13) : rng.range(8, 10) / scale) });
    // Keep the openings a company wide, even as the fields grow. Shorter
    // segments keep a gate from swallowing two long stretches of wall.
    const spacing = scale === 1 ? (kind === 'hedge' ? 4 : kind === 'belt' ? 6 : 8) : 2;
    const path: Vec2[] = [];
    for (let y = 0; y <= H; y += spacing) path.push({ x: xAt(y), y });
    for (let k = 0; k < path.length; k++) {
      const p = path[k]!;
      if (kind === 'wall') {
        const q = path[k + 1];
        if (!q || gates.some((g) => Math.abs(p.y - g.y) < g.w / 2 + 1 || Math.abs(q.y - g.y) < g.w / 2 + 1)) continue;
        half.pieces.push({ pos: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, footprint: rectFootprint(dist(p, q) / 2 + 0.9, 1.1, unit(q.x - p.x, q.y - p.y)), appearance: 'stone-wall', tag: 'line-wall' });
      } else {
        const r = kind === 'hedge' ? rng.range(2.5, 3) : rng.range(4, 5.4);
        if (gates.some((g) => Math.abs(p.y - g.y) < g.w / 2 + r)) continue;
        half.pieces.push(circle(p, r, 'woods', `line-${kind}`));
      }
      if (kind !== 'belt' && k % (scale === 1 ? 4 : 8) === 1 && !gates.some((g) => Math.abs(p.y - g.y) < g.w / 2 + 4)) {
        for (const sgn of [-1, 1]) half.patches.push({ pos: { x: p.x + 5.5 * sgn, y: p.y }, radius: 4.5, ground: 'cover', tag: 'line-cover' });
      }
    }
    out.push({ path, gates: gates.map((g) => ({ x: xAt(g.y), y: g.y })) });
  });
  return out;
}

/** Gate posts either side of the cart's road where it passes each line: the road's chokes. */
function gatePosts(lane: readonly Vec2[], ls: readonly { path: Vec2[] }[], half: Half, scale: number): void {
  for (const l of ls) {
    const lineX = (y: number): number => {
      for (let k = 1; k < l.path.length; k++) {
        const a = l.path[k - 1]!;
        const b = l.path[k]!;
        if (y >= a.y && y <= b.y) return a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y);
      }
      return l.path[l.path.length - 1]!.x;
    };
    for (let k = 1; k < lane.length; k++) {
      const a = lane[k - 1]!;
      const b = lane[k]!;
      if (!inWest(a)) break;
      const steps = Math.ceil(dist(a, b));
      let hit: Vec2 | null = null;
      for (let s = 0; s < steps && hit === null; s++) {
        const p = { x: a.x + ((b.x - a.x) * s) / steps, y: a.y + ((b.y - a.y) * s) / steps };
        if (p.x >= lineX(p.y)) hit = p;
      }
      if (hit === null) continue;
      const d = unit(b.x - a.x, b.y - a.y);
      const r = 2.8;
      for (const sgn of [-1, 1]) {
        for (const o of [(PROC_CART_RADIUS + 0.6) / scale + r, (PROC_CART_RADIUS + 0.6) / scale + 3 * r]) half.pieces.push(circle({ x: hit.x - d.y * sgn * o, y: hit.y + d.x * sgn * o }, r, 'woods', 'post'));
      }
      break;
    }
  }
}

/** A brook from the north edge to the south through the west half, crossed by a bridge and a ford. */
function brook(seed: number, rng: Rng, layout: Layout): Brook | null {
  if (rng.next() < 0.2) return null;
  const x0 = rng.range(122, 140);
  const n = noise(seed ^ 0xb00c);
  const xAt = (y: number): number => x0 + 22 * (n(3.1, y / 40) - 0.5);
  const crossings: Brook['crossings'] = [];
  if (layout.lane) {
    // The cart's road needs a bridge where it meets the brook.
    for (let k = 1; k < layout.lane.length; k++) {
      const a = layout.lane[k - 1]!;
      const b = layout.lane[k]!;
      for (let s = 0; s <= 1; s += 1 / 64) {
        const p = { x: a.x + (b.x - a.x) * s, y: a.y + (b.y - a.y) * s };
        if (Math.abs(p.x - xAt(p.y)) < 1.5 && p.x < W / 2) {
          if (!crossings.some((c) => Math.abs(c.pos.y - p.y) < 30)) crossings.push({ pos: { x: xAt(p.y), y: p.y }, gap: 2 * PROC_CART_RADIUS + 4, kind: 'bridge' });
        }
      }
    }
  }
  const ys = [rng.range(28, 80), rng.range(120, 172)];
  const kinds: ('bridge' | 'ford')[] = rng.next() < 0.5 ? ['bridge', 'ford'] : ['ford', 'bridge'];
  ys.forEach((y, k) => {
    if (crossings.some((c) => Math.abs(c.pos.y - y) < 34)) return;
    crossings.push({ pos: { x: xAt(y), y }, gap: kinds[k] === 'bridge' ? 9 : 11, kind: kinds[k]! });
  });
  const water: Piece[] = [];
  let y = -4;
  while (y < H + 4) {
    const r = 3.5 + 1.5 * n(7.7, y / 18);
    const c = crossings.find((g) => Math.abs(y - g.pos.y) < 14);
    const x = c ? c.pos.x : xAt(y);
    if (!crossings.some((g) => Math.abs(y - g.pos.y) < g.gap / 2 + r)) water.push(circle({ x, y }, r, 'water', 'brook'));
    y += r * 0.8;
  }
  for (const piece of water) {
    for (const cl of layout.clear) if (dist(piece.pos, cl.pos) < cl.r + 6) return null;
  }
  return { water, crossings };
}

function blocksClear(piece: Piece, clear: readonly Clear[], lane: readonly Vec2[] | undefined, scale: number): boolean {
  for (const c of clear) if (footprintBlocksPoint(piece.footprint, piece.pos, c.pos.x, c.pos.y, c.r)) return true;
  if (lane) {
    for (let k = 1; k < lane.length; k++) {
      const a = lane[k - 1]!;
      const b = lane[k]!;
      const steps = Math.ceil(dist(a, b) / 2);
      for (let s = 0; s <= steps; s++) {
        const p = { x: a.x + ((b.x - a.x) * s) / steps, y: a.y + ((b.y - a.y) * s) / steps };
        if (footprintBlocksPoint(piece.footprint, piece.pos, p.x, p.y, (PROC_CART_RADIUS + 0.5) / scale)) return true;
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------- assembling the whole map

function mirrorFootprint(fp: Footprint): Footprint {
  return fp.kind === 'circle' ? { kind: 'circle', radius: q8(fp.radius) } : { kind: 'rect', halfWidth: q8(fp.halfWidth), halfHeight: q8(fp.halfHeight), axis: { x: fp.axis.x, y: fp.axis.y } };
}

function regionOf(p: Patch, id: string, pos: Vec2): Region {
  const base: Region = p.radius !== undefined
    ? { kind: 'region', id, shape: 'circle', pos, radius: q8(p.radius) }
    : { kind: 'region', id, shape: 'rect', pos, width: q8(p.width!), height: q8(p.height!) };
  if (p.ground !== undefined) base.ground = p.ground;
  if (p.concealed === true) base.concealed = true;
  return base;
}

function mirrorScenery(s: MapScenery): MapScenery {
  switch (s.kind) {
    case 'rail':
    case 'road':
      return { ...s, points: s.points.map(rot) };
    case 'train':
      return { ...s, points: s.points.map(rot) };
    default:
      return { ...s, pos: rot(s.pos) };
  }
}

function assemble(modeId: string, seed: number, layout: Layout, half: Half): MapData {
  const obstacles: Entity[] = [];
  const counts = new Map<string, number>();
  const nextId = (tag: string): string => {
    const k = (counts.get(tag) ?? 0) + 1;
    counts.set(tag, k);
    return `${tag}-${k}`;
  };
  for (const p of half.pieces) {
    const pos = { x: q8(p.pos.x), y: q8(p.pos.y) };
    const id = nextId(p.tag);
    const fp = mirrorFootprint(p.footprint);
    obstacles.push(createObstacle({ id, pos, footprint: fp, appearance: p.appearance }));
    obstacles.push(createObstacle({ id: `${id}r`, pos: rot(pos), footprint: fp, appearance: p.appearance }));
  }
  const regions: Entity[] = [];
  for (const p of half.patches) {
    const pos = { x: q8(p.pos.x), y: q8(p.pos.y) };
    const id = nextId(p.tag);
    regions.push(regionOf(p, id, pos), regionOf(p, `${id}r`, rot(pos)));
  }
  const scenery = [...layout.scenery];
  for (const s of half.scenery) {
    const twin = mirrorScenery(s);
    // A village on the far side is another village: it takes the next name.
    if (twin.kind === 'label' && VILLAGE_NAMES.includes(twin.text)) twin.text = VILLAGE_NAMES[(VILLAGE_NAMES.indexOf(twin.text) + 1) % VILLAGE_NAMES.length]!;
    scenery.push(s, twin);
  }
  return {
    version: MAP_DATA_VERSION,
    bounds: { width: W, height: H },
    symmetry: modeId === 'escort' ? 'none' : 'rot180',
    presentation: {
      id: `${PROCEDURAL_ID_PREFIX}${modeId}-${seed}`,
      name: `Random map #${seed}`,
      description: `Procedurally generated countryside (prototype), seed ${seed}.`,
      scenery,
    },
    entities: [...layout.entities, ...obstacles, ...regions],
  };
}

/**
 * Fill walkable ground no spawn can reach (in the west half) with thicket, so nothing looks open
 * that is not, and drop ground regions whose centre ends up out of reach.
 */
function fillPockets(map: MapData, half: Half): (map: MapData) => MapData {
  const grid = new NavGrid({ width: W, height: H, obstacles: map.entities.filter((e) => e.kind === 'obstacle') as never, cellSize: 1 });
  const spawn = map.entities.find((e) => e.kind === 'spawnZone')!.pos as Vec2;
  const home = grid.componentAt(spawn);
  const thickets: Vec2[] = [];
  for (let y = 1.5; y < H; y += 3) {
    for (let x = 1.5; x < W / 2; x += 3) {
      const p = { x, y };
      if (grid.isBlockedAt(p) || grid.componentAt(p) === home) continue;
      half.pieces.push(circle(p, 1.8, 'woods', 'thicket'));
      thickets.push(p, rot(p));
    }
  }
  const pieces = map.entities.filter((e) => e.kind === 'obstacle') as { pos: Vec2; footprint: Footprint }[];
  // Conservative: a centre must stand clear of every obstacle by more than a dot's radius, on the spawn's ground.
  const reachable = (p: Vec2): boolean =>
    !grid.isBlockedAt(p) && grid.componentAt(p) === home && !thickets.some((t) => dist(t, p) < 3.5)
    && !pieces.some((o) => footprintBlocksPoint(o.footprint, o.pos, p.x, p.y, 2));
  return (m) => ({ ...m, entities: m.entities.filter((e) => e.kind !== 'region' || (e.ground === undefined && e.concealed !== true) || reachable(e.pos)) });
}

/** Edge-to-edge gaps between round pieces that one dot could squeeze through but a company would jam in. */
const SLIT: readonly [number, number] = [1.8, 4.5];

/**
 * Close every single-file slit between two round obstacles with a thicket (west half; the
 * east half gets the mirrored copy), so no gap invites a march it cannot carry.
 */
function closeSlits(map: MapData, half: Half): void {
  const round = map.entities.filter((e): e is Entity & { kind: 'obstacle'; pos: Vec2; footprint: { kind: 'circle'; radius: number } } => e.kind === 'obstacle' && e.footprint.kind === 'circle');
  const sorted = [...round].sort((a, b) => a.pos.x - b.pos.x || a.pos.y - b.pos.y);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j]!;
      if (b.pos.x - a.pos.x > a.footprint.radius + b.footprint.radius + SLIT[1]) break;
      const d = dist(a.pos, b.pos);
      const gap = d - a.footprint.radius - b.footprint.radius;
      if (gap < SLIT[0] || gap > SLIT[1]) continue;
      const t = (a.footprint.radius + gap / 2) / d;
      const mid = { x: a.pos.x + (b.pos.x - a.pos.x) * t, y: a.pos.y + (b.pos.y - a.pos.y) * t };
      if (inWest(mid)) half.pieces.push(circle(mid, gap / 2 + 0.8, 'woods', 'thicket'));
    }
  }
}

interface Attempt {
  map: MapData;
  score: number;
}

export function attempt(modeId: string, seed: number, k: number, size: MapSize = 'normal'): Attempt {
  const scale = sideScale(size);
  const s = (Math.imul(seed | 0, 0x2545f491) + Math.imul(k + 1, 0x9e3779b1)) | 0;
  const rng = new Rng(s);
  if (modeId === 'attack-defend') {
    const map = expandLayout(attackDefend(seed, rng, scale), size);
    if (!validateMap(map, { requiredEntityKinds: ['capturePoint'], sides: ['A', 'B'], requireSymmetry: false }).ok) return { map, score: -1 };
    const good = measureRoutes(map).every(p => p.routes >= 2 && p.chokes >= 1);
    return { map, score: good ? 1000 : 0 };
  }
  const layout = layoutFor(modeId, rng);
  const half: Half = { pieces: [], patches: [], scenery: [] };
  const f = fields(s);
  boundaries(s, f, half, rng);
  // Late attempts leave the field interiors open, so a stubborn seed still meets the constraints.
  if (k < SPARSE_AFTER) fills(s, f, half, rng);
  // Clear the field clutter off the two lines and round their gates, then lay the lines.
  const ls = lines(s, { pieces: [], patches: [], scenery: [] }, new Rng(s ^ 0x11), layout.clear, scale);
  const near = (p: Vec2, r: number): boolean => ls.some((l) => l.path.some((q) => dist(p, q) < r) || l.gates.some((g) => dist(p, g) < r + 8));
  half.pieces = half.pieces.filter((p) => !near(p.pos, footprintBoundingRadius(p.footprint) + 5));
  half.patches = half.patches.filter((p) => !near(p.pos, 3));
  lines(s, half, new Rng(s ^ 0x11), layout.clear, scale);
  // A farm track (drawn only) from the base out through the nearest gate of each line.
  const spawnA = (layout.entities.find((e) => e.kind === 'spawnZone' && e.side === 'A') as { pos: Vec2 }).pos;
  const track: Vec2[] = [{ x: 0, y: spawnA.y }, spawnA];
  for (const l of ls) {
    const last = track[track.length - 1]!;
    const gate = [...l.gates].sort((a, b) => Math.abs(a.y - last.y) - Math.abs(b.y - last.y))[0]!;
    track.push({ x: q8(gate.x), y: q8(gate.y) });
  }
  half.scenery.push({ kind: 'road', points: track, width: 4 });
  if (layout.lane) gatePosts(layout.lane, ls, half, scale);
  const b = brook(s, rng, layout);
  if (b) {
    half.pieces = half.pieces.filter((p) => !b.water.some((w) => dist(p.pos, w.pos) < footprintBoundingRadius(p.footprint) + footprintBoundingRadius(w.footprint) + 5));
    half.pieces = half.pieces.filter((p) => !b.crossings.some((c) => dist(p.pos, c.pos) < c.gap / 2 + 12));
    half.patches = half.patches.filter((p) => !b.water.some((w) => dist(p.pos, w.pos) < footprintBoundingRadius(w.footprint) + 2));
    half.pieces.push(...b.water);
    for (const c of b.crossings) {
      if (c.kind === 'bridge') half.scenery.push({ kind: 'bridge', pos: { x: q8(c.pos.x), y: q8(c.pos.y) }, width: c.gap + 2, height: 14, angle: Math.PI / 2 });
      else half.patches.push({ pos: c.pos, width: 14, height: c.gap + 4, ground: 'slow', tag: 'ford' });
      half.scenery.push({ kind: 'label', text: c.kind === 'bridge' ? 'Bridge' : 'Ford', pos: { x: q8(c.pos.x - 14), y: q8(c.pos.y - 9) } });
    }
  }
  half.pieces = half.pieces.filter((p) => inWest(p.pos) && !blocksClear(p, layout.clear, layout.lane, scale));
  closeSlits(assemble(modeId, seed, layout, half), half);
  const keepReachable = fillPockets(assemble(modeId, seed, layout, half), half);
  // Filling pockets and single-file gaps adds thickets after the lane was cleared.
  // On a larger layout the cart road is narrower relative to those thickets.
  if (layout.lane && scale > 1) {
    half.pieces = half.pieces.filter(p => p.tag !== 'thicket' || !blocksClear(p, [], layout.lane, scale));
  }
  const map = expandLayout(keepReachable(assemble(modeId, seed, layout, half)), size);
  const valid = validateMap(map, { cellSize: scale / 2, requiredEntityKinds: [], sides: ['A', 'B'], requireSymmetry: modeId !== 'escort' }).ok;
  if (!valid) return { map, score: -1 };
  const pairs = measureRoutes(map);
  const routes = Math.min(...pairs.map((p) => p.routes));
  const chokes = Math.min(...pairs.map((p) => p.chokes));
  const short = pairs.reduce((a, p) => a + Math.max(0, 2 - p.routes) + Math.max(0, 2 - p.chokes), 0);
  const pieces = map.entities.filter((e) => e.kind === 'obstacle').length;
  const heavy = Math.max(0, pieces - MAX_OBSTACLES * scale * scale);
  return { map, score: (routes >= 2 && chokes >= 2 ? 1000 : 100 - short) - heavy };
}

/**
 * The procedural map for a mode, seed and size is identical on every client.
 * See the module comment for what it guarantees.
 */
export function proceduralMap(modeId: string, seed: number, size: MapSize = 'normal'): MapData {
  let best: Attempt | null = null;
  for (let k = 0; k < MAX_ATTEMPTS; k++) {
    const a = attempt(modeId, seed, k, size);
    if (best === null || a.score > best.score) best = a;
    if (a.score >= 1000) break;
  }
  return best!.map;
}
