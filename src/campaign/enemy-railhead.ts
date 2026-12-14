/**
 * Act 3, mission 10 — Enemy Railhead (capture and hold; the decisive battle). Into enemy
 * ground: the rail town that has fed the enemy's advance. The goods yard and the railhead
 * lie in a rail corridor between an embankment and a line of goods sheds; the player forms
 * up on the approach west of the town and comes into the yard three ways — the track
 * throat under the signal box, the town's high street and the underpass, or the coal quay
 * and the south gate — each held by a picket. Both the goods yard and the railhead can be
 * taken from the start. A train unloads fresh troops at the platform every `TRAIN_EVERY`
 * seconds, each bigger than the last (`TRAINS`), and they march onto the railhead. The
 * barracks turns a reserve company out every `RESERVE_EVERY` seconds, sent to whichever of
 * the two holds fewer of ours, so a body that sits on one loses the other. Companies of
 * ours come up the line from the west (`DRIPS`). When the armoured train comes in
 * (`ARMOURED_AT`, a clock on the objective line) both must be ours, or it is lost; if they
 * are, its company comes in hunting at the railhead and a barracks sortie goes for the
 * weaker of the two, and both must be held `HOLD` seconds more (a clock that runs only while
 * both are ours) with our vanguard coming up to the yard; that wins. The hold not finished by
 * the end of the day (`timeLimit`) fails.
 */

import enemyRailheadMap from '../../maps/campaign/enemy-railhead.json';
import { parseMapData } from '../core/index';
import type { Condition, Effect, ObjectiveCounter, Trigger } from '../core/index';
import { everySeconds } from './cadence';
import { chatter, order } from './dialogue';
import { ENEMY_SIDE, PLAYER_SIDE } from './scenario';
import type { Scenario } from './scenario';

/** The trains before the armoured one: the first, the seconds between them, and each one's size. */
const TRAIN_FIRST = 15;
const TRAIN_EVERY = 15;
const TRAINS: readonly number[] = [3, 4, 4, 6, 7];
/** How near a foe must come for an unloading train's troops to turn on him on their way to the railhead. */
const TRAIN_REACH = 14;
/** The armoured train's arrival, by seconds since the start, and the company it brings. */
const ARMOURED_AT = 90;
const ARMOURED = 6;
/** The barracks sortie that comes out with the armoured train, onto whichever point holds fewer of ours. */
const SORTIE = 6;
/** Seconds both must then be held, and the day's end, by seconds since the start. */
const HOLD = 30;
const DAY = 170;
/** The barracks reserve: the first company, the seconds between them, and their sizes. */
const RESERVE_FIRST = 25;
const RESERVE_EVERY = 15;
const RESERVES: readonly number[] = [2, 2, 2, 2, 2, 2, 2, 2, 2, 2];
const RESERVE_REACH = 14;
/** Companies of ours up the line from the west, by seconds since the start, and our vanguard when the armoured train is in. */
const DRIPS: readonly { at: number; count: number }[] = [
  { at: 30, count: 22 },
  { at: 60, count: 22 },
];
const VANGUARD = 24;
/** Seconds a company of ours takes to walk the race from the west edge to the approach (the vanguard is fired that long before it is due). */
const RACE_WALK = 12;
/** The companies up the line are fired this long before their `at`: the walk, and a few seconds more so they are standing at the approach before the line needs them. */
const DRIP_LEAD = RACE_WALK + 6;

const parsed = parseMapData(JSON.stringify(enemyRailheadMap));
if (!parsed.ok) throw new Error(`Invalid Enemy Railhead map: ${parsed.reason}`);

function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

const ours = (pointId: string): Condition => ({ kind: 'pointOwnedBy', pointId, side: PLAYER_SIDE });
const BOTH: Condition = { kind: 'and', children: [ours('goods-yard'), ours('railhead')] };
const POINTS: ObjectiveCounter = { kind: 'pointsOwned', side: PLAYER_SIDE, pointIds: ['goods-yard', 'railhead'] };
const ARMOURED_CLOCK: ObjectiveCounter = { kind: 'timer', timerId: 'armoured', label: 'armoured train', at: { pointId: 'railhead' } };
const HOLD_CLOCK: ObjectiveCounter = { kind: 'timer', timerId: 'hold', label: 'held', at: { pointId: 'goods-yard' } };
const race = (text: string): Extract<Effect, { kind: 'setObjective' }> => ({ kind: 'setObjective', text, counter: ARMOURED_CLOCK, also: [POINTS] });
const holding = (text: string): Extract<Effect, { kind: 'setObjective' }> => ({ kind: 'setObjective', text, counter: HOLD_CLOCK });

/** A barracks reserve company, sent to whichever of the goods yard and the railhead holds fewer of ours. */
const reserve = (count: number): Effect => ({
  kind: 'spawnUnits',
  side: ENEMY_SIDE,
  regionId: 'barracks',
  emerge: 'barracks',
  count,
  engage: RESERVE_REACH,
  routeOptions: [
    { watch: 'yard-watch', route: ['underpass', 'goods-yard-area'] },
    { watch: 'railhead-watch', route: ['level-crossing', 'railhead-yard'] },
  ],
});

export const enemyRailheadScenario: Scenario = {
  id: 'enemy-railhead',
  name: 'Enemy Railhead',
  briefing:
    'General Ruhn makes his last stand at the rail town that has fed every attack since the outpost. Captain ' +
    "Maren's company must take the goods yard and the railhead beyond it while every train brings him more men, " +
    "and hold both when his armoured train comes in. Marshal Hale is sending companies up the line behind you.",
  manoeuvre: true,
  pace: true,
  arrivals: true,
  timeLimit: DAY,
  forces: {
    [PLAYER_SIDE]: { armySize: 38, reinforcementPool: 0 },
    // The trains and the reserve are the enemy's only reinforcements: no respawn pool.
    [ENEMY_SIDE]: { armySize: 0, reinforcementPool: 0 },
  },
  map: parsed.map,
  // Triggers run in id order each tick: the objective, trains, reserve and our companies
  // (`a-*`), then the armoured train found both points ours (`b-armoured`) before the loss it
  // would otherwise be (`d-reinforced`), the hold (`c-*`, `e-held`), and the other losses.
  guardAlert: false,
  ruleset: {
    // `line` paces the trains drawn on the map (it runs from the start and never runs out);
    // `armoured` counts to the armoured train and paces its drawing (it stops there, so the
    // train stands); `hold` counts the railhead held after it, stopped until then.
    timers: [
      { id: 'line', kind: 'clock', startTicks: 600 * 60 },
      { id: 'armoured', kind: 'clock', startTicks: ARMOURED_AT * 60 },
      { id: 'hold', kind: 'clock', startTicks: HOLD * 60 },
    ],
    triggers: [
      trigger('a-brief', {
        effects: [
          { kind: 'stopTimer', timerId: 'hold' },
          ...order([
            ['maren', 'This is Ruhn\'s last stand. Take the goods yard and the railhead beyond it.'],
            ['maren', 'Both must be ours when his armoured train comes in, or he is reinforced and we lose.'],
            ['maren', `Then hold both for ${HOLD} seconds before dusk. Even one soldier left standing can do it.`],
          ], race('Hold the yard and railhead when the armoured train arrives.'), { target: { pointId: 'goods-yard' }, pause: true }),
        ],
      }),
      ...everySeconds(TRAIN_FIRST, TRAIN_EVERY, TRAINS.length, (i) => [
        { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'platform', emerge: 'platform', count: TRAINS[i]!, route: ['railhead-yard'], engage: TRAIN_REACH },
        ...(i === 0 ? [chatter(['maren', 'A train is in. Every one brings him more men for the railhead.'])] : []),
        ...(i === TRAINS.length - 1 ? [chatter(['maren', 'That was the last train. The armoured one is next. Both must be ours.'])] : []),
        race(i === TRAINS.length - 1 ? 'The last supply train has arrived. The armoured train is next.' : `The train brought ${TRAINS[i]} enemy troops. Capture both sites before the armoured train arrives.`),
      ]),
      ...everySeconds(RESERVE_FIRST, RESERVE_EVERY, RESERVES.length, (i) => [
        reserve(RESERVES[i]!),
        ...(i === 0 ? [chatter(['maren', 'Their barracks is turning out. Hold on to both.'])] : []),
      ]),
      ...DRIPS.map((drip, i) =>
        trigger(`a-drip-${i + 1}`, {
          conditions: [{ kind: 'timerElapsed', ticks: (drip.at - DRIP_LEAD) * 60 }],
          effects: [{ kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'approach', enter: 'army-road', count: drip.count, route: ['track-throat'], free: true, holdSeconds: 10 }],
        }),
      ),
      // Hale's word on each company comes as it reaches the approach.
      ...DRIPS.map((drip, i) =>
        trigger(`a-drip-${i + 1}-news`, {
          conditions: [{ kind: 'timerElapsed', ticks: drip.at * 60 }],
          effects: [chatter(['hale', i === 0 ? 'Maren, your reinforcements are here.' : 'That’s the last company I can spare.'])],
        }),
      ),
      // The armoured train comes in to find both ours: its company comes in hunting, the barracks sorties, and the hold begins.
      trigger('b-armoured', {
        conditions: [{ kind: 'roundTimerExpired', timerId: 'armoured' }, BOTH],
        effects: [
          { kind: 'deactivateTrigger', triggerId: 'd-reinforced' },
          { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'south-platform', emerge: 'south-platform', count: ARMOURED, route: ['railhead-yard'], hunt: true },
          reserve(SORTIE),
          { kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'approach', enter: 'army-road', count: VANGUARD, route: ['goods-yard-area'], free: true, holdSeconds: 10 },
          { kind: 'startTimer', timerId: 'hold' },
          { kind: 'activateTrigger', triggerId: 'c-hold-lost' },
          ...order([
            ['maren', `The armoured train is in. Hold the goods yard and the railhead, both of them, for ${HOLD} seconds.`],
            ['hale', 'My vanguard is coming up to the goods yard.'],
          ], holding('The armoured train has arrived. Keep control of the goods yard and the railhead.'), { target: { pointId: 'railhead' } }),
          chatter(['ruhn', 'Everything we have left. Throw them off my railhead.']),
        ],
      }),
      // The hold clock runs only while both are ours.
      trigger('c-hold-lost', {
        enabled: false,
        once: false,
        conditions: [{ kind: 'not', child: BOTH }],
        effects: [
          { kind: 'stopTimer', timerId: 'hold' },
          { kind: 'deactivateTrigger', triggerId: 'c-hold-lost' },
          { kind: 'activateTrigger', triggerId: 'c-hold-back' },
          chatter(['maren', 'They have taken one back. Retake it, or our hold stops.']),
          holding('You lost one site. Recapture it to resume the timer.'),
        ],
      }),
      trigger('c-hold-back', {
        enabled: false,
        once: false,
        conditions: [BOTH],
        effects: [
          { kind: 'startTimer', timerId: 'hold' },
          { kind: 'deactivateTrigger', triggerId: 'c-hold-back' },
          { kind: 'activateTrigger', triggerId: 'c-hold-lost' },
          holding('You control both sites again. Hold them until the timer runs out.'),
        ],
      }),
      // The threat changes: the armoured train close with the two not both ours, then dusk near.
      trigger('c-armoured-near', {
        conditions: [{ kind: 'roundTimerAtMost', timerId: 'armoured', ticks: 15 * 60 }, { kind: 'not', child: { kind: 'roundTimerExpired', timerId: 'armoured' } }, { kind: 'not', child: BOTH }],
        effects: [chatter(['maren', 'The armoured train is close. Both must be ours when it comes in.'])],
      }),
      trigger('c-dusk-near', {
        conditions: [{ kind: 'timerElapsed', ticks: (DAY - 30) * 60 }],
        effects: [chatter(['maren', 'We’ve got half a minute left. Hold both, or the day is his.'])],
      }),
      trigger('d-reinforced', {
        conditions: [{ kind: 'roundTimerExpired', timerId: 'armoured' }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'reinforced' }],
      }),
      trigger('e-held', {
        conditions: [{ kind: 'roundTimerExpired', timerId: 'hold' }],
        effects: [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: 'railheadHeld' }],
      }),
      trigger('f-overrun', {
        conditions: [{ kind: 'forceExhausted', side: PLAYER_SIDE }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'overrun' }],
      }),
      trigger('g-day', {
        conditions: [{ kind: 'timerElapsed', ticks: DAY * 60 }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'dusk' }],
      }),
    ],
    hud: {
      // A company is marked from the moment it is fired until it has stood ten seconds at the approach.
      reserveMarkers: [...DRIPS.map(d => d.at - DRIP_LEAD), ARMOURED_AT].map(at => ({ regionId: 'approach', fromSeconds: at, untilSeconds: at + RACE_WALK + 10 })),
      outcomes: {
        railheadHeld: 'You held both the goods yard and the railhead.',
        dusk: 'You ran out of daylight before you could hold both sites long enough.',
        overrun: 'Maren lost her entire force.',
        reinforced: 'You needed to hold both sites when the armoured train arrived.',
      },
    },
  },
};
