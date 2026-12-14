/**
 * King of the Hill: one central capture point. Each tick a side holding the point
 * uncontested accrues control score; the score pauses while the point is contested
 * (or lost) and never resets. The first side to the target wins. (TF2 KOTH modeled
 * as score accrual, spec §1.5 / R-2 / R-6.)
 */

import { capturePointObjectives, topScorer } from '../core/index';
import type { MapData, Ruleset, Side, Trigger, Tuning } from '../core/index';
import type { ModeDefinition } from './mode';
import { CONTROL_SCORE_TARGET, controlScoring, roundTicks, sortedSideIds } from './mode';

/** Score needed to win — 100 s of uncontested control at 100 a second. */
export const KOTH_SCORE_TARGET = CONTROL_SCORE_TARGET;

export const kothMode: ModeDefinition = {
  id: 'koth',
  name: 'King of the Hill',
  validSideLayouts: [{ sides: 2, perSide: 1 }],
  requiredEntityKinds: ['capturePoint'],
  buildRuleset(sides: readonly Side[], _map: MapData, tuning: Tuning): Ruleset {
    return {
      timers: [{ id: 'round', kind: 'round', startTicks: roundTicks(tuning) }],
      scoring: controlScoring(100),
      triggers: [
        ...sortedSideIds(sides).map(
          (side): Trigger => ({
            id: `win-${side}`,
            when: 'everyTick',
            conditions: [{ kind: 'sideScoreAtLeast', side, atLeast: KOTH_SCORE_TARGET }],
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
