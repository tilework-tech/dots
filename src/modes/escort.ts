/**
 * Escort (Payload): one side escorts a mobile payload along its path to a goal; the
 * defender wins if the round timer expires with the cart short of the goal (TF2
 * Payload attack/defend). The cart is presence-driven — no player order moves it —
 * and advances only while its escorting side stands on it uncontested (the payload
 * sim subsystem). The escorting side is the cart's own `side`; the attacker's win
 * (`payloadAtGoal`) is checked before the defender's timeout, so a cart reaching
 * goal on the round's final tick still wins.
 *
 * Overtime grace (Overwatch Escort semantics): the defender's buzzer win is gated on
 * `not(payloadPushed)`, so when the timer expires while the escorting side still has a
 * dot on the cart the win is suspended — the round runs on until the escort abandons
 * the cart. Presence-based, so a defender body-blocking a frozen (contested) cart
 * cannot steal the buzzer while the attacker is present.
 *
 * Hard overtime cap (spec §6): the presence grace has no upper bound, so a contrived
 * stalemate (an escort parked on the cart the defender cannot attrit) could sustain
 * overtime forever. A `zzz-overtime-cap` trigger — gated only on
 * `timerElapsed(roundTicks + OVERTIME_CAP_TICKS)`, an absolute tick deadline — fires
 * the defender win unconditionally once the bounded overtime elapses, guaranteeing the
 * match terminates. It sorts after both `win-*` and `zzz-defender-timeout`, so the
 * attacker still wins by reaching the goal on the capped tick and the grace still
 * decides an abandoned cart first.
 */

import { payloadObjectives, payloadsOf } from '../core/index';
import type { MapData, Ruleset, Side, SideId, Tuning } from '../core/index';
import type { ModeDefinition } from './mode';
import { overtimeDeadlineTicks, roundTicks, SETUP_TICKS, sortedSideIds } from './mode';

export const escortMode: ModeDefinition = {
  id: 'escort',
  name: 'Escort',
  validSideLayouts: [{ sides: 2, perSide: 1 }],
  requiredEntityKinds: ['payload'],
  objectivesFor: payloadObjectives,
  buildRuleset(sides: readonly Side[], map: MapData, tuning: Tuning): Ruleset {
    const cart = payloadsOf(map)[0];
    const ids = sortedSideIds(sides);
    // The escorting side owns the cart; the defender is the other side.
    const attacker: SideId = cart?.side ?? ids[0]!;
    const defender: SideId = ids.find((id) => id !== attacker) ?? attacker;
    const payloadId = cart?.id ?? '';
    return {
      assault: { kind: 'escort', attacker, roleSpawns: true, autoDelivery: true, setupTicks: SETUP_TICKS,
        barrierX: map.bounds.width / 2, roundTicks: roundTicks(tuning), overtimeTicks: 60 * 60 },
      timers: [{ id: 'round', kind: 'round', startTicks: roundTicks(tuning) }],
      triggers: [
        {
          id: `win-${attacker}`,
          when: 'everyTick',
          conditions: [{ kind: 'payloadAtGoal', payloadId }],
          effects: [{ kind: 'declareVictory', side: attacker }],
          once: true,
          enabled: true,
        },
        {
          id: 'zzz-defender-timeout',
          when: 'everyTick',
          // Overtime grace: at the buzzer the defender only wins if the cart is not
          // being pushed — an escort still on the cart suspends the win until it is
          // abandoned (a contested/frozen cart still counts as pushed). The timer
          // check is first so the presence read is skipped every tick before expiry.
          conditions: [
            { kind: 'roundTimerExpired', timerId: 'round' },
            { kind: 'not', child: { kind: 'payloadPushed', payloadId } },
          ],
          effects: [{ kind: 'declareVictory', side: defender }],
          once: true,
          enabled: true,
        },
        {
          id: 'zzz-overtime-cap',
          when: 'everyTick',
          // Hard overtime cap: the grace above can hold the buzzer open forever in a
          // stalemate; this fires the defender win unconditionally once overtime has
          // run its bounded window (an absolute elapsed-tick deadline), so the match
          // always terminates. Sorts after `win-*` and `zzz-defender-timeout`.
          conditions: [{ kind: 'timerElapsed', ticks: overtimeDeadlineTicks(tuning) }],
          effects: [{ kind: 'declareVictory', side: defender }],
          once: true,
          enabled: true,
        },
      ],
    };
  },
};
