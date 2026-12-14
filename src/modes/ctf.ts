/**
 * Capture the Flag: each side carries the enemy flag into its own base region; the
 * first side to reach the capture target wins. The flag is contact-driven — no
 * player order moves it (the flag sim subsystem handles pickup / carry / drop /
 * return / score). The win is score-based (a `sideFlagCaptures → declareVictory`
 * trigger per side, mirroring koth's `win-<side>` structure, spec §1.5 / R-5).
 *
 * An anti-stalemate **round timer** backstops it (spec §6): if the buzzer expires
 * with neither side at the target, the side with the most flag captures wins, an
 * exact tie a draw. That argmax over two sides' integer tallies is the one win rule
 * the closed `Condition`/`Effect` vocabulary cannot express, so — exactly like
 * linear-cp's furthest-front buzzer — it lives in {@link ctfMode.hooks}.`resolveEnd`,
 * a coded escape hatch (spec §1.6) the sim consults on the ruleset's terminal
 * outcome. The `zzz-buzzer` id sorts after every `win-<side>` id, so a decisive
 * capture on the exact expiry tick still wins by capture.
 *
 * A **don't-end-mid-carry overtime grace** gates that buzzer: it is suspended while
 * any flag is actively carried (an `anyFlagCarried` presence read AND'd, negated,
 * onto the trigger behind `roundTimerExpired`), so a carry in transit toward a base
 * cannot be cut short by the clock; it fires once no flag is carried. The CTF
 * counterpart of escort's `not(payloadPushed)` overtime grace; it terminates by
 * carrier attrition (a carrier must stay alive on the field).
 *
 * A **hard overtime cap** backstops that grace (spec §6): a carrier held alive on the
 * field could sustain overtime forever, so a `zzz-overtime-cap` trigger — gated only
 * on `timerElapsed(roundTicks + OVERTIME_CAP_TICKS)`, an absolute tick deadline —
 * ends the match unconditionally once the bounded overtime elapses, guaranteeing
 * termination. It reuses the same `endMatch('buzzer')` effect (so `resolveEnd` upgrades
 * it to the most-captures leader, an exact tie a draw) and sorts after every
 * `win-<side>` and `zzz-buzzer`, so a decisive capture on the capped tick still wins.
 */

import { ctfObjectives, mostFlagCaptures } from '../core/index';
import type { MapData, Ruleset, Side, Trigger, Tuning } from '../core/index';
import type { ModeDefinition } from './mode';
import { overtimeDeadlineTicks, roundTicks, sortedSideIds } from './mode';

/** Captures needed to win — the TF2 / Overwatch arcade default of 3. */
export const CTF_CAPTURE_TARGET = 3;

export const ctfMode: ModeDefinition = {
  id: 'ctf',
  name: 'Capture the Flag',
  validSideLayouts: [{ sides: 2, perSide: 1 }],
  requiredEntityKinds: ['flag', 'region'],
  objectivesFor: ctfObjectives,
  buildRuleset(sides: readonly Side[], _map: MapData, tuning: Tuning): Ruleset {
    const winTriggers: Trigger[] = sortedSideIds(sides).map(
      (side): Trigger => ({
        id: `win-${side}`,
        when: 'everyTick',
        conditions: [{ kind: 'sideFlagCaptures', side, atLeast: CTF_CAPTURE_TARGET }],
        effects: [{ kind: 'declareVictory', side }],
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
          conditions: [
            { kind: 'roundTimerExpired', timerId: 'round' },
            // Don't-end-mid-carry overtime grace: suspend the buzzer while a flag is
            // being carried (a carry in transit could still tie or decide the match);
            // it fires once no flag is carried. `roundTimerExpired` stays first so the
            // presence read is short-circuited off until the buzzer.
            { kind: 'not', child: { kind: 'anyFlagCarried' } },
          ],
          effects: [{ kind: 'endMatch', reason: 'buzzer' }],
          once: true,
          enabled: true,
        },
        {
          id: 'zzz-overtime-cap',
          when: 'everyTick',
          // Hard overtime cap: the grace above can hold the buzzer open forever while a
          // flag is carried; this ends the match unconditionally once overtime has run
          // its bounded window (an absolute elapsed-tick deadline). Same `endMatch`
          // buzzer → `resolveEnd` picks the most-captures leader. Sorts after every
          // `win-<side>` and `zzz-buzzer`.
          conditions: [{ kind: 'timerElapsed', ticks: overtimeDeadlineTicks(tuning) }],
          effects: [{ kind: 'endMatch', reason: 'buzzer' }],
          once: true,
          enabled: true,
        },
      ],
    };
  },
  hooks: {
    // Upgrade the round-timer buzzer draw (endMatch → winner null) into the side with
    // the most flag captures; an exact tie stays a draw, and a decisive capture win
    // passes through untouched.
    resolveEnd: (outcome, reads) =>
      outcome.winner === null ? { winner: mostFlagCaptures(reads.flagCaptures), reason: 'buzzer' } : outcome,
  },
};
