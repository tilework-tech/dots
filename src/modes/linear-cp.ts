/**
 * Linear control points — today's linear 3/5-point control game. A side wins by
 * owning every capture point (`reason: 'capture'`); at the round-timer buzzer the
 * furthest-advanced front wins (`reason: 'buzzer'`), an exact tie a draw.
 *
 * The buzzer tiebreak is the one win rule the closed `Condition`/`Effect` vocabulary
 * cannot express (it is an argmax over the capture points with a progress tiebreak),
 * so it lives in {@link linearCpMode.hooks}.`resolveEnd` — a coded escape hatch
 * (spec §1.6) the sim consults on the ruleset's terminal outcome. With the hook wired
 * (via the app build seam, resolved from `modeId`) the shipped 1v1 game resolves
 * entirely through its own snapshotted ruleset; the ruleset alone (no hook) still ends
 * a split-ownership buzzer in a draw.
 */

import { capturePointObjectives, capturePointsOf, frontRunner } from '../core/index';
import type { MapData, Ruleset, Side, Trigger, Tuning } from '../core/index';
import type { ModeDefinition } from './mode';
import { roundTicks, sortedSideIds } from './mode';

export const linearCpMode: ModeDefinition = {
  id: 'linear-cp',
  name: 'Linear Control Points',
  validSideLayouts: [{ sides: 2, perSide: 1 }],
  requiredEntityKinds: ['capturePoint'],
  buildRuleset(sides: readonly Side[], map: MapData, tuning: Tuning): Ruleset {
    const pointCount = capturePointsOf(map).length;
    const winTriggers: Trigger[] = sortedSideIds(sides).map(
      (side): Trigger => ({
        id: `win-${side}`,
        when: 'everyTick',
        conditions: [{ kind: 'countPointsOwnedBy', side, atLeast: pointCount }],
        effects: [{ kind: 'declareVictory', side, reason: 'capture' }],
        once: true,
        enabled: true,
      }),
    );
    return {
      timers: [{ id: 'round', kind: 'round', startTicks: roundTicks(tuning) }],
      triggers: [
        ...winTriggers,
        {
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
    // Upgrade the round-timer buzzer draw (endMatch → winner null) into the
    // furthest-front winner; a decisive capture win passes through untouched.
    resolveEnd: (outcome, reads) =>
      outcome.winner === null ? { winner: frontRunner(reads.capturePoints), reason: 'buzzer' } : outcome,
  },
};
