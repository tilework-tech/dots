/**
 * A capture point: a circular arena teams contest by standing living dots inside
 * it (spec §"First mode — 1v1 Linear 5-Point Control"). Ownership is a latched
 * state that only changes when a capturing team's progress clock reaches 1 — a
 * TF2-style capture clock. While both teams are present the clock freezes; when
 * abandoned, progress decays passively; when the opposing team is alone, progress
 * reverts at the capture rate (count-scaled, faster than passive decay). This
 * module defines the entity and its factory; the per-step clock accumulation,
 * contested freeze, decay/revert, sequential-lock gating, and spawn-anchor
 * wiring live in the simulation step.
 */

import type { EntityBase } from './entities';
import type { SideId } from './matchdef';
import type { Vec2 } from './vec2';

export interface CapturePoint extends EntityBase {
  kind: 'capturePoint';
  /** Center of the point's circular arena. */
  pos: Vec2;
  /** Arena radius; a dot counts as present when its center is inside. */
  radius: number;
  /** The point's owner at match start (null = neutral); data, distinct from the runtime `owner`. */
  startOwner: SideId | null;
  /**
   * Current controller: a side, or `null` while neutral. Ownership is latched —
   * it only changes when a capturing side's progress reaches 1, so a B-owned
   * point stays B-owned while A captures (no neutral intermediate).
   */
  owner: SideId | null;
  /**
   * Which sides may ever capture this point (attack/defend restricts this), or
   * `'all'` for no restriction. Orthogonal to {@link requires} (ordering).
   */
  capturableBy: SideId[] | 'all';
  /**
   * Prerequisite point ids per side (TF2 `team_previouspoint` semantics): empty
   * ⇒ own all preceding points (linear default); the point's own id ⇒ independent
   * (KOTH/domination); explicit ids ⇒ pyramid. Looked up by known side id, never
   * iterated via `Object.keys` (determinism).
   */
  requires: Record<SideId, string[]>;
  /** Once captured, the point can no longer flip (removed from `capturableBy`). */
  lockOnCapture: boolean;
  /** Which side has active capture progress, or `null` when idle. */
  capturingSide: SideId | null;
  /** Capture progress from 0 to 1; at 1 ownership flips to `capturingSide`. */
  captureProgress: number;
}

export interface CreateCapturePointParams {
  /** Map-unique id; defaults to `''` for sim-internal points not addressed by a ruleset. */
  id?: string;
  pos: Vec2;
  /** Arena radius; defaults to `DEFAULT_CAPTURE_RADIUS`. */
  radius?: number;
  /** Starting controller; defaults to `null` (neutral). Seeds both `startOwner` and `owner`. */
  owner?: SideId | null;
  /** Sides that may ever capture; defaults to `'all'`. */
  capturableBy?: SideId[] | 'all';
  /** Prerequisite point ids per side; defaults to `{}` (own all preceding). */
  requires?: Record<SideId, string[]>;
  /** Whether capture locks the point; defaults to `false`. */
  lockOnCapture?: boolean;
}

/** Default arena radius; a placeholder tuning value (the spec's open "arena" dial). */
export const DEFAULT_CAPTURE_RADIUS = 10;

/**
 * Create a capture point. The center is copied so the simulation owns its own
 * state and cannot be mutated through the caller's vector. A fresh point has no
 * active capture (progress 0, no capturing team).
 */
export function createCapturePoint(params: CreateCapturePointParams): CapturePoint {
  const owner = params.owner ?? null;
  return {
    kind: 'capturePoint',
    id: params.id ?? '',
    pos: { x: params.pos.x, y: params.pos.y },
    radius: params.radius ?? DEFAULT_CAPTURE_RADIUS,
    startOwner: owner,
    owner,
    capturableBy: Array.isArray(params.capturableBy)
      ? [...params.capturableBy]
      : (params.capturableBy ?? 'all'),
    requires: cloneRequires(params.requires),
    lockOnCapture: params.lockOnCapture ?? false,
    capturingSide: null,
    captureProgress: 0,
  };
}

/** Deep-copy the per-side prerequisite lists so the point owns its own rule data. */
function cloneRequires(requires?: Record<SideId, string[]>): Record<SideId, string[]> {
  const copy: Record<SideId, string[]> = {};
  if (requires) {
    for (const side of Object.keys(requires).sort()) copy[side] = [...requires[side]!];
  }
  return copy;
}
