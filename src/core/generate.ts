/**
 * Route-first, rotationally symmetric 5CP generation. A seed chooses a battlefield
 * plan, then themed districts occupy the land between protected attack/flank
 * routes. Whole structures are admitted atomically; objectives, spawn exits and
 * roads cannot be filled by decoration. The final map still passes validateMap.
 */

import { ORIENT_ALONG_X, ORIENT_ALONG_Y, catalogueSlots, slotFootprint, slotWorldSize } from './catalogue';
import type { AssetSlot, ObjectCategory, Theme } from './catalogue';
import { createCapturePoint } from './capture';
import type { CapturePoint } from './capture';
import { footprintBlocksPoint, type Footprint } from './footprint';
import { MAP_DATA_VERSION, capturePointsOf, obstaclesOf, spawnZonesOf } from './map';
import type { MapData } from './map';
import type { SideId } from './matchdef';
import { createObstacle } from './obstacle';
import type { Obstacle } from './obstacle';
import { Rng } from './rng';
import { generateMapData } from './terrain';
import { validateMap } from './validate';
import type { MapRequirements, ValidationCode } from './validate';
import { vec } from './vec2';
import type { Vec2 } from './vec2';

/** Maximum generate-and-validate attempts before giving up; a placeholder tuning value. */
export const DEFAULT_MAX_ATTEMPTS = 8;
/** Clearance kept between a capture arena and the top/bottom edge. */
export const DEFAULT_VERTICAL_MARGIN = 8;
/** Longest catalogue wall module used in compounds and choke wings. */
const WALL_MAX_WIDTH = 18;

/** Domain tag mixed into the obstacle-placement sub-seed so it is independent of the skeleton's stream. */
const OBSTACLE_STREAM = 0x0b57ac1e;

/**
 * Object categories offered by more than one theme (warehouse, cargo-stack) — the
 * shared vocabulary. Placement prefers a theme's *signature* (non-shared) categories
 * so freight-yard and harbor read as distinct places even though they share objects.
 */
const SHARED_CATEGORIES: ReadonlySet<ObjectCategory> = computeSharedCategories();

function computeSharedCategories(): Set<ObjectCategory> {
  const themesByCategory = new Map<ObjectCategory, Set<Theme>>();
  for (const s of catalogueSlots()) {
    let themes = themesByCategory.get(s.category);
    if (!themes) {
      themes = new Set();
      themesByCategory.set(s.category, themes);
    }
    themes.add(s.theme);
  }
  const shared = new Set<ObjectCategory>();
  for (const [category, themes] of themesByCategory) if (themes.size > 1) shared.add(category);
  return shared;
}

/** The inputs a 5CP map is generated from. The game type is fixed (5CP) in this scope. */
export interface Generate5cpParams {
  /** Which themed vocabulary the obstacles are drawn from. */
  theme: Theme;
  /** Seed for the layout; the same theme + seed always yields the same map. */
  seed: number;
  /** The two sides; defaults to `['A', 'B']`. The first musters on the left. */
  sides?: readonly [SideId, SideId];
  /** Generate-and-validate attempts before giving up; defaults to `DEFAULT_MAX_ATTEMPTS`. */
  maxAttempts?: number;
}

/** A candidate the validator rejected, with the derived seed and reason — the retry/inspection surface. */
export interface RejectedCandidate {
  /** Zero-based attempt index. */
  attempt: number;
  /** The derived sub-seed that produced this rejected candidate (reproducible in isolation). */
  seed: number;
  /** Machine-readable validation failure code. */
  code: ValidationCode | 'sparseTerrain';
  /** Human-readable failure reason. */
  reason: string;
}

/** A validated map (with the attempts it took), or a structured failure with the rejected candidates' reasons. */
export type Generate5cpResult =
  | { ok: true; theme: Theme; map: MapData; attempts: number; rejected: RejectedCandidate[] }
  | { ok: false; theme: Theme; reason: string; rejected: RejectedCandidate[] };

/** Plans change the route geometry and mid fight, not just decoration sizes. */
interface Layout5cpTemplate {
  id: string;
  innerOffset: number;
  heightFraction: number;
  flank: number;
  road: number;
  mid: 'court' | 'crossfire' | 'field';
}

const TEMPLATES: readonly Layout5cpTemplate[] = [
  { id: 'switchback', innerOffset: -0.35, heightFraction: 0.60, flank: 29, road: 3.5, mid: 'court' },
  { id: 'crescent', innerOffset: 0.55, heightFraction: 0.55, flank: 25, road: 4.5, mid: 'crossfire' },
  { id: 'commons', innerOffset: 0.15, heightFraction: 0.65, flank: 34, road: 6, mid: 'field' },
];

/**
 * Generate a validated, symmetric 5CP {@link MapData} for a theme and seed. Retries
 * deterministically on a derived sub-seed when a candidate fails validation;
 * returns the first valid map (with `attempts`), or a structured failure carrying
 * every rejected candidate's reason once the attempt budget is spent.
 */
export function generate5cp(params: Generate5cpParams): Generate5cpResult {
  const theme = params.theme;
  const sides = params.sides ?? (['A', 'B'] as const);
  const maxAttempts = params.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const req: MapRequirements = {
    requiredEntityKinds: ['capturePoint'],
    sides: [sides[0], sides[1]],
    requireSymmetry: true,
    dotRadius: 3,
    cellSize: 1,
  };

  const themeSlots = catalogueSlots().filter((s) => s.theme === theme && s.blocking);
  const rejected: RejectedCandidate[] = [];
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const attemptSeed = deriveSeed(params.seed, attempt);
    const map = buildCandidate(themeSlots, attemptSeed, sides);
    const terrain = obstaclesOf(map);
    const occupiedArea = terrain.reduce((sum, o) => sum + (o.footprint.kind === 'rect'
      ? 4 * o.footprint.halfWidth * o.footprint.halfHeight : 0), 0);
    // Route protection can reject too many parcels in an awkward bend. Retry
    // that plan instead of quietly shipping another nearly empty battlefield.
    if (terrain.length < 24 || occupiedArea < map.bounds.width * map.bounds.height * 0.05) {
      rejected.push({ attempt, seed: attemptSeed, code: 'sparseTerrain',
        reason: 'too few buildable parcels remain to form a tactical battlefield' });
      continue;
    }
    const verdict = validateMap(map, req);
    if (verdict.ok) {
      return { ok: true, theme, map, attempts: attempt + 1, rejected };
    }
    rejected.push({ attempt, seed: attemptSeed, code: verdict.code, reason: verdict.reason });
  }

  return {
    ok: false,
    theme,
    reason: `could not generate a valid ${theme} 5CP map in ${maxAttempts} attempt(s)`,
    rejected,
  };
}

/** Borrow point ownership and IDs, then apply a coherent seeded battlefield plan. */
function buildCandidate(
  themeSlots: readonly AssetSlot[],
  seed: number,
  sides: readonly [SideId, SideId],
): MapData {
  const base = generateMapData({ seed, layout: 'linear', sides, symmetry: 'rot180', pointCount: 5 });
  const basePoints = capturePointsOf(base);
  const spawns = spawnZonesOf(base);
  const width = base.bounds.width;

  const rng = new Rng(deriveSeed(seed, OBSTACLE_STREAM));

  const maxRadius = Math.max(...basePoints.map((p) => p.radius));
  const template = pickFrom(rng, TEMPLATES);
  const height = Math.round(width * template.heightFraction);
  const cy = height / 2;
  // The furthest a point center may sit from the vertical center while still clearing
  // the top/bottom edge by the margin.
  const halfV = cy - DEFAULT_VERTICAL_MARGIN - maxRadius;

  const bend = pickFrom(rng, [-1, 1]);
  const baseOffset = bend * rng.range(0.62, 0.78) * halfV;
  const innerOffset = bend * template.innerOffset * halfV;
  // cp-0..cp-4 in A→B order: base / inner / MID / inner' / base', the primed pair the
  // rot180 image of the unprimed one (so the y's are center-symmetric).
  const newY = [cy + baseOffset, cy + innerOffset, cy, cy - innerOffset, cy - baseOffset];
  const points = basePoints.map((p, i) =>
    createCapturePoint({
      id: p.id,
      pos: vec(p.pos.x, newY[i]!),
      radius: p.radius,
      owner: p.owner,
      capturableBy: p.capturableBy,
      requires: p.requires,
      lockOnCapture: p.lockOnCapture,
    }),
  );

  // Put spawns directly behind their last points; the pair remains symmetric.
  const spawnZones = spawns.map((s, i) => ({ ...s, pos: vec(s.pos.x, points[i === 0 ? 0 : 4]!.pos.y) }));
  const obstacles = placeObstacles(points, width, height, template, themeSlots, rng);

  return {
    version: MAP_DATA_VERSION,
    bounds: { width, height },
    symmetry: 'rot180',
    entities: [...points, ...obstacles, ...spawnZones],
  };
}

/** A placed obstacle before it is given an id — a world position and its footprint. */
type Piece = { pos: Vec2; footprint: Footprint; appearance?: string };

/** A swept clear lane. Half-width includes the space occupied by units. */
interface Road { a: Vec2; b: Vec2; halfWidth: number }

function placeObstacles(
  points: readonly CapturePoint[],
  width: number,
  height: number,
  template: Layout5cpTemplate,
  themeSlots: readonly AssetSlot[],
  rng: Rng,
): Obstacle[] {
  const wall = pickWallSlot(themeSlots);
  const warehouse = slotFor(themeSlots, 'warehouse', 'large')!;
  const crate = slotFor(themeSlots, 'cargo-stack', 'small')!;
  const signature = firstSlot(themeSlots, ['freight-wagon', 'pier'])!;
  const roads: Road[] = [];
  const districts: { at: (u: number, v: number) => Vec2; axis: Vec2; length: number }[] = [];
  const rotate = (p: Vec2): Vec2 => vec(width - p.x, height - p.y);
  const road = (a: Vec2, b: Vec2, halfWidth: number): void => {
    roads.push({ a, b, halfWidth }, { a: rotate(a), b: rotate(b), halfWidth });
  };
  // The attack route is shortest. Two wider, longer routes split around its
  // districts and rejoin the objective from different angles. Reserve these
  // before placing anything, including the cross-links at each objective.
  for (let i = 0; i < 2; i++) {
    const a = points[i]!.pos;
    const b = points[i + 1]!.pos;
    const length = Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
    const axis = vec((b.x - a.x) / length, (b.y - a.y) / length);
    const at = (u: number, v: number): Vec2 => vec(
      (a.x + b.x) / 2 + axis.x * u - axis.y * v,
      (a.y + b.y) / 2 + axis.y * u + axis.x * v,
    );
    districts.push({ at, axis, length });
    road(a, b, template.road);
    for (const side of [-1, 1]) {
      // Clamp at the boundary, retaining a full squad-width bypass there.
      const clamp = (p: Vec2): Vec2 => vec(Math.max(8, Math.min(width - 8, p.x)), Math.max(8, Math.min(height - 8, p.y)));
      const entry = clamp(at(-length * 0.18, side * template.flank));
      const exit = clamp(at(length * 0.18, side * template.flank));
      road(a, entry, 4);
      road(entry, exit, 4);
      road(exit, b, 4);
    }
  }
  road(vec(12, points[0]!.pos.y), points[0]!.pos, 6);

  // An intentionally empty maneuver field on each half. Buildings may bound
  // it, but incidental cover must never turn every square into a corridor.
  const field = vec(width * 0.25, points[0]!.pos.y < height / 2 ? height * 0.78 : height * 0.22);
  const fields = [field, rotate(field)];
  const pieces: Piece[] = [];
  const mirrored = (p: Piece): Piece => ({ ...p, pos: rotate(p.pos), footprint: mirrorFootprint(p.footprint) });
  const corners = (p: Piece): Vec2[] => {
    const f = p.footprint;
    if (f.kind !== 'rect') return [p.pos];
    return [-1, 1].flatMap((x) => [-1, 1].map((y) => vec(
      p.pos.x + x * f.halfWidth * f.axis.x - y * f.halfHeight * f.axis.y,
      p.pos.y + x * f.halfWidth * f.axis.y + y * f.halfHeight * f.axis.x,
    )));
  };
  // Separating-axis test with clearance: avoid accidental sliver gaps between
  // unrelated structures. Tiles inside a single building may touch intentionally.
  const overlaps = (a: Piece, b: Piece): boolean => {
    if (a.footprint.kind !== 'rect' || b.footprint.kind !== 'rect') return false;
    const axes = [a.footprint.axis, b.footprint.axis];
    return axes.flatMap((v) => [v, vec(-v.y, v.x)]).every((v) => {
      const ac = corners(a).map((p) => p.x * v.x + p.y * v.y);
      const bc = corners(b).map((p) => p.x * v.x + p.y * v.y);
      return Math.max(...ac) + 2 > Math.min(...bc) && Math.max(...bc) + 2 > Math.min(...ac);
    });
  };
  const clear = (p: Piece): boolean => {
    if (corners(p).some((c) => c.x < 2 || c.y < 2 || c.x > width - 2 || c.y > height - 2)) return false;
    if (fields.some((f) => footprintBlocksPoint(p.footprint, p.pos, f.x, f.y, 16))) return false;
    if (points.some((cp) => footprintBlocksPoint(p.footprint, p.pos, cp.pos.x, cp.pos.y, cp.radius + 1.5))) return false;
    for (const r of roads) {
      const steps = Math.ceil(Math.sqrt((r.b.x - r.a.x) ** 2 + (r.b.y - r.a.y) ** 2));
      for (let k = 0; k <= steps; k++) {
        const t = steps === 0 ? 0 : k / steps;
        // +0.5 covers the interval between samples, so the entire swept lane
        // (not just its sample points) is protected.
        if (footprintBlocksPoint(p.footprint, p.pos, r.a.x + (r.b.x - r.a.x) * t,
          r.a.y + (r.b.y - r.a.y) * t, r.halfWidth + 0.5)) return false;
      }
    }
    return !pieces.some((q) => overlaps(p, q));
  };
  const add = (group: Piece[]): boolean => {
    const pair = [...group, ...group.map(mirrored)];
    if (!pair.every(clear)) return false;
    // A group and its counterpart must also remain separate at mid.
    if (group.some((p) => group.some((q) => overlaps(p, mirrored(q))))) return false;
    pieces.push(...pair);
    return true;
  };
  const piece = (slot: AssetSlot, pos: Vec2, axis = ORIENT_ALONG_X): Piece => ({ pos, footprint: slotFootprint(slot, axis)!, appearance: slot.category });

  // Mid has three genuinely different fights: a courtyard with corner entries,
  // paired warehouses providing crossfire, or an exposed commons with perimeter
  // cover. Protected approach lanes decide which wall segments can be built.
  const mid = points[2]!;
  const extent = mid.radius + 7;
  if (template.mid === 'court') {
    add([piece(wall, vec(mid.pos.x, mid.pos.y - extent))]);
    add([piece(wall, vec(mid.pos.x - extent, mid.pos.y), ORIENT_ALONG_Y)]);
  } else if (template.mid === 'crossfire') {
    add([piece(warehouse, vec(mid.pos.x, mid.pos.y - extent - 4))]);
  } else {
    add([piece(crate, vec(mid.pos.x - 9, mid.pos.y - extent - 5))]);
  }

  for (const { at, axis, length } of districts) {
    const normal = vec(-axis.y, axis.x);
    // Each road divides two parcels. The seed changes which parcel holds a
    // warehouse, a loading yard, or a walled service court. These are assemblies
    // aligned to the local street, never independently scattered obstacles.
    for (const side of [-1, 1]) {
      // Gate wings flank the road at staggered positions. Build these first:
      // they are the route-defining architecture, and warehouses fill behind.
      const wingU = pickFrom(rng, [-1, 1]) * 11;
      const wingV = side * (template.road + slotWorldSize(wall).width / 2 + 0.75);
      add([piece(wall, at(wingU, wingV), normal)]);
      const treatment = pickFrom(rng, ['warehouse', 'service', 'loading'] as const);
      const v = side * (template.road + 6);
      if (treatment === 'warehouse') {
        add([piece(warehouse, at(0, v), axis)]);
      } else if (treatment === 'service') {
        add([
          piece(wall, at(0, v + side * 4), axis),
          piece(crate, at(-3, v), axis),
        ]);
      } else {
        add([piece(signature, at(-2, v), axis), piece(crate, at(7, v), axis)]);
      }

      // Outer districts follow the same street alignment. A compact row of
      // sheds/wagons bounds the flank; its opposite side stays an open field.
      if (side === (template.mid === 'field' ? -1 : 1)) {
        const outerV = side * (template.flank + 12);
        const spacing = slotWorldSize(signature).width + 3;
        for (const u of [-spacing, 0, spacing]) add([piece(signature, at(u, outerV), axis)]);
        add([piece(warehouse, at(0, outerV + side * 11), axis)]);
      }
      // A single cover piece guards the transition out of the objective arena.
      add([piece(crate, at(-length * 0.23, side * (template.road + 6)), axis)]);
    }
  }

  // Defensible last points: a rear wall and side storage, with the spawn road
  // and both forward exits kept clear. No wall stamp on every objective.
  const base = points[0]!;
  add([piece(wall, vec(base.pos.x, base.pos.y + base.radius + 5))]);
  add([piece(warehouse, vec(base.pos.x + 4, base.pos.y - base.radius - 8))]);
  // Fill buildable parcels as coherent city blocks. A shared orthogonal grid
  // supplies service alleys between blocks; routes and fields cut through it.
  // Choose an entire building/court, never a cloud of independent objects. The
  // street-facing districts above get first claim on land.
  const parcelStep = template.mid === 'field' ? 30 : 26;
  const shiftY = rng.range(-3, 3);
  for (let x = 25; x < width / 2 - 12; x += parcelStep) {
    for (let y = 18 + shiftY; y < height - 12; y += parcelStep) {
      const kind = pickFrom(rng, ['hall', 'court', 'depot'] as const);
      const at = (dx: number, dy: number): Vec2 => vec(x + dx, y + dy);
      let group: Piece[];
      if (kind === 'hall') {
        // Two flush catalogue modules form one substantial building.
        group = [piece(warehouse, at(0, -5)), piece(warehouse, at(0, 5))];
      } else if (kind === 'court') {
        group = [piece(wall, at(0, -10)), piece(wall, at(-10, 0), ORIENT_ALONG_Y),
          piece(wall, at(10, 0), ORIENT_ALONG_Y)];
      } else {
        group = [piece(warehouse, at(0, -4)), piece(signature, at(0, 7))];
      }
      if (!add(group)) {
        // A smaller complete building can occupy a clipped parcel. Do not
        // salvage arbitrary wall fragments from rejected compounds.
        add([piece(kind === 'court' ? signature : warehouse, at(0, 0))]);
      }
    }
  }
  return pieces.map((p, i) => createObstacle({ id: `obs-${i}`, ...p }));
}

/** Deterministically pick one item from a non-empty list (one PRNG draw, fixed-order lockstep). */
function pickFrom<T>(rng: Rng, items: readonly T[]): T {
  return items[Math.floor(rng.next() * items.length)]!;
}

/** The first slot of the given category (and size, if named), or `undefined` if the theme has none. */
function slotFor(slots: readonly AssetSlot[], category: ObjectCategory, size?: string): AssetSlot | undefined {
  return slots.find((s) => s.category === category && (size === undefined || s.size === size));
}

/** The first slot matching any of `categories`, in preference order, or `undefined`. */
function firstSlot(slots: readonly AssetSlot[], categories: readonly ObjectCategory[]): AssetSlot | undefined {
  for (const c of categories) {
    const found = slots.find((s) => s.category === c);
    if (found) return found;
  }
  return undefined;
}

/**
 * The theme's most wall-like blocking slot: the highest width-to-height ratio among its
 * signature (non-shared) categories that is not too long to wall a room (`WALL_MAX_WIDTH`),
 * falling back to the shared vocabulary only if a theme has no signature slot. Pure and
 * deterministic (catalogue order breaks ties), so it never perturbs the PRNG stream —
 * freight yards get fences, harbors get seawalls, and the two read as distinct places.
 */
function pickWallSlot(themeSlots: readonly AssetSlot[]): AssetSlot {
  const signature = themeSlots.filter((s) => !SHARED_CATEGORIES.has(s.category));
  const pool = signature.length > 0 ? signature : themeSlots;
  const eligible = pool.filter((s) => slotWorldSize(s).width <= WALL_MAX_WIDTH);
  const candidates = eligible.length > 0 ? eligible : pool;
  const ratio = (s: AssetSlot): number => {
    const size = slotWorldSize(s);
    return size.width / size.height;
  };
  let best = candidates[0]!;
  for (const s of candidates) if (ratio(s) > ratio(best)) best = s;
  return best;
}

/** A footprint under a 180° rotation: a circle is unchanged; a rect negates its orientation axis. */
function mirrorFootprint(fp: Footprint): Footprint {
  return fp.kind === 'circle'
    ? { kind: 'circle', radius: fp.radius }
    : { kind: 'rect', halfWidth: fp.halfWidth, halfHeight: fp.halfHeight, axis: { x: -fp.axis.x, y: -fp.axis.y } };
}

/**
 * Derive a reproducible, well-mixed 32-bit sub-seed from a base seed and a salt (an
 * attempt index or a stream tag) via a SplitMix32 finalizer. Uses only integer
 * `imul`/`xor`/shift, so it is bit-identical across JS engines — the same
 * `(base, salt)` always yields the same sub-seed on every peer and in replays.
 */
function deriveSeed(base: number, salt: number): number {
  let t = (base ^ Math.imul(salt, 0x9e3779b9)) | 0;
  t = Math.imul(t ^ (t >>> 16), 0x21f0aaad);
  t = Math.imul(t ^ (t >>> 15), 0x735a2d97);
  t = t ^ (t >>> 15);
  return t | 0;
}
