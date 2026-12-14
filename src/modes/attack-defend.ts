/**
 * Attack / Defend: one side attacks, the other defends. The attacker wins by
 * capturing every point (captured points lock via the map's `lockOnCapture`, so
 * the defender cannot take them back); the defender wins if the round timer expires
 * with any point uncaptured (TF2 A/D). The attacker's win is checked before the
 * defender's timeout, so a capture on the final tick still wins.
 */

import { capturePointObjectives, capturePointsOf } from '../core/index';
import type { MapData, Ruleset, Side, SideId, Tuning } from '../core/index';
import type { ModeDefinition } from './mode';
import { roundTicks, SETUP_TICKS, sortedSideIds } from './mode';

/**
 * Resolve attacker/defender from side roles, falling back to ascending id order.
 * Each fallback excludes the side already claimed by the *other* declared role, so
 * a partial spec (only one side names a role) never resolves both to the same side.
 */
function resolveRoles(sides: readonly Side[]): { attacker: SideId; defender: SideId } {
  const ids = sortedSideIds(sides);
  const roleAttacker = sides.find((s) => s.role === 'attacker')?.id;
  const roleDefender = sides.find((s) => s.role === 'defender')?.id;
  const attacker = roleAttacker ?? ids.find((id) => id !== roleDefender) ?? ids[0]!;
  const defender = roleDefender ?? ids.find((id) => id !== attacker) ?? ids[0]!;
  return { attacker, defender };
}

export const attackDefendMode: ModeDefinition = {
  id: 'attack-defend',
  name: 'Attack / Defend',
  validSideLayouts: [{ sides: 2, perSide: 1 }],
  requiredEntityKinds: ['capturePoint'],
  buildRuleset(sides: readonly Side[], map: MapData, tuning: Tuning): Ruleset {
    const { attacker, defender } = resolveRoles(sides);
    const pointCount = capturePointsOf(map).length;
    return {
      assault: { kind: 'attack-defend', roleSpawns: true, attacker, setupTicks: SETUP_TICKS,
        barrierX: map.bounds.width * 0.14, roundTicks: roundTicks(tuning), overtimeTicks: 0 },
      timers: [{ id: 'round', kind: 'round', startTicks: roundTicks(tuning) }],
      triggers: [
        {
          id: `win-${attacker}`,
          when: 'everyTick',
          conditions: [{ kind: 'countPointsOwnedBy', side: attacker, atLeast: pointCount }],
          effects: [{ kind: 'declareVictory', side: attacker }],
          once: true,
          enabled: true,
        },
        {
          id: 'zzz-defender-timeout',
          when: 'everyTick',
          conditions: [{ kind: 'roundTimerExpired', timerId: 'round' }],
          effects: [{ kind: 'declareVictory', side: defender }],
          once: true,
          enabled: true,
        },
      ],
    };
  },
  objectivesFor: capturePointObjectives,
};
