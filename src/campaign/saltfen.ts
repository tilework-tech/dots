/**
 * Act 2 — Saltfen (capture and hold under fire). A salt marsh on the coast where the enemy has
 * dug a battery of three guns into an island; they are battering Kingsgate's wall ahead of Ruhn's
 * siege (the next mission). The player forms up on the sea dyke and crosses the marsh by any of
 * three ways — the fishers' hamlet onto the north gun, the main causeway onto the middle one, the
 * reed wade onto the south one — so the natural plan is three companies on three fronts.
 *
 * Every gun still theirs fires a volley every `SHELL_EVERY` seconds: one hit on Kingsgate's wall
 * (the "wall hits" tally, on the line from the start; `WALL_HITS` lose) and a warned bombardment
 * of the most crowded stretch of the marsh. So the clock is the guns themselves: every gun taken
 * slows it, an idle force loses in about 80 s, and crossing in one blob is punished.
 *
 * A second company comes up the road to the dyke at `RELIEF_AT` s (sooner if a gun falls first).
 * The first time each gun falls it draws a column of its own out of the camp, which digs in on
 * it; once any gun is ours, two hunting columns come out every `RETAKE_EVERY` seconds by two of
 * the three ways. With all three held the hold clock runs (and stops while any is theirs); holding
 * it to the end silences the battery and wins on the spot — no march on their camp.
 */

import saltfenMap from '../../maps/campaign/saltfen.json';
import { parseMapData } from '../core/index';
import type { Condition, Effect, ObjectiveCounter, Trigger } from '../core/index';
import { ENEMY_SIDE, PLAYER_SIDE } from './scenario';
import type { Scenario } from './scenario';
import { everySeconds } from './cadence';
import { chatter, order } from './dialogue';

/** Seconds all three guns must be held (in total) to silence the battery. */
const HOLD_SECONDS = 30;
/** Blows on Kingsgate's wall that bring it down: every volley from a gun still theirs is one. */
const WALL_HITS = 18;
/** A backstop the wall tally always reaches first. */
const TIME_LIMIT = 300;
/** The second company, which marches in from the west edge to the dyke when the first gun falls, or at `RELIEF_AT` s. */
const RELIEF = 20;
const RELIEF_AT = 14;
/** Each gun still theirs shells the most crowded stretch of the marsh: from when, how often, how many volleys, and how hard. */
const SHELL_AT = 5;
const SHELL_EVERY = 15;
const SHELL_VOLLEYS = Math.ceil((TIME_LIMIT - SHELL_AT) / SHELL_EVERY);
const SHELL_DPS = 0.2;
const SHELL_WARN = 3;
const SHELL_FOR = 6;
const MARSH = ['dyke', 'north-causeway', 'hamlet', 'hamlet-causeway', 'main-causeway', 'reeds'];
/** Once a gun is ours, two hunting columns come out of the camp every `RETAKE_EVERY` seconds by two of the three ways. */
const RETAKE_AT = 20;
const RETAKE_EVERY = 19;
const RETAKES = Math.ceil((TIME_LIMIT - RETAKE_AT) / RETAKE_EVERY);
const RETAKE = 3;

type Gun = 'gun-north' | 'gun-mid' | 'gun-south';
const GUNS: readonly Gun[] = ['gun-north', 'gun-mid', 'gun-south'];

type Way = 'fishers' | 'main' | 'wade';

/** Every column comes up the road from beyond the south edge and out of the camp's gate; then its way over the marsh onto its gun. */
const CAMP_ROAD = 'camp-road';
const WAYS: Record<Way, { route: string[] }> = {
  fishers: { route: ['camp-gate', 'dyke', 'north-causeway', 'hamlet', 'hamlet-causeway', 'north-pit'] },
  main: { route: ['camp-gate', 'dyke', 'main-causeway', 'mid-pit'] },
  wade: { route: ['camp-gate', 'reeds', 'south-pit'] },
};

/** The column each gun draws when it falls, and how the line names the gun. */
const COUNTER: Record<Gun, { by: Way; count: number; name: string }> = {
  'gun-north': { by: 'fishers', count: 5, name: 'the north gun' },
  'gun-mid': { by: 'main', count: 5, name: 'the middle gun' },
  'gun-south': { by: 'wade', count: 5, name: 'the south gun' },
};

const parsed = parseMapData(JSON.stringify(saltfenMap));
if (!parsed.ok) throw new Error(`Invalid Saltfen map: ${parsed.reason}`);

function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

const held = (gun: Gun): Condition => ({ kind: 'pointOwnedBy', pointId: gun, side: PLAYER_SIDE });
const ALL_HELD: Condition = { kind: 'and', children: GUNS.map(held) };
const WALL_COUNTER: ObjectiveCounter = { kind: 'evacuated', side: ENEMY_SIDE, role: 'civilian', target: WALL_HITS, label: 'wall hits', at: { pointId: 'gun-mid' } };
const GUNS_COUNTER: ObjectiveCounter = { kind: 'pointsOwned', side: PLAYER_SIDE, pointIds: [...GUNS] };
/** Blows on the wall so far, tallied as enemy dots taken off the field in the tally corner. */
const wallHitsAtLeast = (n: number): Condition => ({ kind: 'evacuatedAtLeast', side: ENEMY_SIDE, atLeast: n, role: 'civilian' });
/** Count one blow: a dot comes on in the tally corner and is taken off again in the same tick. */
const tallyHit: Effect[] = [
  { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'wall-tally', count: 1, role: 'civilian' },
  { kind: 'evacuate', side: ENEMY_SIDE, regionId: 'wall-tally', role: 'civilian' },
];
const HOLD_COUNTER: ObjectiveCounter = { kind: 'timer', timerId: 'hold', at: { pointId: 'gun-mid' } };

function spawn(by: Way, count: number): Effect {
  return { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: CAMP_ROAD, count, route: WAYS[by].route, hunt: true };
}

function dig(by: Way, count: number): Effect {
  return { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: CAMP_ROAD, count, route: WAYS[by].route, guard: 13 };
}

const ROTATION: readonly [Way, Way][] = [['main', 'wade'], ['fishers', 'main'], ['wade', 'fishers']];
const anyHeld: Condition = { kind: 'or', children: GUNS.map(held) };
const holdDone: Condition = { kind: 'roundTimerExpired', timerId: 'hold' };

export const saltfenScenario: Scenario = {
  id: 'saltfen',
  name: 'Saltfen',
  briefing:
    'Tam’s stolen plans show where Ruhn keeps the guns shelling Kingsgate. ' +
    'Brand is still on that wall. Lieutenant Maren has to silence all three guns. ' +
    `Each volley from a gun still theirs hits the wall, and ${WALL_HITS} hits bring it down. ` +
    'They shell wherever the company bunches up. Each gun taken draws a column. Hold all three. The hold stops while any is theirs.',
  manoeuvre: true,
  pace: true,
  arrivals: true,
  timeLimit: TIME_LIMIT,
  forces: {
    [PLAYER_SIDE]: { armySize: 44, reinforcementPool: 0 },
    [ENEMY_SIDE]: { armySize: 0, reinforcementPool: 0 },
  },
  map: parsed.map,
  // Triggers run in id order each tick: the script and the hold clock (`a-*`, `b-*`),
  // then the shelling (`cadence-*`), the win (`c-*`), then the losses (`d-*`, `e-*`). A column's news (`a-x-*`)
  // sorts after the hold's line and the waves', so the column out for the last gun to fall (or one
  // won back) has its gun named on the hold line. The hold clock runs only while all three guns are the
  // player's, so its running out is the whole hold.
  ruleset: {
    // `hold` is a `clock`, started and stopped as the guns change hands.
    timers: [{ id: 'hold', kind: 'clock', startTicks: HOLD_SECONDS * 60 }],
    triggers: [
      trigger('a-brief', {
        effects: [...order([
          ['maren', `Every volley from a gun still theirs hits the wall. Take and hold all three guns for ${HOLD_SECONDS} seconds.`],
          ['maren', `At ${WALL_HITS} hits, Kingsgate’s wall falls. Don’t lose the whole company.`],
        ], { kind: 'setObjective', text: 'Silence the guns. Hold all three for 30 seconds.', counter: GUNS_COUNTER, also: [WALL_COUNTER] }, { target: { pointId: 'gun-mid' }, pause: true }),
          chatter(['maren', 'They’re shelling our biggest groups.'])],
      }),
      // Every time a gun falls it draws a column out of the camp, its gun named on the line; the counter re-arms once the gun is lost.
      ...GUNS.flatMap((gun) => [
        trigger(`a-counter-${gun}`, {
          once: false,
          conditions: [held(gun)],
          effects: [
            dig(COUNTER[gun].by, COUNTER[gun].count),
            { kind: 'activateTrigger', triggerId: `a-x-news-${gun}` },
            { kind: 'activateTrigger', triggerId: `a-x-news-hold-${gun}` },
            { kind: 'deactivateTrigger', triggerId: `a-counter-${gun}` },
          ],
        }),
        // The column's news: on the guns line while guns are still to take, on the hold line once this gun completes the three.
        ...([false, true] as const).map((hold) =>
          trigger(hold ? `a-x-news-hold-${gun}` : `a-x-news-${gun}`, {
            once: false,
            enabled: false,
            conditions: [hold ? ALL_HELD : { kind: 'not', child: ALL_HELD }],
            effects: [
              chatter(['maren', `A column is coming for ${COUNTER[gun].name}. Lose it, and it fires on the wall again.`]),
              {
                kind: 'setObjective',
                text: `${hold ? 'Hold' : 'Silence'} the guns. They’re after ${COUNTER[gun].name}.`,
                counter: hold ? HOLD_COUNTER : GUNS_COUNTER,
                also: [WALL_COUNTER],
              },
              { kind: 'deactivateTrigger', triggerId: `a-x-news-${gun}` },
              { kind: 'deactivateTrigger', triggerId: `a-x-news-hold-${gun}` },
            ],
          }),
        ),
      ]),
      // All three held (again): the hold line, so a gun won back mid-hold does not leave the
      // guns line up while the clock runs. The column out for the gun that completed them names itself on it.
      trigger('a-hold-line', {
        once: false,
        conditions: [ALL_HELD],
        effects: [
          ...order([['maren', 'All three guns are ours. Hold them until the battery is silenced.']],
            { kind: 'setObjective', text: 'Hold the guns until the timer runs out.', counter: HOLD_COUNTER, also: [WALL_COUNTER] }),
          ...GUNS.map((gun): Effect => ({ kind: 'activateTrigger', triggerId: `a-paused-${gun}` })),
          { kind: 'deactivateTrigger', triggerId: 'a-hold-line' },
          { kind: 'activateTrigger', triggerId: 'a-hold-rearm' },
        ],
      }),
      trigger('a-hold-rearm', {
        once: false,
        enabled: false,
        conditions: [{ kind: 'not', child: ALL_HELD }],
        effects: [
          { kind: 'activateTrigger', triggerId: 'a-hold-line' },
          { kind: 'deactivateTrigger', triggerId: 'a-hold-rearm' },
        ],
      }),
      // Once the hold has begun, a gun theirs again pauses it, and the line names the gun until it is won back.
      ...GUNS.flatMap((gun) => [
        trigger(`a-paused-${gun}`, {
          once: false,
          enabled: false,
          conditions: [{ kind: 'not', child: held(gun) }],
          effects: [
            ...order([['maren', `They have ${COUNTER[gun].name} back, and it fires on the wall again.`]],
              { kind: 'setObjective', text: `Retake ${COUNTER[gun].name}. The timer only runs while you hold all three.`, counter: GUNS_COUNTER, also: [HOLD_COUNTER, WALL_COUNTER] },
              { target: { pointId: gun } }),
            { kind: 'deactivateTrigger', triggerId: `a-paused-${gun}` },
            { kind: 'activateTrigger', triggerId: `a-paused-rearm-${gun}` },
          ],
        }),
        trigger(`a-paused-rearm-${gun}`, {
          once: false,
          enabled: false,
          conditions: [held(gun)],
          effects: [
            { kind: 'activateTrigger', triggerId: `a-paused-${gun}` },
            { kind: 'deactivateTrigger', triggerId: `a-paused-rearm-${gun}` },
            // Another gun still theirs is named on the line again.
            ...GUNS.filter((other) => other !== gun).flatMap((other): Effect[] => [
              { kind: 'deactivateTrigger', triggerId: `a-paused-rearm-${other}` },
              { kind: 'activateTrigger', triggerId: `a-paused-${other}` },
            ]),
          ],
        }),
      ]),
      trigger('a-relief', {
        conditions: [{ kind: 'or', children: [anyHeld, { kind: 'timerElapsed', ticks: RELIEF_AT * 60 }] }],
        effects: [
          { kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'relief-road', count: RELIEF, route: ['dyke'], free: true },
          ...order([['maren', `The second company is coming up to the dyke: ${RELIEF} more for the guns.`]],
            { kind: 'setObjective', text: 'Your second company is approaching the dyke. Send it to the island.', counter: GUNS_COUNTER, also: [WALL_COUNTER] },
            { target: { regionId: 'dyke' } }),
        ],
      }),
      // Once a gun is ours, two columns hunt out of the camp every few seconds by two of the ways, until the hold is done.
      ...Array.from({ length: RETAKES }, (_, i) => trigger(`a-retake-${i + 1}`, {
        conditions: [
          { kind: 'timerElapsed', ticks: (RETAKE_AT + i * RETAKE_EVERY) * 60 }, anyHeld, { kind: 'not', child: holdDone },
          { kind: 'not', child: { kind: 'timerElapsed', ticks: (RETAKE_AT + i * RETAKE_EVERY + 4) * 60 } },
        ],
        effects: [
          ...ROTATION[i % ROTATION.length]!.map((w) => spawn(w, RETAKE)),
          chatter(['maren', 'Two more columns are coming for the guns.']),
          { kind: 'setObjective', text: 'Two columns threaten the guns.', counter: GUNS_COUNTER, also: [HOLD_COUNTER, WALL_COUNTER] },
        ],
      })),
      // The threat as it changes: half the blows the wall can take.
      trigger('a-warn-wall', {
        conditions: [wallHitsAtLeast(WALL_HITS / 2)],
        effects: [chatter(['maren', "Half of Kingsgate's wall is gone. Silence those guns before it comes down."])],
      }),
      // Every gun still theirs fires a volley on Kingsgate's wall, and on the most crowded stretch of
      // the marsh: the more guns taken, the lighter the fire. A volley a held gun misses is missed for good.
      ...GUNS.flatMap((gun) => everySeconds(SHELL_AT, SHELL_EVERY, SHELL_VOLLEYS, () => [
        { kind: 'bombard', side: PLAYER_SIDE, regionIds: MARSH, dps: SHELL_DPS, warnTicks: SHELL_WARN * 60, ticks: SHELL_FOR * 60 },
        ...tallyHit,
      ]).map((t, i): Trigger => ({ ...t, id: `${t.id}-${gun}`, conditions: [...t.conditions, { kind: 'not', child: held(gun) },
        { kind: 'not', child: { kind: 'timerElapsed', ticks: Math.round((SHELL_AT + i * SHELL_EVERY + 0.5) * 60) } }] }))),
      trigger('b-clock-runs', {
        once: false,
        conditions: [ALL_HELD],
        effects: [{ kind: 'startTimer', timerId: 'hold' }],
      }),
      trigger('b-clock-stops', {
        once: false,
        conditions: [{ kind: 'not', child: ALL_HELD }],
        effects: [{ kind: 'stopTimer', timerId: 'hold' }],
      }),
      trigger('c-guns-silenced', {
        conditions: [holdDone],
        effects: [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: 'gunsSilenced' }],
      }),
      trigger('d-overrun', {
        conditions: [{ kind: 'forceExhausted', side: PLAYER_SIDE }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'overrun' }],
      }),
      trigger('e-shelled', {
        conditions: [wallHitsAtLeast(WALL_HITS), { kind: 'not', child: holdDone }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'shelled' }],
      }),
    ],
    hud: {
      outcomes: {
        gunsSilenced: "You captured all three guns and saved Kingsgate’s wall.",
        overrun: 'Maren’s company was wiped out.',
        shelled: "The eighteenth hit brought down the wall.",
      },
    },
  },
};
