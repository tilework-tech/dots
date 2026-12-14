/**
 * Obstacle footprints — the blocking geometry a static obstacle occupies. An
 * obstacle is either a circle or an oriented rectangle; this module defines the
 * {@link Footprint} discriminated union and the three pure, deterministic queries
 * every consumer shares:
 *
 * - {@link footprintBlocksPoint}: is a point within `clearance` of the footprint?
 *   The configuration-space test navigation/reachability rasterizes with — a
 *   circle inflated by `clearance`, and (for a rect) the exact rounded-rectangle
 *   Minkowski sum of the box with a disc of radius `clearance`.
 * - {@link footprintPushOut}: the correction that moves a disc of `radius` out of
 *   the footprint until it rests exactly tangent (zero when already clear) — the
 *   simulation's per-step collision resolution.
 * - {@link footprintBoundingRadius}: the farthest extent from the anchor (a broad
 *   bound; the circle radius, the rect half-diagonal).
 *
 * A rectangle's orientation is stored as a **unit basis vector** `axis` (its local
 * +x axis in world space), never an angle: the whole simulation core is free of
 * `sin`/`cos`, whose bit results are not guaranteed stable across JS engines, so
 * an angle in the footprint could desync a lockstep peer that re-derived it. Every
 * query here uses only `+ - * /` and `Math.sqrt`, which are IEEE-754 deterministic.
 *
 * The circle path reproduces the legacy circle-only arithmetic exactly (squared
 * early-out, `(r/dist)·penetration`, a fixed `(1,0)` fallback at a coincident
 * center), so existing maps and the pinned golden-mode checksums are unchanged.
 */

import type { Vec2 } from './vec2';

/** A circular footprint of the given radius, centered on the obstacle anchor. */
export interface CircleFootprint {
  kind: 'circle';
  radius: number;
}

/**
 * An oriented rectangular footprint centered on the obstacle anchor. `halfWidth`
 * and `halfHeight` are the half-extents along the rect's local axes; `axis` is the
 * unit vector giving the local +x axis in world space (the local +y axis is its
 * left perpendicular `(-axis.y, axis.x)`).
 */
export interface RectFootprint {
  kind: 'rect';
  halfWidth: number;
  halfHeight: number;
  axis: Vec2;
}

/** The footprint of a static obstacle: a circle or an oriented rectangle. */
export type Footprint = CircleFootprint | RectFootprint;

/** A circular footprint of the given radius. */
export function circleFootprint(radius: number): CircleFootprint {
  return { kind: 'circle', radius };
}

/**
 * An oriented rectangular footprint. `axis` is normalized to a unit vector (via
 * `Math.sqrt`, deterministic); a zero-length axis falls back to `(1, 0)`
 * (axis-aligned). Defaults to axis-aligned when `axis` is omitted.
 */
export function rectFootprint(halfWidth: number, halfHeight: number, axis: Vec2 = { x: 1, y: 0 }): RectFootprint {
  const len = Math.sqrt(axis.x * axis.x + axis.y * axis.y);
  const unit = len === 0 ? { x: 1, y: 0 } : { x: axis.x / len, y: axis.y / len };
  return { kind: 'rect', halfWidth, halfHeight, axis: unit };
}

/** Deep-copy a footprint so an owner cannot be mutated through the caller's value. */
export function cloneFootprint(fp: Footprint): Footprint {
  return fp.kind === 'circle'
    ? { kind: 'circle', radius: fp.radius }
    : { kind: 'rect', halfWidth: fp.halfWidth, halfHeight: fp.halfHeight, axis: { x: fp.axis.x, y: fp.axis.y } };
}

/** The farthest distance from the anchor to any point of the footprint. */
export function footprintBoundingRadius(fp: Footprint): number {
  return fp.kind === 'circle'
    ? fp.radius
    : Math.sqrt(fp.halfWidth * fp.halfWidth + fp.halfHeight * fp.halfHeight);
}

/**
 * Whether `(px, py)` lies within `clearance` of the footprint anchored at
 * `anchor`. For a circle this is `dist <= radius + clearance` (squared compare, no
 * `sqrt`); for a rect it is the exact rounded-rectangle Minkowski test — inside the
 * box, or within `clearance` of its nearest edge/corner. Used to inflate the
 * obstacle by the unit radius when rasterizing navigation and reachability.
 */
export function footprintBlocksPoint(
  fp: Footprint,
  anchor: Vec2,
  px: number,
  py: number,
  clearance: number,
): boolean {
  const rx = px - anchor.x;
  const ry = py - anchor.y;
  if (fp.kind === 'circle') {
    const reach = fp.radius + clearance;
    return rx * rx + ry * ry <= reach * reach;
  }
  // Fold the point into the rect's local frame (rotate by the inverse of `axis`).
  const lx = rx * fp.axis.x + ry * fp.axis.y;
  const ly = -rx * fp.axis.y + ry * fp.axis.x;
  const dx = Math.abs(lx) - fp.halfWidth;
  const dy = Math.abs(ly) - fp.halfHeight;
  if (dx <= 0 && dy <= 0) return true; // inside the box
  const ox = dx > 0 ? dx : 0;
  const oy = dy > 0 ? dy : 0;
  return ox * ox + oy * oy <= clearance * clearance; // within `clearance` of edge/corner
}

/**
 * The correction to add to a disc of radius `radius` centered at `p` so it rests
 * exactly tangent to the footprint anchored at `anchor`. Returns `{0,0}` when the
 * disc is already clear. The push is along the outward surface normal; a disc
 * whose center is inside a rect exits through the nearest (shortest) face, and a
 * disc coincident with the anchor uses a fixed deterministic fallback direction.
 */
export function footprintPushOut(fp: Footprint, anchor: Vec2, p: Vec2, radius: number): Vec2 {
  return footprintPushOutInto(fp, anchor, p, radius, { x: 0, y: 0 });
}

/** {@link footprintPushOut}, written into `out` (and returned) instead of a new vector. */
export function footprintPushOutInto(fp: Footprint, anchor: Vec2, p: Vec2, radius: number, out: Vec2): Vec2 {
  const rx = p.x - anchor.x;
  const ry = p.y - anchor.y;

  if (fp.kind === 'circle') {
    const minDist = radius + fp.radius;
    const distSq = rx * rx + ry * ry;
    if (distSq >= minDist * minDist) return set(out, 0, 0);
    if (distSq === 0) return set(out, minDist, 0); // coincident: fixed +x fallback
    const dist = Math.sqrt(distSq);
    const pen = minDist - dist;
    return set(out, (rx / dist) * pen, (ry / dist) * pen);
  }

  const ux = fp.axis.x;
  const uy = fp.axis.y;
  const lx = rx * ux + ry * uy;
  const ly = -rx * uy + ry * ux;
  const dx = Math.abs(lx) - fp.halfWidth;
  const dy = Math.abs(ly) - fp.halfHeight;

  let nlx: number;
  let nly: number;
  let sdf: number;
  if (dx > 0 || dy > 0) {
    // Outside: the outward normal points away from the nearest point on the box.
    const ox = dx > 0 ? dx : 0;
    const oy = dy > 0 ? dy : 0;
    const outLen = Math.sqrt(ox * ox + oy * oy);
    if (outLen >= radius) return set(out, 0, 0);
    sdf = outLen;
    nlx = ((lx < 0 ? -1 : 1) * ox) / outLen;
    nly = ((ly < 0 ? -1 : 1) * oy) / outLen;
  } else {
    // Inside: exit through the nearest face (the axis of least penetration).
    if (dx > dy) {
      sdf = dx;
      nlx = lx < 0 ? -1 : 1;
      nly = 0;
    } else {
      sdf = dy;
      nlx = 0;
      nly = ly < 0 ? -1 : 1;
    }
  }
  const pen = radius - sdf;
  // Rotate the local normal back into world space: world = nl.x·axis + nl.y·perp.
  return set(out, (nlx * ux - nly * uy) * pen, (nlx * uy + nly * ux) * pen);
}

function set(out: Vec2, x: number, y: number): Vec2 {
  out.x = x;
  out.y = y;
  return out;
}
