/**
 * A flag (capture-the-flag): a capturable objective that attaches to the first
 * contacting *enemy* dot (a dot whose `side` differs from the flag's own,
 * deterministic tie-break: lowest dot id), rides that carrier, drops at the
 * carrier's position on carrier death, returns to `home` when a dot of its own
 * side touches the dropped flag or its unattended return timer expires, and scores
 * a capture for the carrier's side when carried into its goal region (spec §1.3 /
 * R-5 / §6). Contact driven — no player order moves it.
 *
 * Like `CapturePoint` / `Obstacle` / `Payload`, the flag lives in its own module
 * because the simulation owns its per-step behavior. This module defines the entity
 * and its factory (and the pure region-containment test the sim scores with); the
 * pickup / carry / drop / return / score logic lives in the simulation step. All
 * runtime state is integer / id / position, so the lockstep advance is
 * deterministic; no wall clock, no float tie-breaks.
 */

import type { EntityBase, Region } from './entities';
import type { SideId } from './matchdef';
import type { Vec2 } from './vec2';

export interface Flag extends EntityBase {
  kind: 'flag';
  /** The flag's base position; a dropped or captured flag resets here. */
  home: Vec2;
  /** The side that owns (defends) the flag; only an *enemy* of this side can carry it. */
  side: SideId;
  /** The region an enemy carrier delivers the flag to in order to score a capture. */
  goalRegionId: string;
  /** Contact radius: a dot counts as touching the flag when within this of `pos`. */
  radius: number;
  /** Ticks a dropped, unattended flag waits before auto-returning to `home`. */
  returnTicks: number;
  /** Runtime: the flag's current world position (rides its carrier while carried). */
  pos: Vec2;
  /** Runtime: dot id carrying the flag, or `null` while it rests at home or lies dropped. */
  carrier: number | null;
  /** Runtime: ticks left before a dropped flag auto-returns; `0` while at home or carried. */
  returnTimer: number;
}

export interface CreateFlagParams {
  /** Map-unique id the ruleset references; defaults to `''`. */
  id?: string;
  /** The flag's base position. */
  home: Vec2;
  /** The side that owns (defends) the flag. */
  side: SideId;
  /** The region an enemy carrier scores it at; defaults to `''`. */
  goalRegionId?: string;
  /** Contact radius; defaults to `DEFAULT_FLAG_RADIUS`. */
  radius?: number;
  /** Auto-return timer length in ticks; defaults to `DEFAULT_FLAG_RETURN_TICKS`. */
  returnTicks?: number;
  /**
   * Seed the flag already dropped in the field at this position (with its return
   * timer running), rather than resting at `home`. Omitted ⇒ the flag starts at
   * home. An authored-scenario / test initial condition, mirroring `createDot`'s
   * optional starting state.
   */
  dropped?: Vec2;
}

/**
 * Default flag contact radius; a placeholder tuning value larger than a dot's
 * radius (`1`) so a small cluster can pick it up together. The authored-map format
 * sets it per flag.
 */
export const DEFAULT_FLAG_RADIUS = 2;

/**
 * Default auto-return timer: 10 seconds at 60 ticks/s — a placeholder tuning value
 * between Quake's 30 s and Overwatch's ~5 s. The authored-map format sets it per flag.
 */
export const DEFAULT_FLAG_RETURN_TICKS = 600;

/**
 * Create a flag. `home` (and the optional `dropped` seed) are copied so the
 * simulation owns its own state. A fresh flag rests at `home` with no carrier;
 * seeding `dropped` starts it loose in the field with its return timer running.
 */
export function createFlag(params: CreateFlagParams): Flag {
  const home = { x: params.home.x, y: params.home.y };
  const returnTicks = params.returnTicks ?? DEFAULT_FLAG_RETURN_TICKS;
  const startDropped = params.dropped !== undefined;
  return {
    kind: 'flag',
    id: params.id ?? '',
    home,
    side: params.side,
    goalRegionId: params.goalRegionId ?? '',
    radius: params.radius ?? DEFAULT_FLAG_RADIUS,
    returnTicks,
    pos: startDropped ? { x: params.dropped!.x, y: params.dropped!.y } : { x: home.x, y: home.y },
    carrier: null,
    returnTimer: startDropped ? returnTicks : 0,
  };
}

/**
 * Whether a world position lies inside a region — a circle (within `radius` of its
 * center) or an axis-aligned rectangle (`pos` is the center; within half-width /
 * half-height). Pure and float-only on the boundary test (never feeds an integer
 * win counter directly), so it stays lockstep-deterministic.
 */
export function pointInRegion(p: Vec2, region: Region): boolean {
  const dx = p.x - region.pos.x;
  const dy = p.y - region.pos.y;
  if (region.shape === 'circle') {
    return dx * dx + dy * dy <= region.radius * region.radius;
  }
  return Math.abs(dx) <= region.width / 2 && Math.abs(dy) <= region.height / 2;
}
