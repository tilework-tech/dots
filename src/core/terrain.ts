/**
 * Procedural terrain — the match's route skeleton and its obstacles (spec
 * §"Procedural terrain").
 *
 * `generateLayout` produces the symmetric five-point capture layout for the
 * "1v1 Linear 5-Point Control" mode as the `CreateCapturePointParams[]` the
 * `Simulation` already consumes: `[P1 A-base] [P2] [P3 MID] [P4] [P5 B-base]`,
 * with A owning P1+P2, B owning P4+P5, and MID neutral — plus the
 * `CreateObstacleParams[]` static terrain that decorates the corridors between
 * the arenas.
 *
 * Fairness is structural. The arena radii and the two gap sizes are drawn from a
 * seeded PRNG for one half (MID outward toward A), MID is placed at the map
 * center, and the A half is mirrored about MID to build the B half — so the
 * layout has 180° rotational symmetry about MID by construction (the only fair
 * 1v1 arrangement), not by a post-hoc validation pass. Obstacles are decorated
 * the same way: between each adjacent point pair a two-circle *wall* pinches the
 * direct centerline path into a narrow **choke** (attackers cannot go abreast, so
 * they cannot surround) while leaving a wider **flank route** at each map edge,
 * plus rejection-sampled scattered cover; everything is generated for the two
 * A-side gaps only and mirrored with the same 180° rotation, so decoration
 * inherits the fairness guarantee. A `validateLayout` pass confirms every arena
 * stays mutually reachable by a dot (connectivity + minimum corridor width) in
 * configuration space.
 */

import { Rng } from './rng';
import { createCapturePoint } from './capture';
import type { CapturePoint, CreateCapturePointParams } from './capture';
import { createObstacle } from './obstacle';
import type { CreateObstacleParams, Obstacle } from './obstacle';
import { footprintBlocksPoint, footprintBoundingRadius } from './footprint';
import { DEFAULT_DOT_RADIUS } from './dot';
import { vec, type Vec2 } from './vec2';
import { MAP_DATA_VERSION } from './map';
import type { MapData, MapSymmetry } from './map';
import type { Entity, SpawnZone } from './entities';
import type { SideId } from './matchdef';

/** Minimum center-to-center spacing between adjacent points; a placeholder tuning value. */
export const DEFAULT_MIN_GAP = 40;
/** Maximum center-to-center spacing between adjacent points; a placeholder tuning value. */
export const DEFAULT_MAX_GAP = 60;
/** Minimum arena radius; a placeholder tuning value (the spec's open "arena" dial). */
export const DEFAULT_MIN_ARENA_RADIUS = 8;
/** Maximum arena radius; a placeholder tuning value (the spec's open "arena" dial). */
export const DEFAULT_MAX_ARENA_RADIUS = 12;
/** Clearance kept between the outermost arenas and the map edge; a placeholder tuning value. */
export const DEFAULT_EDGE_MARGIN = 12;

/**
 * Width of the central choke gap between the two wall circles of each corridor,
 * in world units — a placeholder tuning value. `1.5 ×` a dot's diameter (`2`):
 * wide enough for a dot to pass single-file, too narrow for two abreast, so
 * attackers cannot surround at the choke (the spec's open "choke width" dial).
 */
export const DEFAULT_CHOKE_WIDTH = 3;
/**
 * Radius of the two circles forming each corridor wall — a placeholder tuning
 * value (cover-sized, matching `DEFAULT_OBSTACLE_RADIUS`). Far above a dot's
 * per-step displacement (`maxSpeed·dt ≈ 0.167`), so a dot cannot tunnel a wall.
 */
export const DEFAULT_WALL_RADIUS = 6;
/** Scattered cover obstacles attempted per corridor half; a placeholder tuning value. */
export const DEFAULT_SCATTER_PER_GAP = 2;
/** Minimum scattered-obstacle radius; a placeholder tuning value. */
export const DEFAULT_SCATTER_MIN_RADIUS = 2;
/** Maximum scattered-obstacle radius; a placeholder tuning value. */
export const DEFAULT_SCATTER_MAX_RADIUS = 3;

/**
 * Tuning bounds for {@link generateLayout}. The defaults keep
 * `minGap > 2 * maxArenaRadius`, which is what guarantees adjacent arenas never
 * overlap and reserves corridor space for the choke / flank walls; and they keep
 * the derived flank opening (`height/2 - chokeWidth/2 - 2*wallRadius`) wider than
 * the choke and wider than a dot's diameter. A caller that overrides these is
 * responsible for preserving those relationships; the {@link validateLayout} pass
 * is the backstop — a result that fails it has its scatter carved back to the
 * walls-only skeleton, which is playable for any tuning that keeps those
 * relationships.
 */
export interface GenerateLayoutParams {
  /** Seed for the layout's PRNG; the same seed always yields the same map. */
  seed: number;
  /** Minimum adjacent-point spacing; defaults to `DEFAULT_MIN_GAP`. */
  minGap?: number;
  /** Maximum adjacent-point spacing; defaults to `DEFAULT_MAX_GAP`. */
  maxGap?: number;
  /** Minimum arena radius; defaults to `DEFAULT_MIN_ARENA_RADIUS`. */
  minArenaRadius?: number;
  /** Maximum arena radius; defaults to `DEFAULT_MAX_ARENA_RADIUS`. */
  maxArenaRadius?: number;
  /** Edge clearance for the outermost arenas; defaults to `DEFAULT_EDGE_MARGIN`. */
  edgeMargin?: number;
  /** Central choke-gap width; defaults to `DEFAULT_CHOKE_WIDTH`. */
  chokeWidth?: number;
  /** Corridor-wall circle radius; defaults to `DEFAULT_WALL_RADIUS`. */
  wallRadius?: number;
  /** Scattered-cover attempts per corridor half; defaults to `DEFAULT_SCATTER_PER_GAP`. */
  scatterPerGap?: number;
  /** Minimum scattered-obstacle radius; defaults to `DEFAULT_SCATTER_MIN_RADIUS`. */
  scatterMinRadius?: number;
  /** Maximum scattered-obstacle radius; defaults to `DEFAULT_SCATTER_MAX_RADIUS`. */
  scatterMaxRadius?: number;
}

export interface MapLayout {
  /** Play-area width along the long (A→B) axis. */
  width: number;
  /** Play-area height across the short axis. */
  height: number;
  /** The five capture points in fixed A→B order, ready to pass to a `Simulation`. */
  capturePoints: CreateCapturePointParams[];
  /** Static circular obstacles (walls + scattered cover), ready to pass to a `Simulation`. */
  obstacles: CreateObstacleParams[];
}

/** Tuning for {@link validateLayout}. */
export interface ValidateLayoutParams {
  /** Radius of the unit that must traverse the map; defaults to `DEFAULT_DOT_RADIUS`. */
  dotRadius?: number;
  /** Grid cell size for the reachability raster; defaults to `dotRadius / 2`. */
  cellSize?: number;
}

/**
 * Generate the match's five-point capture layout and its obstacles from a seed.
 *
 * The radii and gaps are drawn in a fixed order (MID radius, inner radius, base
 * radius, MID↔inner gap, inner↔base gap) so a seed reproduces the layout
 * bit-for-bit. MID sits at the map center, so mirroring the A half about it
 * yields a layout with 180° rotational symmetry — a fair 1v1 by construction.
 * Corridor walls and scattered cover are generated for the two A-side gaps and
 * mirrored the same way, then {@link validateLayout} confirms the result is
 * traversable (carving the scatter back to walls-only in the — by construction
 * unreachable — event that it is not).
 */
export function generateLayout(params: GenerateLayoutParams): MapLayout {
  const minGap = params.minGap ?? DEFAULT_MIN_GAP;
  const maxGap = params.maxGap ?? DEFAULT_MAX_GAP;
  const minRadius = params.minArenaRadius ?? DEFAULT_MIN_ARENA_RADIUS;
  const maxRadius = params.maxArenaRadius ?? DEFAULT_MAX_ARENA_RADIUS;
  const edgeMargin = params.edgeMargin ?? DEFAULT_EDGE_MARGIN;
  const chokeWidth = params.chokeWidth ?? DEFAULT_CHOKE_WIDTH;
  const wallRadius = params.wallRadius ?? DEFAULT_WALL_RADIUS;
  const scatterPerGap = params.scatterPerGap ?? DEFAULT_SCATTER_PER_GAP;
  const scatterMinRadius = params.scatterMinRadius ?? DEFAULT_SCATTER_MIN_RADIUS;
  const scatterMaxRadius = params.scatterMaxRadius ?? DEFAULT_SCATTER_MAX_RADIUS;

  const rng = new Rng(params.seed);
  const midRadius = rng.range(minRadius, maxRadius);
  const innerRadius = rng.range(minRadius, maxRadius);
  const baseRadius = rng.range(minRadius, maxRadius);
  const innerGap = rng.range(minGap, maxGap); // MID ↔ P2 (and MID ↔ P4)
  const outerGap = rng.range(minGap, maxGap); // P2 ↔ P1 (and P4 ↔ P5)

  // Distance from MID to a base point. cx placed so the base arenas clear the
  // map edge by exactly edgeMargin; width then makes MID the exact center.
  const halfSpan = innerGap + outerGap;
  const cx = halfSpan + baseRadius + edgeMargin;
  const width = 2 * cx;
  // maxRadius (a bound, not the drawn radius) so any arena on the centerline
  // clears the top/bottom edge by at least edgeMargin regardless of seed.
  const height = 2 * (maxRadius + edgeMargin);
  const cy = height / 2;

  const capturePoints: CreateCapturePointParams[] = [
    { pos: vec(cx - halfSpan, cy), radius: baseRadius, owner: 'A' },
    { pos: vec(cx - innerGap, cy), radius: innerRadius, owner: 'A' },
    { pos: vec(cx, cy), radius: midRadius, owner: null },
    { pos: vec(cx + innerGap, cy), radius: innerRadius, owner: 'B' },
    { pos: vec(cx + halfSpan, cy), radius: baseRadius, owner: 'B' },
  ];

  // Decorate the two A-side gaps (P1↔P2, P2↔P3); the B-side is the 180° mirror.
  const dotRadius = DEFAULT_DOT_RADIUS;
  const aWalls: CreateObstacleParams[] = [];
  const aScatter: CreateObstacleParams[] = [];
  for (const [i, j] of [[0, 1], [1, 2]] as const) {
    const left = capturePoints[i]!;
    const right = capturePoints[j]!;
    const midX = (left.pos.x + right.pos.x) / 2;
    const wall = buildWall(midX, cy, chokeWidth, wallRadius);
    aWalls.push(...wall);
    aScatter.push(
      ...buildScatter(rng, {
        loX: left.pos.x + left.radius!,
        hiX: right.pos.x - right.radius!,
        cy,
        height,
        chokeWidth,
        dotRadius,
        arenas: capturePoints,
        walls: wall,
        count: scatterPerGap,
        minRadius: scatterMinRadius,
        maxRadius: scatterMaxRadius,
      }),
    );
  }

  const withMirror = (side: CreateObstacleParams[]): CreateObstacleParams[] => [
    ...side,
    ...side.map((o) => mirror(o, width, height)),
  ];

  let obstacles = withMirror([...aWalls, ...aScatter]);
  const layout: MapLayout = { width, height, capturePoints, obstacles };
  // Validation pass: the walls make the map traversable by construction and
  // scatter is placed clear of the choke lane, so this always holds; if a caller's
  // tuning ever produced an unplayable map, carve the scatter back to walls-only,
  // which is provably connected.
  if (!validateLayout(layout)) {
    obstacles = withMirror(aWalls);
    layout.obstacles = obstacles;
  }
  return layout;
}

/**
 * Two immovable circles straddling the centerline at a corridor's midpoint,
 * leaving a central gap of exactly `chokeWidth` on the direct A→B path (the
 * choke) and a wider opening at each map edge (the flank routes).
 */
function buildWall(
  midX: number,
  cy: number,
  chokeWidth: number,
  wallRadius: number,
): CreateObstacleParams[] {
  const offset = chokeWidth / 2 + wallRadius;
  return [
    { pos: vec(midX, cy - offset), radius: wallRadius },
    { pos: vec(midX, cy + offset), radius: wallRadius },
  ];
}

interface ScatterConfig {
  loX: number;
  hiX: number;
  cy: number;
  height: number;
  chokeWidth: number;
  dotRadius: number;
  arenas: CreateCapturePointParams[];
  walls: CreateObstacleParams[];
  count: number;
  minRadius: number;
  maxRadius: number;
}

/**
 * Rejection-sample scattered cover for one corridor half. Draws a fixed number
 * of candidates (so the PRNG stream is deterministic regardless of accept/reject)
 * and keeps each only if it clears — with a dot-diameter margin — every arena,
 * every wall circle, the reserved central choke lane, and the previously-accepted
 * scatter, so cover can never seal the guaranteed choke or manufacture a new one.
 */
function buildScatter(rng: Rng, cfg: ScatterConfig): CreateObstacleParams[] {
  const accepted: CreateObstacleParams[] = [];
  const margin = 2 * cfg.dotRadius; // leave at least a dot's width of passage
  for (let k = 0; k < cfg.count; k++) {
    const x = rng.range(cfg.loX, cfg.hiX);
    const y = rng.range(cfg.maxRadius, cfg.height - cfg.maxRadius);
    const r = rng.range(cfg.minRadius, cfg.maxRadius);

    // Keep the central choke lane clear so the guaranteed passage always survives.
    if (Math.abs(y - cfg.cy) < cfg.chokeWidth / 2 + r + cfg.dotRadius) continue;
    if (!clearsAll(x, y, r, cfg.arenas, margin)) continue;
    if (!clearsAll(x, y, r, cfg.walls, margin)) continue;
    if (!clearsAll(x, y, r, accepted, margin)) continue;

    accepted.push({ pos: vec(x, y), radius: r });
  }
  return accepted;
}

/**
 * Whether a circle at `(x, y)` of radius `r` stays at least `margin` clear of
 * every circle in `others` (a dot of that half-margin can still pass between).
 */
function clearsAll(
  x: number,
  y: number,
  r: number,
  others: { pos: { x: number; y: number }; radius?: number }[],
  margin: number,
): boolean {
  for (const o of others) {
    const dx = x - o.pos.x;
    const dy = y - o.pos.y;
    const minDist = r + o.radius! + margin;
    if (dx * dx + dy * dy < minDist * minDist) return false;
  }
  return true;
}

/**
 * The 180° rotation of an obstacle about the map center `(width/2, height/2)`.
 * The legacy generator emits only circular obstacles (`buildWall` / `buildScatter`
 * set `radius`, never `footprint`), so mirroring the radius is sufficient; a rect
 * footprint would also need its orientation axis rotated here.
 */
function mirror(
  o: CreateObstacleParams,
  width: number,
  height: number,
): CreateObstacleParams {
  return { pos: vec(width - o.pos.x, height - o.pos.y), radius: o.radius };
}

/**
 * Validate that every capture arena is mutually reachable by a dot — the spec's
 * connectivity + minimum-corridor-width pass.
 *
 * The dot is reduced to a point by inflating every obstacle by the dot radius
 * (the configuration-space / Minkowski reduction): a passage narrower than a
 * dot's diameter then closes on its own, so this single check enforces both
 * connectivity and the minimum corridor width. The play area is rasterized at
 * `cellSize ≈ dotRadius / 2` (fine enough to resolve the choke), each cell center
 * is free iff it is in bounds and outside every inflated obstacle (squared-distance
 * compare), and a 4-connected flood-fill in fixed order from the first arena marks
 * the reachable cells. The layout is valid iff all five arena centers are free and
 * reached. No randomness and a fixed traversal order, so the verdict is deterministic.
 *
 * Two intended assumptions: the play-area border is treated as a solid wall (a
 * cell center outside `[0, width] × [0, height]` is blocked), so the check is
 * conservative — it confirms traversability *within* the arena rather than relying
 * on a dot leaving it. And `cellSize` must be no coarser than about half the
 * narrowest gap that must be detected (the default `dotRadius / 2` resolves the
 * generator's choke); a caller validating much smaller obstacles or gaps should
 * pass a smaller `cellSize`.
 */
export function validateLayout(
  layout: MapLayout,
  params: ValidateLayoutParams = {},
): boolean {
  const dotRadius = params.dotRadius ?? DEFAULT_DOT_RADIUS;
  const cellSize = params.cellSize ?? dotRadius / 2;
  return floodReachable(
    layout.width,
    layout.height,
    layout.obstacles.map(createObstacle),
    layout.capturePoints.map((p) => p.pos),
    dotRadius,
    cellSize,
  );
}

/**
 * Whether every `target` position is a free cell and mutually reachable by a dot
 * — the configuration-space reachability primitive shared by {@link validateLayout}
 * and the data-driven map validator (`./validate`). Obstacles are inflated by
 * `dotRadius` (via {@link isFreePoint}) so a corridor narrower than a dot's
 * diameter closes on its own; the play area is rasterized at `cellSize` and a
 * fixed-order 4-connected flood-fill runs from the first target. No randomness
 * and a fixed traversal order, so the verdict is deterministic. Empty `targets`
 * is trivially reachable.
 */
export function floodReachable(
  width: number,
  height: number,
  obstacles: readonly Obstacle[],
  targets: readonly Vec2[],
  dotRadius: number,
  cellSize: number,
): boolean {
  if (targets.length === 0) return true;

  const nx = Math.max(1, Math.ceil(width / cellSize));
  const ny = Math.max(1, Math.ceil(height / cellSize));

  const free = freeCells(width, height, obstacles, dotRadius, cellSize);

  const cellIndex = (px: number, py: number): number => {
    let ix = Math.floor(px / cellSize);
    let iy = Math.floor(py / cellSize);
    if (ix < 0) ix = 0;
    else if (ix >= nx) ix = nx - 1;
    if (iy < 0) iy = 0;
    else if (iy >= ny) iy = ny - 1;
    return iy * nx + ix;
  };

  const targetCells = targets.map((t) => cellIndex(t.x, t.y));
  for (const c of targetCells) {
    if (free[c] !== 1) return false; // a target sits inside an obstacle / out of bounds
  }

  // 4-connected flood-fill from the first target; fixed neighbor order.
  const visited = new Uint8Array(nx * ny);
  const queue: number[] = [targetCells[0]!];
  visited[targetCells[0]!] = 1;
  for (let head = 0; head < queue.length; head++) {
    const idx = queue[head]!;
    const ix = idx % nx;
    const iy = (idx - ix) / nx;
    const neighbors = [
      [ix - 1, iy],
      [ix + 1, iy],
      [ix, iy - 1],
      [ix, iy + 1],
    ];
    for (const [jx, jy] of neighbors) {
      if (jx! < 0 || jy! < 0 || jx! >= nx || jy! >= ny) continue;
      const nidx = jy! * nx + jx!;
      if (visited[nidx] || free[nidx] !== 1) continue;
      visited[nidx] = 1;
      queue.push(nidx);
    }
  }

  return targetCells.every((c) => visited[c] === 1);
}

/**
 * The play area rasterized at `cellSize`, row-major (`iy * nx + ix`, `nx =
 * ceil(width / cellSize)`): 1 where the cell's centre is a free point
 * ({@link isFreePoint}), 0 where it is out of bounds or inside a dot-inflated
 * obstacle. Each obstacle marks only the cells within its bounding reach, so the
 * cost follows the obstacles' area rather than cells × obstacles; a cell is
 * blocked when any obstacle blocks it, so the order does not matter and the
 * result is exactly the per-point test's.
 */
export function freeCells(
  width: number,
  height: number,
  obstacles: readonly Obstacle[],
  dotRadius: number,
  cellSize: number,
): Uint8Array {
  const nx = Math.max(1, Math.ceil(width / cellSize));
  const ny = Math.max(1, Math.ceil(height / cellSize));
  const free = new Uint8Array(nx * ny);
  for (let iy = 0; iy < ny; iy++) {
    const py = (iy + 0.5) * cellSize;
    for (let ix = 0; ix < nx; ix++) {
      const px = (ix + 0.5) * cellSize;
      free[iy * nx + ix] = px < 0 || py < 0 || px > width || py > height ? 0 : 1;
    }
  }
  for (const o of obstacles) {
    // One cell of slack each way keeps the bound conservative under rounding.
    const reach = footprintBoundingRadius(o.footprint) + dotRadius;
    const x0 = Math.max(0, Math.floor((o.pos.x - reach) / cellSize) - 1);
    const x1 = Math.min(nx - 1, Math.ceil((o.pos.x + reach) / cellSize) + 1);
    const y0 = Math.max(0, Math.floor((o.pos.y - reach) / cellSize) - 1);
    const y1 = Math.min(ny - 1, Math.ceil((o.pos.y + reach) / cellSize) + 1);
    for (let iy = y0; iy <= y1; iy++) {
      const py = (iy + 0.5) * cellSize;
      for (let ix = x0; ix <= x1; ix++) {
        const idx = iy * nx + ix;
        if (free[idx] === 0) continue;
        if (footprintBlocksPoint(o.footprint, o.pos, (ix + 0.5) * cellSize, py, dotRadius)) free[idx] = 0;
      }
    }
  }
  return free;
}

/** Whether a point is in bounds and outside every dot-inflated obstacle footprint. */
export function isFreePoint(
  px: number,
  py: number,
  width: number,
  height: number,
  obstacles: readonly Obstacle[],
  dotRadius: number,
): boolean {
  if (px < 0 || py < 0 || px > width || py > height) return false;
  for (const o of obstacles) {
    if (footprintBlocksPoint(o.footprint, o.pos, px, py, dotRadius)) return false;
  }
  return true;
}

/**
 * Which point-mode geometry to emit as {@link MapData} (spec §1.10). `linear` is a
 * chain of arenas on the centerline (linear-cp / attack-defend); `central` is one
 * arena at the exact map center (KOTH); `scattered` is a center arena plus mirrored
 * pairs of independent arenas (domination). Escort / CTF ship authored JSON maps
 * (`../../maps/*.json`) rather than being generated.
 */
export type PointLayout = 'linear' | 'central' | 'scattered';

/** Radius of a generated spawn zone; a placeholder tuning value (only its center must be reachable). */
export const DEFAULT_SPAWN_RADIUS = 4;

export interface GenerateMapParams {
  /** Seed for the layout's PRNG; the same seed always yields the same map. */
  seed: number;
  /** Which point-mode geometry to emit. */
  layout: PointLayout;
  /** The two sides; defaults to `['A', 'B']`. The first musters on the left. */
  sides?: readonly [SideId, SideId];
  /**
   * The symmetry the map *declares* — what the validator enforces for symmetric
   * modes. The geometry is emitted symmetric by construction regardless; this only
   * sets the label. Defaults to `'rot180'`; pass `'none'` for a mode that must not
   * require symmetry (attack/defend), whose asymmetric ownership is applied at wiring.
   */
  symmetry?: MapSymmetry;
  /** Capture-point count: `linear` defaults to 5, `scattered` to 3; ignored by `central` (always 1). */
  pointCount?: number;
}

/**
 * Generate a data-driven {@link MapData} for one of the point-mode geometry families
 * (spec §1.10). The map is symmetric by construction (arenas / obstacles / spawn
 * zones are emitted as center-fixed or mirror-image sets), so it satisfies the
 * validator's symmetry check for symmetric modes; a reachability backstop
 * (`floodReachable`) carves obstacles back to none in the — by construction
 * unreachable — event that a seed's chokes ever disconnect the map. Every layout
 * emits one spawn zone per side (the validator requires a spawn for every side of
 * the layout, independent of a mode's `requiredEntityKinds`).
 *
 * This is additive: the shipped 1v1 game still builds from {@link generateLayout}.
 * `generateMapData` is wired into a live match through the app match-setup builder
 * (`resolveMap` → `buildMatchDefinition`), which mints the point modes' geometry from
 * it; the theme-aware {@link generate5cp} builds on this skeleton for themed 5CP maps.
 */
export function generateMapData(params: GenerateMapParams): MapData {
  const sides = params.sides ?? (['A', 'B'] as const);
  const symmetry = params.symmetry ?? 'rot180';
  switch (params.layout) {
    case 'linear':
      return linearMap(params.seed, sides, symmetry, params.pointCount ?? 5);
    case 'central':
      return centralMap(params.seed, sides, symmetry);
    case 'scattered':
      return scatteredMap(params.seed, sides, symmetry, params.pointCount ?? 3);
  }
}

/** A chain of `n` arenas on the centerline with a choke wall between each adjacent pair. */
function linearMap(
  seed: number,
  sides: readonly [SideId, SideId],
  symmetry: MapSymmetry,
  n: number,
): MapData {
  const rng = new Rng(seed);
  const minR = DEFAULT_MIN_ARENA_RADIUS;
  const maxR = DEFAULT_MAX_ARENA_RADIUS;
  const edgeMargin = DEFAULT_EDGE_MARGIN;

  // Draw one radius per symmetric pair so mirror counterparts share a radius.
  const radii = new Array<number>(n);
  for (let i = 0; i <= Math.floor((n - 1) / 2); i++) {
    const r = rng.range(minR, maxR);
    radii[i] = r;
    radii[n - 1 - i] = r;
  }
  const gap = rng.range(DEFAULT_MIN_GAP, DEFAULT_MAX_GAP);
  const x0 = edgeMargin + maxR;
  const width = 2 * x0 + (n - 1) * gap;
  const height = 2 * (maxR + edgeMargin);
  const cy = height / 2;
  const mid = (n - 1) / 2;

  const points: CapturePoint[] = [];
  for (let i = 0; i < n; i++) {
    const owner = i < mid ? sides[0] : i > mid ? sides[1] : null;
    points.push(createCapturePoint({ id: `cp-${i}`, pos: vec(x0 + i * gap, cy), radius: radii[i]!, owner }));
  }

  // A choke wall at every gap midpoint. Because the arena xs are symmetric, the
  // full wall set is closed under the map's rot180 transform by construction.
  const obstacles: Obstacle[] = [];
  for (let i = 0; i < n - 1; i++) {
    const midX = (x0 + i * gap + (x0 + (i + 1) * gap)) / 2;
    buildWall(midX, cy, DEFAULT_CHOKE_WIDTH, DEFAULT_WALL_RADIUS).forEach((o, k) =>
      obstacles.push(createObstacle({ id: `wall-${i}-${k}`, pos: o.pos, radius: o.radius })),
    );
  }

  const spawns = endSpawns(sides, width, cy);
  return finalizeMap(width, height, symmetry, points, obstacles, spawns);
}

/** One arena at the exact map center — the KOTH hill, independently capturable. */
function centralMap(seed: number, sides: readonly [SideId, SideId], symmetry: MapSymmetry): MapData {
  const rng = new Rng(seed);
  const r = rng.range(DEFAULT_MIN_ARENA_RADIUS, DEFAULT_MAX_ARENA_RADIUS);
  const edgeMargin = DEFAULT_EDGE_MARGIN;
  const width = 8 * DEFAULT_MAX_ARENA_RADIUS + 2 * (edgeMargin + DEFAULT_SPAWN_RADIUS);
  const height = 2 * (DEFAULT_MAX_ARENA_RADIUS + edgeMargin);
  const cy = height / 2;
  const point = independentPoint('cp-0', vec(width / 2, cy), r, sides);
  return finalizeMap(width, height, symmetry, [point], [], endSpawns(sides, width, cy));
}

/** A center arena plus mirrored pairs of independent arenas — the domination spread. */
function scatteredMap(
  seed: number,
  sides: readonly [SideId, SideId],
  symmetry: MapSymmetry,
  n: number,
): MapData {
  const rng = new Rng(seed);
  const width = 200;
  const height = 120;
  const cx = width / 2;
  const cy = height / 2;

  const points: CapturePoint[] = [];
  const pairs = Math.floor(n / 2);
  for (let i = 0; i < pairs; i++) {
    const r = rng.range(DEFAULT_MIN_ARENA_RADIUS, DEFAULT_MAX_ARENA_RADIUS);
    const t = (i + 1) / (pairs + 1);
    const ox = t * (cx - 30);
    const oy = (i % 2 === 0 ? 1 : -1) * (cy - 30) * 0.6;
    points.push(independentPoint(`cp-${points.length}`, vec(cx - ox, cy - oy), r, sides));
    points.push(independentPoint(`cp-${points.length}`, vec(cx + ox, cy + oy), r, sides));
  }
  if (n % 2 === 1) {
    const r = rng.range(DEFAULT_MIN_ARENA_RADIUS, DEFAULT_MAX_ARENA_RADIUS);
    points.push(independentPoint(`cp-${points.length}`, vec(cx, cy), r, sides));
  }

  return finalizeMap(width, height, symmetry, points, [], endSpawns(sides, width, cy));
}

/** An independently-capturable arena (self-referencing `requires` — the KOTH/domination sentinel). */
function independentPoint(
  id: string,
  pos: Vec2,
  radius: number,
  sides: readonly [SideId, SideId],
): CapturePoint {
  return createCapturePoint({ id, pos, radius, requires: { [sides[0]]: [id], [sides[1]]: [id] } });
}

/** A spawn zone per side at opposite ends of the centerline (rot180 mirror images). */
function endSpawns(sides: readonly [SideId, SideId], width: number, cy: number): SpawnZone[] {
  return [
    { kind: 'spawnZone', id: `spawn-${sides[0]}`, pos: vec(DEFAULT_EDGE_MARGIN, cy), radius: DEFAULT_SPAWN_RADIUS, side: sides[0] },
    { kind: 'spawnZone', id: `spawn-${sides[1]}`, pos: vec(width - DEFAULT_EDGE_MARGIN, cy), radius: DEFAULT_SPAWN_RADIUS, side: sides[1] },
  ];
}

/**
 * Assemble a {@link MapData} and apply the reachability backstop: if the obstacles
 * ever disconnect an arena or spawn from the rest, drop them (open space is trivially
 * connected). Symmetry is guaranteed by construction, so no symmetry backstop is needed.
 */
function finalizeMap(
  width: number,
  height: number,
  symmetry: MapSymmetry,
  points: CapturePoint[],
  obstacles: Obstacle[],
  spawns: SpawnZone[],
): MapData {
  const targets: Vec2[] = [...points.map((p) => p.pos), ...spawns.map((s) => s.pos)];
  const connected = floodReachable(width, height, obstacles, targets, DEFAULT_DOT_RADIUS, DEFAULT_DOT_RADIUS / 2);
  const kept = connected ? obstacles : [];
  const entities: Entity[] = [...points, ...kept, ...spawns];
  return { version: MAP_DATA_VERSION, bounds: { width, height }, symmetry, entities };
}
