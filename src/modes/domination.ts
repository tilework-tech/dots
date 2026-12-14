/**
 * Domination: multi-point control-score accrual. Each tick a side accrues score for
 * every uncontested capture point it owns, so the rate scales with the number of
 * points held (two points ≈ twice the rate). Score pauses on contest / loss and
 * never resets; the first side to the target wins. (Multi-point KOTH, spec R-2.)
 */

import { capturePointObjectives, topScorer } from '../core/index';
import type { MapData, Ruleset, Side, Trigger, Tuning } from '../core/index';
import type { ModeDefinition } from './mode';
import { CONTROL_SCORE_TARGET, controlScoring, roundTicks, sortedSideIds } from './mode';

/** Score needed to win the control race (scales with points held). */
export const DOMINATION_SCORE_TARGET = CONTROL_SCORE_TARGET;

export const dominationMode: ModeDefinition = {
  id: 'domination',
  name: 'Domination',
  validSideLayouts: [{ sides: 2, perSide: 1 }],
  requiredEntityKinds: ['capturePoint'],
  buildRuleset(sides: readonly Side[], _map: MapData, tuning: Tuning): Ruleset {
    return {
      timers: [{ id: 'round', kind: 'round', startTicks: roundTicks(tuning) }],
      scoring: controlScoring(50),
      triggers: [
        ...sortedSideIds(sides).map(
          (side): Trigger => ({
            id: `win-${side}`,
            when: 'everyTick',
            conditions: [{ kind: 'sideScoreAtLeast', side, atLeast: DOMINATION_SCORE_TARGET }],
            effects: [{ kind: 'declareVictory', side }],
            once: true,
            enabled: true,
          }),
        ),
        {
          // The time limit: with reinforcements that never run out, a held or endlessly
          // contested point could otherwise keep the match going for ever.
          id: 'zzz-buzzer',
          when: 'everyTick',
          conditions: [{ kind: 'roundTimerExpired', timerId: 'round' }],
          effects: [{ kind: 'endMatch', reason: 'buzzer' }],
          once: true,
          enabled: true,
        },
      ],
    };
  },
  objectivesFor: capturePointObjectives,
  hooks: {
    // At the buzzer the higher control score wins; an exact tie stays a draw.
    resolveEnd: (outcome, reads) =>
      outcome.winner === null ? { winner: topScorer(reads.scores ?? []), reason: 'buzzer' } : outcome,
  },
};
