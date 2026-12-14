/** Brand divides the defence between the border post and its only road home. */

import outpostMap from '../../maps/campaign/outpost.json';
import { parseMapData } from '../core/index';
import type { Effect, ObjectiveCounter, Trigger } from '../core/index';
import { chatter, order } from './dialogue';
import { ENEMY_SIDE, PLAYER_SIDE } from './scenario';
import type { Scenario } from './scenario';

const HOLD_SECONDS = 75;
/** Archer volleys: about half a veteran's health over the eight seconds, so standing under them is a cost, not a death. */
const ARCHER_DPS = 1.6;
/** Most of ours that may still be on the field when the column cuts the road: the rest got out, and those few are lost. */
const LEFT_ON_FIELD = 4;
const CUT_OFF_AFTER = 35;
const BEAT_SECONDS = 12;
/** New assaults on the outpost, after the two opening waves: each sets off about 4 s before it is at the river (arrivals). */
const ASSAULT_SECONDS = [14, 26, 38, 50, 62];
/** A small party sent between the opening waves and the first assault, so the garrison is not idle while the big ones are still marching. */
const PARTIES: { seconds: number; wood: boolean; count: number }[] = [{ seconds: 8, wood: false, count: 5 }];
/** Raids on the hamlet: the first comes 20 s after the outpost's first assault; none shares a beat with another call. */
const HAMLET_RAIDS = [
  { seconds: 31, count: 11 }, { seconds: 43, count: 11 }, { seconds: 56, count: 12 }, { seconds: 68, count: 12 },
];
/** Brand's call on each new assault on the outpost. */
const ASSAULT_CALLS: readonly (readonly [string, string])[] = [
  ['brand', 'Another assault. They will go for whichever post we have thinned.'],
  ['brand', 'They are coming again, more of them, at our weaker post.'],
  ['brand', 'Bigger this time. Whichever post we left light, they want it.'],
  ['brand', 'Another push. Not long now.'],
  ['brand', 'Their last big push. Hold.'],
];
/** Brand's call on each later raid on the hamlet; the first is an order. */
const HAMLET_CALLS: readonly (readonly [string, string])[] = [
  ['brand', 'More raiders on the hamlet.'],
  ['brand', 'The hamlet is hit again.'],
  ['brand', 'Raiders on the hamlet once more. Hold the road home.'],
];
const parsed = parseMapData(JSON.stringify(outpostMap));
if (!parsed.ok) throw new Error(`Invalid Outpost map: ${parsed.reason}`);

const HOLD: ObjectiveCounter = { kind: 'timer', timerId: 'hold', label: 'hold', at: { pointId: 'outpost' } };
const OUTPOST: ObjectiveCounter = { kind: 'pointsOwned', pointIds: ['outpost'], side: PLAYER_SIDE, label: 'outpost must hold' };
const HAMLET: ObjectiveCounter = { kind: 'pointsOwned', pointIds: ['hamlet'], side: PLAYER_SIDE, label: 'hamlet road must hold' };
const NEXT: ObjectiveCounter = { kind: 'timer', timerId: 'assault', label: 'assaults grow', at: { pointId: 'outpost' } };
const ROAD: ObjectiveCounter = { kind: 'timer', timerId: 'cut-off', label: 'road cut', at: { regionId: 'exit' } };
const AWAY: ObjectiveCounter = { kind: 'evacuated', side: PLAYER_SIDE, label: 'off the west edge', at: { regionId: 'exit' } };
const STILL_OUT: ObjectiveCounter = { kind: 'inRegion', side: PLAYER_SIDE, regionId: 'field', label: 'still on the field' };

function trigger(id: string, conditions: Trigger['conditions'], effects: Effect[], enabled = true, once = true): Trigger {
  return { id, when: 'everyTick', conditions, effects, once, enabled };
}
function at(seconds: number): Trigger['conditions'] { return [{ kind: 'timerElapsed', ticks: seconds * 60 }]; }
function holdLine(text: string, next = true): Extract<Effect, { kind: 'setObjective' }> {
  return { kind: 'setObjective', text, counter: HOLD, also: [OUTPOST, HAMLET, ...(next ? [NEXT] : [])] };
}
/**
 * A new assault, after the opening waves: it makes for whichever post holds fewer of ours at dispatch — the outpost by
 * its bridge or wood approach, or the hamlet round by the north lane.
 */
function postAssault(wood: boolean, count: number): Effect {
  return { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: wood ? 'wood-muster' : 'bridge-muster', count, engage: 10,
    routeOptions: [
      { watch: 'outpost-ring', route: wood ? ['wood-edge', 'watch-knoll', 'outpost-yard'] : ['bridge', 'outpost-yard'] },
      { watch: 'hamlet-ring', route: ['wood-edge', 'raid-lane', 'hamlet-raid', 'hamlet-yard'] },
    ] };
}
function assault(wood: boolean, count: number, withdrawing = false): Effect {
  return { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: wood ? 'wood-muster' : 'bridge-muster', count,
    routeOptions: [
      { watch: 'bridge-watch', route: ['bridge', 'outpost-yard'] },
      { watch: 'wood-watch', route: ['wood-edge', 'watch-knoll', 'outpost-yard'] },
      { watch: 'shallows-watch-zone', route: ['shallows', 'outpost-yard'] },
    ].map(option => ({ ...option, route: [...option.route, ...(withdrawing ? ['hamlet-ready', 'exit'] : [])] })), engage: 10 };
}

export const outpostScenario: Scenario = {
  id: 'outpost',
  name: 'Outpost',
  briefing: 'Maren’s warning reached Captain Brand. He built this outpost. Hold the outpost and the hamlet until the army gets away. ' +
    'Their assaults grow and go for whichever post is thinner, and their archers shoot at the post we hold hardest. ' +
    'Lose the outpost or the hamlet during the hold and the army is caught. Then get out west. If we leave five behind when their column cuts the road, we fail.',
  manoeuvre: true,
  pace: true,
  arrivals: true,
  timeLimit: Infinity,
  forces: { [PLAYER_SIDE]: { armySize: 0, reinforcementPool: 0 }, [ENEMY_SIDE]: { armySize: 0, reinforcementPool: 0 } },
  map: parsed.map,
  ruleset: {
    timers: [
      { id: 'assault', kind: 'clock', startTicks: BEAT_SECONDS * 60 },
      { id: 'hold', kind: 'clock', startTicks: HOLD_SECONDS * 60 },
      { id: 'cut-off', kind: 'clock', startTicks: CUT_OFF_AFTER * 60 },
    ],
    triggers: [
      trigger('a-brief', [], [
        { kind: 'stopTimer', timerId: 'cut-off' }, { kind: 'stopTimer', timerId: 'assault' },
        ...order([
          ['brand', 'Hold the outpost and the hamlet for 75 seconds. Lose either and the army’s trapped.'],
          ['brand', 'Then we’ve got 35 seconds to get west. At least one of us has to make it.'],
          ['brand', 'If we leave five behind when their column cuts the road, we fail.'],
        ], holdLine('Hold the outpost and hamlet for 75 seconds.', false), { target: { pointId: 'outpost' }, pause: true }),
      ]),
      trigger('a-wave-1', at(2), [assault(false, 6), chatter(['brand', 'Here they come. Steady on the palisade.']), holdLine('The first attack has begun. Hold the outpost and the hamlet.', false)]),
      trigger('a-wave-2', at(5), [assault(true, 6), chatter(['brand', 'The pickets are taking the first of it. Good lads.']), holdLine('Your forward posts are under attack. Keep control of the outpost and the hamlet.')]),
      // The assault clock counts down to each new assault on the outpost.
      trigger('a-assault-clock', at(ASSAULT_SECONDS[0]! - BEAT_SECONDS), [{ kind: 'startTimer', timerId: 'assault' }]),
      ...ASSAULT_SECONDS.map((seconds, n) => {
        const i = n + 1;
        return trigger(`a-new-assault-${i}`, at(seconds), [
          postAssault(i % 2 === 0, i > 2 ? 10 : 6),
          i < ASSAULT_SECONDS.length ? { kind: 'addTime' as const, timerId: 'assault', ticks: BEAT_SECONDS * 60 } : { kind: 'stopTimer' as const, timerId: 'assault' },
          chatter(ASSAULT_CALLS[n]!),
          holdLine(`Wave ${i + 2} is coming. Hold both posts.`, i < ASSAULT_SECONDS.length),
        ]);
      }),
      ...PARTIES.map(({ seconds, wood, count }, i) => trigger(`a-party-${i + 1}`, at(seconds), [assault(wood, count)])),
      // The hamlet opens as a second front only once the outpost has had its first fight,
      // and every raid is called as it sets off, long before the hamlet is outnumbered.
      ...HAMLET_RAIDS.map(({ seconds, count }, i) => trigger(`a-hamlet-raid-${i}`, at(seconds), [
        { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'hamlet-raid', count, route: ['hamlet-yard'], engage: 10, enter: 'raid-lane' },
        ...(i === 0
          ? order([['brand', 'Raiders are making for the hamlet. Lose it and our road home goes with it.']],
            holdLine('Raiders are attacking the hamlet. Send troops to defend it.'), { target: { pointId: 'hamlet' } })
          : [chatter(HAMLET_CALLS[i - 1]!), holdLine('Raiders are attacking the hamlet. Send troops to defend it.')]),
      ])),
      ...[34, 64].map(seconds => trigger(`a-reinforcements-${seconds}`, at(seconds), [
        { kind: 'spawnUnits', side: PLAYER_SIDE, regionId: 'hamlet-muster', count: 8, route: ['hamlet-ready'], free: true },
        // Said over play, three seconds after the order to send the reserve to the hamlet, whose ring stays up.
        chatter(seconds === 34 ? ['brand', 'Eight volunteers from the hamlet are on their way.']
          : ['brand', 'The hamlet’s sending eight more.']),
        holdLine('Help is coming from the hamlet.', seconds < ASSAULT_SECONDS[ASSAULT_SECONDS.length - 1]!),
      ])),
      ...[45, 60].map(seconds => trigger(`a-archers-${seconds}`, at(seconds), [
        { kind: 'bombard', side: PLAYER_SIDE,
          regionIds: ['palisade-north-sector', 'palisade-gate-sector', 'palisade-south-sector', 'bridge-watch', 'wood-watch', 'shallows-watch-zone', 'hamlet-shell'],
          dps: ARCHER_DPS, warnTicks: 6 * 60, ticks: 8 * 60 },
        // Said over play: the archers mark the post we hold hardest; standing there costs men, leaving it invites the next assault.
        chatter(...(seconds === 45
          ? [['brand', 'Archers, on the post we hold hardest. Every man who stands there bleeds.'],
            ['brand', 'Thin it, and their next assault goes there instead.']] as [string, string][]
          : [['brand', 'Archers again, on our strongest post. Stand and bleed, or give ground.']] as [string, string][])),
        holdLine('Archers are targeting your larger group. Keep both posts under your control.'),
      ])),
      trigger('a-road-cutters', at(68), [
        { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'road-cutters', count: 6, route: ['hamlet-ready', 'exit'], engage: 10 },
      ]),
      trigger('a-withdrawal-cutters', at(76), [
        { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'hamlet-raid', count: 4, route: ['hamlet-yard', 'exit'], engage: 10 },
      ]),
      trigger('a-hold', [{ kind: 'roundTimerExpired', timerId: 'hold' }], [
        { kind: 'deactivateTrigger', triggerId: 'c-outpost-lost' }, { kind: 'deactivateTrigger', triggerId: 'c-hamlet-lost' },
        { kind: 'activateTrigger', triggerId: 'b-evacuate' }, { kind: 'activateTrigger', triggerId: 'b-withdraw' },
        assault(true, 16, true), assault(false, 18, true),
        { kind: 'stopTimer', timerId: 'assault' }, { kind: 'startTimer', timerId: 'cut-off' },
        ...order([
          ['brand', 'That will do. The army is clear. Every survivor out west, before their column cuts the road.'],
        ], { kind: 'setObjective', text: 'Fall back west past the hamlet. Leave the map before the enemy cuts the road.', counter: AWAY, also: [STILL_OUT, ROAD] },
        { target: { regionId: 'exit' } }),
      ]),
      ...[87, 100].map(seconds => trigger(`a-pursuit-${seconds}`, at(seconds), [
        { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'wood-muster', count: 12, route: ['wood-edge', 'hamlet-ready', 'exit'], engage: 10 },
        chatter(['brand', seconds === 87 ? 'Their column is closing on the road. Keep moving.' : 'They are still on us. Do not stop now.']),
        { kind: 'setObjective', text: 'The enemy column is closing in. Move your troops off the west edge.', counter: AWAY, also: [STILL_OUT, ROAD] },
      ])),
      // Threat calls, said once as each loss draws near.
      trigger('a-threat-outpost', [{ kind: 'pointOwnedBy', pointId: 'outpost', side: PLAYER_SIDE }, { kind: 'not', child: { kind: 'roundTimerExpired', timerId: 'hold' } },
        { kind: 'countInRegion', side: ENEMY_SIDE, regionId: 'outpost-yard', atLeast: 6 }],
        [chatter(['brand', 'They are inside the outpost. Throw them out, or it falls.'])]),
      trigger('a-threat-hamlet', [{ kind: 'pointOwnedBy', pointId: 'hamlet', side: PLAYER_SIDE }, { kind: 'not', child: { kind: 'roundTimerExpired', timerId: 'hold' } },
        { kind: 'countInRegion', side: ENEMY_SIDE, regionId: 'hamlet-yard', atLeast: 6 }],
        [chatter(['brand', 'Raiders inside the hamlet. If it falls, our road home goes.'])]),
      trigger('a-threat-cut-off', [{ kind: 'roundTimerAtMost', timerId: 'cut-off', ticks: 8 * 60 }, { kind: 'countInRegion', side: PLAYER_SIDE, regionId: 'field', atLeast: LEFT_ON_FIELD + 1 }],
        [chatter(['brand', 'Their column has nearly cut the road, and too many of us are still out. Move!'])]),
      trigger('b-evacuate', [], [{ kind: 'evacuate', side: PLAYER_SIDE, regionId: 'exit' }], false, false),
      trigger('b-withdraw', [{ kind: 'evacuatedAtLeast', side: PLAYER_SIDE, atLeast: 1 }, { kind: 'forceExhausted', side: PLAYER_SIDE }],
        [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: 'withdrew' }], false),
      trigger('c-hamlet-lost', [{ kind: 'pointOwnedBy', pointId: 'hamlet', side: ENEMY_SIDE }], [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'hamletLost' }]),
      trigger('c-outpost-lost', [{ kind: 'pointOwnedBy', pointId: 'outpost', side: ENEMY_SIDE }], [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'outpostLost' }]),
      trigger('d-overrun', [{ kind: 'forceExhausted', side: PLAYER_SIDE }], [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'overrun' }]),
      // When the road is cut, the garrison got away if some of it is off the edge and no more than LEFT_ON_FIELD are still
      // out (those few are left behind); otherwise it is cut off. The win is judged first, so the loss stays the road
      // clock's own and the HUD warns as it runs down.
      trigger('e-cut-away', [{ kind: 'and', children: [
        { kind: 'roundTimerExpired', timerId: 'cut-off' },
        { kind: 'evacuatedAtLeast', side: PLAYER_SIDE, atLeast: 1 },
        { kind: 'not', child: { kind: 'countInRegion', side: PLAYER_SIDE, regionId: 'field', atLeast: LEFT_ON_FIELD + 1 } },
      ] }], [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: 'withdrew' }]),
      trigger('e-cut-off', [{ kind: 'roundTimerExpired', timerId: 'cut-off' }], [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'cutOff' }]),
    ],
    hud: { outcomes: {
      withdrew: 'The army got away. So did the garrison.',
      hamletLost: 'The enemy took the hamlet before the army got away.',
      outpostLost: 'The enemy took the outpost before the army got away.',
      overrun: 'The garrison was wiped out.',
      cutOff: 'The enemy cut the road west before enough of your troops escaped.',
    } },
  },
};
