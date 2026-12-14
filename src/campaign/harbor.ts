/**
 * Act 2, mission 5 — Gullhaven (id `harbor`; last stand / protect). The retreat has
 * reached the kingdom's last port on the border coast. The player holds the quay at
 * the head of the basin while the refugees wait out on the mole for the ships. The
 * landward line has three ways through: the cliff path under Gull Head, the Land Gate
 * the enemy already holds (its guard dug in), and the tide-mill bridge over the creek.
 * Waves come down each about every twelve seconds, called on the objective line (never by way)
 * as they set off — and three times in the hold enemy boats land on the mole head behind the
 * quay, each called ahead and each with a landward column at the same moment, so the quay and
 * the mole are two fronts at once. Fishers row in to the mole mid-hold and join the player. When the
 * relief lands the ships take the refugees off — only from the mole, so any the player hid
 * in the town must be walked back to it — the enemy throws everything it has
 * down all three ways, and the tide turns if the player retakes the Land Gate before
 * the enemy regroups. Losing the quay, too many refugees, or the whole force ends it.
 */

import harborMap from '../../maps/campaign/harbor.json';
import { parseMapData } from '../core/index';
import type { Effect, ObjectiveCounter, Trigger } from '../core/index';
import { chatter, order } from './dialogue';
import { ENEMY_SIDE, PLAYER_SIDE } from './scenario';
import type { Scenario } from './scenario';

/** When the relief lands, and how many dots it brings. */
const RELIEF_SECONDS = 90;
const RELIEF_SIZE = 24;
/** How long after the relief lands the Land Gate must be stormed, before the enemy regroups. */
const COUNTER_SECONDS = 45;
/** Fishers who row in to the mole head mid-hold and join whoever comes for them. */
const FISHERS_SECONDS = 44;
const FISHERS = 10;

type Way = 'cliff' | 'gate' | 'street' | 'bridge' | 'mole';

/** Where each way's waves set off and the way they march. */
const WAYS: Record<Way, { from: string; route: string[] }> = {
  cliff: { from: 'north-shore', route: ['cliff-path', 'shore-road', 'fish-lane', 'quay-yard'] },
  gate: { from: 'land-road', route: ['land-gate', 'high-street', 'quay-yard'] },
  // The gate's own sally, out of the gate they hold and straight down the street.
  street: { from: 'land-gate', route: ['high-street', 'quay-yard'] },
  bridge: { from: 'saltings-road', route: ['tide-mill-bridge', 'mill-lane', 'rope-lane', 'quay-yard'] },
  mole: { from: 'mole-head', route: ['mole-west'] },
};

/** The landing call: boats at sea, making for the mole, from `LANDING_WARNING` seconds before they beach. */
const BOATS_CALL = 'Enemy boats are heading for the refugees on the mole.';

/** How long before each landing on the mole the objective line calls it: the boats are in sight from then. */
const LANDING_WARNING = 15;

/**
 * The hold, by seconds since the start: waves by way, setting off (or, by boat, landing) at
 * `at`, about every twelve seconds. Every landing comes with a landward column, so the main body
 * cannot simply shift: the quay and the mole are both fronts at once. A landward call that falls in
 * a landing's warning still names the boats, so the landing stays on the objective line.
 */
const BEATS: readonly { at: number; by: Partial<Record<Way, number>> }[] = [
  { at: 2, by: { street: 3 } },
  { at: 14, by: { cliff: 2, bridge: 2 } },
  { at: 26, by: { mole: 4, gate: 2 } },
  { at: 38, by: { cliff: 3, bridge: 2 } },
  { at: 52, by: { mole: 5, gate: 3 } },
  { at: 64, by: { cliff: 2, bridge: 2 } },
  { at: 78, by: { mole: 5, cliff: 2, bridge: 3 } },
];

/** Every beat's objective line: each wave called as it sets off, and each landing called `LANDING_WARNING` seconds ahead. */
const LANDINGS = BEATS.filter((b) => b.by.mole !== undefined).map((b) => b.at);
/** Whether boats are at sea, called and not yet ashore, at `at`. */
const boatsAtSea = (at: number): boolean => LANDINGS.some((l) => at > l - LANDING_WARNING && at < l);
const CALLS: readonly { at: number; by?: Partial<Record<Way, number>>; text: string }[] = BEATS.flatMap(({ at, by }) => [
  ...(by.mole === undefined
    ? []
    : [{ at: at - LANDING_WARNING, text: BOATS_CALL }]),
  { at, by, text: boatsAtSea(at) ? `${coming(by)} Boats are heading for the mole.` : coming(by) },
]).sort((a, b) => a.at - b.at);

/**
 * What the cast says with each call, over play: the first landing is an order that rings the mole; later landings and
 * every landward wave are news. Each says what they are making for and what is at stake, never where they land.
 */
function spoken(text: string, i: number): Effect[] {
  if (text === BOATS_CALL) {
    return i === CALLS.findIndex((c) => c.text === text)
      ? order([['maren', 'Enemy boats. Cover the mole. If they land unmet, the refugees die.']], say(text), { target: { regionId: 'mole' } })
      : [chatter(['hesk', 'More boats, making for the mole. The refugees cannot fight them alone.']), say(text)];
  }
  const news: Record<string, readonly [string, string]> = {
    'Enemy troops have landed on the mole.': ['hesk', 'They are ashore on the mole, among the refugees.'],
    'Enemy troops have landed on the mole and are attacking the quay.': ['hesk', 'They are on the mole, and more are coming for the quay.'],
    'Enemy troops are approaching the quay.': ['maren', 'Here they come. Hold the quay.'],
    'A large enemy force is approaching the quay.': ['maren', 'They are coming for the quay in strength. If it falls, so does Gullhaven.'],
  };
  const base = text.replace(' Boats are heading for the mole.', '');
  return [chatter(news[base]!), say(text)];
}

/** The last throw when the relief lands: every landward way at once. */
const LAST_THROW: Partial<Record<Way, number>> = { cliff: 3, gate: 3, bridge: 3 };

const parsed = parseMapData(JSON.stringify(harborMap));
if (!parsed.ok) throw new Error(`Invalid Harbor map: ${parsed.reason}`);

/** The refugees are the map's civilians; losing five of them fails the mission. */
const REFUGEES = parsed.map.entities.filter((e) => e.kind === 'unit' && e.role === 'civilian').length;
const REFUGEE_LOSS_LIMIT = 5;
/** The quay, counted on the line from the start: it is lost the moment they take it. */
const QUAY: ObjectiveCounter = { kind: 'pointsOwned', side: PLAYER_SIDE, pointIds: ['quay'], label: 'quay', at: { pointId: 'quay' } };
const LOST: ObjectiveCounter = { kind: 'lost', side: PLAYER_SIDE, target: REFUGEE_LOSS_LIMIT, role: 'civilian', label: 'lost', at: { regionId: 'mole' } };
/** Half the refugees the port can lose: when that many are dead, Hesk repeats the loss limit. */
const REFUGEES_HALF = Math.floor(REFUGEE_LOSS_LIMIT / 2);
/** Seconds of the enemy's regrouping left when Maren warns that the Land Gate must fall now. */
const REGROUP_WARNING = 15;
const say = (text: string): Extract<Effect, { kind: 'setObjective' }> => ({ kind: 'setObjective', text, counter: LOST, also: [QUAY] });

function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

function waves(by: Partial<Record<Way, number>>): Effect[] {
  return (Object.keys(by) as Way[]).map(
    (w): Effect => ({ kind: 'spawnUnits', side: ENEMY_SIDE, regionId: WAYS[w].from, count: by[w]!, route: WAYS[w].route, hunt: true, ...(w === 'mole' ? { emerge: 'mole-head' } : w === 'street' ? { emerge: 'land-gate' } : {}) }),
  );
}

/** A wave's call: what it is making for — the mole for a landing, else the quay — never the way it comes. */
function coming(by: Partial<Record<Way, number>>): string {
  if (by.mole !== undefined) return Object.keys(by).length === 1 ? 'Enemy troops have landed on the mole.' : 'Enemy troops have landed on the mole and are attacking the quay.';
  return Object.keys(by).length === 1 ? 'Enemy troops are approaching the quay.' : 'A large enemy force is approaching the quay.';
}

export const harborScenario: Scenario = {
  id: 'harbor',
  name: 'Gullhaven',
  briefing:
    `Hesk got ${REFUGEES} people out of Coldbeck by train. Now Lieutenant Maren has to get them aboard ship. ` +
    'Enemy boats are heading for the refugees on the mole. Enemy troops are approaching the quay. ' +
    `Lose the quay, or ${REFUGEE_LOSS_LIMIT} of the refugees, and the port is lost. ` +
    'The refugees can shelter in port, but they must return to the mole to board. Then retake the Land Gate before they regroup.',
  manoeuvre: true,
  pace: true,
  arrivals: true,
  timeLimit: RELIEF_SECONDS,
  // The enemy is only the gate's guard and its waves: owning no point, the AI presses the
  // quay with every wave that arrives (an owned point would be its rally, where the waves
  // would mass instead), and with no pool it cannot grind the counter-attack down.
  forces: {
    [PLAYER_SIDE]: { armySize: 0, reinforcementPool: 0 },
    [ENEMY_SIDE]: { armySize: 0, reinforcementPool: 0 },
  },
  map: parsed.map,
  // Triggers run in id order each tick: the objective, waves, and relief (`a-*`) run
  // first, the gate retaken (`b-tide`) is awarded before any loss is judged, and the
  // losses follow (`c-*` to `f-*`).
  ruleset: {
    // The boats are drawn from how far `boats` has run; a clock, so it shows no overtime.
    // `regroup` is the enemy's time to regroup once the relief is ashore, counted on the line past the spent HUD clock.
    timers: [
      { id: 'boats', kind: 'clock', startTicks: (RELIEF_SECONDS + COUNTER_SECONDS + 10) * 60 },
      { id: 'regroup', kind: 'clock', startTicks: COUNTER_SECONDS * 60 },
    ],
    triggers: [
      trigger('a-brief', {
        effects: [
          { kind: 'stopTimer', timerId: 'regroup' },
          ...order([
            ['maren', `Hold the quay until relief arrives. Then we’ve got ${COUNTER_SECONDS} seconds to retake the Land Gate.`],
            ['maren', `Lose the quay, our last defender or ${REFUGEE_LOSS_LIMIT} of our ${REFUGEES} refugees and we’re finished.`],
            ['hesk', 'Every survivor must board at the mole. Anyone not on it when they sail is left behind.'],
          ], say('Defend the quay and protect the refugees until help arrives.'), { target: { pointId: 'quay' }, pause: true }),
        ],
      }),
      ...CALLS.map(({ at, by, text }, i) =>
        trigger(`a-beat-${String(i + 1).padStart(2, '0')}`, {
          conditions: [{ kind: 'timerElapsed', ticks: at * 60 }],
          effects: [...waves(by ?? {}), ...spoken(text, i)],
        }),
      ),
      trigger('a-fishers', {
        conditions: [{ kind: 'timerElapsed', ticks: FISHERS_SECONDS * 60 }],
        effects: [
          { kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'mole-head', count: FISHERS, route: ['mole-west'], free: true, emerge: 'mole-head' },
          chatter(['hesk', 'Fishers have rowed in to the mole. They will fight for you.']),
        ],
      }),
      trigger('a-relief', {
        conditions: [{ kind: 'timerElapsed', ticks: RELIEF_SECONDS * 60 }],
        effects: [
          { kind: 'activateTrigger', triggerId: 'b-embark' },
          { kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'mole-head', count: RELIEF_SIZE, emerge: 'mole-head' },
          ...waves(LAST_THROW),
          { kind: 'setCapturable', pointId: 'gate', sides: 'all' },
          { kind: 'deactivateTrigger', triggerId: 'c-quay-lost' },
          { kind: 'startTimer', timerId: 'regroup' },
          ...order([
            ['maren', 'The relief is ashore. The ships take only those on the mole, and every refugee must be there.'],
            ['maren', 'And the Land Gate must be ours before they regroup, or this was all for nothing.'],
          ], {
            kind: 'setObjective',
            text: 'Help has arrived. Bring the refugees to the mole to board the ships. Retake the Land Gate.',
            counter: { kind: 'pointsOwned', side: PLAYER_SIDE, pointIds: ['gate'], label: 'gate' },
            also: [
              { kind: 'evacuated', side: PLAYER_SIDE, role: 'civilian', target: REFUGEES, label: 'away', at: { regionId: 'mole' } },
              LOST,
              { kind: 'timer', timerId: 'regroup', label: 'regroup', at: { pointId: 'gate' } },
            ],
          }, { target: { pointId: 'gate' } }),
        ],
      }),
      // The threats as they change: half the refugee margin gone, and the regrouping nearly done.
      trigger('a-warn-refugees', {
        conditions: [{ kind: 'lostAtLeast', side: PLAYER_SIDE, atLeast: REFUGEES_HALF, role: 'civilian' }, { kind: 'not', child: { kind: 'lostAtLeast', side: PLAYER_SIDE, atLeast: REFUGEES_HALF + 1, role: 'civilian' } }],
        effects: [chatter(['hesk', `${REFUGEES_HALF} refugees dead. If ${REFUGEE_LOSS_LIMIT} of the ${REFUGEES} refugees die, Gullhaven is lost.`])],
      }),
      trigger('a-warn-regroup', {
        conditions: [
          { kind: 'timerElapsed', ticks: RELIEF_SECONDS * 60 },
          { kind: 'roundTimerAtMost', timerId: 'regroup', ticks: REGROUP_WARNING * 60 },
          { kind: 'not', child: { kind: 'pointOwnedBy', pointId: 'gate', side: PLAYER_SIDE } },
        ],
        effects: [chatter(['maren', 'They have nearly regrouped. Without the Land Gate, we are finished.'])],
      }),
      // The ships berth at the mole: a refugee there once the relief is in is taken off.
      trigger('b-embark', {
        once: false,
        enabled: false,
        effects: [{ kind: 'evacuate', side: PLAYER_SIDE, regionId: 'mole', role: 'civilian' }],
      }),
      trigger('b-tide', {
        conditions: [
          { kind: 'pointOwnedBy', pointId: 'gate', side: PLAYER_SIDE },
          { kind: 'evacuatedAtLeast', side: PLAYER_SIDE, atLeast: 1, role: 'civilian' },
          { kind: 'noneOnField', side: PLAYER_SIDE, role: 'civilian' },
          { kind: 'not', child: { kind: 'lostAtLeast', side: PLAYER_SIDE, atLeast: REFUGEE_LOSS_LIMIT, role: 'civilian' } },
        ],
        effects: [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: 'tideTurned' }],
      }),
      trigger('c-quay-lost', {
        conditions: [{ kind: 'pointOwnedBy', pointId: 'quay', side: ENEMY_SIDE }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'quayLost' }],
      }),
      trigger('d-refugees-lost', {
        conditions: [{ kind: 'lostAtLeast', side: PLAYER_SIDE, atLeast: REFUGEE_LOSS_LIMIT, role: 'civilian' }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'refugeesLost' }],
      }),
      trigger('e-overrun', {
        conditions: [{ kind: 'forceExhausted', side: PLAYER_SIDE }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'overrun' }],
      }),
      trigger('f-left-behind', {
        conditions: [
          { kind: 'roundTimerExpired', timerId: 'regroup' },
          { kind: 'not', child: { kind: 'noneOnField', side: PLAYER_SIDE, role: 'civilian' } },
        ],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'leftBehind' }],
      }),
      trigger('f-regrouped', {
        conditions: [{ kind: 'roundTimerExpired', timerId: 'regroup' }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'regrouped' }],
      }),
    ],
    hud: {
      outcomes: {
        tideTurned: 'The refugees sailed. We hold the gate.',
        leftBehind: 'The ships left before all the refugees could board.',
        quayLost: 'The quay fell.',
        refugeesLost: `We lost ${REFUGEE_LOSS_LIMIT} refugees.`,
        overrun: 'The last defender fell.',
        regrouped: 'The enemy regrouped before you could retake the Land Gate.',
      },
    },
  },
};
