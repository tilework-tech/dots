/**
 * Act 1 — paired supply raids, archers that shoot where the band stands thickest, then a fighting escape.
 * The choice (fun audit §4.5): concentrate on one road and let the other leak, or split thin. Every
 * volley falls on whichever of the four clearings holds the most of ours, called ahead, so the strongest
 * party pays for its strength; patrols go for the weakest.
 */
import brackenMap from '../../maps/campaign/bracken.json';
import { parseMapData } from '../core/index';
import type { Condition, Effect, ObjectiveCounter, Trigger } from '../core/index';
import { chatter, order } from './dialogue';
import { ENEMY_SIDE, PLAYER_SIDE } from './scenario';
import type { Scenario } from './scenario';

const PACE = 0.6;
const THROUGH = 7;
const DEADLINE = 130;
const CLEARINGS = ['north-bend', 'south-bend', 'north-ambush-west', 'south-ambush-west'];
/**
 * The north road opens the raid; the south road's first convoy comes 22 s later, so the
 * second front opens only once the first is fought (playtest 4: one new front per 20 s).
 */
const CONVOYS = [
  { at: 0, roads: ['north'], escort: 8, wagons: 2 },
  { at: 12, roads: ['north'], escort: 8, wagons: 1 },
  { at: 22, roads: ['south'], escort: 8, wagons: 1, call: 'Stop the second convoy.' },
  { at: 24, roads: ['north'], escort: 9, wagons: 1 },
  { at: 34, roads: ['south'], escort: 9, wagons: 1 },
  { at: 36, roads: ['north'], escort: 10, wagons: 1 },
  { at: 46, roads: ['south'], escort: 10, wagons: 1 },
  { at: 48, roads: ['north'], escort: 10, wagons: 1 },
  { at: 58, roads: ['south'], escort: 10, wagons: 1 },
  { at: 60, roads: ['north'], escort: 11, wagons: 1 },
  { at: 70, roads: ['south'], escort: 11, wagons: 1 },
] as const satisfies readonly { at: number; roads: readonly string[]; escort: number; wagons: number; call?: string }[];
const LAST_COMPANY = 73;
/** Archer volleys: each falls on the clearing with the most of ours, warned `VOLLEY_WARNING` s ahead. */
const VOLLEYS = [20, 40, 60, 80];
const VOLLEY_WARNING = 6;
/** Arrow damage per second under a volley: a cost to stand through, not a death (fun audit: 3.6 was lethal). */
const ARCHER_DPS = 2;
/** Seconds the escape call waits after the last-wagons call, so the two orders never land together. */
const LAST_WAGONS_ROOM = 2.5;
const RELIEF_AT = [40, 70];
/** The band's reinforcements walk the east track to the hollow; they set out this long before they are due. */
const RELIEF_WALK = 13;
const PATROLS = [{ at: 34, count: 8 }, { at: 64, count: 10 }, { at: 70, count: 8 }, { at: 90, count: 8 }];
const parsed = parseMapData(JSON.stringify(brackenMap));
if (!parsed.ok) throw new Error(`Invalid Bracken map: ${parsed.reason}`);

const BURNED: ObjectiveCounter = { kind: 'lost', side: ENEMY_SIDE, role: 'civilian', label: 'wagons', at: { regionId: 'camp-gate' } };
const NIGHTFALL: ObjectiveCounter = { kind: 'timer', timerId: 'nightfall', label: 'nightfall', at: { regionId: 'way-out' } };
const GOT_THROUGH: ObjectiveCounter = { kind: 'evacuated', side: ENEMY_SIDE, target: THROUGH, role: 'civilian', label: 'through', at: { regionId: 'camp-gate' } };
const at = (seconds: number): Condition[] => [{ kind: 'timerElapsed', ticks: seconds * 60 }];
function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}
function objective(text: string): Extract<Effect, { kind: 'setObjective' }> {
  return { kind: 'setObjective', text, counter: BURNED, also: [GOT_THROUGH, NIGHTFALL] };
}
function company(road: string, count: number, civilian = false): Effect {
  return { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: `${road}-road-east`, count,
    ...(civilian ? { role: 'civilian' as const } : { engage: 10 }), speed: PACE,
    route: [`${road}-bend`, `${road}-ambush-west`, 'crossroads', 'camp-gate'] };
}

/** Patrols commit once to the road with the fewest of ours on its two clearings, sweep both and dig in at its bend, off the wagons' road. */
function patrol(atSeconds: number, count: number): Trigger {
  return trigger(`a-patrol-${atSeconds}`, {
    conditions: at(atSeconds),
    effects: [{ kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'camp', emerge: 'camp', count,
      routeOptions: (['north', 'south'] as const).map(road => ({ watch: `${road}-road-ground`, route: ['crossroads', `${road}-ambush-west`, `${road}-patrol-post`] })),
      guard: 18 },
      chatter(['maren', 'A patrol is out hunting us. It goes for whichever party is weakest.']),
      objective('Patrols are hunting us.')],
  });
}

/** The roads go quiet: the raid is over, the escape is marked, and their camp turns out after the band. */
const ROADS_QUIET: Effect[] = [
  ...RELIEF_AT.map(seconds => ({ kind: 'deactivateTrigger' as const, triggerId: `a-relief-${seconds}` })),
  ...PATROLS.map(p => ({ kind: 'deactivateTrigger' as const, triggerId: `a-patrol-${p.at}` })),
  { kind: 'deactivateTrigger', triggerId: 'a-stragglers' },
  { kind: 'deactivateTrigger', triggerId: 'a-roads-quiet' },
  { kind: 'deactivateTrigger', triggerId: 'a-roads-quiet-late' },
  ...VOLLEYS.map(seconds => ({ kind: 'deactivateTrigger', triggerId: `a-volley-${seconds}` }) as const),
  { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'camp', emerge: 'camp', count: 10, hunt: true },
  { kind: 'activateTrigger', triggerId: 'b-away' },
  { kind: 'setMarked', regionIds: CLEARINGS, marked: false },
  { kind: 'setMarked', regionIds: ['way-out'], marked: true },
  ...order([['maren', 'Roads are quiet. Everyone down the escape track, bottom middle, before nightfall.']],
    objective('The roads are quiet. Get everyone down the escape track.'), { target: { regionId: 'way-out' } }),
];

export const brackenScenario: Scenario = {
  id: 'bracken', name: 'Bracken Roads',
  briefing: 'Maren’s down to four hunters. Jory never came back from the ridge. Hesk wants the enemy’s supply wagons burned before they reach camp. Seven get through and we have failed. ' +
    'Their archers shoot into whichever clearing we hold thickest, and patrols go for the weakest party. ' +
    'After the last wagon, get everyone down the escape track before nightfall.',
  manoeuvre: true, pace: true, arrivals: true, timeLimit: DEADLINE,
  forces: { [PLAYER_SIDE]: { armySize: 0, reinforcementPool: 0 }, [ENEMY_SIDE]: { armySize: 0, reinforcementPool: 0 } },
  map: parsed.map,
  ruleset: {
    timers: [{ id: 'nightfall', kind: 'clock', startTicks: DEADLINE * 60 }, { id: 'last-wagons', kind: 'clock', startTicks: LAST_WAGONS_ROOM * 60 }],
    triggers: [
      trigger('a-brief', { effects: [
        { kind: 'stopTimer', timerId: 'last-wagons' },
        { kind: 'setMarked', regionIds: ['north-bend', 'south-bend'], marked: true },
        { kind: 'setMarked', regionIds: ['way-out'], marked: false },
        ...order([
          ['maren', 'Burn their supply wagons. If seven reach camp, we fail.'],
          ['maren', 'Their archers shoot wherever we stand thickest.'],
          ['maren', 'After the last wagon, get everyone down the escape track before nightfall. Somebody has to get back.'],
        ], objective('Burn the supply wagons. If 7 reach camp, the raid fails.'), { target: { regionId: 'north-bend' }, pause: true }),
      ] }),
      ...CONVOYS.flatMap((c, i) => [
        trigger(`a-convoy-${i}-escort`, { conditions: at(c.at), effects: c.roads.map(road => company(road, c.escort)) }),
        trigger(`a-convoy-${i}-wagons`, { conditions: at(c.at + 3), effects: c.roads.map(road => company(road, c.wagons, true)) }),
        ...('call' in c ? [trigger(`a-news-${i}`, { conditions: at(c.at), effects: order(
          [['maren', 'A second convoy. Both clearings need a party now.']],
          objective(c.call), { target: { regionId: 'south-ambush-west' } }) })] : []),
      ]),
      // Each volley picks, as its warning starts, the clearing holding the most of ours.
      ...VOLLEYS.map(seconds => trigger(`a-volley-${seconds}`, { conditions: at(seconds), effects: [
        { kind: 'bombard', side: PLAYER_SIDE, regionIds: CLEARINGS, dps: ARCHER_DPS, warnTicks: VOLLEY_WARNING * 60, ticks: 8 * 60 },
        chatter(['maren', 'Archers drawing on the clearing where we stand thickest.']),
      ] })),
      ...PATROLS.map(p => patrol(p.at, p.count)),
      trigger('a-pursuit-120', {
        conditions: at(120),
        effects: [{ kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'camp', emerge: 'camp', count: 6, hunt: true }],
      }),
      // The relief sets out up the east track with its order, so the band can redirect it on the way.
      ...RELIEF_AT.map(seconds => trigger(`a-relief-${seconds}`, { conditions: at(seconds - RELIEF_WALK), effects: [
        { kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'hollow', enter: 'east-track', count: 8, route: ['hollow'], free: true },
        ...order([['maren', 'Eight more are coming up the east track into the hollow.']],
          objective(PATROLS.some(p => p.at === seconds)
            ? 'Patrols are hunting us. Eight more hunters are coming.'
            : 'Eight more hunters are on the way.'), { target: { regionId: 'hollow' } }),
      ] })),
      trigger('a-stragglers', { conditions: [...at(110), { kind: 'not', child: { kind: 'noneOnField', side: ENEMY_SIDE, role: 'civilian' } }], effects: [
        // Once the last wagons are called, the escape call waits out `LAST_WAGONS_ROOM`, so the two orders never land together.
        { kind: 'deactivateTrigger', triggerId: 'a-roads-quiet' },
        { kind: 'activateTrigger', triggerId: 'a-roads-quiet-late' },
        { kind: 'startTimer', timerId: 'last-wagons' },
        ...order([['maren', 'Last wagons rolling. Burn them, then the escape track before the light goes.']],
          objective('Stop the last wagons, then take the escape track.')),
      ] }),
      trigger('a-roads-quiet', { conditions: [...at(LAST_COMPANY), { kind: 'noneOnField', side: ENEMY_SIDE, role: 'civilian' }], effects: ROADS_QUIET }),
      trigger('a-roads-quiet-late', { enabled: false, conditions: [{ kind: 'roundTimerExpired', timerId: 'last-wagons' }, { kind: 'noneOnField', side: ENEMY_SIDE, role: 'civilian' }], effects: ROADS_QUIET }),
      // Threat calls, said once as each loss draws near.
      trigger('a-threat-through', { conditions: [{ kind: 'evacuatedAtLeast', side: ENEMY_SIDE, atLeast: THROUGH - 3, role: 'civilian' }],
        effects: [chatter(['maren', 'Four wagons have reached their camp. Seven get through and we have failed.'])] }),
      trigger('a-threat-nightfall', { conditions: [{ kind: 'roundTimerAtMost', timerId: 'nightfall', ticks: 15 * 60 }, { kind: 'noneOnField', side: ENEMY_SIDE, role: 'civilian' }],
        effects: [chatter(['maren', 'The light is going. Down the escape track, all of us, now.'])] }),
      trigger('b-through', { once: false, effects: [
        { kind: 'evacuate', side: ENEMY_SIDE, regionId: 'camp-gate', role: 'civilian' },
        { kind: 'evacuate', side: ENEMY_SIDE, regionId: 'camp-gate', role: 'combatant' },
      ] }),
      trigger('b-away', { once: false, enabled: false, effects: [{ kind: 'evacuate', side: PLAYER_SIDE, regionId: 'way-out' }] }),
      trigger('c-raided', { conditions: [{ kind: 'evacuatedAtLeast', side: PLAYER_SIDE, atLeast: 1 }, { kind: 'forceExhausted', side: PLAYER_SIDE }], effects: [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: 'raided' }] }),
      trigger('d-through', { conditions: [{ kind: 'evacuatedAtLeast', side: ENEMY_SIDE, atLeast: THROUGH, role: 'civilian' }], effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'wagonsThrough' }] }),
      trigger('e-overrun', { conditions: [{ kind: 'forceExhausted', side: PLAYER_SIDE }], effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'overrun' }] }),
      trigger('f-nightfall', { conditions: [{ kind: 'roundTimerExpired', timerId: 'nightfall' }], effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'nightfall' }] }),
    ],
    hud: { outcomes: {
      raided: 'You stopped enough wagons and escaped from Bracken.',
      wagonsThrough: 'Seven wagons reached camp.',
      overrun: 'Nobody made it back.',
      nightfall: 'Night fell before the last raiders escaped.',
    } },
  },
};
