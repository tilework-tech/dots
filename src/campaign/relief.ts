/**
 * The relief finale shared by the campaign's defence missions: when the relief's time comes
 * (`arrives`) it comes on at our edge of the map and holds there, the player's to lead; the
 * camp (until then a point no one can take) is opened to us, and the mission is won when it
 * falls (or when the enemy has nothing left at all), not on the clock. Losses the mission
 * authors (the keep falling, the garrison overrun) still stand until then.
 */

import type { Condition, Effect, Trigger } from '../core/index';
import { ENEMY_SIDE, PLAYER_SIDE } from './scenario';

export interface ReliefFinale {
  /** The finale's trigger ids: `${id}` wins, `${id}-arrives` brings the relief on; pick an id that runs where the mission's old win did. */
  id: string;
  /** When the relief arrives. */
  arrives: Condition[];
  /** The region on our edge of the map the relief comes on at. */
  from: string;
  /** How many come. */
  count: number;
  /** The enemy's camp's capture point. */
  camp: string;
  /** The objective line when the relief arrives. */
  text: string;
  /** The end `reason` the camp's fall declares. */
  reason: string;
  /** The mission's own triggers to switch off when the relief arrives (news that would now be stale). */
  silence?: readonly string[];
  /** Further effects of the relief's arrival (e.g. arming the enemy's answer to it). */
  also?: readonly Effect[];
}

export function reliefFinale(f: ReliefFinale): Trigger[] {
  const effects: Effect[] = [
    ...(f.silence ?? []).map((triggerId): Effect => ({ kind: 'deactivateTrigger', triggerId })),
    { kind: 'activateTrigger', triggerId: f.id },
    ...(f.also ?? []),
    { kind: 'spawnUnits', side: PLAYER_SIDE, regionId: f.from, count: f.count, route: [f.from], free: true },
    { kind: 'setCapturable', pointId: f.camp, sides: [PLAYER_SIDE] },
    { kind: 'setObjective', text: f.text, counter: { kind: 'pointsOwned', side: PLAYER_SIDE, pointIds: [f.camp] } },
  ];
  const base = { when: 'everyTick', once: true, enabled: true } as const;
  return [
    { ...base, id: `${f.id}-arrives`, conditions: f.arrives, effects },
    {
      ...base,
      id: f.id,
      enabled: false,
      conditions: [
        {
          kind: 'or',
          children: [
            { kind: 'pointOwnedBy', pointId: f.camp, side: PLAYER_SIDE },
            { kind: 'forceExhausted', side: ENEMY_SIDE },
          ],
        },
      ],
      effects: [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: f.reason }],
    },
  ];
}
