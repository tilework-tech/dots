/**
 * A payload: a mobile objective that advances along a fixed `path` while exactly
 * one eligible side — its own escorting `side` — stands on its head, and freezes
 * whenever it is contested (spec §1.3 / R-5 / §6). Presence driven — no player
 * order moves it. Progress is counted in whole ticks (`progressTicks` = ticks of
 * uncontested escort presence to traverse the whole path), so it is an integer the
 * lockstep sim advances deterministically; the cart's world `pos` is recovered from
 * that integer by interpolating along the polyline.
 *
 * A cart may also **roll back**: when its escorting side is absent (the cart is
 * empty or held only by the enemy) for longer than `rollbackGraceTicks`, the cart
 * recedes toward its start by `rollbackPerTick` progress each tick (the standard
 * Payload rollback; `rollbackPerTick = 0` disables it — the spec §6 "no regress
 * *unless the mode says so*" default). Rollback floors at the last **checkpoint**
 * the cart has reached: `checkpoints` is a list of progress-tick thresholds an
 * escorted-past cart can never recede below, mirroring TF2/Overwatch captured
 * checkpoints (no checkpoints ⇒ floor at the start, `0`). This module defines the
 * entity and its factory; the per-step advance / freeze / rollback logic lives in
 * the simulation step.
 */

import type { EntityBase } from './entities';
import type { SideId } from './matchdef';
import { length, sub } from './vec2';
import type { Vec2 } from './vec2';

export interface Payload extends EntityBase {
  kind: 'payload';
  /** Ordered waypoints from the start (`path[0]`) to the goal (`path[last]`). */
  path: Vec2[];
  /** Ticks of uncontested escort-side presence needed to traverse the whole path. */
  progressTicks: number;
  /** The escorting side — the only side whose lone, uncontested presence advances the cart. */
  side: SideId;
  /** Contact radius: a living dot counts as "on the cart" when within this of `pos`. */
  radius: number;
  /** Progress lost per tick while the cart is rolling back; `0` disables rollback. */
  rollbackPerTick: number;
  /** Ticks the escorting side may be absent before the cart starts rolling back. */
  rollbackGraceTicks: number;
  /** Progress-tick thresholds an escorted-past cart cannot roll back below; sorted ascending, `[]` = none. */
  checkpoints: number[];
  /**
   * Whether escorts keep pace with the cart: as it rolls, each of its side's dots told to
   * stand on it (its destination within `radius` of the cart) has that destination carried
   * along with it, so it walks with the cart instead of being left behind.
   */
  escortsFollow: boolean;
  /** Runtime: whole ticks of progress earned, `0..progressTicks`; at `progressTicks` the cart is at goal. */
  progress: number;
  /** Runtime: the cart's current world position along `path`, derived from `progress`. */
  pos: Vec2;
  /** Runtime: consecutive ticks the escorting side has been absent; resets on its presence. */
  unattendedTicks: number;
}

export interface CreatePayloadParams {
  /** Map-unique id the ruleset references; defaults to `''`. */
  id?: string;
  /** Ordered waypoints from start to goal (at least the two endpoints). */
  path: Vec2[];
  /** Ticks of uncontested escort presence to traverse the whole path. */
  progressTicks: number;
  /** The escorting side. */
  side: SideId;
  /** Contact radius; defaults to `DEFAULT_PAYLOAD_RADIUS`. */
  radius?: number;
  /** Progress lost per tick while rolling back; defaults to `0` (rollback disabled). */
  rollbackPerTick?: number;
  /** Ticks the escort may be absent before rollback starts; defaults to `0`. */
  rollbackGraceTicks?: number;
  /** Progress-tick rollback floors; normalized (integer, in-range, deduped, sorted) by the factory. Defaults to none. */
  checkpoints?: number[];
  /** Escorts keep pace with the cart; defaults to `false`. */
  escortsFollow?: boolean;
}

/**
 * Default cart contact radius; a placeholder tuning value — larger than a dot's
 * radius (`1`) so a small cluster can push together, smaller than a capture arena
 * (`10`). The spec's authored-map format sets it per cart.
 */
export const DEFAULT_PAYLOAD_RADIUS = 4;

/**
 * Create a payload. The path is copied so the simulation owns its own state and
 * cannot be mutated through the caller's vectors. A fresh cart sits at the start of
 * its path with no progress.
 */
export function createPayload(params: CreatePayloadParams): Payload {
  const path = params.path.map((p) => ({ x: p.x, y: p.y }));
  const start = path.length > 0 ? { x: path[0]!.x, y: path[0]!.y } : { x: 0, y: 0 };
  return {
    kind: 'payload',
    id: params.id ?? '',
    path,
    progressTicks: params.progressTicks,
    side: params.side,
    radius: params.radius ?? DEFAULT_PAYLOAD_RADIUS,
    // Rollback config is authored data; force it to a non-negative integer so a
    // fractional rate can never make `progress` non-integer (a lockstep hazard).
    rollbackPerTick: Math.max(0, Math.trunc(params.rollbackPerTick ?? 0)),
    rollbackGraceTicks: Math.max(0, Math.trunc(params.rollbackGraceTicks ?? 0)),
    checkpoints: normalizeCheckpoints(params.checkpoints, params.progressTicks),
    escortsFollow: params.escortsFollow === true,
    progress: 0,
    pos: start,
    unattendedTicks: 0,
  };
}

/**
 * Normalize authored checkpoint thresholds into lockstep-safe data: force each to an
 * integer (`Math.trunc`), drop any outside the open range `(0, progressTicks)` (a
 * checkpoint at `0` is the implicit start floor and one at the goal is inert), then
 * sort ascending (never the lexicographic default `Array.sort`) and drop duplicates.
 * The result is the ascending array `checkpointFloor` scans by index.
 */
function normalizeCheckpoints(raw: number[] | undefined, progressTicks: number): number[] {
  if (raw === undefined) return [];
  const sorted = raw
    .map((c) => Math.trunc(c))
    .filter((c) => c > 0 && c < progressTicks)
    .sort((a, b) => a - b);
  const out: number[] = [];
  for (const c of sorted) if (out[out.length - 1] !== c) out.push(c);
  return out;
}

/**
 * The rollback floor for a cart at `progress`: the highest checkpoint threshold it
 * has reached (`checkpoint <= progress`), or `0` (its start) when none has been
 * reached. `checkpoints` is stored ascending, so the last qualifying entry is the
 * floor. Stateless: the recede clamp keeps `progress` at or above the floor every
 * tick, so `progress` can never fall below a reached checkpoint and this is exactly
 * the last captured one — no latched runtime state is needed. Integer-only, so it is
 * bit-identical across lockstep peers.
 */
export function checkpointFloor(checkpoints: number[], progress: number): number {
  let floor = 0;
  for (const c of checkpoints) {
    if (c <= progress) floor = c;
    else break;
  }
  return floor;
}

/**
 * The world position `fraction` of the way (by arc length) along a polyline, from
 * `path[0]` at `0` to `path[last]` at `1`. The fraction is clamped to `[0, 1]`;
 * segment lengths are summed in fixed order (the only `sqrt` work), so the result
 * is bit-identical across lockstep peers. A degenerate path (empty / single point
 * / zero length) returns its start.
 */
export function payloadPosition(path: Vec2[], fraction: number): Vec2 {
  const f = fraction <= 0 ? 0 : fraction >= 1 ? 1 : fraction;
  if (path.length === 0) return { x: 0, y: 0 };
  const first = path[0]!;
  const last = path[path.length - 1]!;
  // Return the exact endpoints at the extremes so the cart sits precisely on its
  // start / goal (float non-associativity in the arc-length walk could otherwise
  // land a hair past a waypoint).
  if (f <= 0 || path.length === 1) return { x: first.x, y: first.y };
  if (f >= 1) return { x: last.x, y: last.y };

  let total = 0;
  for (let i = 1; i < path.length; i++) total += length(sub(path[i]!, path[i - 1]!));
  if (total === 0) return { x: path[0]!.x, y: path[0]!.y };

  let remaining = f * total;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const seg = length(sub(b, a));
    if (remaining <= seg || i === path.length - 1) {
      const t = seg === 0 ? 0 : remaining / seg;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    remaining -= seg;
  }
  return { x: last.x, y: last.y };
}
