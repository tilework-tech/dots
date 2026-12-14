/**
 * Act 2 — Greyfang Pass. The enemy's plans for the spring lie in the map room of its fort
 * across Greyfang Pass, with its war camp behind it. A squad of rangers goes in by night:
 * by the road and the west gate, by the goat track under the crags to the postern, or by
 * the gorge and the culvert. Every soldier in the pass keeps watch a little way round him;
 * every moment any of them sees the squad brings the alarm nearer, and every moment no one
 * does lets it fade again (the objective line shows how near it is). A watchman who sees a
 * ranger walks after him, so the squad cuts each one down together and fast rather than
 * slipping away from him, and slips out of sight to let the watch settle. The plans are
 * carried by whichever ranger picks them up and dropped where he falls; the theft is found
 * once they are halfway home, level with Eagle Rock, or a little while after they leave the
 * table, whichever comes first — so every raid that gets the plans out has to fight its way home.
 * The alarm turns the guard out of the hall to hunt the squad and the whole garrison and camp
 * out for the map room, sends riders down the road to seal the pass mouth, and lights a beacon that brings the hill patrols up the goat
 * track and the gorge — into the face of a squad on its way out. The riders and the patrols
 * turn on any ranger who comes near them on their way rather than march past. Once the riders have sealed
 * the pass mouth, half a minute after the alarm, the raid has failed, so a squad that raises
 * the alarm anywhere short of the way out has lost. The plans have to reach friendly ground
 * before dawn; the raid fails outright only once every ranger has fallen.
 */

import passMap from '../../maps/campaign/pass.json';
import { parseMapData, RIDER_SPEED } from '../core/index';
import type { Condition, Effect, Trigger } from '../core/index';
import { chatter, order } from './dialogue';
import { ENEMY_SIDE, PLAYER_SIDE } from './scenario';
import type { Scenario } from './scenario';

/** How far round himself a watchman sees (a ranger sees 26), and one up a watchtower. */
const WATCH_RADIUS = 14;
const TOWER_RADIUS = 24;
/** Watchmen up a tower (a closed stone ring no one can reach) have ids starting so. */
const TOWER_PREFIX = 'tower-';
/** Seconds of sighting, less those since faded while unseen, that raise the alarm. */
const GRACE_SECONDS = 7;
/** Ticks unseen for each tick the alarm meter fades: the watch settles at a third of the speed it is roused. */
const FADE_EVERY = 3;
const FADE_PULSE = 'fade-pulse';
/** Seconds after the plans are taken that the theft is found, if they are not halfway home before then. */
const FOUND_AFTER = 45;
/** The ground west of Eagle Rock: the plans carried into it are missed, and the alarm goes up. */
const HALFWAY = 'halfway';
/** The squad's size: the raid has failed once every one of them has fallen. */
const SQUAD = 12;
/** Seconds until dawn. */
const DAWN = 150;
/** The guard that turns out of the hall beside the map room when the alarm goes up. */
const GUARD = 8;
/** Riders the alarm sends down the road to seal the pass mouth, and the seconds they take to seal it. */
const RIDERS = 16;
const SEAL_SECONDS = 30;
/** The hill patrols the alarm beacon calls in: up the goat track and up the gorge from the pass mouth. */
const HILL_PATROLS: readonly { from: string; route: string[] }[] = [
  { from: 'hills-north', route: ['goat-track'] },
  { from: 'hills-south', route: ['gorge'] },
];
const HILL_PATROL = 2;
/**
 * The clocks, stopped on the first tick: the watch's alarm meter (it runs while the squad is
 * seen, is wound back while it is not, and raises the alarm when it runs out — a `clock`, so
 * running out is never the HUD's overtime), and the theft's, long enough never to run out.
 */
const SEEN = { id: 'seen', seconds: GRACE_SECONDS };
const SINCE_THEFT = { id: 'since-theft', seconds: 600 };
/** The riders' ride to the pass mouth, started by the alarm: the plans must be out before it runs out. */
const SEALED = { id: 'sealed', seconds: SEAL_SECONDS };
/** Seconds left on the riders' ride, and before dawn, when Tam warns of them. */
const SEALED_WARNING = 10;
const DAWN_WARNING = 20;

/** Roving soldiers who cross the track throughout the raid: where each is posted, where he comes out of, and when he sets out. */
const PATROLS: readonly { regionId: string; emerge?: string; at: number }[] = [
  { regionId: 'track-middle', emerge: 'track-east', at: 4 },
  { regionId: 'track-east', emerge: 'track-east', at: 30 },
  { regionId: 'guardroom', emerge: 'guardroom', at: 46 },
  { regionId: 'goat-track', emerge: 'track-east', at: 58 },
  { regionId: 'track-west', at: 70 },
  { regionId: 'track-west', at: 84 },
  { regionId: 'track-west', at: 98 },
  { regionId: 'track-west', at: 112 },
  { regionId: 'track-west', at: 126 },
];

const parsed = parseMapData(JSON.stringify(passMap));
if (!parsed.ok) throw new Error(`Invalid Greyfang Pass map: ${parsed.reason}`);

/** Every enemy soldier on the map keeps watch. */
const WATCHMEN = parsed.map.entities.filter((e) => e.kind === 'unit' && e.side === ENEMY_SIDE).map((e) => e.id);

/**
 * The map with every watchman but the tower watch (walled in up his tower) on watch: he
 * walks after any ranger within his ring until he is cut down or the alarm goes up.
 */
const map = {
  ...parsed.map,
  entities: parsed.map.entities.map((e) =>
    e.kind === 'unit' && e.side === ENEMY_SIDE && e.role === 'combatant' && e.guard === undefined && !e.id.startsWith(TOWER_PREFIX)
      ? { ...e, watch: WATCH_RADIUS }
      : e,
  ),
};

/** How far each watchman sees: the rule that raises the alarm and the ring drawn round him. */
const SIGHT = WATCHMEN.map((entityId) => ({
  entityId,
  radius: entityId.startsWith(TOWER_PREFIX) ? TOWER_RADIUS : WATCH_RADIUS,
  watches: PLAYER_SIDE,
}));

const seen: Condition = {
  kind: 'or',
  children: SIGHT.map(({ entityId, radius, watches }) => ({ kind: 'sideNearEntity', entityId, side: watches, radius })),
};

// Each clock counted its first tick before `a-brief` stopped it, so it reads one tick
// short of its length when it starts again.
const alarmed: Condition = {
  kind: 'or',
  children: [
    { kind: 'roundTimerExpired', timerId: SEEN.id },
    { kind: 'roundTimerAtMost', timerId: SINCE_THEFT.id, ticks: (SINCE_THEFT.seconds - FOUND_AFTER) * 60 - 1 },
    { kind: 'entityInRegion', entityId: 'plans', regionId: HALFWAY },
  ],
};

const quiet: Condition[] = [
  { kind: 'not', child: seen },
  { kind: 'not', child: alarmed },
];

const STEAL = 'Steal the plans from the map room.';
const ESCAPE = 'Bring the plans back west. The guards will soon notice the theft.';
/** How near the alarm is, on every line before it goes up. */
const METER = { kind: 'timer', timerId: SEEN.id, label: 'alarm', at: { pointId: 'map-room' } } as const;
const say = (text: string): Extract<Effect, { kind: 'setObjective' }> => ({ kind: 'setObjective', text, counter: METER });
/** How near the riders are to sealing the pass mouth, once the alarm is up. */
const RIDE = { kind: 'timer', timerId: SEALED.id, label: 'riders', at: { regionId: 'the-west' } } as const;

function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

export const passScenario: Scenario = {
  id: 'pass',
  name: 'Greyfang Pass',
  briefing:
    `Tam’s joined the rangers. Tonight ${SQUAD} of them are going after General Ruhn’s plans. ` +
    'Carry them back west before dawn. ' +
    'A watchman’s ring shows how far he sees. While he sees you the alarm draws nearer and he comes after you. The theft is found by halfway home at the latest. ' +
    'Then riders ride to seal the pass mouth, and the whole pass comes after you.',
  manoeuvre: true,
  pace: true,
  arrivals: true,
  timeLimit: DAWN,
  forces: {
    [PLAYER_SIDE]: { armySize: 0, reinforcementPool: 0 },
    [ENEMY_SIDE]: { armySize: 0, reinforcementPool: 0 },
  },
  map,
  // Triggers run in id order each tick: the watch (`b-*`) runs the seen clock while any
  // watchman sees the squad, and the quiet lines (`c-*`) put the objective back once no one
  // does; the theft (`d-*`) starts the since-theft clock the moment the plans are picked
  // up; the alarm (`e-alarm`) wakes the pass once either clock runs past its limit, and its
  // lines (`f-*`) follow; the plans reaching friendly ground (`h-escaped`) is judged before
  // the losses (`i-*`, `j-*`; `j-sealed` is the riders' ride, started by the alarm). The quiet lines read the live watch and alarm, so a line
  // never replaces a warning that still holds.
  ruleset: {
    timers: [
      { id: SEEN.id, kind: 'clock', startTicks: SEEN.seconds * 60 },
      { id: FADE_PULSE, kind: 'clock', startTicks: FADE_EVERY },
      { id: SINCE_THEFT.id, kind: 'round', startTicks: SINCE_THEFT.seconds * 60 },
      { id: SEALED.id, kind: 'clock', startTicks: SEALED.seconds * 60 },
    ],
    triggers: [
      trigger('a-brief', {
        effects: [
          { kind: 'stopTimer', timerId: SEEN.id },
          { kind: 'stopTimer', timerId: SINCE_THEFT.id },
          { kind: 'stopTimer', timerId: SEALED.id },
          ...order([
            ['tam', 'One of us must touch the scroll in the map room. Every watchman who sees us brings the alarm nearer.'],
            ['tam', 'Bring Ruhn’s plans west before dawn. If the last ranger dies, we lose them.'],
            ['tam', 'Once the alarm sounds, we’ve got 30 seconds before the riders seal the pass.'],
          ], say(STEAL), { target: { regionId: 'eagle-rock' }, pause: true }),
        ],
      }),
      // Roving soldiers cross the track throughout the raid. They fight at close
      // quarters; the fixed watchmen's rings remain the alarm's source of truth.
      // The track patrols file out of the postern and the guardroom patrol out of its own
      // door; the west patrols walk in along the track's west end. Each fires early by its walk.
      ...PATROLS.map(({ regionId, emerge, at }, i) => trigger(`a-patrol-${i}`, {
        conditions: [{ kind: 'timerElapsed', ticks: at * 60 }],
        effects: [{
          kind: 'spawnUnits', side: ENEMY_SIDE, count: 1, regionId, ...(emerge === undefined ? {} : { emerge }),
          route: [i === 3 ? 'track-east' : i < 3 && i % 2 === 0 ? 'goat-track' : 'hills-north'], engage: WATCH_RADIUS,
        }],
      })),
      trigger('b-seen', {
        once: false,
        conditions: [seen],
        effects: [
          { kind: 'startTimer', timerId: SEEN.id },
          chatter(['tam', 'He has seen us. Every moment he looks, the alarm draws nearer.']),
          say('A watchman has seen you.'),
          { kind: 'deactivateTrigger', triggerId: 'b-seen' },
          { kind: 'activateTrigger', triggerId: 'b-unseen' },
        ],
      }),
      trigger('b-unseen', {
        once: false,
        enabled: false,
        conditions: [{ kind: 'not', child: seen }],
        effects: [
          { kind: 'stopTimer', timerId: SEEN.id },
          { kind: 'emitEvent', event: 'unseen' },
          { kind: 'deactivateTrigger', triggerId: 'b-unseen' },
          { kind: 'activateTrigger', triggerId: 'b-seen' },
        ],
      }),
      // While no one sees the squad, the alarm meter winds back a tick each time the
      // `fade-pulse` clock runs out — every FADE_EVERY ticks, a third of the speed it ran —
      // down to the tick it read when the night began; `b-pulse` then winds the pulse up
      // again. The alarm stops the fading for good.
      trigger('b-fade', {
        once: false,
        conditions: [
          { kind: 'roundTimerExpired', timerId: FADE_PULSE },
          // A meter that has just run out stays out: the alarm reads it later in the tick.
          { kind: 'not', child: { kind: 'roundTimerExpired', timerId: SEEN.id } },
          { kind: 'not', child: seen },
          { kind: 'roundTimerAtMost', timerId: SEEN.id, ticks: SEEN.seconds * 60 - 2 },
        ],
        effects: [{ kind: 'addTime', timerId: SEEN.id, ticks: 1 }],
      }),
      trigger('b-pulse', {
        once: false,
        conditions: [{ kind: 'roundTimerExpired', timerId: FADE_PULSE }],
        effects: [{ kind: 'addTime', timerId: FADE_PULSE, ticks: FADE_EVERY }],
      }),
      trigger('c-quiet-steal', {
        when: { event: 'unseen' },
        once: false,
        conditions: quiet,
        effects: [say(STEAL)],
      }),
      trigger('c-quiet-escape', {
        when: { event: 'unseen' },
        once: false,
        enabled: false,
        conditions: quiet,
        effects: [say(ESCAPE)],
      }),
      trigger('d-theft', {
        conditions: [{ kind: 'anyFlagCarried' }],
        effects: [
          { kind: 'startTimer', timerId: SINCE_THEFT.id },
          { kind: 'deactivateTrigger', triggerId: 'c-quiet-steal' },
          { kind: 'activateTrigger', triggerId: 'c-quiet-escape' },
          { kind: 'activateTrigger', triggerId: 'd-theft-line' },
          { kind: 'deactivateTrigger', triggerId: 'f-alarm-steal' },
          { kind: 'activateTrigger', triggerId: 'f-alarm-escape' },
        ],
      }),
      // Taken unseen, the line moves on at once; taken under a watchman's eye, the warning
      // stays until no one sees the squad (then `c-quiet-escape` gives the same line).
      trigger('d-theft-line', {
        enabled: false,
        conditions: quiet,
        effects: order([
          ['tam', 'Got them. Easier than I thought.'],
          ['tam', 'Home west to our lines now. They will miss these soon, and the whole pass will hunt us.'],
        ], say(ESCAPE), { target: { regionId: 'the-west' } }),
      }),
      trigger('e-alarm', {
        conditions: [alarmed],
        effects: [
          { kind: 'stopTimer', timerId: SEEN.id },
          { kind: 'startTimer', timerId: SEALED.id },
          // The watch stops following: the mission AI takes the pass from here.
          { kind: 'endWatch', side: ENEMY_SIDE },
          { kind: 'deactivateTrigger', triggerId: 'b-seen' },
          { kind: 'deactivateTrigger', triggerId: 'b-unseen' },
          { kind: 'deactivateTrigger', triggerId: 'b-fade' },
          // The map room is the only point and no one could take it: opened to the enemy,
          // it gives the idle mission AI an objective, and every soldier in the pass
          // converges on it.
          { kind: 'setCapturable', pointId: 'map-room', sides: [ENEMY_SIDE] },
          { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'guardroom', emerge: 'guardroom', count: GUARD, hunt: true },
          { kind: 'spawnUnits', side: ENEMY_SIDE, regionId: 'east-road', count: RIDERS, route: ['west-gate', 'foothills'], engage: WATCH_RADIUS, speed: RIDER_SPEED },
          ...HILL_PATROLS.map(
            (p): Effect => ({ kind: 'spawnUnits', side: ENEMY_SIDE, regionId: p.from, count: HILL_PATROL, route: [...p.route], engage: WATCH_RADIUS }),
          ),
        ],
      }),
      trigger('f-alarm-steal', {
        conditions: [alarmed],
        effects: order([
          ['tam', 'The alarm is up. Riders are making to seal the pass mouth. We still need that scroll.'],
          ['tam', 'Without the plans this was all for nothing. Get them west before the pass is shut.'],
        ], {
          kind: 'setObjective',
          text: 'The alarm is up. Steal the plans and escape west before the riders close the pass.',
          counter: RIDE,
        }, { target: { pointId: 'map-room' } }),
      }),
      trigger('f-alarm-escape', {
        enabled: false,
        conditions: [alarmed],
        effects: order([
          ['tam', 'They have found the theft. Riders are making to seal the pass mouth.'],
          ['tam', 'Run for home. If the riders seal the mouth first, we never leave.'],
        ], {
          kind: 'setObjective',
          text: 'The guards noticed the theft. The alarm is up. Take the plans west before the riders close the pass.',
          counter: RIDE,
        }, { target: { regionId: 'the-west' } }),
      }),
      trigger('g-plans-down', {
        once: false,
        conditions: [{ kind: 'flagDropped', entityId: 'plans' }],
        effects: [
          { kind: 'notify', text: 'The plans are down. Move a ranger to the scroll to pick them up.' },
          chatter(['tam', 'Our carrier is down, and the plans with him. Without them we came for nothing.']),
          { kind: 'deactivateTrigger', triggerId: 'g-plans-down' },
          { kind: 'activateTrigger', triggerId: 'g-plans-recovered' },
        ],
      }),
      trigger('g-plans-recovered', {
        once: false,
        enabled: false,
        conditions: [{ kind: 'not', child: { kind: 'flagDropped', entityId: 'plans' } }],
        effects: [
          { kind: 'deactivateTrigger', triggerId: 'g-plans-recovered' },
          { kind: 'activateTrigger', triggerId: 'g-plans-down' },
        ],
      }),
      // The threats as they change: half the squad down, the riders nearly at the pass mouth, dawn close.
      trigger('g-warn-squad', {
        conditions: [{ kind: 'lostAtLeast', side: PLAYER_SIDE, atLeast: SQUAD / 2, role: 'combatant' }, { kind: 'not', child: { kind: 'lostAtLeast', side: PLAYER_SIDE, atLeast: SQUAD / 2 + 1, role: 'combatant' } }],
        effects: [chatter(['tam', `Only ${SQUAD / 2} of us left. If we all fall, the plans stay.`])],
      }),
      trigger('g-warn-sealed', {
        conditions: [{ kind: 'roundTimerAtMost', timerId: SEALED.id, ticks: SEALED_WARNING * 60 }],
        effects: [chatter(['tam', 'The riders are nearly at the pass mouth. Once it is shut, we never leave.'])],
      }),
      trigger('g-warn-dawn', {
        conditions: [{ kind: 'timerElapsed', ticks: (DAWN - DAWN_WARNING) * 60 }],
        effects: [chatter(['tam', 'Dawn is close. Caught in here by daylight, we are done.'])],
      }),
      // The plans score as a flag capture when their carrier reaches friendly ground.
      trigger('h-escaped', {
        conditions: [{ kind: 'sideFlagCaptures', side: PLAYER_SIDE, atLeast: 1 }],
        effects: [{ kind: 'declareVictory', side: PLAYER_SIDE, reason: 'escaped' }],
      }),
      trigger('i-squad-lost', {
        conditions: [{ kind: 'forceExhausted', side: PLAYER_SIDE }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'squadLost' }],
      }),
      trigger('j-sealed', {
        conditions: [{ kind: 'roundTimerExpired', timerId: SEALED.id }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'sealed' }],
      }),
      trigger('j-dawn', {
        conditions: [{ kind: 'timerElapsed', ticks: DAWN * 60 }],
        effects: [{ kind: 'declareVictory', side: ENEMY_SIDE, reason: 'dawn' }],
      }),
    ],
    hud: {
      sightRings: SIGHT,
      outcomes: {
        escaped: 'We got Ruhn’s plans out.',
        squadLost: 'The last ranger fell.',
        dawn: 'The plans were still in the pass at dawn.',
        sealed: 'The riders closed the pass before you got the plans out.',
      },
    },
  },
};
