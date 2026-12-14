/**
 * A static obstacle: an immovable piece of terrain — scattered cover, or (placed
 * in pairs with a narrow gap) the walls of a choke. Dots cannot overlap an
 * obstacle; the simulation's collision pass pushes any overlapping dot back out to
 * the obstacle's surface. An obstacle's blocking geometry is its
 * {@link Footprint} — a circle or an oriented rectangle — anchored at `pos`, so
 * blocking geometry can match what the player sees rather than approximating every
 * shape as a circle. This module defines the entity and its factory; the per-step
 * push-out lives in the simulation step, and the geometry queries live in
 * `./footprint`.
 */

import type { EntityBase } from './entities';
import type { Vec2 } from './vec2';
import { circleFootprint, cloneFootprint } from './footprint';
import type { Footprint } from './footprint';

export interface Obstacle extends EntityBase {
  kind: 'obstacle';
  /** Render-only catalogue category; absent on legacy maps. */
  appearance?: string;
  /** Anchor: the center of the obstacle's footprint. */
  pos: Vec2;
  /** Blocking geometry a dot is kept clear of (plus its own radius). */
  footprint: Footprint;
  /**
   * Switched off: it neither blocks nor is drawn until a `setObstacles` effect switches
   * it on (a bridge blown, a gate shut). Absent on an obstacle that is on.
   */
  inactive?: true;
  /**
   * A gate the script opens: it blocks from the start, but the map's reachability is
   * judged as if it were open (the ground behind it is reached once it is switched off).
   */
  opens?: true;
}

export interface CreateObstacleParams {
  appearance?: string;
  /** Map-unique id; defaults to `''` for sim-internal obstacles not addressed by a ruleset. */
  id?: string;
  pos: Vec2;
  /**
   * Circle radius, used when no `footprint` is given; defaults to
   * `DEFAULT_OBSTACLE_RADIUS`. Ignored when `footprint` is provided.
   */
  radius?: number;
  /** Explicit blocking geometry; overrides `radius` when present. */
  footprint?: Footprint;
  /** Whether the obstacle starts switched off; defaults to `false`. */
  inactive?: boolean;
  /** Whether the obstacle is a gate the script opens; defaults to `false`. */
  opens?: boolean;
}

/**
 * Default obstacle radius; a placeholder tuning value — cover-sized, between a
 * dot's radius (`1`) and a capture arena's (`8`–`12`). Kept well above a dot's
 * per-step displacement so a dot cannot tunnel through an obstacle in one step.
 */
export const DEFAULT_OBSTACLE_RADIUS = 6;

/**
 * Create an obstacle. The center and footprint are copied so the simulation owns
 * its own state and cannot be mutated through the caller's values. A `footprint`
 * is used verbatim; otherwise a circle of `radius` (default `DEFAULT_OBSTACLE_RADIUS`)
 * is built, so the legacy `{ pos, radius }` form keeps working.
 */
export function createObstacle(params: CreateObstacleParams): Obstacle {
  const footprint =
    params.footprint !== undefined
      ? cloneFootprint(params.footprint)
      : circleFootprint(params.radius ?? DEFAULT_OBSTACLE_RADIUS);
  return {
    kind: 'obstacle',
    id: params.id ?? '',
    pos: { x: params.pos.x, y: params.pos.y },
    footprint,
    ...(params.appearance === undefined ? {} : { appearance: params.appearance }),
    ...(params.inactive === true ? { inactive: true as const } : {}),
    ...(params.opens === true ? { opens: true as const } : {}),
  };
}
