/** Ridge: a fast evacuation under overlapping pursuit. Friendly party calls name
 * their rendezvous and how strong the chase behind them is; enemy columns reveal their own
 * approach on the map. The wounded walk on from where they stop to the evacuation line by
 * themselves while no enemy is near, so the player's choice is where to fight: two passes can
 * be held in strength, not three, and each party's follow-up company goes for whichever pass
 * has the fewest of ours (fun audit §4.3). */
import ridgeMap from '../../maps/campaign/ridge.json';
import { parseMapData } from '../core/index';
import type { Condition, Effect, Trigger } from '../core/index';
import { chatter, order } from './dialogue';
import type { Line } from './dialogue';
import { ENEMY_SIDE, PLAYER_SIDE } from './scenario';
import type { Scenario } from './scenario';

type Pass = 'north' | 'road' | 'south';

/** Where each pass's pushes set off, and the pass itself. */
const PASSES: Record<Pass, { from: string; over: string }> = {
  north: { from: 'north-road', over: 'north-pass' },
  road: { from: 'east-road', over: 'road-cut' },
  south: { from: 'south-road', over: 'south-pass' },
};

interface Wave {
  /**
   * Wounded falling back over the ridge, setting off from their pass's (`via`) road at the east
   * edge and walking through its mouth and over the pass to where they are making for, out of
   * the player's hands until they get there.
   */
  wounded: { count: number; via: Pass; at: 'aid-station' | 'north-picket' };
  /** Enemy setting off `HEAD_START` after the wounded, up to their pass's mouth and then pursuing the wounded first. */
  chase: number;
  /** A second company, `FOLLOW_UP` after the chase, making for whichever pass has the fewest of ours when it sets off. */
  followUp: number;
  /** The objective line from this wave on, after its party's number. */
  text: string;
}

/** The pass as it is spoken. */
const PASS_NAMES: Record<Pass, string> = { north: 'north pass', road: 'road cut', south: 'south pass' };
/** Where a party of wounded stops, as it is spoken. */
const STOP_NAMES: Record<Wave['wounded']['at'], string> = { 'aid-station': 'station', 'north-picket': 'north picket' };
/** How the chase behind a party is spoken, by its size: the first call says what is coming, never where it comes. */
function strength(chase: number): string {
  if (chase >= 11) return 'A big column is hard behind them.';
  if (chase >= 10) return 'A full company’s after them.';
  return 'A small company’s after them.';
}
/** Jory calls each party. Maren names each rest stop the first time it matters. */
function partyOrder(i: number, via: Pass): Line[] {
  const pass = PASS_NAMES[via];
  const w = WAVES[i]!;
  const stop: Line = ['maren', `They rest at the ${STOP_NAMES[w.wounded.at]}, and walk on to the line once no enemy is near.`];
  if (i === 0) return [['jory', `Wounded on the ${pass}. Brand’s still swearing. ${strength(w.chase)}`],
    ['maren', 'Anyone standing in the pass blocks them.'], stop];
  const call: Line = ['jory', `${i === WAVES.length - 1 ? 'Last wounded' : 'More wounded'} on the ${pass}. ${strength(w.chase)}`];
  return i === 1 ? [call, stop] : [call];
}
const crossing = (pass: string): string => `is at the ${pass}. They need a clear crossing.`;
/** One pass per party, so no more than two parties are ever under attack (playtest 4). */
const WAVES: readonly Wave[] = [
  { wounded: { count: 3, via: 'south', at: 'aid-station' }, chase: 9, followUp: 6, text: crossing('south pass') },
  { wounded: { count: 3, via: 'north', at: 'north-picket' }, chase: 9, followUp: 10, text: crossing('north pass') },
  { wounded: { count: 3, via: 'road', at: 'aid-station' }, chase: 10, followUp: 11, text: crossing('road cut') },
  { wounded: { count: 3, via: 'south', at: 'aid-station' }, chase: 10, followUp: 12, text: crossing('south pass') },
  { wounded: { count: 3, via: 'north', at: 'north-picket' }, chase: 11, followUp: 12, text: crossing('north pass') },
];
/** Where the wounded rest, the ground an enemy inside keeps them there, and how close counts as near. */
const RESTS = [
  { id: 'station', region: 'station-yard', danger: 'station-danger' },
  { id: 'picket', region: 'north-picket', danger: 'picket-danger' },
] as const;
/** The follow-up's choice: each pass by how many of ours hold the ground west of it, the fewest drawing it. */
const FOLLOW_UP_OPTIONS = (['north', 'road', 'south'] as const).map((p) => ({ watch: `${p}-hold`, route: [`${p}-hunters`, `${p}-mouth`] }));

/** Hunters are already on the visible approaches when their pursuit begins. */
const HEAD_START = 12;
/** Seconds a pursuit takes to walk in from beyond the map edge to its hunters' region: it is fired this much early, so it lands when it always did. */
const WALK_IN = 3;
/** Seconds after the chase that the follow-up company sets off. */
const FOLLOW_UP = 2;
/** Seconds after the field is clear of hunters that the next party is called. */
const CALM = 15;
/** Seconds after a party's call that the next is called at the latest, if no more than one party's hunters are out. */
const RELAY = 30;
/** Seconds the evacuation line waits once the last party is called. */
const LAST_LINE = 55;
/** The first party's call: after the opening pursuit has met the station, so its front opens 20 s later. */
const FIRST_CALL = 10;

const parsed = parseMapData(JSON.stringify(ridgeMap));
if (!parsed.ok) throw new Error(`Invalid Ridge map: ${parsed.reason}`);

/** How many of the wounded cut down fail the mission. */
const LOSS_LIMIT = 5;

/** Every wounded man on the ridge: those already at the station and every party still to come. */
const WOUNDED = parsed.map.entities.filter((e) => e.kind === 'unit' && e.role === 'civilian').length + WAVES.reduce((n, w) => n + w.wounded.count, 0);
/** The wounded who reached the marked evacuation line so far, out of all of them. */
const COUNTER = { kind: 'evacuated', side: PLAYER_SIDE, role: 'civilian', target: WOUNDED, label: 'off the ridge', at: { regionId: 'exit' } } as const;
/** The time left, once the last party is called, before the evacuation is called off. */
const LINE = { kind: 'timer', timerId: 'line', label: 'line moves on', at: { regionId: 'exit' } } as const;

/** A wave's call: its party's number out of all of them, then its news. */
function call(i: number): string {
  return `Party ${i + 1} of ${WAVES.length} ${WAVES[i]!.text}`;
}
/** The wounded cut down, against how many lose the mission. */
const LOST = { kind: 'lost', side: PLAYER_SIDE, target: LOSS_LIMIT, role: 'civilian', label: 'lost', at: { regionId: 'exit' } } as const;

function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

const wave = (i: number): string => `wave-${i + 1}`;
const calm = (i: number): string => `calm-${i + 1}`;
/** True from `seconds` after wave `i` was called (its clock counts down from `RELAY`). */
const sinceCall = (i: number, seconds: number): Condition =>
  ({ kind: 'roundTimerAtMost', timerId: wave(i), ticks: Math.round((RELAY - seconds) * 60) });
/** No more than `n` enemy fighters are out on the field. */
const atMostOut = (n: number): Condition =>
  ({ kind: 'not', child: { kind: 'countInRegion', side: ENEMY_SIDE, regionId: 'field', atLeast: n + 1, role: 'combatant' } });

/** A wave's call, its party setting off, its pursuers and the clock that relays to the next party. */
function waveTriggers(w: Wave, i: number): Trigger[] {
  const last = i === WAVES.length - 1;
  const hunters = (count: number): Effect =>
    ({ kind: 'spawnUnits', side: ENEMY_SIDE, regionId: `${w.wounded.via}-hunters`, count, route: [`${w.wounded.via}-mouth`], hunt: true, quarry: 'civilian' });
  const followUp = (count: number): Effect =>
    ({ kind: 'spawnUnits', side: ENEMY_SIDE, regionId: `${w.wounded.via}-hunters`, count, routeOptions: FOLLOW_UP_OPTIONS, hunt: true });
  const prev = WAVES[i - 1];
  return [
    trigger(`a-wave-${i + 1}`, {
      enabled: i === 0,
      conditions: i === 0 ? [{ kind: 'timerElapsed', ticks: FIRST_CALL * 60 }] : [{ kind: 'or', children: [
        { kind: 'roundTimerExpired', timerId: calm(i - 1) },
        // At the latest, while no more than one party's hunters are still out.
        { kind: 'and', children: [{ kind: 'roundTimerExpired', timerId: wave(i - 1) }, atMostOut(prev!.chase + prev!.followUp)] },
      ] }],
      effects: [
        ...(i === 0 ? [] : [{ kind: 'stopTimer' as const, timerId: calm(i - 1) }, { kind: 'deactivateTrigger' as const, triggerId: `a-wave-${i}-calm` }]),
        { kind: 'startTimer', timerId: wave(i) },
        ...(last ? [{ kind: 'startTimer' as const, timerId: 'line' }] : [{ kind: 'activateTrigger' as const, triggerId: `a-wave-${i + 2}` }]),
        { kind: 'activateTrigger', triggerId: `a-wave-${i + 1}-pursuit` },
        { kind: 'activateTrigger', triggerId: `a-wave-${i + 1}-zfollow` },
        ...order(partyOrder(i, w.wounded.via),
          { kind: 'setObjective', text: call(i), counter: COUNTER, also: last ? [LOST, LINE] : [LOST] },
          { target: { regionId: `${w.wounded.via}-mouth` } }),
        { kind: 'spawnUnits', side: PLAYER_SIDE, regionId: PASSES[w.wounded.via].from, count: w.wounded.count,
          role: 'civilian', wounded: true, route: [`${w.wounded.via}-mouth`, w.wounded.at] },
      ],
    }),
    trigger(`a-wave-${i + 1}-pursuit`, {
      enabled: false,
      conditions: [sinceCall(i, HEAD_START - WALK_IN)],
      effects: [hunters(w.chase), ...(last ? [] : [{ kind: 'activateTrigger' as const, triggerId: `a-wave-${i + 1}-calm` }])],
    }),
    trigger(`a-wave-${i + 1}-zfollow`, {
      enabled: false,
      conditions: [sinceCall(i, HEAD_START + FOLLOW_UP - WALK_IN)],
      effects: w.followUp > 0 ? [followUp(w.followUp)] : [],
    }),
    // The calm clock starts once the field is clear of hunters after this party's have set off.
    trigger(`a-wave-${i + 1}-calm`, {
      enabled: false,
      conditions: [sinceCall(i, HEAD_START + (w.followUp > 0 ? FOLLOW_UP : 0) + 0.1 - WALK_IN), atMostOut(0)],
      effects: [{ kind: 'startTimer', timerId: calm(i) }],
    }),
  ];
}

export const ridgeScenario: Scenario = {
  id: 'ridge',
  name: 'Ridge',
  briefing:
    'Captain Brand is wounded. Maren’s hunters are covering the evacuation. ' +
    'The wounded walk to the station or north picket on their own. They cannot fight, and freeze when struck. ' +
    'Anyone standing in the pass blocks them. Each party is chased, and more come for wherever we are thinnest. ' +
    'Get them all to the evacuation line west before it moves on. Lose five wounded or all our fighters and we fail.',
  manoeuvre: true,
  pace: true,
  // The evacuation's deadline is the `line` clock, shown from the last party's call.
  arrivals: true,
  timeLimit: Infinity,
  forces: {
    [PLAYER_SIDE]: { armySize: 0, reinforcementPool: 0 },
    [ENEMY_SIDE]: { armySize: 0, reinforcementPool: 0 },
  },
  map: parsed.map,
  // Triggers run in id order each tick: `a-brief` sets the opening objective on the
  // first tick and each wave's call (`a-wave-N`) replaces it as the wave's wounded set
  // off, `HEAD_START` ahead of the enemy behind them (`a-wave-N-pursuit`); `c-evacuated`
  // awards the win before the loss checks (`d-*` to `f-*`) read the same tick's field.
  ruleset: {
    // `line` counts down, from the last party's call, to the evacuation being called off; each
    // party's `wave-N` clock relays to the next at the latest, and its `calm-N` clock, started
    // when the field is clear, relays sooner.
    timers: [
      { id: 'line', kind: 'clock', startTicks: LAST_LINE * 60 },
      ...WAVES.flatMap((_, i) => [
        { id: wave(i), kind: 'clock' as const, startTicks: RELAY * 60 },
        { id: calm(i), kind: 'clock' as const, startTicks: CALM * 60 },
      ]),
    ],
    triggers: [
      trigger('a-brief', {
        effects: [
          { kind: 'stopTimer', timerId: 'line' },
          ...WAVES.flatMap((_, i) => [wave(i), calm(i)].map(timerId => ({ kind: 'stopTimer' as const, timerId }))),
          ...order([
            ['maren', 'Captain Brand is wounded. Get all the wounded to the west evacuation line before it leaves.'],
            ['maren', 'They cannot fight, and freeze when struck. We get 55 seconds from the last party’s call.'],
            ['maren', 'Lose five wounded or all our fighters and we fail.'],
          ], { kind: 'setObjective', text: `Get the wounded to the evacuation line. Expect ${WAVES.length} parties.`, counter: COUNTER, also: [LOST] },
          { target: { regionId: 'exit' }, pause: true }),
        ],
      }),
      trigger('a-opening-pursuit', {
        effects: [{ kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'road-mouth', count: 4, route: ['road-cut'], hunt: true }],
      }),
      ...[30, 60, 90].map((at, i) => trigger(`a-relief-${i}`, {
        conditions: [{ kind: 'timerElapsed', ticks: at * 60 }],
        effects: [{ kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'aid-station', count: 6, route: ['road-mouth'], free: true },
          chatter(['maren', i === 0 ? 'Six more hunters are heading to the road cut.' : 'Another six for the road cut.'])],
      })),
      ...WAVES.flatMap(waveTriggers),
      trigger('a-zrearguard', {
        conditions: [{ kind: 'roundTimerAtMost', timerId: 'line', ticks: (LAST_LINE - 20) * 60 }],
        effects: [{ kind: 'endWatch', side: PLAYER_SIDE }, ...order([
          ['maren', 'Last party is over. Every wounded man to the line now, before it moves on.'],
        ], { kind: 'setObjective',
          text: 'As the last group crosses, cover the station and escort the wounded to the evacuation line.', counter: COUNTER, also: [LOST, LINE] },
        { target: { regionId: 'exit' } })],
      }),
      // Threat calls, said once as each loss draws near.
      trigger('a-zthreat-lost', {
        conditions: [{ kind: 'lostAtLeast', side: PLAYER_SIDE, atLeast: LOSS_LIMIT - 2, role: 'civilian' }, { kind: 'not', child: { kind: 'lostAtLeast', side: PLAYER_SIDE, atLeast: LOSS_LIMIT - 1, role: 'civilian' } }],
        effects: [chatter(['maren', 'Three of the wounded are dead. Two more and we have failed them.'])],
      }),
      trigger('a-zthreat-line', {
        conditions: [{ kind: 'roundTimerAtMost', timerId: 'line', ticks: 12 * 60 }],
        effects: [chatter(['jory', 'The line is pulling out soon. Get the last of them there.'])],
      }),
      // The wounded walk on from where they rest to the line, while no enemy is near enough to catch them on the way.
      ...RESTS.map(({ id, region, danger }) => trigger(`b-walk-on-${id}`, {
        once: false,
        conditions: [
          { kind: 'countInRegion', side: PLAYER_SIDE, regionId: region, atLeast: 1, role: 'civilian' },
          { kind: 'not', child: { kind: 'countInRegion', side: ENEMY_SIDE, regionId: danger, atLeast: 1, role: 'combatant' } },
        ],
        effects: [{ kind: 'march', side: PLAYER_SIDE, regionId: region, role: 'civilian', route: ['exit'] }],
      })),
      trigger('b-evacuate', {
        once: false,
        effects: [{ kind: 'evacuate', side: PLAYER_SIDE, regionId: 'exit', role: 'civilian' }],
      }),
      // Every party has come and every one of the wounded still alive is off the field.
      trigger('c-evacuated', {
        conditions: [
          // The last party has been called: its line clock has run at least a tick.
          { kind: 'roundTimerAtMost', timerId: 'line', ticks: LAST_LINE * 60 - 2 },
          { kind: 'evacuatedAtLeast', side: PLAYER_SIDE, atLeast: 1, role: 'civilian' },
          { kind: 'noneOnField', side: PLAYER_SIDE, role: 'civilian' },
          { kind: 'not', child: { kind: 'lostAtLeast', side: PLAYER_SIDE, atLeast: LOSS_LIMIT, role: 'civilian' } },
        ],
        effects: [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: 'evacuated' }],
      }),
      trigger('d-wounded-lost', {
        conditions: [{ kind: 'lostAtLeast', side: PLAYER_SIDE, atLeast: LOSS_LIMIT, role: 'civilian' }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'woundedLost' }],
      }),
      trigger('e-overrun', {
        conditions: [{ kind: 'forceExhausted', side: PLAYER_SIDE }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'overrun' }],
      }),
      trigger('f-stranded', {
        conditions: [{ kind: 'roundTimerExpired', timerId: 'line' }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'stranded' }],
      }),
    ],
    hud: {
      outcomes: {
        evacuated: 'The last of the wounded made it out.',
        woundedLost: 'Five wounded died on the ridge.',
        overrun: 'The escort was wiped out.',
        stranded: 'The line moved on without the last wounded.',
      },
    },
  },
};
