/**
 * Pure spatial reads over a `BoardView` — the perception the strategic layer decides
 * from. Every read is an exact sum over dots with explicit geometry (no grid, no
 * sampling), deterministic (fixed iteration order, float arithmetic only), and free
 * of RNG and wall clock, so the controller stays lockstep-safe.
 */

import type { SideId } from '../core/matchdef';
import { DEFAULT_DOT_MAX_HP } from '../core/dot';
import { distanceSq } from '../core/vec2';
import type { Vec2 } from '../core/vec2';
import type { BoardView, DotView, PointView } from './view';

/** A foe past the objective fades out linearly from the arena rim to this many radii from the centre. */
const OPPOSITION_FADE_FACTOR = 3;
/** How many point radii out to weigh foes when picking the emptier flank. */
const FLANK_CONSIDER_FACTOR = 4;
/** Lateral flank-swing distance, in point radii. */
export const FLANK_OFFSET_FACTOR = 1.5;
/** Below this approach length the flank geometry is degenerate. */
const FLANK_MIN_APPROACH = 1e-6;
/** How far behind the fighting line the wounded gather to heal, before any step-back. */
const RECOVER_DISTANCE = 16;
/** A healing dot needs every foe at least this far off: past the regen block and a holder's lunge reach. */
export const SAFE_RADIUS = 8;
/** The recover point steps back by this much, this many times at most, while a foe is within {@link SAFE_RADIUS}. */
const RECOVER_STEP = 6;
const RECOVER_MAX_STEPS = 6;
/** Below this lane length the lane direction is degenerate. */
const LANE_MIN_LENGTH = 1e-6;

/** The other team. */
export function otherTeam(team: SideId): SideId {
  return team === 'A' ? 'B' : 'A';
}

/** The living dots of a team. */
export function livingOf(dots: readonly DotView[], team: SideId): DotView[] {
  return dots.filter((d) => d.team === team && d.hp > 0);
}

/** Total health of a set of dots. */
export function strength(dots: readonly DotView[]): number {
  let sum = 0;
  for (const d of dots) sum += d.hp;
  return sum;
}

/**
 * The team's contestable front: the nearest capture point (from its base) it does
 * not own — the point it must take to advance under the sequential lock. `-1` when
 * it already owns every point.
 */
export function frontFor(points: readonly PointView[], team: SideId): number {
  const n = points.length;
  if (team === 'A') {
    for (let k = 0; k < n; k++) if (points[k]!.owner !== 'A') return k;
    return -1;
  }
  for (let k = n - 1; k >= 0; k--) if (points[k]!.owner !== 'B') return k;
  return -1;
}

/**
 * The team's anchor: its first owned point behind the front, walking toward its own
 * base. Under the sequential lock this is the only owned point the enemy can take,
 * so it is both where the team masses and what it defends. Falls back to the base
 * index when nothing behind the front is owned; `-1` when there is no front.
 */
export function anchorFor(points: readonly PointView[], team: SideId, front: number): number {
  if (front < 0) return -1;
  const n = points.length;
  const step = team === 'B' ? 1 : -1;
  for (let k = front + step; k >= 0 && k < n; k += step) {
    if (points[k]!.owner === team) return k;
  }
  return team === 'B' ? n - 1 : 0;
}

/** The dots within `radius` of `centre`. */
export function gatheredOf(dots: readonly DotView[], centre: Vec2, radius: number): DotView[] {
  const radiusSq = radius * radius;
  return dots.filter((d) => distanceSq(d.pos, centre) <= radiusSq);
}

/** Whether any living foe dot lies within `radius` of `centre`. */
export function foeWithin(dots: readonly DotView[], foe: SideId, centre: Vec2, radius: number): boolean {
  const radiusSq = radius * radius;
  for (const d of dots) {
    if (d.team !== foe || d.hp <= 0) continue;
    if (distanceSq(d.pos, centre) <= radiusSq) return true;
  }
  return false;
}

/**
 * The unit direction a team falls back along: the lane (first point to last point),
 * signed toward the team's own base end — A's base is the first point, B's the last.
 * Degenerates to ±x when the lane has no length.
 */
export function retreatDir(points: readonly PointView[], team: SideId): Vec2 {
  const sign = team === 'B' ? 1 : -1;
  const n = points.length;
  if (n < 2) return { x: sign, y: 0 };
  const dx = points[n - 1]!.pos.x - points[0]!.pos.x;
  const dy = points[n - 1]!.pos.y - points[0]!.pos.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < LANE_MIN_LENGTH) return { x: sign, y: 0 };
  return { x: (dx / len) * sign, y: (dy / len) * sign };
}

/**
 * Where the wounded go to heal: {@link RECOVER_DISTANCE} behind `line` along `dir`,
 * stepped further back while any living foe is within {@link SAFE_RADIUS} of it.
 */
export function recoverPoint(dots: readonly DotView[], foe: SideId, line: Vec2, dir: Vec2): Vec2 {
  let p = { x: line.x + dir.x * RECOVER_DISTANCE, y: line.y + dir.y * RECOVER_DISTANCE };
  for (let k = 0; k < RECOVER_MAX_STEPS && foeWithin(dots, foe, p, SAFE_RADIUS); k++) {
    p = { x: p.x + dir.x * RECOVER_STEP, y: p.y + dir.y * RECOVER_STEP };
  }
  return p;
}

/**
 * The foe strength a wave from `from` toward `objective` must beat. Each living foe
 * dot's health is weighted by the largest of three reads: full inside the objective
 * arena, fading linearly to zero at {@link OPPOSITION_FADE_FACTOR} radii past it or at
 * the wave's own approach distance, whichever is farther (a foe as close to the
 * objective as the wave is can reach it just as soon); full anywhere in the band
 * between the two (a foe standing in the way, however far off the lane, can reach
 * either point as fast as the wave can) — the band starts `skip` along the segment so
 * the wave's own arena is not "in the way"; and full within `engage` of `from` (a foe
 * already on the wave).
 */
export function oppositionFor(
  dots: readonly DotView[],
  foe: SideId,
  from: Vec2,
  skip: number,
  objective: PointView,
  engage: number,
): number {
  const dx = objective.pos.x - from.x;
  const dy = objective.pos.y - from.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  const rim = objective.radius;
  const fadeEnd = Math.max(rim * OPPOSITION_FADE_FACTOR, len);
  const engageSq = engage * engage;
  let sum = 0;
  for (const d of dots) {
    if (d.team !== foe || d.hp <= 0) continue;
    const dObj = Math.sqrt(distanceSq(d.pos, objective.pos));
    const fade = dObj <= rim ? 1 : dObj >= fadeEnd ? 0 : (fadeEnd - dObj) / (fadeEnd - rim);
    let w = 0;
    if (len > 0) {
      // Only foes ahead of the wave's start count: those behind it are the garrison's concern.
      const along = ((d.pos.x - from.x) * dx + (d.pos.y - from.y) * dy) / len;
      if (along >= skip) w = along <= len ? 1 : fade;
    } else {
      w = fade;
    }
    if (engage > 0 && distanceSq(d.pos, from) <= engageSq) w = 1;
    sum += d.hp * w;
  }
  return sum;
}

/**
 * The position of the living foe dot nearest `from` among those standing inside
 * `point`'s arena or within `engage` of `from`, or `null` when there is none. Ties
 * break to the lower id.
 */
export function closestFoe(
  dots: readonly DotView[],
  foe: SideId,
  from: Vec2,
  point: PointView,
  engage: number,
): Vec2 | null {
  const arenaSq = point.radius * point.radius;
  const engageSq = engage * engage;
  let best: DotView | null = null;
  let bestSq = Infinity;
  for (const d of dots) {
    if (d.team !== foe || d.hp <= 0) continue;
    const dSq = distanceSq(d.pos, from);
    if (distanceSq(d.pos, point.pos) > arenaSq && (engage <= 0 || dSq > engageSq)) continue;
    if (dSq < bestSq || (dSq === bestSq && best !== null && d.id < best.id)) {
      best = d;
      bestSq = dSq;
    }
  }
  return best === null ? null : { x: best.pos.x, y: best.pos.y };
}

/**
 * Foe strength bearing on `centre`: living foe health weighted by a linear falloff
 * from full at the centre to zero at `reach`.
 */
export function threatNear(dots: readonly DotView[], foe: SideId, centre: Vec2, reach: number): number {
  if (reach <= 0) return 0;
  let sum = 0;
  for (const d of dots) {
    if (d.team !== foe || d.hp <= 0) continue;
    const dist = Math.sqrt(distanceSq(d.pos, centre));
    if (dist >= reach) continue;
    sum += d.hp * (1 - dist / reach);
  }
  return sum;
}

/**
 * The foe strength bearing on `anchor` that a wave leaving it would *not* meet:
 * {@link threatNear} over the foes inside, beside, or behind the anchor, ignoring
 * any past its rim toward `objective` — those stand in the wave's way and are its
 * opposition, so the garrison is never sized to them as well.
 */
export function threatBeside(
  dots: readonly DotView[],
  foe: SideId,
  anchor: PointView,
  objective: Vec2,
  reach: number,
): number {
  const dx = objective.x - anchor.pos.x;
  const dy = objective.y - anchor.pos.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < LANE_MIN_LENGTH) return threatNear(dots, foe, anchor.pos, reach);
  const beside = dots.filter(
    (d) => ((d.pos.x - anchor.pos.x) * dx + (d.pos.y - anchor.pos.y) * dy) / len <= anchor.radius,
  );
  return threatNear(beside, foe, anchor.pos, reach);
}

/**
 * The campaign balance from `me`'s side: the foe's total force over mine, each a
 * team's living health plus every reserve (pool and queued respawns) at full health.
 * Above one the foe can outlast me in an attrition war; below one I can outlast the
 * foe. Infinite when I have nothing left and the foe has; one when neither side has
 * anything. When both sides respawn without limit, only the living count.
 */
export function campaignRatio(view: BoardView, me: SideId): number {
  // With unlimited reinforcements on both sides neither can outlast the other: weigh the living only.
  const endless = !Number.isFinite(view.pool[me] ?? 0) && !Number.isFinite(view.pool[otherTeam(me)] ?? 0);
  const total = (team: SideId): number =>
    strength(livingOf(view.dots, team)) +
    (endless ? 0 : ((view.pool[team] ?? 0) + (view.pendingRespawns[team] ?? 0)) * DEFAULT_DOT_MAX_HP);
  const mine = total(me);
  const theirs = total(otherTeam(me));
  if (mine > 0) return theirs / mine;
  return theirs > 0 ? Infinity : 1;
}

/**
 * The buzzer tie-break as the sim scores it, from `me`'s side: +1 per point I own,
 * −1 per point the foe owns, plus any active capture progress toward its capturer.
 * Positive means I lead.
 */
export function buzzerMetric(points: readonly PointView[], me: SideId): number {
  let score = 0;
  for (const p of points) {
    if (p.owner === me) score += 1;
    else if (p.owner !== null) score -= 1;
    if (p.capturingSide === me) score += p.captureProgress;
    else if (p.capturingSide !== null) score -= p.captureProgress;
  }
  return score;
}

/** Centroid of a set of dots (assumes non-empty). */
export function centroid(dots: readonly DotView[]): Vec2 {
  let cx = 0;
  let cy = 0;
  for (const d of dots) {
    cx += d.pos.x;
    cy += d.pos.y;
  }
  return { x: cx / dots.length, y: cy / dots.length };
}

/**
 * The sign (`+1`/`-1`) of the emptier side of a perpendicular through `point`: sum
 * foe health each side and pick the side with less, so a swing along `sign * perp`
 * heads for the enemy's weaker flank. Ties break to `+perp` (deterministic).
 */
function emptierSideSign(
  point: PointView,
  dots: readonly DotView[],
  foe: SideId,
  perpX: number,
  perpY: number,
): 1 | -1 {
  const considerSq = (point.radius * FLANK_CONSIDER_FACTOR) ** 2;
  let plus = 0;
  let minus = 0;
  for (const d of dots) {
    if (d.team !== foe || d.hp <= 0) continue;
    if (distanceSq(d.pos, point.pos) > considerSq) continue;
    const side = perpX * (d.pos.x - point.pos.x) + perpY * (d.pos.y - point.pos.y);
    if (side > 0) plus += d.hp;
    else if (side < 0) minus += d.hp;
  }
  return plus <= minus ? 1 : -1;
}

/**
 * A lateral waypoint that swings an approach from `center` around the enemy's
 * emptier flank before it converges on `target`. `null` when the approach is
 * degenerate (the group already sits on the point).
 */
export function flankWaypoint(
  center: Vec2,
  target: PointView,
  dots: readonly DotView[],
  foe: SideId,
): Vec2 | null {
  const dx = target.pos.x - center.x;
  const dy = target.pos.y - center.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < FLANK_MIN_APPROACH) return null;
  const perpX = -dy / len;
  const perpY = dx / len;
  const sign = emptierSideSign(target, dots, foe, perpX, perpY);
  const offset = target.radius * FLANK_OFFSET_FACTOR;
  return {
    x: (center.x + target.pos.x) / 2 + perpX * sign * offset,
    y: (center.y + target.pos.y) / 2 + perpY * sign * offset,
  };
}
