/**
 * Thornwood: a moving escort with a road block to break. The rearguard walks Hesk's baggage
 * wagon west while a strong party digs in across the road at Wolfpit's mouth; Hesk names it,
 * its strength and its clock, and how to break it is the player's call (a pincer early, or the
 * whole column with pickets behind it as the wagon comes up). Light raiders enter every fifteen
 * seconds and pursuit feeds the rear every ten, its strength called as it grows. The marked west
 * fields finish the escort; the visible clock, the block clock and the rearguard's losses limit it.
 */

import thornwoodMap from '../../maps/campaign/thornwood.json';
import { parseMapData } from '../core/index';
import type { Condition, Effect, ObjectiveCounter, Trigger } from '../core/index';
import { chatter, order } from './dialogue';
import { ENEMY_SIDE, PLAYER_SIDE } from './scenario';
import type { Scenario } from './scenario';

type Ride = 'hollin' | 'charcoal' | 'wolfpit' | 'west';

const RIDES: Record<Ride, { head: string; mouth: string }> = {
  hollin: { head: 'hollin-head', mouth: 'hollin-mouth' },
  charcoal: { head: 'charcoal-head', mouth: 'charcoal-mouth' },
  wolfpit: { head: 'wolfpit-head', mouth: 'wolfpit-mouth' },
  west: { head: 'west-road', mouth: 'west-fields' },
};

/** Seconds the train has to get out of the wood: the clock is on every objective line. */
const DEADLINE = 130;
/** The time left, as every objective line shows it. */
const TIME: ObjectiveCounter = { kind: 'timer', timerId: 'time', label: 'time', at: { regionId: 'west-fields' } };
/** Seconds, from when the block digs in, to clear the road: a block left standing holds the train. */
const CLEAR_ROAD = 75;
const CLEAR: ObjectiveCounter = { kind: 'timer', timerId: 'clear-road', label: 'clear the road', at: { regionId: 'road-block' } };
/** When the first pursuing party enters behind the baggage train. */
const PURSUIT_AT = 0;
const PURSUIT = 2;
/** Pursuing parties every ten seconds after the first. */
const PURSUIT_PARTIES = [2, 2, 2, 2, 3, 3];

/** Hesk's two reserve parties, and when each musters at the top of Wolfpit ride. */
const RESERVES = [{ at: 16, count: 8 }, { at: 35, count: 8 }] as const;
/** Dots in the road block. */
const BLOCK = 12;

interface Ambush {
  /** Seconds after the start the party sets off down its ride. */
  at: number;
  rides: Partial<Record<Ride, number>>;
  /** The party digs in across the road at the ride's mouth instead of hunting. */
  block?: true;
}

const AMBUSHES: readonly Ambush[] = [
  { at: 0, rides: { wolfpit: BLOCK }, block: true },
  { at: 0, rides: { hollin: 4 } },
  { at: 15, rides: { charcoal: 3 } },
  { at: 30, rides: { hollin: 4 } },
  { at: 45, rides: { wolfpit: 4 } },
  { at: 60, rides: { charcoal: 4 } },
  { at: 75, rides: { hollin: 3 } },
  { at: 90, rides: { charcoal: 4 } },
];
/** Of the block's dots standing on the road before the lesson starts: it has dug in. */
const DUG_IN = 5;
const RESERVES_READY: Condition = { kind: 'and', children: [
  { kind: 'timerElapsed', ticks: RESERVES[0].at * 60 },
  { kind: 'countInRegion', side: PLAYER_SIDE, regionId: 'our-reserves', atLeast: 1, role: 'combatant' },
] };
/** How far from its post each dot of a road block goes for a foe. */
const BLOCK_GUARD = 16;
const parsed = parseMapData(JSON.stringify(thornwoodMap));
if (!parsed.ok) throw new Error(`Invalid Thornwood map: ${parsed.reason}`);


/** Every man the rearguard will have: its loss counter is shown on the wagon from the start, and when all are down it is overrun. */
const REARGUARD_LOSS_LIMIT = parsed.map.entities.filter((e) => e.kind === 'unit' && e.side === PLAYER_SIDE).length + RESERVES.reduce((n, r) => n + r.count, 0);
const REARGUARD: ObjectiveCounter = { kind: 'lost', side: PLAYER_SIDE, target: REARGUARD_LOSS_LIMIT, role: 'combatant', label: 'rearguard lost', at: { regionId: 'west-fields' } };
/** Men still standing when Hesk warns that the rearguard is nearly gone. */
const REARGUARD_WARNING = 6;


function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

/** Spawn the threat without replacing an active lesson instruction. */
function ambushEffects(a: Ambush): Effect[] {
  const rides = Object.keys(a.rides) as Ride[];
  return rides.map((r): Effect => ({
    kind: 'spawnUnits',
    side: ENEMY_SIDE,
    regionId: RIDES[r].head,
    count: a.rides[r]!,
    route: [RIDES[r].mouth],
    ...(a.block ? { guard: BLOCK_GUARD } : { hunt: true as const }),
  }));
}

export const thornwoodScenario: Scenario = {
  id: 'thornwood',
  name: 'Thornwood',
  briefing:
    'Hesk has the army’s flour, powder and pay on one wagon. The wagon rolls only while more of ours than theirs stand round it. ' +
    'A strong party may dig in across the road. A block left standing too long stops the train. ' +
    'Hesk has reserves to screen the escort. Reach the west fields before their main body catches up.',
  manoeuvre: true,
  pace: true,
  arrivals: true,
  timeLimit: DEADLINE,
  forces: {
    [PLAYER_SIDE]: { armySize: 0, reinforcementPool: 0 },
    [ENEMY_SIDE]: { armySize: 0, reinforcementPool: 0 },
  },
  map: parsed.map,
  // Triggers run in id order each tick: announcements first, then the win, then the
  // losses reading the same tick's field.
  ruleset: {
    timers: [{ id: 'time', kind: 'clock', startTicks: DEADLINE * 60 },
      { id: 'clear-road', kind: 'clock', startTicks: CLEAR_ROAD * 60 },
      { id: 'since-cleared', kind: 'clock', startTicks: 600 * 60 }],
    triggers: [
      trigger('a-brief', {
        effects: [
          { kind: 'stopTimer', timerId: 'since-cleared' },
          { kind: 'stopTimer', timerId: 'clear-road' },
          ...order([
            ['hesk', 'Get my wagon to the west fields before they catch us. We’ve got 130 seconds.'],
            ['hesk', 'The wagon stops unless we outnumber them beside it. Lose the rearguard and we’re done.'],
            ['hesk', 'We get 75 seconds to clear a roadblock. Clear it in time, or my wagon stops here.'],
          ], { kind: 'setObjective', text: 'The rearguard must get the wagon to the west fields.', counter: TIME, also: [REARGUARD] },
          { target: { entityId: 'wood-edge-company-1' }, pause: true }),
        ],
      }),
      ...AMBUSHES.map((a, i) =>
        trigger(`a-ride-${i + 1}`, {
          conditions: a.at === 0 ? [] : [{ kind: 'timerElapsed', ticks: a.at * 60 }],
          effects: ambushEffects(a),
        }),
      ),
      ...AMBUSHES.map((a, i) => trigger(`a-call-${i + 1}`, {
        enabled: false,
        conditions: [
          { kind: 'roundTimerAtMost', timerId: 'since-cleared', ticks: 594 * 60 },
          { kind: 'timerElapsed', ticks: a.at * 60 },
          { kind: 'not', child: { kind: 'timerElapsed', ticks: (a.at + 5) * 60 } },
        ],
        effects: [chatter(['hesk', i % 2 ? 'Raiders closing on my wagon! Keep it rolling.' : 'More raiders after my flour.']),
          { kind: 'setObjective', text: i % 2 ? 'The raiders are closing in. Keep the wagon moving.' : 'More raiders are coming. Keep the wagon moving.', counter: TIME, also: [REARGUARD] }],
      })),
      trigger('a-reserves', {
        conditions: [{ kind: 'timerElapsed', ticks: RESERVES[0].at * 60 }],
        effects: [{ kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'our-reserves', count: RESERVES[0].count, route: ['our-reserves'], free: true }],
      }),
      trigger('a-reserves-call', {
        enabled: false,
        conditions: [{ kind: 'timerElapsed', ticks: RESERVES[0].at * 60 }, { kind: 'roundTimerAtMost', timerId: 'since-cleared', ticks: 594 * 60 }],
        effects: order([['hesk', 'I’ve got eight more for the escort.']],
          { kind: 'setObjective', text: "Hesk's reserves are here. Send them to protect the wagon.", counter: TIME, also: [REARGUARD] }, { target: { regionId: 'our-reserves' } }),
      }),
      trigger('a-reserves-fresh', {
        conditions: [{ kind: 'timerElapsed', ticks: RESERVES[1].at * 60 }],
        effects: [{ kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'our-reserves', count: RESERVES[1].count, route: ['our-reserves'], free: true }],
      }),
      trigger('a-reserves-fresh-call', {
        conditions: [{ kind: 'timerElapsed', ticks: RESERVES[1].at * 60 },
          { kind: 'roundTimerAtMost', timerId: 'since-cleared', ticks: 594 * 60 },
          { kind: 'countInRegion', side: PLAYER_SIDE, regionId: 'our-reserves', atLeast: 1, role: 'combatant' }],
        effects: order([['hesk', 'A second party of reserves is waiting, top left. Every man round my wagon helps.']],
          { kind: 'setObjective', text: "Hesk's reserves need orders. Send the second group to protect the wagon.", counter: TIME, also: [REARGUARD] }, { target: { regionId: 'our-reserves' } }),
      }),
      // Pursuit enters in successive parties; its call waits for the lesson response window.
      trigger('a-pursuit', {
        conditions: [{ kind: 'timerElapsed', ticks: PURSUIT_AT * 60 }],
        effects: [{ kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'east-road', count: PURSUIT, routeOptions: [
          { watch: 'ford-screen', route: ['ford'] },
          { watch: 'hollin-screen', route: ['hollin-mouth', 'charcoal-mouth'] },
        ], hunt: true }],
      }),
      ...PURSUIT_PARTIES.map((count, i) => trigger(`a-pursuit-reinforce-${i}`, {
        conditions: [{ kind: 'timerElapsed', ticks: (PURSUIT_AT + (i + 1) * 10) * 60 }],
        effects: [{ kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'east-road', count, routeOptions: [
          { watch: 'ford-screen', route: ['ford'] },
          { watch: 'hollin-screen', route: ['hollin-mouth', 'charcoal-mouth'] },
        ], hunt: true }],
      })),
      // The pursuit's strength, said as it grows; never the way it comes.
      trigger('a-pursuit-strength-1', {
        conditions: [{ kind: 'timerElapsed', ticks: 12 * 60 }],
        effects: [chatter(['hesk', 'Their pursuit is behind us. Only a few so far, but more keep coming.'])],
      }),
      trigger('a-pursuit-strength-2', {
        conditions: [{ kind: 'timerElapsed', ticks: 45 * 60 }],
        effects: [chatter(['hesk', 'Their pursuit is a strong column now, and still growing. Every second we stand still, it gains.'])],
      }),
      trigger('a-pursuit-call', {
        enabled: false,
        conditions: [{ kind: 'timerElapsed', ticks: PURSUIT_AT * 60 }, { kind: 'roundTimerAtMost', timerId: 'since-cleared', ticks: 594 * 60 }],
        effects: [chatter(['hesk', 'Their pursuit is closing on my wagon. Keep it moving!']),
          { kind: 'setObjective', text: 'The enemy is in pursuit. Keep the wagon moving west.', counter: TIME, also: [REARGUARD] }],
      }),
      // Once the block has dug in across the road, Hesk names it and its clock: how to break it is the player's call.
      trigger('a-block', {
        conditions: [{ kind: 'countInRegion', side: ENEMY_SIDE, regionId: 'road-block', atLeast: DUG_IN }],
        effects: [
          { kind: 'startTimer', timerId: 'clear-road' },
          { kind: 'activateTrigger', triggerId: 'c-blocked' },
          ...order([
            ['hesk', 'They’ve dug in. We’ve got 75 seconds to clear the road.'],
            ['hesk', 'Clear it in time, or my wagon stops here.'],
          ], { kind: 'setObjective', text: 'Clear the roadblock within 75 seconds.', counter: TIME, also: [CLEAR, REARGUARD] },
          { target: { regionId: 'road-block' } }),
          { kind: 'activateTrigger', triggerId: 'a-cleared' },
          { kind: 'activateTrigger', triggerId: 'a-cleared-reserves' },
        ],
      }),
      ...[false, true].map((reservesReady) => trigger(reservesReady ? 'a-cleared-reserves' : 'a-cleared', {
        enabled: false,
        conditions: [
          { kind: 'not', child: { kind: 'countInRegion', side: ENEMY_SIDE, regionId: 'road-block', atLeast: 1 } },
          reservesReady ? RESERVES_READY : { kind: 'not', child: RESERVES_READY },
        ],
        effects: [
          ...(['a-cleared', 'a-cleared-reserves']).map((triggerId) => ({ kind: 'deactivateTrigger', triggerId }) as const),
          { kind: 'stopTimer', timerId: 'clear-road' },
          { kind: 'deactivateTrigger', triggerId: 'c-blocked' },
          { kind: 'startTimer', timerId: 'since-cleared' },
          ...order(reservesReady
            ? [['hesk', 'The road is clear. Thank goodness.'], ['hesk', 'My wagon needs both parties round it again, and my reserves from the top left too.']]
            : [['hesk', 'The road is clear. Thank goodness.'], ['hesk', 'My wagon needs both parties round it again, all the way to the west fields.']],
          { kind: 'setObjective', text: reservesReady
            ? "The road is clear. Hesk's reserves are here. The rearguard must get the wagon to the west fields."
            : 'The road is clear. Escort the wagon to the west fields.', counter: TIME, also: [REARGUARD] },
          { target: { regionId: 'west-fields' } }),
          { kind: 'activateTrigger', triggerId: 'a-pursuit-call' },
          { kind: reservesReady ? 'deactivateTrigger' : 'activateTrigger', triggerId: 'a-reserves-call' },
          ...AMBUSHES.map((_a, i) => ({ kind: 'activateTrigger', triggerId: `a-call-${i + 1}` }) as const),
        ],
      })),
      // Threat calls, said once as each loss draws near.
      trigger('a-threat-block', {
        conditions: [{ kind: 'roundTimerAtMost', timerId: 'clear-road', ticks: 20 * 60 }],
        effects: [chatter(['hesk', 'Twenty seconds to clear that road. Soon my wagon will never get past it.'])],
      }),
      trigger('a-threat-rearguard', {
        conditions: [{ kind: 'lostAtLeast', side: PLAYER_SIDE, atLeast: REARGUARD_LOSS_LIMIT - REARGUARD_WARNING, role: 'combatant' }],
        effects: [chatter(['hesk', `Only ${REARGUARD_WARNING} of the rearguard left standing. Lose them and my wagon stops for good.`])],
      }),
      trigger('a-threat-time', {
        conditions: [{ kind: 'roundTimerAtMost', timerId: 'time', ticks: 30 * 60 }],
        effects: [chatter(['hesk', 'Half a minute before they catch us. The west fields, quickly!'])],
      }),
      // The train inside the marked west fields at the end of its road is through.
      trigger('b-through', {
        conditions: [{ kind: 'entityInRegion', entityId: 'baggage', regionId: 'west-fields' }],
        effects: [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: 'throughTheWood' }],
      }),
      trigger('c-blocked', {
        enabled: false,
        conditions: [{ kind: 'roundTimerExpired', timerId: 'clear-road' }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'blocked' }],
      }),
      trigger('c-overrun', {
        conditions: [{ kind: 'or', children: [{ kind: 'forceExhausted', side: PLAYER_SIDE }, { kind: 'lostAtLeast', side: PLAYER_SIDE, atLeast: REARGUARD_LOSS_LIMIT, role: 'combatant' }] }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'overrun' }],
      }),
      trigger('d-caught', {
        conditions: [{ kind: 'roundTimerExpired', timerId: 'time' }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'caught' }],
      }),
    ],
    hud: {
      outcomes: {
        throughTheWood: 'Hesk’s wagon reached the west fields.',
        blocked: 'The road stayed blocked too long.',
        overrun: 'No one in the rearguard survived to escort the wagon.',
        caught: 'The enemy caught up before the wagon reached the fields.',
      },
    },
  },
};
