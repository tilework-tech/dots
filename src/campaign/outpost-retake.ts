/**
 * Act 3 — Outpost, retaken (capture and hold). The Outpost's ground (generated with it by
 * `src/tools/gen-outpost.ts`): the outpost west of the Wend, the hamlet and the Scar behind it.
 * The enemy garrisons the palisade; the player's line comes back from the western edge and must
 * take the outpost before the `retake` clock runs out, or they dig in. Then the enemy comes back
 * the ways it came in Act 1: every `MASS_EVERY` seconds of hold a company masses and digs in at
 * two crossings at once (the watch knoll, the Wend bridge, the shallows), called on the line
 * without its place. A mass left standing `GROW_AFTER` seconds comes on to the outpost with a
 * fresh company behind it, so pickets that break each mass up as it gathers, with a garrison on
 * the outpost, hold it. Each gathering's count is shown where it masses, so a picket can see
 * it break. Companies of ours come up from the west every `DRIP_EVERY` seconds. The hold clock
 * runs only while the outpost is ours and men of ours stand on it: every man
 * on picket is a man not holding. Holding it to the end breaks their counter-attack and wins.
 */

import outpostRetakeMap from '../../maps/campaign/outpost-retake.json';
import { parseMapData } from '../core/index';
import type { Condition, Effect, Trigger } from '../core/index';
import { chatter, order } from './dialogue';
import { ENEMY_SIDE, PLAYER_SIDE } from './scenario';
import type { Scenario } from './scenario';

/** Seconds the outpost must be held (in total) for their counter-attack to break. */
const HOLD_SECONDS = 60;
/** The outpost must be ours by then, or they dig in for good. */
const RETAKE_SECONDS = 75;
/** When the enemy digs in, unless the hold is done. */
const DEADLINE_SECONDS = 170;

type Approach = 'wood' | 'bridge' | 'shallows';

/**
 * Per approach: the road its companies set off from, the region they mass and dig in on,
 * their way on from there to the outpost, and the way straight on from the road.
 */
const APPROACHES: Record<Approach, { from: string; mass: string; onto: string[]; way: string[] }> = {
  wood: {
    from: 'north-road',
    mass: 'watch-knoll',
    onto: ['west-gate', 'outpost-yard'],
    way: ['wood-edge', 'west-gate', 'outpost-yard'],
  },
  bridge: { from: 'east-road', mass: 'bridge', onto: ['outpost-yard'], way: ['bridge', 'outpost-yard'] },
  shallows: {
    from: 'south-road',
    mass: 'shallows',
    onto: ['west-gate', 'outpost-yard'],
    way: ['shallows', 'west-gate', 'outpost-yard'],
  },
};

/** Every `MASS_EVERY` seconds into the hold, a company of `MASS` masses at each of two crossings at once. */
const MASS_EVERY = 15;
const MASS = 5;
const PAIRS: readonly [Approach, Approach][] = [['wood', 'bridge'], ['bridge', 'shallows'], ['shallows', 'wood']];
const BEATS = Math.ceil(HOLD_SECONDS / MASS_EVERY);
/** A mass still standing `GROW_AFTER` seconds later doubles and comes on. */
const GROW_AFTER = 20;
/** How many of them still standing at a crossing make it a mass that grows. */
const MASS_HOLDS = 2;
/** The reach of a massing company's dug-in posts. */
const MASS_GUARD = 6;
/** Our companies up the road from the west. */
const DRIP_EVERY = 25;
const DRIP = 6;
/** Seconds a company takes to walk in from the western edge and settle on the relief road: it is sent off this much early so it stands there on its old beat. */
const DRIP_WALK = 9;
const DRIPS = Math.floor(DEADLINE_SECONDS / DRIP_EVERY);

const parsed = parseMapData(JSON.stringify(outpostRetakeMap));
if (!parsed.ok) throw new Error(`Invalid Outpost retake map: ${parsed.reason}`);

function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

const OUTPOST_HELD: Condition = { kind: 'pointOwnedBy', pointId: 'outpost', side: PLAYER_SIDE };
/** The hold counts only while the outpost is ours and at least one of ours stands on it. */
const HOLDING: Condition = { kind: 'and', children: [OUTPOST_HELD, { kind: 'countInRegion', side: PLAYER_SIDE, regionId: 'outpost-ring', atLeast: 1, role: 'combatant' }] };

/** The hold, counted while men of ours stand on the outpost. */
const HOLD_COUNTER = { kind: 'timer', timerId: 'hold', label: 'held', at: { pointId: 'outpost' } } as const;

function heldFor(seconds: number): Condition[] {
  return seconds === 0 ? [OUTPOST_HELD] : [{ kind: 'roundTimerAtMost', timerId: 'hold', ticks: (HOLD_SECONDS - seconds) * 60 }];
}

/** Each gathering's strength, counted where it masses: the threat, never the way it comes. */
const massCount = (at: Approach) => ({ kind: 'inRegion', side: ENEMY_SIDE, regionId: APPROACHES[at].mass, label: 'massing' }) as const;
const counters = (pair: readonly Approach[]) => ({ counter: HOLD_COUNTER, also: pair.map(massCount) });

function massing(pair: readonly Approach[], i: number): Effect[] {
  return [
    ...pair.map((a): Effect => ({ kind: 'spawnUnits', side: ENEMY_SIDE, regionId: APPROACHES[a].from, count: MASS, route: [APPROACHES[a].mass], guard: MASS_GUARD })),
    ...(i === 0
      ? order([
        ['maren', 'The outpost is ours. They are gathering to take it back.'],
        ['brand', 'Wherever they are left to gather, more join them. Then it all comes at my palisade.'],
      ], { kind: 'setObjective', text: 'The enemy is massing for an attack. Hold the outpost.', ...counters(pair) }, { target: { pointId: 'outpost' } })
      : [chatter(['maren', 'More are gathering. Left alone, they grow.']),
        { kind: 'setObjective', text: `Troops are massing for attack ${i + 1}. Hold the outpost.`, ...counters(pair) } as const]),
  ];
}

/** A mass left standing doubles and comes on to the outpost, the new company straight after it. */
function grownOn(at: Approach, i: number): Effect[] {
  const a = APPROACHES[at];
  return [
    { kind: 'march', side: ENEMY_SIDE, regionId: a.mass, route: a.onto },
    { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: a.from, count: MASS, route: a.way, hunt: true },
    chatter(['brand', 'They are coming on at the outpost. Everyone hold.']),
    { kind: 'setObjective', text: `${i % 2 === 1 ? 'More enemy troops are attacking.' : 'The attack has begun.'} Hold the outpost.`, counter: HOLD_COUNTER },
  ];
}

export const outpostRetakeScenario: Scenario = {
  id: 'outpost-retake',
  name: 'Outpost — retaken',
  briefing:
    'Captain Brand built this palisade. He can see their flag on it. ' +
    'He and Maren go back for it before they dig in. ' +
    'Once it is retaken they will come back at it, and wherever they are left to gather, more join them. ' +
    'The hold counts only while men of ours stand on it. If it is empty or theirs when time runs out, it fails.',
  manoeuvre: true,
  pace: true,
  arrivals: true,
  timeLimit: DEADLINE_SECONDS,
  forces: {
    [PLAYER_SIDE]: { armySize: 34, reinforcementPool: 0 },
    [ENEMY_SIDE]: { armySize: 3, reinforcementPool: 0 },
  },
  map: parsed.map,
  // Triggers run in id order each tick: the objectives, the companies and the hold clock
  // (`a-*`, `b-*`) run first, the restoring (`c-restored`) is awarded before any loss
  // is judged, and the losses follow (`d-*`, `e-*`). The hold clock runs only while the
  // outpost is the player's, so its running out is the whole hold, and each company
  // sets off (and each crossing comes on) once the hold has run that far. Everything
  // the enemy sends has set off well before the hold is done, so the line comes up on
  // a field where only their camp and its stragglers are left.
  ruleset: {
    // `hold` is a `clock`: when it runs out the fight goes on (the line's finale), which a
    // round timer would show as overtime.
    timers: [
      { id: 'hold', kind: 'clock', startTicks: HOLD_SECONDS * 60 },
      // Runs from the start until the outpost is first ours; a `clock`, stopped for good then.
      { id: 'retake', kind: 'clock', startTicks: RETAKE_SECONDS * 60 },
    ],
    triggers: [
      trigger('a-brief', {
        effects: [
          ...order([
            ['brand', `We’ve got ${RETAKE_SECONDS} seconds to retake the outpost. Hold it with troops inside for a minute.`],
            ['maren', 'After dark we lose if it’s empty or theirs. We need one defender alive.'],
            ['brand', 'Companies of ours will come up the road behind us.'],
          ], {
            kind: 'setObjective',
            text: 'Retake the outpost and keep troops inside.',
            counter: { kind: 'pointsOwned', side: PLAYER_SIDE, pointIds: ['outpost'] },
            also: [{ kind: 'timer', timerId: 'retake', label: 'they dig in', at: { pointId: 'outpost' } }, HOLD_COUNTER],
          }, { target: { pointId: 'outpost' }, pause: true }),
        ],
      }),
      trigger('a-retaken', {
        conditions: [OUTPOST_HELD],
        effects: [{ kind: 'stopTimer', timerId: 'retake' }],
      }),
      ...Array.from({ length: BEATS }, (_, k) => trigger(`a-mass-${k + 1}`, { conditions: heldFor(k * MASS_EVERY), effects: massing(PAIRS[k % PAIRS.length]!, k) })),
      ...Array.from({ length: BEATS }, (_, k) => PAIRS[k % PAIRS.length]!.map((at) =>
        trigger(`a-on-${k + 1}-${at}`, {
          conditions: [...heldFor(k * MASS_EVERY + GROW_AFTER), { kind: 'countInRegion', side: ENEMY_SIDE, regionId: APPROACHES[at].mass, atLeast: MASS_HOLDS }],
          effects: grownOn(at, k),
        }))).flat(),
      // A gathering that has massed and is then broken up before it grows is called broken.
      ...Array.from({ length: BEATS }, (_, k) => PAIRS[k % PAIRS.length]!.flatMap((at) => [
        trigger(`a-massed-${k + 1}-${at}`, {
          conditions: [...heldFor(k * MASS_EVERY), { kind: 'countInRegion', side: ENEMY_SIDE, regionId: APPROACHES[at].mass, atLeast: MASS_HOLDS + 1 }],
          effects: [{ kind: 'activateTrigger', triggerId: `a-broken-${k + 1}-${at}` }],
        }),
        trigger(`a-broken-${k + 1}-${at}`, {
          enabled: false,
          conditions: [{ kind: 'not', child: { kind: 'countInRegion', side: ENEMY_SIDE, regionId: APPROACHES[at].mass, atLeast: MASS_HOLDS } }],
          effects: [chatter(['maren', 'That gathering is broken. It will not come on now.']), { kind: 'deactivateTrigger', triggerId: `a-on-${k + 1}-${at}` }],
        }),
      ])).flat(),
      ...Array.from({ length: DRIPS }, (_, k) => trigger(`a-drip-${k + 1}`, {
        conditions: [{ kind: 'timerElapsed', ticks: ((k + 1) * DRIP_EVERY - DRIP_WALK) * 60 }],
        effects: [{ kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'relief-road', count: DRIP, route: ['relief-road'], free: true, holdSeconds: 10 + DRIP_WALK }],
      })),
      trigger('b-clock-runs', {
        once: false,
        conditions: [HOLDING],
        effects: [{ kind: 'startTimer', timerId: 'hold' }],
      }),
      trigger('b-clock-stops', {
        once: false,
        conditions: [{ kind: 'not', child: HOLDING }],
        effects: [{ kind: 'stopTimer', timerId: 'hold' }],
      }),
      // Said once, the first time the outpost is ours but no one stands on it.
      trigger('b-empty', {
        conditions: [OUTPOST_HELD, { kind: 'not', child: HOLDING }, { kind: 'not', child: { kind: 'roundTimerExpired', timerId: 'hold' } }],
        effects: [chatter(['brand', 'No one of ours stands on my palisade. The hold counts only while someone does.'])],
      }),
      trigger('b-ours', {
        once: false,
        conditions: [OUTPOST_HELD],
        effects: [{ kind: 'activateTrigger', triggerId: 'b-outpost-lost' }],
      }),
      trigger('b-outpost-lost', {
        once: false,
        enabled: false,
        conditions: [{ kind: 'not', child: OUTPOST_HELD }],
        effects: [
          { kind: 'notify', text: 'You lost the outpost. Recapture it to resume the timer.' },
          chatter(['brand', 'They have my palisade again. Our hold stops until we take it back.']),
          { kind: 'deactivateTrigger', triggerId: 'b-outpost-lost' },
        ],
      }),
      // Past the deadline the HUD clock is spent and an empty or lost outpost loses at once (`e-dug-in`): the line says so.
      trigger('b-deadline', {
        once: false,
        conditions: [{ kind: 'timerElapsed', ticks: DEADLINE_SECONDS * 60 }, { kind: 'not', child: { kind: 'roundTimerExpired', timerId: 'hold' } }],
        effects: [{ kind: 'setObjective', text: 'Stay in the outpost. You now lose if you leave it empty or the enemy takes it.', counter: HOLD_COUNTER }],
      }),
      // The threat changes: the retake clock nearly out, then the day's clock nearly spent with the hold not done.
      trigger('b-retake-late', {
        conditions: [{ kind: 'roundTimerAtMost', timerId: 'retake', ticks: 20 * 60 }, { kind: 'not', child: OUTPOST_HELD }],
        effects: [chatter(['brand', 'They are nearly dug in. Take the outpost now.'])],
      }),
      trigger('b-deadline-said', {
        conditions: [{ kind: 'timerElapsed', ticks: (DEADLINE_SECONDS - 30) * 60 }, { kind: 'not', child: { kind: 'roundTimerExpired', timerId: 'hold' } }],
        effects: [chatter(['maren', 'Thirty seconds of light left. If none of ours stand on the outpost then, they dig in for good.'])],
      }),
      trigger('c-broken', {
        conditions: [{ kind: 'roundTimerExpired', timerId: 'hold' }],
        effects: [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: 'lineRestored' }],
      }),
      trigger('d-not-retaken', {
        // The clock stops for good when the outpost is first ours, so its running out means it never was.
        conditions: [{ kind: 'roundTimerExpired', timerId: 'retake' }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'dugIn' }],
      }),
      trigger('d-overrun', {
        conditions: [{ kind: 'forceExhausted', side: PLAYER_SIDE }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'overrun' }],
      }),
      // The deadline counts only until the hold is done: after it, the line is up.
      trigger('e-dug-in', {
        conditions: [
          { kind: 'timerElapsed', ticks: DEADLINE_SECONDS * 60 },
          { kind: 'not', child: HOLDING },
          { kind: 'not', child: { kind: 'roundTimerExpired', timerId: 'hold' } },
        ],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'dugIn' }],
      }),
    ],
    hud: {
      reserveMarkers: Array.from({ length: DRIPS }, (_, i) => ({ regionId: 'relief-road', fromSeconds: (i + 1) * DRIP_EVERY - DRIP_WALK, untilSeconds: (i + 1) * DRIP_EVERY + 10 })),
      outcomes: {
        lineRestored: 'You recaptured the outpost and held it long enough.',
        overrun: 'No one survived the assault.',
        dugIn: 'We couldn’t keep the outpost manned.',
        groundOut: 'The last attackers fell.',
      },
    },
  },
};
