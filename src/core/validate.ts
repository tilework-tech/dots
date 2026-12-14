/**
 * The one mode-aware map validation pass (spec §1.10). `validateMap` gates every
 * map — generated or authored — before a match, generalizing today's
 * `validateLayout` (`./terrain`) from the fixed five-arena `MapLayout` to the
 * data-driven {@link MapData}. It runs four checks in a fixed order and returns a
 * structured {@link ValidationResult} the lobby surfaces (spec §6: "reject before
 * the match starts, with a clear reason ... must surface it, not crash") rather
 * than throwing:
 *
 *   1. mode compatibility — the map provides the mode's required entity kinds and
 *      a spawn zone for exactly the layout's sides;
 *   2. capture graph — every `requires` prerequisite names an existing point
 *      (dangling check) and the prerequisite graph is acyclic (a point may
 *      reference itself: the "independent point" sentinel, not a cycle);
 *   3. reachability — every meaningful position is mutually traversable by a dot,
 *      via a configuration-space flood-fill (obstacles inflated by the dot radius,
 *      so a corridor narrower than a dot's diameter closes on its own — one check
 *      subsumes the minimum-corridor-width test); reuses `isFreePoint`;
 *   4. symmetry — only when the mode demands it, every capture point / obstacle /
 *      spawn zone maps onto a same-radius counterpart under the map's declared
 *      transform.
 *
 * Deterministic throughout: fixed check order, fixed flood-fill neighbor order,
 * sorted graph traversal, no randomness — the same map and requirements always
 * yield the same verdict on every peer and replay.
 */

import { DEFAULT_DOT_RADIUS } from './dot';
import type { EntityKind } from './entities';
import type { Footprint } from './footprint';
import {
  capturePointsOf,
  flagsOf,
  hasEntityKind,
  obstaclesOf,
  payloadsOf,
  regionsOf,
  spawnZonesOf,
} from './map';
import type { MapData } from './map';
import type { SideId } from './matchdef';
import { floodReachable } from './terrain';
import type { Vec2 } from './vec2';

/**
 * What a mode expects of a map. Supplied by the caller (the mode registry wires
 * this in a later slice), so the validator has no dependency on the mode layer.
 */
export interface MapRequirements {
  /** Entity kinds the map must provide for this mode. */
  requiredEntityKinds: EntityKind[];
  /** The sides in the match; the map's spawn zones must cover exactly these. */
  sides: SideId[];
  /** Whether the mode requires the map to satisfy its declared symmetry. */
  requireSymmetry: boolean;
  /** Radius of the unit that must traverse the map; defaults to `DEFAULT_DOT_RADIUS`. */
  dotRadius?: number;
  /** Grid cell size for the reachability raster; defaults to `dotRadius / 2`. */
  cellSize?: number;
}

/** The category of a validation failure — a stable, machine-readable code the lobby routes on. */
export type ValidationCode =
  | 'missingEntityKind'
  | 'sideMismatch'
  | 'duplicateId'
  | 'requiresDangling'
  | 'requiresCycle'
  | 'unreachable'
  | 'symmetryDeclaration'
  | 'asymmetric';

/** The verdict: `ok`, or a failure with its `code` and a human-readable `reason`. */
export type ValidationResult = { ok: true } | { ok: false; code: ValidationCode; reason: string };

const fail = (code: ValidationCode, reason: string): ValidationResult => ({ ok: false, code, reason });
const OK: ValidationResult = { ok: true };

/** Validate a map against a mode's requirements; returns the first failure or `ok`. */
export function validateMap(map: MapData, req: MapRequirements): ValidationResult {
  const compat = checkModeCompatibility(map, req);
  if (!compat.ok) return compat;

  const graph = checkCaptureGraph(map);
  if (!graph.ok) return graph;

  const reach = checkReachability(map, req);
  if (!reach.ok) return reach;

  if (req.requireSymmetry) {
    const sym = checkSymmetry(map);
    if (!sym.ok) return sym;
  }

  return OK;
}

/** Every required entity kind is present, and spawn zones cover exactly the layout's sides. */
function checkModeCompatibility(map: MapData, req: MapRequirements): ValidationResult {
  for (const kind of req.requiredEntityKinds) {
    if (!hasEntityKind(map, kind)) {
      return fail('missingEntityKind', `map is missing a required entity of kind '${kind}'`);
    }
  }

  const layoutSides = new Set(req.sides);
  const covered = new Set<SideId>();
  for (const zone of spawnZonesOf(map)) {
    if (!layoutSides.has(zone.side)) {
      return fail('sideMismatch', `spawn zone '${zone.id}' names side '${zone.side}' outside the layout`);
    }
    covered.add(zone.side);
  }
  for (const side of req.sides) {
    if (!covered.has(side)) {
      return fail('sideMismatch', `no spawn zone for side '${side}'`);
    }
  }

  return OK;
}

/**
 * Capture-point ids are unique, every prerequisite names an existing point
 * (dangling), and each side's prerequisite graph is acyclic. Ordering is per-side
 * (TF2 semantics), so acyclicity is checked one side at a time — a legitimate
 * mirrored linear layout (A advances one way, B the other) is acyclic per side
 * even though the two sides' edges would merge into a spurious cycle.
 */
function checkCaptureGraph(map: MapData): ValidationResult {
  const points = capturePointsOf(map);

  const ids = new Set<string>();
  for (const point of points) {
    if (ids.has(point.id)) {
      return fail('duplicateId', `two capture points share the id '${point.id}'`);
    }
    ids.add(point.id);
  }

  // Dangling check (side-independent): every non-self prerequisite must exist.
  for (const point of points) {
    for (const side of Object.keys(point.requires).sort()) {
      for (const reqId of point.requires[side]!) {
        if (reqId === point.id) continue; // self-reference = independent sentinel
        if (!ids.has(reqId)) {
          return fail('requiresDangling', `point '${point.id}' requires nonexistent point '${reqId}'`);
        }
      }
    }
  }

  // Acyclicity per side, over sides referenced anywhere (sorted, deterministic).
  const sides = new Set<SideId>();
  for (const point of points) for (const side of Object.keys(point.requires)) sides.add(side);
  for (const side of [...sides].sort()) {
    const edges = new Map<string, string[]>();
    for (const point of points) {
      const deps: string[] = [];
      for (const reqId of point.requires[side] ?? []) {
        if (reqId !== point.id && !deps.includes(reqId)) deps.push(reqId);
      }
      edges.set(point.id, deps);
    }
    if (hasCycle(ids, edges)) {
      return fail('requiresCycle', `capture prerequisites for side '${side}' contain a cycle`);
    }
  }

  return OK;
}

/** Three-color iterative DFS: true iff `edges` (over node set `ids`) has a cycle. */
function hasCycle(ids: ReadonlySet<string>, edges: ReadonlyMap<string, string[]>): boolean {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  for (const id of ids) color.set(id, WHITE);

  for (const start of [...ids].sort()) {
    if (color.get(start) !== WHITE) continue;
    const stack: { id: string; i: number }[] = [{ id: start, i: 0 }];
    color.set(start, GRAY);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      const deps = edges.get(frame.id) ?? [];
      if (frame.i < deps.length) {
        const next = deps[frame.i]!;
        frame.i++;
        const c = color.get(next);
        if (c === GRAY) return true;
        if (c === WHITE) {
          color.set(next, GRAY);
          stack.push({ id: next, i: 0 });
        }
      } else {
        color.set(frame.id, BLACK);
        stack.pop();
      }
    }
  }
  return false;
}

/** Every meaningful position is a free cell and mutually reachable by a dot. */
function checkReachability(map: MapData, req: MapRequirements): ValidationResult {
  const dotRadius = req.dotRadius ?? DEFAULT_DOT_RADIUS;
  const cellSize = req.cellSize ?? dotRadius / 2;
  const reachable = floodReachable(
    map.bounds.width,
    map.bounds.height,
    // The ground as the match starts, with every gate the script opens open: an obstacle
    // switched off does not block yet, and the ground behind a gate is reached once it opens.
    obstaclesOf(map).filter((o) => o.inactive !== true && o.opens !== true),
    targetPositions(map),
    dotRadius,
    cellSize,
  );
  return reachable
    ? OK
    : fail('unreachable', 'a required position is inside an obstacle or not mutually reachable by a dot');
}

/** The positions a dot must be able to occupy: every entity's play-relevant anchor(s). */
function targetPositions(map: MapData): Vec2[] {
  const targets: Vec2[] = [];
  for (const p of capturePointsOf(map)) targets.push(p.pos);
  for (const z of spawnZonesOf(map)) targets.push(z.pos);
  for (const r of regionsOf(map)) targets.push(r.pos);
  for (const f of flagsOf(map)) targets.push(f.home);
  for (const pl of payloadsOf(map)) for (const step of pl.path) targets.push(step);
  return targets;
}

/** Every capture point / obstacle / spawn zone maps onto a matching-footprint counterpart under the transform. */
function checkSymmetry(map: MapData): ValidationResult {
  if (map.symmetry === 'none') {
    return fail('symmetryDeclaration', 'a symmetric mode requires the map to declare a symmetry');
  }
  const { width, height } = map.bounds;
  const symmetry = map.symmetry;
  const transform =
    symmetry === 'rot180'
      ? (p: Vec2): Vec2 => ({ x: width - p.x, y: height - p.y })
      : (p: Vec2): Vec2 => ({ x: width - p.x, y: p.y }); // mirrorX

  // Capture points and spawn zones are circles; obstacles carry their footprint.
  const circle = (radius: number): Footprint => ({ kind: 'circle', radius });
  const groups: { pos: Vec2; footprint: Footprint }[][] = [
    capturePointsOf(map).map((p) => ({ pos: p.pos, footprint: circle(p.radius) })),
    obstaclesOf(map).map((o) => ({ pos: o.pos, footprint: o.footprint })),
    spawnZonesOf(map).map((z) => ({ pos: z.pos, footprint: circle(z.radius) })),
  ];

  for (const group of groups) {
    for (const e of group) {
      const image = transform(e.pos);
      const imageFootprint = transformFootprint(e.footprint, symmetry);
      const matched = group.some(
        (other) => approxVec(other.pos, image) && footprintsMatch(other.footprint, imageFootprint),
      );
      if (!matched) {
        return fail('asymmetric', `an entity at (${e.pos.x}, ${e.pos.y}) has no ${symmetry} counterpart`);
      }
    }
  }

  return OK;
}

/** A footprint under the map's symmetry transform: rotate/reflect a rect's orientation axis. */
function transformFootprint(fp: Footprint, symmetry: 'rot180' | 'mirrorX'): Footprint {
  if (fp.kind === 'circle') return fp;
  const axis =
    symmetry === 'rot180'
      ? { x: -fp.axis.x, y: -fp.axis.y }
      : { x: -fp.axis.x, y: fp.axis.y }; // mirrorX
  return { kind: 'rect', halfWidth: fp.halfWidth, halfHeight: fp.halfHeight, axis };
}

/** Whether two footprints are the same shape and size (a rect's axis is matched up to sign). */
function footprintsMatch(a: Footprint, b: Footprint): boolean {
  if (a.kind === 'circle' && b.kind === 'circle') return approx(a.radius, b.radius);
  if (a.kind === 'rect' && b.kind === 'rect') {
    if (!approx(a.halfWidth, b.halfWidth) || !approx(a.halfHeight, b.halfHeight)) return false;
    const dot = a.axis.x * b.axis.x + a.axis.y * b.axis.y; // parallel ⇒ |dot| ≈ 1
    return approx(Math.abs(dot), 1);
  }
  return false;
}

/** Combined absolute/relative float compare (robust near zero, e.g. center-fixed coords). */
function approx(a: number, b: number): boolean {
  const diff = Math.abs(a - b);
  if (diff <= 1e-6) return true;
  return diff <= 1e-6 * (Math.abs(a) + Math.abs(b));
}

function approxVec(a: Vec2, b: Vec2): boolean {
  return approx(a.x, b.x) && approx(a.y, b.y);
}
