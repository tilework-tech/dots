/**
 * Mission 1 is a literal script (`design/dialogue/hunt-script.md`): Maren talks the player
 * through holding a company and dragging it, splitting the party into two groups, a
 * two-sided attack on two scouts and moving everyone, each order pausing play and each step waiting for the
 * player with no clock running. Then the patrol encounter becomes a running
 * fight. The deer scatter after the scouts fall. Riders pursue the hunters
 * while the lookout reveals a vanguard racing for Brand's outpost. Nightfall and
 * enemy arrival and the couriers' survival are visible limits throughout. A courier and any surviving
 * fighter must reach Brand with the report.
 */

import huntMap from '../../maps/campaign/hunt.json';
import { parseMapData } from '../core/index';
import type { Condition, Effect, Trigger } from '../core/index';
import { chatter, order } from './dialogue';
import { ENEMY_SIDE, PLAYER_SIDE } from './scenario';
import type { Scenario } from './scenario';

/** The side the deer are authored on: their own, outside the roster. */
const WILD_SIDE = 'wild';
/**
 * Nightfall runs from the scouts' fall; the lessons before it have no clock. It is the old
 * 120 s less the old lesson allowance, so the running fight keeps its budget.
 */
const DARK_SECONDS = 105;
const DARK = { id: 'dark', counter: { kind: 'timer', timerId: 'dark', label: 'dark', at: { regionId: 'outpost' } } } as const;
/** Hunters each lesson ring must take in: most of a three-man company. */
const COMPANY = 2;
/** Hunters in one ring that mean the party has merged and can no longer be split (a touch press takes a 6 u squad). */
const MERGED = 5;
const inRing = (regionId: string, atLeast: number): Condition => ({ kind: 'countInRegion', side: PLAYER_SIDE, regionId, atLeast, role: 'combatant' });
const MARKERS = ['mark-east', 'mark-west'];
/**
 * Seconds of hunters standing in a lesson ring (two or more, added up) before it counts. A party walking
 * through a ring to a point beyond it is inside for at most about 1.7 s, so one walk-through never counts; the time adds up across visits, as
 * there is no timer reset.
 */
const SETTLE_SECONDS = 2.5;
/** Each lesson ring's settle clock, with the toggles that run it only while two or more stand in the ring. */
const RINGS = [
  { regionId: 'mark-east', timerId: 'east-held', label: 'right ring' },
  { regionId: 'mark-west', timerId: 'west-held', label: 'left ring' },
] as const;
const [EAST, WEST] = RINGS;
const settled = (ring: typeof RINGS[number], atLeast = COMPANY): Condition => ({ kind: 'and', children: [
  inRing(ring.regionId, atLeast), { kind: 'roundTimerExpired', timerId: ring.timerId },
] });
const ringCount = (ring: typeof RINGS[number]) => ({ kind: 'inRegion', side: PLAYER_SIDE, regionId: ring.regionId, role: 'combatant', target: COMPANY, label: ring.label }) as const;
const SHORT_RING = ['a-east-short', 'a-east-back', 'a-east-short-call'];
const LESSONS = ['a-step-2', 'a-step-3', 'a-step-merged', ...SHORT_RING, ...RINGS.flatMap(r => [`${r.timerId}-in`, `${r.timerId}-out`])];
const SPLIT_TEXT = 'Drag the other hunters to the left ring.';
/** A clock started on the reveal, long enough never to run out, that paces the beats after it. */
const SINCE_REVEAL = { id: 'since-reveal', seconds: 600 };
const SINCE_HERD = { id: 'since-herd', seconds: 600 };
const REPORT = { id: 'report', seconds: 8 };
/** A clock started when the first courier falls: once it runs, the courier-down call has been made. */
const DOWNED = { id: 'downed', seconds: 600 };
/**
 * Until the report is copied, a rider pair sets off only while fewer than this many riders are in the Kingswood east of
 * the river, so at most two pairs ride at once. A slow party otherwise met three and four pairs at the lookout at once,
 * from every side, while the copy order was open (fun audit §4.1). `rider-country` reaches past the map's north and
 * south edges so a pair still riding in is counted.
 */
const RIDERS_AT_ONCE = 3;
const RIDING: Condition = { kind: 'or', children: [
  { kind: 'not', child: { kind: 'countInRegion', side: ENEMY_SIDE, regionId: 'rider-country', atLeast: RIDERS_AT_ONCE } },
  // Once the report is copied the cap is off: the host crosses the same ground.
  { kind: 'roundTimerAtMost', timerId: SINCE_REVEAL.id, ticks: SINCE_REVEAL.seconds * 60 - 2 },
] };
/** Seconds after the opening fight before Brand's outpost is raided: its front opens 20 s after the first. */
const RAIDS_AFTER_HERD = 12;
/** Brand calls the raid just before it reaches his outpost. */
const RAID_NEWS_AFTER_HERD = 10;
const crewAt = (regionId: string): Condition => ({ kind: 'and', children: [
  { kind: 'countInRegion', side: PLAYER_SIDE, regionId, atLeast: 1, role: 'civilian' },
  { kind: 'noneOnField', side: PLAYER_SIDE, role: 'civilian', exceptRegionId: regionId },
  { kind: 'countInRegion', side: PLAYER_SIDE, regionId, atLeast: 1, role: 'combatant' },
] });

/** The host enters at the border and follows the drawn roads toward Brand's outpost. */
const VANGUARD = ['border-road', 'road-cut', 'bridge'];
const HOST = ['border-road', 'road-cut', 'south-ford', 'outpost'];
/**
 * Waves after the report is copied. The host's call is chatter only: the strip keeps the way home and the escort counts
 * until the report is delivered.
 */
const BEATS: readonly { after: number; count: number; from: string; route: string[]; say?: Effect[] }[] = [
  { after: 0, count: 4, from: 'border-south', route: [...VANGUARD, 'outpost'] },
  { after: 22, count: 24, from: 'border-south', route: HOST, say: [chatter(['brand', 'Maren, I can see their army. Where’s my report?'])] },
];

const parsed = parseMapData(JSON.stringify(huntMap));
if (!parsed.ok) throw new Error(`Invalid Hunt map: ${parsed.reason}`);

function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

/** The opening encounter keeps every loss limit visible while teaching the gestures. */
function lesson(text: string): Extract<Effect, { kind: 'setObjective' }> {
  return { kind: 'setObjective', text, counter: { kind: 'inRegion', side: ENEMY_SIDE, regionId: 'patrol', role: 'combatant', label: 'scouts left' }, also: [DARK.counter, ENEMY_AT_OUTPOST, REPORTS_LOST] };
}

/** A ring lesson counts the hunters in each named ring against the two it needs, beside every loss limit. */
function ringLesson(text: string, rings: readonly typeof RINGS[number][]): Extract<Effect, { kind: 'setObjective' }> {
  const [first, ...rest] = rings.map(ringCount);
  return { kind: 'setObjective', text, counter: first, also: [...rest, DARK.counter, ENEMY_AT_OUTPOST, REPORTS_LOST] };
}

/** The couriers' bodyguard rule (`shield` on Tam and the runner in the map): two fighters within this radius and no blow lands. */
const ESCORT_RADIUS = (() => {
  const tam = parsed.map.entities.find(e => e.id === 'tam');
  const radius = tam !== undefined && 'shield' in tam ? tam.shield?.radius : undefined;
  if (radius === undefined) throw new Error('The Hunt map gives Tam no shield');
  return radius;
})();
type Courier = 'tam' | 'runner';
const COURIERS: readonly Courier[] = ['tam', 'runner'];
const HUNTERS = ['hunter-1', 'hunter-2', 'hunter-3', 'hunter-4', 'hunter-5', 'hunter-6'];
const BY_TAM = { kind: 'nearEntity', entityId: 'tam', side: PLAYER_SIDE, radius: ESCORT_RADIUS, role: 'combatant', target: 2, label: 'by Tam' } as const;
const BY_RUNNER = { ...BY_TAM, entityId: 'runner', label: 'by runner' } as const;
/**
 * The couriers are covered, before they reach the lookout: each has a fighter within the escort radius, and two hunters
 * each have a courier within it. Core tests only one dot near an entity, so "two" is read as a pair of hunters; that can
 * misread couriers standing more than the radius apart, which the march and moving everyone keep together. The strip's
 * counters stay exact.
 */
const COVERED: Condition = { kind: 'and', children: [
  { kind: 'not', child: crewAt('lookout') },
  ...COURIERS.map(entityId => ({ kind: 'sideNearEntity', entityId, side: PLAYER_SIDE, radius: ESCORT_RADIUS, role: 'combatant' }) as const),
  { kind: 'or', children: HUNTERS.flatMap((a, i) => HUNTERS.slice(i + 1).map(b => ({ kind: 'and', children: [a, b].map(entityId =>
    ({ kind: 'sideNearEntity', entityId, side: PLAYER_SIDE, radius: ESCORT_RADIUS, role: 'civilian' }) as const) }) as const)) },
] };

const NAMED: Record<Courier, string> = { tam: 'Tam', runner: 'the runner' };
const IS_DOWN: Record<Courier, string> = { tam: 'Tam is down.', runner: 'The runner is down.' };
const BY: Record<Courier, typeof BY_TAM | typeof BY_RUNNER> = { tam: BY_TAM, runner: BY_RUNNER };
const otherThan = (courier: Courier): Courier => (courier === 'tam' ? 'runner' : 'tam');

/** The escort's three legs: to the lookout, the copy there, and the report home. */
type Leg = 'out' | 'copy' | 'home';
const LEGS: readonly Leg[] = ['out', 'copy', 'home'];
/** The trigger that opens each leg by setting its line. */
const OPENED_BY: Record<Leg, string> = { out: 'b-herd', copy: 'c-lookout', home: 'c-report-ready' };
/**
 * Fires when `courier` falls during `leg`, swapping in that leg's line for the one left. Triggers run in id order, so
 * the id extends the opening trigger's: armed by it, it fires on the same tick, before a pausing order freezes the strip.
 */
const withoutId = (leg: Leg, courier: Courier) => `${OPENED_BY[leg]}-without-${courier}`;
const withoutIds = (leg: Leg) => COURIERS.map(c => withoutId(leg, c));

/**
 * Each leg's strip: what to do and where, with the hunters by each living courier counted against the two that keep him
 * safe beside every loss limit. The copy and home lines name what to drag or tap, so the strip stays open through them.
 */
function legLine(leg: Leg, fallen?: Courier): Extract<Effect, { kind: 'setObjective' }> {
  const kept = fallen === undefined ? COURIERS : [otherThan(fallen)];
  const who = fallen === undefined ? 'Tam and the runner' : NAMED[otherThan(fallen)];
  const down = fallen === undefined ? '' : `${IS_DOWN[fallen]} `;
  const guards = kept.map(c => BY[c]);
  const limits = [DARK.counter, ENEMY_AT_OUTPOST, REPORTS_LOST];
  if (leg === 'out') {
    const text = `${down}Keep two hunters by ${who}. Double-tap and drag to the marked lookout, top right.`;
    return { kind: 'setObjective', text, counter: guards[0], also: [...guards.slice(1), ...limits] };
  }
  if (leg === 'copy') {
    const text = `${down}Hold the lookout. Keep two hunters by ${who}. Bring back any who stray.`;
    return { kind: 'setObjective', text, counter: { kind: 'timer', timerId: REPORT.id, label: 'report', at: { regionId: 'lookout' } }, also: [...guards, ...limits] };
  }
  const text = fallen === undefined
    ? 'The report is ready. Double-tap and drag a courier and a fighter to Brand at the outpost, far left.'
    : `${down}Double-tap and drag. Take ${who} and a fighter to Brand at the outpost, far left.`;
  return { kind: 'setObjective', text, counter: guards[0], also: [...guards.slice(1), ...limits] };
}
const REPORTS_LOST = { kind: 'lost', side: PLAYER_SIDE, role: 'civilian', target: 2, label: 'reports lost', at: { regionId: 'outpost' } } as const;
const ENEMY_AT_OUTPOST = { kind: 'inRegion', side: ENEMY_SIDE, regionId: 'outpost', target: 6, label: 'enemy at outpost' } as const;

export const huntScenario: Scenario = {
  id: 'hunt',
  name: 'The Hunt',
  briefing:
    'Maren’s hunters found two enemy scouts in the Kingswood. ' +
    'Tam and the runner must reach the lookout to copy what the scouts saw, two hunters beside each, and carry a copy home to Captain Brand. ' +
    'Lose both couriers or our last fighter, let the outpost fall, or let dark come first, and it fails.',
  manoeuvre: true,
  pace: true,
  // The authored nightfall clock stays visible through both phases.
  arrivals: true,
  timeLimit: Infinity,
  forces: {
    [PLAYER_SIDE]: { armySize: 0, reinforcementPool: 0 },
    [ENEMY_SIDE]: { armySize: 0, reinforcementPool: 0 },
  },
  map: parsed.map,
  // Controls precede the escape crisis, lookout reveal and waves. Warning delivery
  // is judged before losses on the same tick.
  ruleset: {
    timers: [
      { id: SINCE_REVEAL.id, kind: 'round', startTicks: SINCE_REVEAL.seconds * 60 },
      { id: SINCE_HERD.id, kind: 'round', startTicks: SINCE_HERD.seconds * 60 },
      { id: DARK.id, kind: 'clock', startTicks: DARK_SECONDS * 60 },
      { id: REPORT.id, kind: 'clock', startTicks: REPORT.seconds * 60 },
      { id: DOWNED.id, kind: 'round', startTicks: DOWNED.seconds * 60 },
      ...RINGS.map(r => ({ id: r.timerId, kind: 'clock' as const, startTicks: SETTLE_SECONDS * 60 })),
    ],
    triggers: [
      trigger('a-brief', {
        effects: [
          { kind: 'stopTimer', timerId: SINCE_REVEAL.id },
          { kind: 'stopTimer', timerId: SINCE_HERD.id },
          { kind: 'stopTimer', timerId: REPORT.id },
          { kind: 'stopTimer', timerId: DOWNED.id },
          { kind: 'stopTimer', timerId: DARK.id },
          ...RINGS.map(r => ({ kind: 'stopTimer' as const, timerId: r.timerId })),
          { kind: 'setMarked', regionIds: ['mark-east'], marked: true },
          ...order([
            ['maren', 'Catch the scouts. Get a copy of their report from the lookout to Brand before dark.'],
            ['maren', 'Lose both couriers or our last fighter and we fail. Six enemies inside the outpost will take it.'],
            ['maren', 'Hold on the hunters by Tam. Drag to the blue ring below. On phones, use the pin above your thumb.'],
          ], ringLesson('Hold on the hunters by Tam. Drag to the blue ring.', [EAST]), { target: { regionId: 'mark-east' }, pause: true }),
          chatter(['maren', 'Pinch or scroll to zoom in.']),
          { kind: 'activateTrigger', triggerId: 'a-step-2' },
        ],
      }),
      // Each ring's settle clock runs only while two or more hunters stand in it.
      ...RINGS.flatMap(r => [
        trigger(`${r.timerId}-in`, {
          once: false,
          conditions: [inRing(r.regionId, COMPANY)],
          effects: [{ kind: 'startTimer', timerId: r.timerId }, { kind: 'activateTrigger', triggerId: `${r.timerId}-out` }, { kind: 'deactivateTrigger', triggerId: `${r.timerId}-in` }],
        }),
        trigger(`${r.timerId}-out`, {
          enabled: false,
          once: false,
          conditions: [{ kind: 'not', child: inRing(r.regionId, COMPANY) }],
          effects: [{ kind: 'stopTimer', timerId: r.timerId }, { kind: 'activateTrigger', triggerId: `${r.timerId}-in` }, { kind: 'deactivateTrigger', triggerId: `${r.timerId}-out` }],
        }),
      ]),
      trigger('a-step-2', {
        enabled: false,
        conditions: [settled(EAST), { kind: 'not', child: inRing('mark-east', MERGED) }],
        effects: [
          { kind: 'setMarked', regionIds: ['mark-west'], marked: true },
          ...order([
            ['maren', 'Hold on the other hunters. Drag them to the new ring on the left.'],
          ], ringLesson(SPLIT_TEXT, RINGS), { target: { regionId: 'mark-west' }, pause: true }),
          { kind: 'activateTrigger', triggerId: 'a-step-3' },
          { kind: 'activateTrigger', triggerId: 'a-east-short' },
          { kind: 'activateTrigger', triggerId: 'a-east-short-call' },
        ],
      }),
      // While the first company is out of the right ring during the split, the strip says so; Maren calls it once.
      trigger('a-east-short', {
        enabled: false,
        once: false,
        conditions: [{ kind: 'not', child: inRing('mark-east', COMPANY) }],
        effects: [
          ringLesson('Put two hunters back in the right ring. Keep two in the left.', RINGS),
          { kind: 'activateTrigger', triggerId: 'a-east-back' }, { kind: 'deactivateTrigger', triggerId: 'a-east-short' },
        ],
      }),
      trigger('a-east-back', {
        enabled: false,
        once: false,
        conditions: [inRing('mark-east', COMPANY)],
        effects: [
          ringLesson(SPLIT_TEXT, RINGS),
          { kind: 'activateTrigger', triggerId: 'a-east-short' }, { kind: 'deactivateTrigger', triggerId: 'a-east-back' },
        ],
      }),
      trigger('a-east-short-call', {
        enabled: false,
        conditions: [{ kind: 'not', child: inRing('mark-east', COMPANY) }],
        effects: [chatter(['maren', 'Put two hunters back in the right ring.'])],
      }),
      trigger('a-step-3', {
        enabled: false,
        conditions: [settled(EAST), settled(WEST)],
        effects: [
          ...LESSONS.filter(id => id !== 'a-step-3').map(triggerId => ({ kind: 'deactivateTrigger' as const, triggerId })),
          { kind: 'setMarked', regionIds: MARKERS, marked: false },
          ...order([
            ['maren', 'Drag each group onto the scouts, one from each side.'],
          ], lesson('Drag both groups onto the scouts from opposite sides.'), { target: { regionId: 'patrol' }, pause: true }),
        ],
      }),
      // A party gathered in one ring (everyone moved early, or both companies sent to one ring) cannot be split on a
      // phone, so the lesson moves on to the attack rather than waiting for a split that cannot come.
      trigger('a-step-merged', {
        conditions: [{ kind: 'or', children: [settled(EAST, MERGED), settled(WEST, MERGED)] }],
        effects: [
          ...LESSONS.filter(id => id !== 'a-step-merged').map(triggerId => ({ kind: 'deactivateTrigger' as const, triggerId })),
          { kind: 'setMarked', regionIds: MARKERS, marked: false },
          ...order([
            ['maren', 'Stay together. Drag everyone onto the scouts.'],
          ], lesson('Drag everyone onto the scouts together.'), { target: { regionId: 'patrol' }, pause: true }),
        ],
      }),
      trigger('b-herd', {
        conditions: [{ kind: 'entityDestroyed', entityId: 'scout-1' }, { kind: 'entityDestroyed', entityId: 'scout-2' }],
        effects: [
          ...LESSONS.map(triggerId => ({ kind: 'deactivateTrigger' as const, triggerId })),
          { kind: 'setMarked', regionIds: MARKERS, marked: false },
          { kind: 'evacuate', side: WILD_SIDE, regionId: 'hunting-ground' },
          { kind: 'startTimer', timerId: DARK.id },
          // Brand's garrison stays dug in at its posts (excluded from group moves) until the couriers reach the lookout, so the group order to the lookout never strips the outpost.
          // The couriers stand outside their escort radius when the scouts fall and walk as fast as the hunters, so a
          // group move straight to the lookout would race the riders unguarded; they come to the hunters first.
          { kind: 'march', side: PLAYER_SIDE, regionId: 'hunting-ground', route: ['patrol'], role: 'civilian', free: true },
          // From here the couriers keep with the hunters: an order to the hunters alone takes them along.
          { kind: 'escortFollow', entityIds: [...COURIERS] },
          ...order([
            ['maren', 'Lose both couriers or our last fighter and we fail. Six enemies inside the outpost will take it.'],
            ['tam', 'Riders are after me and the runner. We’re coming to you. Give us two hunters each.'],
            ['maren', 'Double-tap or double-click. Drag everyone on the second press. Reach the lookout, top right, before dark.'],
          ], legLine('out'), { target: { entityId: 'tam' }, pause: true }),
          { kind: 'activateTrigger', triggerId: 'c-covered' },
          ...withoutIds('out').map(triggerId => ({ kind: 'activateTrigger' as const, triggerId })),
          chatter(['maren', 'Lost the lookout? Pinch or scroll to zoom back out.']),
          { kind: 'setMarked', regionIds: ['lookout'], marked: true },
          { kind: 'startTimer', timerId: SINCE_HERD.id },
          ...Array.from({ length: 12 }, (_, i) => i).map(i => ({ kind: 'activateTrigger' as const, triggerId: `d-riders-${i}` })),
          { kind: 'activateTrigger', triggerId: 'c-lookout' },
          { kind: 'activateTrigger', triggerId: 'c-raid-news' },
          ...Array.from({ length: 12 }, (_, i) => ({ kind: 'activateTrigger' as const, triggerId: `d-raiders-${i}` })),
        ],
      }),
      trigger('c-covered', {
        enabled: false,
        conditions: [COVERED],
        // A call, not a line: the strip keeps the instruction and its live count, which says when the cover is lost again.
        effects: [chatter(['maren', 'Tam is covered. On to the lookout, top right.'])],
      }),
      trigger('c-raid-news', {
        enabled: false,
        conditions: [{ kind: 'roundTimerAtMost', timerId: SINCE_HERD.id, ticks: (SINCE_HERD.seconds - RAID_NEWS_AFTER_HERD) * 60 - 1 }],
        // True until the copy: the garrison stands guard at its posts, outside the group.
        effects: [chatter(['brand', 'Raiders at my outpost! My garrison stays here until you reach the lookout.'])],
      }),
      trigger('c-lookout', {
        enabled: false,
        conditions: [crewAt('lookout')],
        effects: [
          { kind: 'deactivateTrigger', triggerId: 'c-covered' },
          { kind: 'deactivateTrigger', triggerId: 'c-raid-news' },
          { kind: 'activateTrigger', triggerId: 'd-garrison' },
          { kind: 'startTimer', timerId: REPORT.id },
          { kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'garrison-road', count: 4, route: ['outpost-screen'], free: true },
          { kind: 'activateTrigger', triggerId: 'c-report-pause' },
          { kind: 'activateTrigger', triggerId: 'c-report-ready' },
          ...withoutIds('out').map(triggerId => ({ kind: 'deactivateTrigger' as const, triggerId })),
          ...withoutIds('copy').map(triggerId => ({ kind: 'activateTrigger' as const, triggerId })),
          // Maren speaks for the couriers, as either may have fallen on the way.
          // The garrison leaves its posts now (`d-garrison`), and joins group moves: Brand says so. It pauses,
          // as it is the order to hold off the riders already at hand, so his line is read (H5).
          ...order([
            ['maren', 'They are copying now. Keep the riders off them until it is done.'],
            ['brand', 'My garrison moves with you now.'],
          ], legLine('copy'), { target: { regionId: 'lookout' }, pause: true }),
        ],
      }),
      // The first courier down is called once, by name; the second loses the match.
      ...COURIERS.map(courier => trigger(`c-down-${courier}`, {
        conditions: [
          { kind: 'entityDestroyed', entityId: courier },
          { kind: 'not', child: { kind: 'entityDestroyed', entityId: otherThan(courier) } },
          { kind: 'not', child: { kind: 'roundTimerAtMost', timerId: DOWNED.id, ticks: DOWNED.seconds * 60 - 2 } },
        ],
        effects: [
          { kind: 'deactivateTrigger', triggerId: 'c-covered' },
          { kind: 'startTimer', timerId: DOWNED.id },
          chatter(['maren', `${IS_DOWN[courier]} Keep two hunters by ${NAMED[otherThan(courier)]}. Lose him too and it is over.`]),
        ],
      })),
      // On each leg, the line for the courier left once the other has fallen. A leg activates its own pair after setting
      // its line, so a courier already down swaps it on arrival.
      ...LEGS.flatMap(leg => COURIERS.map(courier => trigger(withoutId(leg, courier), {
        enabled: false,
        conditions: [{ kind: 'entityDestroyed', entityId: courier }],
        effects: [legLine(leg, courier)],
      }))),
      trigger('c-report-pause', {
        enabled: false,
        once: false,
        conditions: [{ kind: 'not', child: crewAt('lookout') }],
        effects: [{ kind: 'stopTimer', timerId: REPORT.id },
          { kind: 'activateTrigger', triggerId: 'c-report-resume' }, { kind: 'deactivateTrigger', triggerId: 'c-report-pause' }],
      }),
      trigger('c-report-resume', {
        enabled: false,
        once: false,
        conditions: [crewAt('lookout')],
        effects: [{ kind: 'startTimer', timerId: REPORT.id },
          { kind: 'activateTrigger', triggerId: 'c-report-pause' }, { kind: 'deactivateTrigger', triggerId: 'c-report-resume' }],
      }),
      trigger('c-report-ready', {
        enabled: false,
        conditions: [{ kind: 'roundTimerExpired', timerId: REPORT.id }, crewAt('lookout')],
        effects: [
          { kind: 'stopTimer', timerId: REPORT.id },
          ...withoutIds('copy').map(triggerId => ({ kind: 'deactivateTrigger' as const, triggerId })),
          { kind: 'deactivateTrigger', triggerId: 'c-report-pause' },
          { kind: 'deactivateTrigger', triggerId: 'c-report-resume' },
          { kind: 'startTimer', timerId: SINCE_REVEAL.id },
          ...BEATS.map((_, i) => ({ kind: 'activateTrigger', triggerId: `d-beat-${i + 1}` }) as const),
          { kind: 'activateTrigger', triggerId: 'e-warned' },
          { kind: 'setMarked', regionIds: ['lookout'], marked: false },
          { kind: 'setMarked', regionIds: ['outpost'], marked: true },
          // Maren, not Tam, calls the copy done: either courier may be the one who made it.
          ...order([['maren', 'Done. Their whole army is across the border.'],
            ['maren', 'Double-tap and drag everyone to Brand’s outpost, far left. Run!']],
            legLine('home'), { target: { regionId: 'outpost' }, pause: true }),
          ...withoutIds('home').map(triggerId => ({ kind: 'activateTrigger' as const, triggerId })),
        ],
      }),
      // The clock counted its first tick before `a-brief` stopped it, so it reads one
      // tick short of its length when it starts again on the reveal.
      ...BEATS.map((beat, i) =>
        trigger(`d-beat-${i + 1}`, {
          enabled: false,
          conditions: [{ kind: 'roundTimerAtMost', timerId: SINCE_REVEAL.id, ticks: (SINCE_REVEAL.seconds - beat.after) * 60 - 1 }],
          effects: [
            { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: beat.from, count: beat.count, route: beat.route, engage: 10 },
            ...(beat.say ?? []),
          ],
        }),
      ),
      ...Array.from({ length: 12 }, (_, i) => i * 6).map((after, i) => trigger(`d-riders-${i}`, {
        enabled: false,
        conditions: [{ kind: 'roundTimerAtMost', timerId: SINCE_HERD.id, ticks: (SINCE_HERD.seconds - after) * 60 - 1 }, RIDING],
        effects: [
          { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: i % 2 === 0 ? 'south-ride' : 'border-north', count: 2,
            routeOptions: i % 2 === 0 ? [
              { watch: 'south-hunt-watch', route: ['hunt-cut'] },
              { watch: 'west-hunt-watch', route: ['west-hunt-cut'] },
            ] : [
              { watch: 'lookout-watch', route: ['ridge-shoulder'] },
              { watch: 'north-hunt-watch', route: ['north-hunt-cut'] },
            ], hunt: true, quarry: 'civilian' },
        ],
      })),
      ...Array.from({ length: 12 }, (_, i) => trigger(`d-raiders-${i}`, {
        enabled: false,
        conditions: [{ kind: 'roundTimerAtMost', timerId: SINCE_HERD.id, ticks: (SINCE_HERD.seconds - RAIDS_AFTER_HERD - i * 8) * 60 - 1 }],
        effects: [{ kind: 'spawnUnits', side: ENEMY_SIDE, regionId: i % 2 === 0 ? 'west-north' : 'west-south', count: i < 3 ? 3 : 4,
          routeOptions: [
            { watch: 'outpost-north-watch', route: ['outpost-north', 'outpost'] },
            { watch: 'outpost-south-watch', route: ['outpost-south', 'outpost'] },
          ], engage: 12 }],
      })),
      trigger('d-garrison', {
        enabled: false,
        effects: [{ kind: 'march', side: PLAYER_SIDE, regionId: 'garrison-posts', route: ['outpost-screen'], free: true }],
      }),
      trigger('e-warned', {
        enabled: false,
        conditions: [{ kind: 'countInRegion', side: PLAYER_SIDE, role: 'combatant', regionId: 'outpost', atLeast: 1 },
          { kind: 'countInRegion', side: PLAYER_SIDE, role: 'civilian', regionId: 'outpost', atLeast: 1 }],
        effects: [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: 'warned' }],
      }),
      trigger('f-report-lost', {
        conditions: [{ kind: 'lostAtLeast', side: PLAYER_SIDE, role: 'civilian', atLeast: 2 }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'reportLost' }],
      }),
      trigger('f-too-late', {
        conditions: [{ kind: 'countInRegion', side: ENEMY_SIDE, regionId: 'outpost', atLeast: 6 }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'tooLate' }],
      }),
      trigger('g-hunters-lost', {
        conditions: [{ kind: 'forceExhausted', side: PLAYER_SIDE }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'huntersLost' }],
      }),
      trigger('h-unseen', {
        conditions: [{ kind: 'roundTimerExpired', timerId: DARK.id }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'unseen' }],
      }),
    ],
    hud: {
      outcomes: {
        warned: 'Brand got the report in time.',
        reportLost: 'Both couriers died.',
        tooLate: 'The outpost fell before the warning arrived.',
        huntersLost: 'Our last fighter fell.',
        unseen: 'Night fell before Brand got the report.',
      },
    },
  },
};
