/**
 * Drawn strokes: the bends a hand-drawn route really turns at. The order applies them
 * as waypoints (input's `routeConverge`) and the drag preview draws them, from this one
 * definition, so the preview shows the route the order will walk.
 */

import type { Vec2 } from './vec2';

/**
 * How far a drawn stroke may wander from a straight line, in world units, before the
 * wander counts as a bend the group must walk round. Hand jitter stays under it, so a
 * roughly straight drag is a straight charge.
 */
export const BEND_TOLERANCE = 4;

/** Distance from point `p` to the segment `a`–`b`. */
function segmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lenSq = abx * abx + aby * aby;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / lenSq));
  const dx = p.x - (a.x + abx * t);
  const dy = p.y - (a.y + aby * t);
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * The bends of a drawn stroke (Douglas-Peucker): the points between its first and
 * last that the stroke turns at by more than {@link BEND_TOLERANCE}, in stroke order.
 * The farthest point (lowest index on a tie) splits each span, so the result is
 * deterministic.
 */
function strokeBends(path: readonly Vec2[], from: number, to: number, out: Vec2[]): void {
  let worst = -1;
  let worstDist = BEND_TOLERANCE;
  for (let k = from + 1; k < to; k++) {
    const d = segmentDistance(path[k]!, path[from]!, path[to]!);
    if (d > worstDist) {
      worstDist = d;
      worst = k;
    }
  }
  if (worst < 0) return;
  strokeBends(path, from, worst, out);
  out.push(path[worst]!);
  strokeBends(path, worst, to, out);
}

/**
 * The bends an order walks for a drawn `path` (its points between the first and last
 * that turn by more than {@link BEND_TOLERANCE}), written into `out` (cleared first) and
 * returned. The drag preview draws these so it shows the route the order will take.
 */
export function drawnBends(path: readonly Vec2[], out: Vec2[]): Vec2[] {
  out.length = 0;
  if (path.length >= 3) strokeBends(path, 0, path.length - 1, out);
  return out;
}

