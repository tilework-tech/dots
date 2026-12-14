/**
 * The goals the posture brain staffs each cycle: `attack` the contestable front with
 * the strike wave, `rally` at the anchor with everyone else (the garrison, dots still
 * gathering, and fresh respawns), and `recover` — the wounded pulled out of a fight to
 * heal at a safe point behind their line until they can rejoin. A `Squad` is a goal
 * plus the exact dots driving toward it.
 */

import type { Vec2 } from '../core/vec2';

export type GoalKind = 'attack' | 'rally' | 'recover';

export interface Goal {
  /** Stable role for concurrent positional squads, such as payload crew and screen. */
  role?: string;
  kind: GoalKind;
  /** The capture point this goal targets; `-1` for a `recover` goal, whose target is a computed point. */
  pointIndex: number;
  /** Where the goal's squad converges: the point centre, the foe a closing wave abuts, or the healing spot. */
  target: Vec2;
  /**
   * A readiness read in [0,1]: for `attack`, how far the wave's strength has closed on
   * the launch bar (1 = launched / launchable); for `rally`, how much of the rally's
   * strength the threat bearing on the anchor amounts to; for `recover`, how far the
   * wounded have healed toward rejoining.
   */
  score: number;
}

export interface Squad {
  goal: Goal;
  /** The dots assigned to this goal, in ascending id order. */
  dotIds: number[];
}

/** A stable key identifying a goal across cycles (for re-order suppression). */
export function goalKey(goal: Goal): string {
  return `${goal.kind}:${goal.pointIndex}${goal.role === undefined ? '' : `:${goal.role}`}`;
}
