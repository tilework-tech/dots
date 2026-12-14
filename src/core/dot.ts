/**
 * A dot: the single unit type in the game. Dots are identical physical circles
 * with soft collision and health. A dot is position, velocity, radius, two
 * identities (`side` and `owner`), an optional move target, and current/maximum
 * health. Capture behavior and out-of-combat regen are layered on in later commits.
 *
 * A dot carries two ids (the industry-standard alliance/controller split): `side`
 * is its alliance — combat, capture ownership, color, and victory are all keyed on
 * it, and same-side dots never fight or contest each other; `owner` is the
 * participant that may order it. In a one-controller-per-side match the two are
 * equal, which is why `createDot` defaults `owner` to `side`.
 */

import type { Shield } from './entities';
import { vec } from './vec2';
import type { Vec2 } from './vec2';
import type { SideId, ParticipantId } from './matchdef';

/** Where an entrenched guard stands and how far from it the ground it defends reaches. */
export interface GuardPost {
  post: Vec2;
  radius: number;
}

export interface Dot {
  id: number;
  /** The dot's alliance: drives combat, capture, color, and victory. */
  side: SideId;
  /** The participant that may issue this dot orders. */
  owner: ParticipantId;
  /**
   * What kind of unit this is. A `civilian` is a non-combatant: it never deals
   * damage, is excluded from the reinforcement pool, and does not keep its side
   * alive for ground-out. Absent means a normal `combatant`, so existing dots are
   * unchanged.
   */
  role?: 'combatant' | 'civilian';
  /**
   * The id of the authored map entity this dot was placed from, so mission rules
   * can reference it (alive / destroyed / in region). Absent for army, respawned,
   * and other untagged dots.
   */
  entityId?: string;
  /**
   * Set while the dot marches a scripted route (a routed `spawnUnits` wave, or dots
   * set off by the `march` effect): it
   * takes no move orders until the route ends, when this is cleared and the dot
   * becomes an ordinary one. Absent for every other dot.
   */
  scripted?: true;
  /**
   * A hunting wave's dot (a `spawnUnits` wave with `hunt`): it takes no orders and is
   * left out of AI planning; it marches its route, then hunts (`hunting`) — its route
   * re-threaded to the nearest foe every {@link HUNT_REPLAN_TICKS} ticks — until it
   * dies; with `quarry: 'civilian'` it hunts the enemy's civilians while any are left
   * (e.g. raiders after carts). Absent for every other dot.
   */
  hunter?: HunterState;
  /**
   * The share of the normal top speed the dot moves at (e.g. `0.6` for a slow wagon), set
   * by a `spawnUnits` wave's `speed`. Absent for a dot at the normal pace.
   */
  speed?: number;
  /**
   * A wounded civilian (a `spawnUnits` wave's or an authored unit's `wounded`): it moves at
   * {@link WOUNDED_PACE} of the normal pace for good, and stands still while it is being
   * hit (see {@link halted}). Absent for every other dot.
   */
  wounded?: true;
  /** An escorted VIP's bodyguard rule (an authored unit's `shield`); absent for every other dot. */
  shield?: Shield;
  /**
   * The share of the normal top speed a dot marching in a whole-army order is held to: the
   * slowest marcher's own pace, so the army arrives together. Cleared when the dot arrives
   * or takes another order; absent for a dot at its own pace.
   */
  pace?: number;
  /**
   * Seconds a wounded dot that was hit stays where it is: each hit sets it to
   * {@link WOUNDED_HALT_SECONDS}, and it walks on once it runs out. Absent while the dot is
   * free to move.
   */
  halted?: number;
  /**
   * A routed wave's dot, or a dot marched with a `guard` reach, that digs in where its
   * march ends: on arrival it becomes an entrenched {@link guard} of this radius there.
   * Absent for every other dot.
   */
  digIn?: number;
  /**
   * A routed wave's dot that fights its way along (a `spawnUnits` wave's `engage`): while
   * it walks its route it turns on the nearest foe within `reach` (`engaging`), and once
   * none is left in reach goes on along its route, threaded afresh from where it stands.
   * Cleared when the route ends. Absent for every other dot.
   */
  attackMove?: AttackMoveState;
  /**
   * A wild animal: a civilian (a deer on its own non-rostered side, or a herd on a
   * player's side) that takes no orders, bolts from any armed dot of any side that comes
   * within `WILD_FLEE_RADIUS` and grazes in place otherwise. A foe can kill it, but it
   * never fights back. Absent for every other dot.
   */
  wild?: true;
  /**
   * An entrenched guard: it takes no move orders, closes on the foe nearest `post`
   * within `radius` of it (a civilian only keeps its post), and returns to `post` when
   * none is. A `march` effect takes it off its post (to dig in again where it ends, if
   * the march has a `guard` reach). Absent for every other dot.
   */
  guard?: GuardPost;
  /**
   * Seconds a guard stays alerted (see the simulation's `guardAlert`): it goes for a foe a
   * way past its ground. Absent for a guard that is not, and for every other dot.
   */
  alerted?: number;
  /**
   * A guard answering its side's counter-attack (see the simulation's `guardCounter`): it
   * is `out` to the spot numbered `spot`, or on its way `home` to the post it left. Absent
   * for a guard that is not, and for every other dot.
   */
  counter?: { spot: number; phase: 'out' | 'home'; home: GuardPost };
  /**
   * A watchman (an authored unit's `watch`): it walks after the nearest foe within
   * `reach` of it that it can walk straight to (`following`), and once none is left goes
   * back along its route, threaded afresh from where it stands, or to `post` (where it
   * stood at the start) when it has none. An `endWatch` effect clears it. Absent for
   * every other dot.
   */
  watching?: WatchState;
  /**
   * A follower (a `spawnUnits` wave's `follow`, e.g. freed prisoners joining the party): until
   * it takes an order of its own it walks after the nearest of its side's soldiers, re-planning
   * every {@link HUNT_REPLAN_TICKS} ticks (`replanIn` counts down). A move order clears it.
   * Absent for every other dot.
   *
   * An escort follower (`escort`, an escorted character such as Corran's marshal) instead keeps
   * a little way behind the group of its owner's soldiers it is with (`group`, that group's men;
   * see `planEscortFollow`). An order or a march of its own does not clear it: it goes
   * where it is sent (`sent`) and, once there, holds (`holding`) until a group by it marches off.
   */
  follower?: FollowerState;
  /**
   * Where a move order really sent the dot (`to`) when that point was on ground it could not
   * reach (behind a shut gate, across water with no bridge), and where its route ends instead
   * (`from`, the nearest point it can reach, where it comes to rest). When cover is switched on or
   * off and the dot still ends at `from` (no one has sent it elsewhere since), it sets off again
   * for `to`. Cleared by any new order. Absent for every other dot.
   */
  unreached?: { to: Vec2; from: Vec2 };
  /**
   * Which move order the dot last took: a key one past the highest any dot on the field had when
   * the order was applied, so dots of one order share it and no other order does. A dot holding its post makes way for one of the same order still walking
   * to its slot (see `Simulation`). Absent for a dot never ordered.
   */
  order?: number;
  pos: Vec2;
  vel: Vec2;
  radius: number;
  /** Point the dot steers toward; `null` means hold position. */
  target: Vec2 | null;
  /**
   * Upcoming waypoints after `target` — the rest of a route threaded round cover
   * or of a scripted march. As the dot
   * reaches `target` it advances `target` to the next queued waypoint. Empty
   * means no further route (the dot eases to a stop at `target`).
   */
  waypoints: Vec2[];
  /**
   * Whether the dot has reached the end of its route and is now holding its post.
   * A holding dot may lunge within a short leash to stay in contact with a nearby
   * enemy; a moving dot follows its route (which is planned around obstacles) and
   * never chases. Cleared whenever a new route is assigned (see `applyMoveOrder`).
   */
  arrived: boolean;
  /** Current health; the dot dies and is removed when this reaches zero. */
  hp: number;
  /** Multi-front disruption, 0..1; absent means full cohesion. */
  cohesionLoss?: number;
  /** Current cohesion formation seed; presentation metadata, not combat input. */
  cohesionGroupId?: number;
  /**
   * The way the dot's formation faces (a unit vector), shared by the touching
   * allies it stands with: set by the direction it marches or is first struck from,
   * and turned only slowly toward fresh pressure. A blow from well off it lands as a
   * flank or rear blow (see `FLANK` and `updateFlanks` in `cohesion.ts`). Absent until the
   * formation first moves or is struck.
   */
  front?: Vec2;
  /**
   * How flanked the dot is, 0..1, eased over a fraction of a second: 0 when every
   * blow on it lands from its formation's front, 1 when they land from straight
   * behind. Read-only presentation state for the renderer's flank cue; combat reads
   * the unsmoothed blows, not this.
   */
  flanked?: number;
  /** Contact resistance memory; fades after separating and permits outward orders. */
  engagement?: { remaining: number; normal: Vec2 };
  /** Maximum health the dot spawns with. */
  maxHp: number;
  /** Seconds since this dot was last in combat; gates out-of-combat regen. */
  timeSinceCombat: number;
}

export interface CreateDotParams {
  id: number;
  side: SideId;
  /** The controlling participant; defaults to `side` (one controller per side). */
  owner?: ParticipantId;
  /** Unit kind; defaults to a normal combatant when absent. */
  role?: 'combatant' | 'civilian';
  /** The authored entity id this dot represents; absent for untagged dots. */
  entityId?: string;
  /** Whether the dot starts on a scripted route; defaults to `false`. */
  scripted?: boolean;
  /** Whether the dot is a wild animal; defaults to `false`. */
  wild?: boolean;
  /** Whether the dot is in a hunting wave (it marches, then hunts); defaults to `false`. */
  hunt?: boolean;
  /** What a hunter hunts first: `'civilian'` for the enemy's civilians; defaults to the nearest foe. */
  quarry?: 'civilian';
  /** A hunter's state to carry over when copying a dot; wins over `hunt`. */
  hunter?: HunterState;
  /** The radius to dig in with at the end of the dot's route; absent for a dot that stays mobile. */
  digIn?: number;
  /** How near a foe must come for the dot to turn on him along its route; absent for a dot that never turns aside. */
  engage?: number;
  /**
   * `true`: the dot follows the nearest of its side's soldiers until ordered. `'escort'`: an
   * escorted character that keeps with the nearest group of its side's soldiers whenever it is
   * not walking where it was sent. Absent or `false`: neither.
   */
  follow?: boolean | 'escort';
  /** A follower's state to carry over when copying a dot; wins over `follow`. */
  follower?: FollowerState;
  /** An attack-move's state to carry over when copying a dot; wins over `engage`. */
  attackMove?: AttackMoveState;
  /** The share of the normal top speed the dot moves at; absent for the normal pace. */
  speed?: number;
  /** Whether the dot is wounded (half pace, stands still while hit); defaults to `false`. */
  wounded?: boolean;
  /** The bodyguard rule that keeps blows off this dot; absent for none. */
  shield?: Shield;
  /** Seconds a wounded dot still stands still after its last hit; absent when it is free to move. */
  halted?: number;
  /** The post the dot guards; absent for a dot that takes orders. */
  guard?: GuardPost;
  /** How near a foe must come for the dot to walk after him, from its start position or along its route; absent for a dot not on watch. */
  watch?: number;
  /** A watchman's state to carry over when copying a dot; wins over `watch`. */
  watching?: WatchState;
  pos: Vec2;
  radius?: number;
  target?: Vec2 | null;
  /** Onward route after `target`; defaults to empty (no queued waypoints). */
  waypoints?: Vec2[];
  /** Whether the dot starts already holding its post; defaults to `false`. */
  arrived?: boolean;
  maxHp?: number;
  /** Starting health; defaults to `maxHp` (a fresh dot spawns at full health). */
  hp?: number;
  /** Seconds already spent out of combat; defaults to `0` (freshly engaged). */
  timeSinceCombat?: number;
}

/** A hunter's state: whether its route is done and it is hunting, ticks to its next re-plan, and what it hunts first. */
export interface HunterState {
  hunting: boolean;
  replanIn: number;
  quarry?: 'civilian';
}

/** A dot that fights its way along its route: how near a foe must come, and whether it is turned on one now. */
export interface AttackMoveState {
  reach: number;
  engaging: boolean;
}

/** A watchman: how near a foe must come, where it stood at the start, and whether it is after a foe now. */
export interface WatchState {
  reach: number;
  post: Vec2;
  following: boolean;
  /** The watch of a soldier waiting for his first order: any move order ends it. */
  untilOrdered?: true;
}

export const DEFAULT_DOT_RADIUS = 1;

/** The highest share of the normal pace a unit may move at: a rider's. */
export const MAX_UNIT_SPEED = 1.6;

/** The share of the normal pace the campaign's riders (horse) move at. */
export const RIDER_SPEED = 1.4;

/** The share of the normal top speed a wounded dot moves at. */
export const WOUNDED_PACE = 0.5;

/** The share of the normal top speed a dot walks at on its own, using the match's wounded pace when supplied. */
export function ownPace(dot: Dot, woundedPace = WOUNDED_PACE): number {
  return (dot.speed ?? 1) * (dot.wounded === true ? woundedPace : 1);
}

/** Seconds a wounded dot stands still after each hit it takes. */
export const WOUNDED_HALT_SECONDS = 0.5;

/** Ticks between a hunter's re-threads of its route to the nearest foe. */
export const HUNT_REPLAN_TICKS = 30;
/** Ticks a follower stands before it first goes after its side's nearest soldier. */
export const FOLLOW_START_TICKS = 60;

/** Ticks between an escort follower's re-plans: often enough to keep inside a 10-unit ring on the march. */
export const ESCORT_REPLAN_TICKS = 10;

/** A follower's state: see {@link Dot.follower}. */
export interface FollowerState {
  replanIn: number;
  escort?: true;
  group?: number[];
  sent?: true;
  holding?: true;
}

/**
 * Health in "hits" (spec: ~6-8 hits to kill). A placeholder tuning value; the
 * combat pass deals continuous damage, so this is health magnitude, not a
 * literal hit count.
 */
export const DEFAULT_DOT_MAX_HP = 7;

/** Health a wild animal is seeded with: a hunter that gets a hand on it brings it down within a few ticks. */
export const WILD_DOT_MAX_HP = 0.25;

/**
 * Create a dot at rest and full health. Position, target, and each waypoint are
 * copied so the simulation owns its own state and cannot be mutated through the
 * caller's vectors.
 */
export function createDot(params: CreateDotParams): Dot {
  const maxHp = params.maxHp ?? DEFAULT_DOT_MAX_HP;
  const dot: Dot = {
    id: params.id,
    side: params.side,
    owner: params.owner ?? params.side,
    pos: { x: params.pos.x, y: params.pos.y },
    vel: vec(0, 0),
    radius: params.radius ?? DEFAULT_DOT_RADIUS,
    target: params.target ? { x: params.target.x, y: params.target.y } : null,
    waypoints: params.waypoints ? params.waypoints.map((p) => ({ x: p.x, y: p.y })) : [],
    arrived: params.arrived ?? false,
    maxHp,
    hp: params.hp ?? maxHp,
    timeSinceCombat: params.timeSinceCombat ?? 0,
  };
  // Only stamp a role for civilians, so a combatant dot's object shape (and thus
  // every existing definition and golden replay) is byte-for-byte unchanged.
  if (params.role === 'civilian') dot.role = 'civilian';
  if (params.entityId !== undefined) dot.entityId = params.entityId;
  if (params.scripted === true) dot.scripted = true;
  if (params.wild === true) dot.wild = true;
  // A fresh hunter's first re-plan is staggered by id, so a wave does not path-find all on one tick.
  if (params.hunter !== undefined) dot.hunter = { ...params.hunter };
  else if (params.hunt === true) {
    dot.hunter = { hunting: false, replanIn: params.id % HUNT_REPLAN_TICKS };
    if (params.quarry !== undefined) dot.hunter.quarry = params.quarry;
  }
  if (params.digIn !== undefined) dot.digIn = params.digIn;
  if (params.attackMove !== undefined) dot.attackMove = { ...params.attackMove };
  else if (params.engage !== undefined) dot.attackMove = { reach: params.engage, engaging: false };
  if (params.speed !== undefined) dot.speed = params.speed;
  if (params.wounded === true) dot.wounded = true;
  // A follower first gets going after a moment (an order in that time leaves it as if it never
  // followed), its first re-plan staggered by id like a hunter's.
  if (params.follower !== undefined) dot.follower = { ...params.follower, ...(params.follower.group !== undefined ? { group: [...params.follower.group] } : {}) };
  // An escortee starts where it stands, holding there until its escort marches off.
  else if (params.follow === 'escort') dot.follower = { replanIn: params.id % ESCORT_REPLAN_TICKS, escort: true, holding: true };
  else if (params.follow === true) dot.follower = { replanIn: FOLLOW_START_TICKS + (params.id % HUNT_REPLAN_TICKS) };
  if (params.shield !== undefined) dot.shield = { ...params.shield };
  if (params.halted !== undefined) dot.halted = params.halted;
  if (params.guard !== undefined) {
    dot.guard = { post: { x: params.guard.post.x, y: params.guard.post.y }, radius: params.guard.radius };
  }
  if (params.watching !== undefined) dot.watching = { ...params.watching, post: { ...params.watching.post } };
  else if (params.watch !== undefined) dot.watching = { reach: params.watch, post: { x: params.pos.x, y: params.pos.y }, following: false };
  return dot;
}
