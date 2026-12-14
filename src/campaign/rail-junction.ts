/**
 * Act 1, mission 7 — Coldbeck Junction (id `rail-junction`; delay). The border's two
 * lines meet at Coldbeck and run west as one, and the last trains west are coming down
 * them with the valley's people and stores — drawn running through the junction and the
 * station and away west on the map's timetable (its `train` scenery, on the `line` clock).
 * The raiders are already across the beck: approaches are short, and the last assaults
 * press both railway stakes together. The trains run only while the signal box in
 * the fork is the player's — the line clock stops while it is not, and the trains halt on
 * the track — and each wave is
 * called on the objective line, never by way, as it sets off. The box and the junction are each open to
 * the enemy, so the force must split: the rail waves come at the box, the road raids
 * behind it at the junction, and enemy occupation drains a cumulative line-cut budget. When the last train
 * is through the mission is won; no counter-attack follows the evacuation.
 */

import railJunctionMap from '../../maps/campaign/rail-junction.json';
import { parseMapData } from '../core/index';
import type { Condition, Effect, Trigger } from '../core/index';
import { chatter, order } from './dialogue';
import type { Line } from './dialogue';
import { ENEMY_SIDE, PLAYER_SIDE } from './scenario';
import type { Scenario } from './scenario';

/** Trains still to leave when the mission opens; one leaves every `TRAIN_SECONDS` the line runs. */
const TRAINS = 5;
const TRAIN_SECONDS = 20;
/** Seconds the line must run (in total) to get the last train through. */
const LINE_SECONDS = TRAINS * TRAIN_SECONDS;
/** When the last trains are caught at the junction, however long the line has run. */
const DEADLINE_SECONDS = 150;
const FINAL_ASSAULT_AT = 90;

type Lane = 'north' | 'viaduct' | 'road';

/** Where each lane's waves set off and the way they march. */
const LANES: Record<Lane, { from: string; route: string[] }> = {
  north: { from: 'north-line', route: ['north-cut', 'signal-yard'] },
  viaduct: { from: 'south-line', route: ['signal-yard'] },
  road: {
    from: 'mill-road',
    route: ['bridge-street', 'junction-yard'],
  },
};

/** Raids follow the mission clock, including while the signal box has stopped the trains. */
const BEATS: readonly { at: number; by: Partial<Record<Lane, number>> }[] = [
  { at: 0, by: { north: 6, road: 4 } },
  { at: 12, by: { viaduct: 5, road: 4 } },
  { at: 24, by: { north: 5, road: 5 } },
  { at: 36, by: { viaduct: 6, road: 5 } },
  { at: 48, by: { north: 6, road: 6 } },
  { at: 60, by: { viaduct: 7, road: 7 } },
  { at: 72, by: { north: 8, road: 7 } },
  { at: 84, by: { viaduct: 9, road: 8 } },
  { at: FINAL_ASSAULT_AT, by: { north: 5, road: 5 } },
];

const parsed = parseMapData(JSON.stringify(railJunctionMap));
if (!parsed.ok) throw new Error(`Invalid Rail Junction map: ${parsed.reason}`);

function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

const BOX_HELD: Condition = { kind: 'pointOwnedBy', pointId: 'box', side: PLAYER_SIDE };
const CUT_COUNTER = { kind: 'timer', timerId: 'cut', label: 'line cut', at: { pointId: 'junction' } } as const;
const LINE_COUNTER = { kind: 'timer', timerId: 'line', label: 'line running', at: { pointId: 'box' } } as const;

function line(text: string): Extract<Effect, { kind: 'setObjective' }> {
  return { kind: 'setObjective', text, counter: LINE_COUNTER, also: [CUT_COUNTER,
    { kind: 'timer', timerId: 'deadline', label: 'trains caught', at: { pointId: 'box' } },
    { kind: 'pointsOwned', pointIds: ['junction'], side: PLAYER_SIDE, label: 'junction must hold' },
    { kind: 'pointsOwned', pointIds: ['box'], side: PLAYER_SIDE, label: 'box runs trains' },
  ] };
}

function trainsToGo(ranSeconds: number): string {
  const left = TRAINS - Math.floor(ranSeconds / TRAIN_SECONDS);
  return left === 1 ? '1 train to go' : `${left} trains to go`;
}

/** Hesk's call as each beat sets off. */
const BEAT_CALLS: readonly Line[] = [
  ['hesk', 'Here they come, at the box and the junction both.'], // unsaid: the opening beat is silent
  ['hesk', 'More of them. Hold both, please.'],
  ['hesk', 'Another party moving. Without the box, nothing moves.'],
  ['hesk', 'They are pushing harder now.'],
  ['hesk', 'Bigger this time. Both companies will feel it.'],
  ['hesk', 'More again. Think of my trains.'],
  ['hesk', 'They are throwing everything at us.'],
  ['hesk', 'Their heaviest push yet.'],
  ['hesk', 'One last rush. Hold.'],
];
/** Seconds each lane's men walk in over the edge, so a wave fires that much before its beat and lands on it. */
const LEAD: Record<Lane, number> = { north: 14, viaduct: 7, road: 4 };
/** Seconds the station men take to file out of the station and reach the relief road. */
const RELIEF_LEAD = 6;

/** The spawns of one lane in a beat. */
function laneSpawns(lane: Lane, by: Partial<Record<Lane, number>>, at: number): Effect[] {
  const count = by[lane]! + (lane === 'road' ? 3 : 4);
  const main: Effect = { kind: 'spawnUnits', side: ENEMY_SIDE,
    regionId: LANES[lane].from, count: lane === 'road' ? count - 3 : count,
    engage: 14, route: LANES[lane].route };
  if (lane !== 'road') return [main];
  return [main, { kind: 'spawnUnits', side: ENEMY_SIDE,
    regionId: LANES.road.from, count: at === FINAL_ASSAULT_AT ? 5 : 3, engage: 14,
    routeOptions: [
      { watch: 'junction-shell', route: ['bridge-street', 'junction-yard'] },
      { watch: 'box-shell', route: ['signal-yard'] },
    ],
  }];
}

/** When a spawn due at `at` fires: the opening beat is the force already across the beck, fielded on the first tick. */
function firesBy(at: number, lead: number): Condition[] {
  return at === 0 ? [] : [{ kind: 'roundTimerAtMost', timerId: 'deadline', ticks: (DEADLINE_SECONDS - at + lead) * 60 }];
}

/** A beat's call; it is worded apart from the call before it so each one reads as fresh news. */
function beatCall(lanes: Lane[], i: number, at: number): Effect[] {
  return [
    // The opening beat goes out with the opening order; Hesk's order speaks for it.
    ...(at === 0 ? [] : [chatter(BEAT_CALLS[i]!)]),
    line(`${lanes.length > 1 ? 'Both posts are under attack.' : i % 2 === 1 ? 'More raiders are coming.' : 'The first raiders are approaching.'} Defend the junction and signal box.`),
  ];
}

function gunfire(at: number): Effect[] {
  const targets = at === 75 ? [['box-shell'], ['junction-shell']] : [['box-shell', 'junction-shell']];
  return targets.map((regionIds): Effect => ({
    kind: 'bombard', side: PLAYER_SIDE, regionIds, dps: 1, warnTicks: 360, ticks: 480,
  }));
}

export const railJunctionScenario: Scenario = {
  id: 'rail-junction',
  name: 'Coldbeck Junction',
  briefing:
    'Five trains are taking Coldbeck’s families to Gullhaven. Hesk won’t leave until the last passenger boards. The trains run only while we hold the signal box. ' +
    'Lose the junction too long and the line is cut. Their guns mark crowded ground before firing. ' +
    'If their army arrives first, everyone is caught.',
  manoeuvre: true,
  pace: true,
  arrivals: true,
  timeLimit: DEADLINE_SECONDS,
  forces: {
    [PLAYER_SIDE]: { armySize: 0, reinforcementPool: 0 },
    [ENEMY_SIDE]: { armySize: 0, reinforcementPool: 0 },
  },
  map: parsed.map,
  // Triggers run in id order each tick: the script and the stop line (`a-*`; the stop line
  // after a beat, so it wins the tick), the line clock (`b-*`), the last train's departure (`c-*`), then the
  // losses (`d-*` … `f-*`). The line clock runs only while the box is held, so its
  // running out is every train through.
  ruleset: {
    // The train scenery and departure share the pausable line clock; the deadline never pauses.
    timers: [
      { id: 'cut', kind: 'clock', startTicks: 15 * 60 },
      { id: 'line', kind: 'clock', startTicks: LINE_SECONDS * 60 },
      { id: 'deadline', kind: 'clock', startTicks: DEADLINE_SECONDS * 60 },
    ],
    triggers: [
      trigger('a-brief', {
        effects: [
          { kind: 'stopTimer', timerId: 'cut' },
          // The enemy muster remains a locked anchor; the evacuation needs no camp assault.
          { kind: 'setCapturable', pointId: 'east-end', sides: [] },
          ...order([
            ['hesk', 'Get all five trains out before their army arrives in 150 seconds. Mine is the last.'],
            ['hesk', 'Lose the signal box and my trains stop. Lose every guard and we’re finished.'],
            ['hesk', 'If they hold the junction for 15 seconds in all, the line is cut.'],
          ], line(`Hold the junction and signal box. ${trainsToGo(0)}.`), { target: { pointId: 'box' }, pause: true }),
        ],
      }),
      ...BEATS.flatMap(({ at, by }, i) => {
        const lanes = Object.keys(by) as Lane[];
        return [
          trigger(`a-beat-${i + 1}`, { conditions: firesBy(at, LEAD.road), effects: laneSpawns('road', by, at) }),
          ...lanes.filter(lane => lane !== 'road').map(lane =>
            trigger(`a-beat-${i + 1}-${lane}`, { conditions: firesBy(at, LEAD[lane]), effects: laneSpawns(lane, by, at) })),
          trigger(`a-beat-${i + 1}-call`, {
            conditions: [{ kind: 'roundTimerAtMost', timerId: 'deadline', ticks: (DEADLINE_SECONDS - at) * 60 }],
            effects: beatCall(lanes, i, at),
          }),
        ];
      }),
      ...[15, 35, 55, 75, 95, 115, 135].map((at, i) => trigger(`a-shell-${i}`, {
        conditions: [{ kind: 'roundTimerAtMost', timerId: 'deadline', ticks: (DEADLINE_SECONDS - at) * 60 }],
        effects: [
          ...gunfire(at),
          // Ordered once; after that the guns are called over play, the strip keeping the instruction.
          ...(i === 0
            ? order([['hesk', 'Guns ranging on the red ground. Out of the red, but stay inside the stake ring, or we lose it.']],
              line('The red area marks incoming fire. Move out of it but stay inside the ring.'))
            : [chatter(['hesk', 'Guns again. Out of the red, but stay on the stake.']),
              line(i % 2 === 0 ? 'The red area marks incoming fire. Move out of it but stay inside the ring.' : 'Another volley is coming. Stay inside the ring and out of the red area.')]),
        ],
      })),
      ...[20, 40, 60, 80].flatMap(at => [
        trigger(`a-relief-${at}`, {
          conditions: firesBy(at, RELIEF_LEAD),
          effects: [{ kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'relief-road', emerge: 'station', count: 14 }],
        }),
        trigger(`a-relief-call-${at}`, {
          conditions: firesBy(at, 0),
          effects: order([['hesk', at === 80
            ? 'That’s the last of my station hands.'
            : 'Station hands are waiting for orders.']],
          line(at === 80 ? 'Hesk’s last reinforcements have arrived. Protect the final train.' : 'The station crew is ready.'),
          { target: { regionId: 'relief-road' } }),
        }),
      ]),
      trigger('a-running', {
        once: false,
        enabled: false,
        conditions: [BOX_HELD],
        effects: [
          chatter(['hesk', 'The box is ours. The trains are moving again.']),
          line('The trains are running again. Defend the junction and signal box.'),
          { kind: 'deactivateTrigger', triggerId: 'a-running' },
          { kind: 'activateTrigger', triggerId: 'a-stop' },
        ],
      }),
      trigger('a-stop', {
        once: false,
        conditions: [{ kind: 'not', child: BOX_HELD }],
        effects: [
          ...order([['hesk', 'The box is lost and my trains have stopped dead. Retake it!']],
            line('The trains have stopped. Retake the signal box and hold the junction.'), { target: { pointId: 'box' } }),
          { kind: 'deactivateTrigger', triggerId: 'a-stop' },
          { kind: 'activateTrigger', triggerId: 'a-running' },
        ],
      }),
      // Threat calls, said once as each loss draws near.
      trigger('a-threat-cut', {
        conditions: [{ kind: 'roundTimerAtMost', timerId: 'cut', ticks: 7 * 60 }],
        effects: [chatter(['hesk', 'Seven more seconds at the junction and they cut the line. Retake it!'])],
      }),
      trigger('a-threat-caught', {
        conditions: [{ kind: 'roundTimerAtMost', timerId: 'deadline', ticks: 25 * 60 }],
        effects: [chatter(['hesk', 'Their army is nearly here. My train must be away soon.'])],
      }),
      ...[1, 2, 3, 4].map(i => trigger(`b-train-${i}`, {
        conditions: [{ kind: 'roundTimerAtMost', timerId: 'line', ticks: (LINE_SECONDS - i * TRAIN_SECONDS) * 60 }],
        effects: [chatter(['hesk', i === 4 ? 'Just my train now.' : 'That one’s clear.']),
          line(`Hold the junction and signal box. ${trainsToGo(i * TRAIN_SECONDS)}.`)],
      })),
      trigger('b-line-runs', {
        once: false,
        conditions: [BOX_HELD],
        effects: [{ kind: 'startTimer', timerId: 'line' }],
      }),
      trigger('b-line-stops', {
        once: false,
        conditions: [{ kind: 'not', child: BOX_HELD }],
        effects: [{ kind: 'stopTimer', timerId: 'line' }],
      }),
      trigger('c-delayed', {
        conditions: [{ kind: 'roundTimerExpired', timerId: 'line' }],
        effects: [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: 'delayed' }],
      }),
      trigger('b-cutting', { once: false, conditions: [{ kind: 'pointOwnedBy', pointId: 'junction', side: ENEMY_SIDE }], effects: [{ kind: 'startTimer', timerId: 'cut' }] }),
      trigger('b-cut-safe', { once: false, conditions: [{ kind: 'not', child: { kind: 'pointOwnedBy', pointId: 'junction', side: ENEMY_SIDE } }], effects: [{ kind: 'stopTimer', timerId: 'cut' }] }),
      trigger('d-line-cut', {
        conditions: [{ kind: 'roundTimerExpired', timerId: 'cut' }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'lineCut' }],
      }),
      trigger('e-overrun', {
        conditions: [{ kind: 'forceExhausted', side: PLAYER_SIDE }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'overrun' }],
      }),
      // The last departure is judged before the absolute deadline on a shared tick.
      trigger('f-trains-caught', {
        conditions: [
          { kind: 'roundTimerExpired', timerId: 'deadline' },
        ],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'trainsCaught' }],
      }),
    ],
    hud: {
      outcomes: {
        delayed: 'All five trains made it out.',
        lineCut: 'The enemy held the junction long enough to cut the rail line.',
        overrun: 'The station fell with its last defender.',
        trainsCaught: 'The enemy reached Coldbeck before the last train left.',
      },
    },
  },
};
