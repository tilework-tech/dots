/**
 * The AI's decision instrumentation. {@link AiDecisionTrace} is a flat, readonly,
 * JSON-serializable record the controller emits once per evaluated cycle through an
 * optional `onDecision` callback — the posture, the force reads behind it, and every
 * goal with its staffing, so a game's decisions are fully reconstructable from the
 * log. Every field is deterministic (the sim's own clock and exact sums), so a
 * replayed match traces identically. Pure and DOM-free — the app boundary is the one
 * place a trace meets a sink.
 */

import type { SideId } from '../core/matchdef';
import type { Difficulty } from './difficulty';
import type { GoalKind } from './goals';
import type { Posture } from './posture';

/** One goal as the controller scored and staffed it. */
export interface GoalTrace {
  readonly kind: GoalKind;
  readonly pointIndex: number;
  readonly score: number;
  /** How many dots the goal was staffed with this cycle. */
  readonly assigned: number;
}

/** One evaluated decision cycle. */
export interface AiDecisionTrace {
  readonly team: SideId;
  readonly difficulty: Difficulty;
  /** The sim's elapsed match time — the deterministic timestamp. */
  readonly elapsed: number;
  /** The AI's contestable front index, or -1 when it owns every point. */
  readonly front: number;
  /** The AI's anchor index (the owned point it rallies at and defends), or -1. */
  readonly anchor: number;
  readonly posture: Posture;
  /** Living own-team dots this cycle. */
  readonly living: number;
  /** Reinforcement pool remaining. */
  readonly pool: number;
  /** Fighting (not recovering) dots on the strike roster. */
  readonly strike: number;
  /** Strength (health) of the wave in play — launchable while rallying, the strike while striking. */
  readonly wave: number;
  /** The foe strength that wave must beat (while rallying, including any foe in contact with the anchor). */
  readonly opposition: number;
  /** Foe strength bearing on the anchor from inside, beside, or behind it (foes ahead are opposition only). */
  readonly anchorThreat: number;
  /** The campaign ratio (the foe's living strength plus reserves over the AI's), clamped to the band that scales its margins; above one the foe can outlast it. */
  readonly campaign: number;
  /** Whether the AI trails on the buzzer metric. */
  readonly behind: boolean;
  /** Wounded dots pulled out of a fight and healing. */
  readonly recovering: number;
  /** Every goal with its score and staffing. */
  readonly goals: readonly GoalTrace[];
  /** How many move orders the cycle emitted. */
  readonly orders: number;
}

function num(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * Render a trace as one scannable line, e.g.
 * `[ai B/hard t=12.3 front=1 anchor=2 posture=strike live=18 pool=22 strike=12 wave=84 opp=42.5 threat=0 camp=1.2 rec=2] attack#1=1.00(10) rally#2=0.00(6) recover#-1=0.55(2) ord=3`.
 */
export function formatDecisionTrace(trace: AiDecisionTrace): string {
  const goals = trace.goals
    .map((g) => `${g.kind}#${g.pointIndex}=${g.score.toFixed(2)}(${g.assigned})`)
    .join(' ');
  return (
    `[ai ${trace.team}/${trace.difficulty} t=${trace.elapsed.toFixed(1)} ` +
    `front=${trace.front} anchor=${trace.anchor} posture=${trace.posture}${trace.behind ? ' behind' : ''} ` +
    `live=${trace.living} pool=${trace.pool} strike=${trace.strike} ` +
    `wave=${num(trace.wave)} opp=${num(trace.opposition)} threat=${num(trace.anchorThreat)} ` +
    `camp=${num(trace.campaign)} rec=${trace.recovering}] ` +
    `${goals || 'no-goals'} ord=${trace.orders}`
  );
}
