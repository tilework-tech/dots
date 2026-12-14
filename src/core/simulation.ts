/**
 * The deterministic simulation core.
 *
 * A `Simulation` owns a set of dots and capture points and advances them in
 * fixed `dt` chunks via `step(dt)`. Each step:
 *   1. applies "arrive" steering so each dot moves toward its target and
 *      decelerates to rest on arrival,
 *   2. resolves soft-body circle overlaps so dots pack tightly but never
 *      overlap,
 *   3. resolves combat over the settled positions: each dot damages its nearest
 *      enemy in contact and dies when its health runs out,
 *   4. regenerates health for dots that have been out of combat,
 *   5. resolves capture: living dots inside a contestable point advance its
 *      capture clock at a count-scaled rate — unless both teams hold dots there,
 *      which freezes it — and a captured point (progress reaches 1) flips owner
 *      and advances a spawn anchor (set just behind the trailing point), and
 *   6. resolves reinforcements: dead dots draw down a finite per-team pool and
 *      respawn at the team's spawn anchor after a delay.
 *
 * The step is pure with respect to time and randomness: it reads no wall-clock
 * and uses no `Math.random`, and it iterates dots in a fixed (insertion) order.
 * Collision resolution accumulates corrections and applies them all at once
 * (Jacobi style) so the result does not depend on pair-processing order.
 * Combat resolves the same way: every dot's damage is computed from the
 * start-of-phase state into a per-defender buffer, then applied at once, so a
 * surrounded dot takes damage from all its attackers and a dot that dies this
 * step still lands its blow. Two simulations built the same way and stepped the
 * same number of times therefore produce identical results — the property
 * future lockstep networking needs.
 *
 * The fixed-timestep accumulator loop that decides *when* to call `step` lives
 * outside the core (in the render/app layer), not here.
 */

import { cellKey } from './cell-key';
import { createDot, DEFAULT_DOT_RADIUS, ESCORT_REPLAN_TICKS, HUNT_REPLAN_TICKS, ownPace, WOUNDED_HALT_SECONDS, WOUNDED_PACE } from './dot';
import { planEscortFollow } from './escort-follow';
import { COHESION, CohesionScratch, FLANK, updateCohesion } from './cohesion';
import { engagedVelocityInto, EngagementScratch, updateEngagement } from './engagement';
import { SpatialGrid } from './spatial-grid';
import type { Dot, GuardPost, WatchState } from './dot';
import type { GuardAlert, GuardCounter, SideId } from './matchdef';
import { NEUTRAL_SIDE } from './matchdef';
import { createCapturePoint } from './capture';
import type { CapturePoint, CreateCapturePointParams } from './capture';
import type { VillageRules, VillageState } from './villages';
import { cloneVillageRules } from './villages';
import { createObstacle } from './obstacle';
import type { CreateObstacleParams, Obstacle } from './obstacle';
import { footprintBoundingRadius, footprintPushOutInto } from './footprint';
import { checkpointFloor, createPayload, payloadPosition } from './payload';
import type { CreatePayloadParams, Payload } from './payload';
import { createFlag, pointInRegion } from './flag';
import type { CreateFlagParams, Flag } from './flag';
import type { Region, Shield } from './entities';
import { GROUND } from './entities';
import { cloneRegion, cloneScenery } from './map';
import type { ObjectiveCounter, Ruleset, EscortRequirement } from './ruleset';
import { evacuatedCount, frontRunner, initRulesState, stepRules } from './rules-engine';
import type { DialogueEntry, MatchEndResolver, RoleTally, RulesState, RulesWorld } from './rules-engine';
import { NavGrid } from './navgrid';
import { KNOWLEDGE_CELL, SideKnowledge } from './knowledge';
import { threadRoute } from './pathfind';
import { ARRIVAL_FILES, columnPlace, entryLane } from './arrival';
import { add, distanceSq, length, lengthSq, limit, normalize, scale, sub } from './vec2';
import type { Vec2 } from './vec2';

/**
 * The common built-in match-end reasons the sim itself produces. When a ruleset
 * resolves the match, `MatchResult.reason` is instead the firing trigger's id (an
 * open string the mode supplies), so consumers must treat `reason` as a `string`.
 */
export type MatchEndReason = 'capture' | 'groundOut' | 'buzzer';

/**
 * The outcome of a resolved match. `winner` is the winning side, or `null` for a
 * draw. `reason` is an open string: one of {@link MatchEndReason} for the sim's
 * built-in resolution, or a ruleset trigger's id when the ruleset engine resolved
 * the match.
 */
export interface MatchResult {
  winner: SideId | null;
  reason: string;
}

/**
 * A read-only snapshot of the match's ruleset-facing state for the HUD (spec
 * §1.11). Render-only: reading it never mutates the sim. Arrays are in ascending
 * id / side order for stable rendering. Timers lists only running round timers;
 * `payloads` reports each escort cart's 0→1 progress; `flagCaptures` reports each
 * side's capture-the-flag count. `overtime` is a derived render signal (see
 * {@link Simulation.getMatchStatus}): the round timer has run out but the match
 * has not resolved — a mode's overtime grace is holding the buzzer open.
 */
export interface MatchStatus {
  assault?: { round: number; attacker: SideId; setupTicks: number; best: number; results: { side: SideId; progress: number; ticks: number }[] };
  timers: { id: string; remainingTicks: number }[];
  scores: { side: SideId; score: number }[];
  /**
   * The control-score race when the ruleset scores (KOTH / domination): its target and
   * each side's current rate in score a second (0 while it holds no paying point).
   */
  scoring?: { target: number; rates: { side: SideId; perSecond: number }[] };
  pointsOwned: { side: SideId; count: number }[];
  flagCaptures: { side: SideId; captures: number }[];
  payloads: { id: string; progress: number }[];
  result: MatchResult | null;
  /** True while a round timer has expired but the match is still unresolved (overtime). */
  overtime: boolean;
  /**
   * The current objective a `setObjective` effect set (absent until one fires), with
   * its counter resolved to live progress — evacuations, points owned, or seconds a
   * timer has run — (`null` when it has none).
   */
  objective?: { text: string; progress: ObjectiveProgress | null; also?: ObjectiveProgress[] };
}

/** An objective counter's live `done / target` (`done` alone for a tally with no target), carrying its `label` when it has one. */
export interface ObjectiveProgress {
  done: number;
  target?: number;
  label?: string;
}

/** A counter's `done`, with its `target` when it has one. */
function withTarget(done: number, target: number | undefined): { done: number; target?: number } {
  return target === undefined ? { done } : { done, target };
}

/** Public warning/impact state, observed by the field renderer. */
export interface BombardmentView {
  regionId: string;
  side: SideId;
  warningTicks: number;
  remainingTicks: number;
}
interface Bombardment extends BombardmentView { dps: number }

/** Public presentation records; callers receive detached copies. */
export interface MissionNotice { text: string; remainingSeconds: number }
export interface RegionTimerBar { regionId: string; pos: Vec2; label: string; elapsedSeconds: number; totalSeconds: number }
export interface EscortRing { pos: Vec2; radius: number; count: number; target: number }
export interface ReserveMarker { regionId: string; pos: Vec2; radius: number; label: string }

/** Exact current combat targets, without presentation fields in replay snapshots. */
const civilianStrikes = new WeakMap<Dot, { target: Dot; reach: number }>();
export function civilianStrikeTarget(dot: Dot): { target: Dot; reach: number } | undefined { return civilianStrikes.get(dot); }

export interface SimulationOptions {
  /**
   * A hidden map: each side knows only the ground its own units have seen (see
   * {@link SideKnowledge}); `knowledgeOf` answers for a side. Absent: the map is known.
   */
  hiddenMap?: true;
  /** Villages that raise companies for their holder (strategy prototype); none when absent. */
  villages?: VillageRules;
  /** Maximum speed a dot can travel, in world units per second. */
  maxSpeed?: number;
  /** Linear scale of a generated battlefield, including edge-to-front marches. */
  marchScale?: number;
  /** Wounded units' share of normal movement speed; absent retains WOUNDED_PACE. */
  woundedPace?: number;
  /** Whole-army pace matching applies only to explicitly targeted escorts. */
  targetedEscortPace?: true;
  /** Maximum steering force, which bounds how quickly a dot changes velocity. */
  maxForce?: number;
  /** Distance from the target at which a dot begins to decelerate. */
  slowingRadius?: number;
  /**
   * Distance within which a dot is considered to have reached its final
   * destination (an empty onward route) and latches to a hold. Must exceed a
   * dot's per-step travel (`maxSpeed·dt`) or a fast dot can overshoot without ever
   * registering arrival. Intermediate waypoints advance by *progress* (see
   * `advanceWaypoints`), not by this radius, so a dot shoved off the exact point
   * still moves on.
   */
  waypointArrivalRadius?: number;
  /** Relaxation passes per step for collision resolution (denser = higher). */
  collisionIterations?: number;
  /** Damage a dot deals to its nearest enemy per second of contact. */
  attackDamagePerSecond?: number;
  /** Extra edge-to-edge gap within which two dots count as "in contact". */
  contactRange?: number;
  /**
   * How far an *arrived* (holding) dot may lunge from its post to stay in contact
   * with a nearby enemy. A holding dot leans toward the nearest enemy in reach but
   * is hard-clamped to this radius of its post, so it defends its ground and never
   * chases. A moving dot is unaffected — it never leaves its drawn path.
   */
  leashRadius?: number;
  /**
   * How near (edge to edge) an enemy must be for an *arrived* dot to turn on it: a
   * group halted just short of the enemy closes the gap and fights instead of
   * standing off, within its `leashRadius`.
   */
  engageReach?: number;
  /**
   * Play by the classic combat rules campaign missions were balanced on: a one-second
   * steering lag, halted dots that turn only on a foe within `leashRadius`, waypoints
   * passed by drawing level from any distance, and no flank or envelopment damage.
   * Off by default (manoeuvre combat); `createMatchSimulation` turns it on for a
   * campaign mission until the mission opts in with `Tuning.manoeuvre`.
   */
  classicCombat?: boolean;
  /** Health a dot recovers per second once it has been out of combat. */
  regenPerSecond?: number;
  /** Seconds out of combat before a dot begins to regenerate. */
  regenDelay?: number;
  /**
   * Edge-to-edge gap within which a nearby enemy suppresses regen, even without
   * contact. Forces a full pullback from the enemy to heal (the "cycle the wounded
   * line back" skill), rather than healing the instant a dot stops trading blows.
   */
  regenBlockRange?: number;
  /**
   * Total dot budget each team may respawn over the match. A dead dot draws it
   * down by one; an empty pool means no more reinforcements. Defaults to `0`
   * (reinforcements off), so death is permanent unless a pool is configured. A
   * number gives every side the same budget; a per-side record gives each side its
   * own (asymmetric forces; a side missing from the record gets `0`).
   * Reinforcements — and so ground-out — are on when any side has a budget. `Infinity`
   * never runs down, so a side with it never grounds out.
   */
  reinforcementPool?: number | Record<SideId, number>;
  /** Seconds after a dot dies before its replacement spawns at the anchor. */
  respawnDelay?: number;
  /** Reserve-pool replacements walk in over the nearest map edge (needs a `world`); also on with `Ruleset.arrivals`. */
  respawnArrivals?: boolean;
  /**
   * The sides (alliances) contesting the match, in any order. Each gets its own
   * reinforcement pool, spawn anchor, and ground-out bookkeeping; the sim
   * processes them in ascending-id order so per-side logic stays deterministic.
   * Defaults to the two-side `['A', 'B']`, so today's linear match is unchanged.
   * Every dot's `side` must be one of these — a dot on an unlisted side has no
   * pool or anchor, so it never respawns and is invisible to the ground-out scan.
   */
  sides?: SideId[];
  /** World-space point side A's reinforcements spawn at. Defaults to the origin. */
  spawnA?: Vec2;
  /** World-space point side B's reinforcements spawn at. Defaults to the origin. */
  spawnB?: Vec2;
  /**
   * Capture clock progress per dot per second of unopposed presence. A point is
   * fully captured (progress reaches 1) by one dot in `1 / captureRate` seconds;
   * more dots is proportionally faster. Also used as the revert rate when the
   * opposing team is present alone (count-scaled, faster than passive decay).
   */
  captureRate?: number;
  /**
   * The most dots on a point that count toward its capture clock (taking or defending
   * it); beyond this a bigger crowd is no faster. Unlimited when absent.
   */
  captureCrowd?: number;
  /** How much sooner a side's dead respawn per capture point it owns (see `Tuning.respawnPerPoint`); 0 when absent. */
  respawnPerPoint?: number;
  /**
   * Sides whose reinforcements walk up to rejoin their army (the centre of its living
   * dots that take orders) instead of standing at the muster grid — a human player's,
   * whose fresh dots would otherwise idle at the base unnoticed.
   */
  rallySides?: readonly SideId[];
  /** One side's guards call one another to a fight (see {@link GuardAlert}); no guard does when absent. */
  guardAlert?: GuardAlert;
  /** One side's guards counter-attack its lookouts and lost points (see {@link GuardCounter}); none do when absent. */
  guardCounter?: GuardCounter;
  /**
   * Passive decay rate: capture progress lost per second when nobody is on the
   * point. A full capture (progress 1) decays to 0 in `1 / decayRate` seconds.
   * Defaults to `0.05` (20 seconds). Not count-scaled (fixed rate).
   */
  decayRate?: number;
  /**
   * How far *beyond* a point's arena edge, toward the owning team's rear along
   * the A→B axis, that team's reinforcement spawn anchor sits — so reinforcements
   * muster *near but not on* the objective (spec §"respawn near but not on each
   * point") rather than materializing on its center. The anchor is offset by
   * `anchorPoint.radius + spawnRearMargin`, which is strictly outside the arena,
   * so a fresh dot is not counted present and cannot instantly contest the point.
   * Keep it `> 0` (at `0` a fresh dot sits exactly on the arena boundary, which
   * still counts as present) and below the map's edge margin (a base point's rear
   * offset points at the map edge, and the sim does not clamp spawns to the world
   * bounds — a margin at or beyond the edge clearance would muster reinforcements
   * off-map). Defaults to `4`.
   */
  spawnRearMargin?: number;
  /**
   * How far *off to the side*, perpendicular to the A→B lane and toward the owning
   * team's own flank, the reinforcement spawn anchor sits beyond the trailing
   * point's arena edge (spec §"respawn ... off to the sides, not on the main
   * line"). The anchor is pushed `anchorPoint.radius + spawnSideMargin` off the
   * centerline — team A toward `+perp`, team B toward `−perp`, so the two musters
   * stay 180°-rotationally symmetric — so reinforcements assemble on the flank
   * rather than on the line of engagement. Like `spawnRearMargin`, keep it below
   * the map's edge clearance (the sim does not clamp spawns to the world bounds).
   * Defaults to `4`.
   */
  spawnSideMargin?: number;
  /**
   * Center-to-center spacing of the reinforcement muster grid (spec §"the
   * respawning units should spawn in a grid"). Successive respawns fill a compact
   * grid off the anchor rather than stacking on one point; keep it above the dot
   * diameter so cells do not overlap. Defaults to `2.2` (matching the initial
   * army's formation spacing).
   */
  spawnGridSpacing?: number;
  /**
   * Capture points, ordered along the A→B axis (index `0` = A's base end). The
   * array order defines adjacency for the sequential lock. Defaults to none, so
   * capture is off and spawn anchors stay manual.
   */
  capturePoints?: CreateCapturePointParams[];
  /**
   * Static obstacles dots cannot pass through — terrain cover, and (in pairs with
   * a narrow gap) the walls of a choke. Each blocks over its {@link Footprint}
   * (circle or oriented rectangle). Defaults to none, so movement is unobstructed
   * and every non-terrain scenario is unaffected.
   */
  scenery?: import('./map').MapScenery[];
  obstacles?: CreateObstacleParams[];
  /**
   * Escort payloads (spec §1.3): each advances one tick along its path per tick
   * that exactly its escorting side stands on it uncontested. Defaults to none, so
   * the payload phase is a no-op and every non-escort scenario is unaffected.
   */
  payloads?: CreatePayloadParams[];
  /**
   * Capture-the-flag flags (spec §1.3): each attaches to a contacting enemy dot,
   * rides its carrier, drops on carrier death, returns home on a defender touch or
   * a timer, and scores when carried into its goal region. Defaults to none, so the
   * flag phase is a no-op and every non-CTF scenario is unaffected.
   */
  flags?: CreateFlagParams[];
  /**
   * Trigger / goal regions (spec §1.3): non-physical zones the ruleset tests
   * presence in (e.g. a flag's scoring base). Plain geometry; dots pass through
   * them. Defaults to none.
   */
  regions?: Region[];
  /**
   * Play-area bounds. When provided together with obstacles, the simulation
   * builds a navigation grid over `[0, width] × [0, height]` so move orders can
   * route dots around obstacles. Without it (or with no obstacles) movement is
   * unrouted — dots seek their target in a straight line.
   */
  world?: { width: number; height: number };
  /**
   * Seconds of match time before the buzzer resolves the match in favor of the
   * team whose front is furthest advanced. Defaults to `Infinity` (no buzzer);
   * the app / playtesting supplies the spec's 5–10 min limit. Only meaningful
   * with capture points configured.
   */
  timeLimit?: number;
  /**
   * The data-driven ruleset (timers, scoring, triggers) that resolves the match
   * (spec §1.5). When provided, the ruleset engine runs each tick at the fixed
   * phase (after capture) and owns victory; the built-in capture-sweep / buzzer
   * resolution in `resolveMatch` is bypassed (ground-out still applies). When
   * omitted, the sim resolves the match exactly as before.
   */
  ruleset?: Ruleset;
  /**
   * A mode's coded end-resolver (spec §1.6): the ruleset path consults it on any
   * terminal outcome before latching, letting a mode express the one win rule the
   * closed vocabulary cannot (e.g. linear-cp's furthest-front buzzer tiebreak). Only
   * used with a `ruleset`; omit it and the ruleset's own outcome stands. Resolved from
   * the mode registry by the app build seam, so core never depends on the mode layer.
   */
  endResolver?: MatchEndResolver;
}

/** How a `spawnUnits` wave behaves once fielded (see `Simulation.spawnUnits`). */
interface WaveSpec {
  role?: 'combatant' | 'civilian';
  hunt?: boolean;
  guard?: number;
  quarry?: 'civilian';
  speed?: number;
  wounded?: boolean;
  engage?: number;
  free?: boolean;
  escort?: EscortRequirement;
  holdSeconds?: number;
  follow?: boolean;
}

/** What an arriving dot takes up when it reaches `end`, its slot. */
interface Landing {
  end: Vec2;
  path: Vec2[];
  spec: WaveSpec;
  routeKey: string;
  markers: number[];
}

/** A wave still filing out of an in-world source (`spawnUnits.emerge`), in emission order. */
interface Emergence {
  side: SideId;
  door: Vec2;
  /** Unit direction across the door: the ranks' files stand along it. */
  across: Vec2;
  spec: WaveSpec;
  routeKey: string;
  /** Ticks between one dot coming out and the next. */
  every: number;
  /** Ticks until the next dot comes out. */
  wait: number;
  dots: { slot: Vec2; shifted: Vec2[]; markers: number[] }[];
}

/** The fields that say what a dot is doing, replaced wholesale when an arriving dot lands. */
const LANDING_RESET = ['target', 'waypoints', 'arrived', 'scripted', 'hunter', 'digIn', 'attackMove', 'follower', 'guard', 'pace', 'unreached'] as const;

/** Ground bits (see `groundAt`). */
const COVER_GROUND = 1;
const HEIGHT_GROUND = 2;
const SLOW_GROUND = 4;

/** The weight of a blow struck from `from` ground onto `onto` ground: cover softens it, height over lower ground adds to it. */
function groundFactor(from: number, onto: number): number {
  let f = 1;
  if ((onto & COVER_GROUND) !== 0) f *= GROUND.cover;
  if ((from & HEIGHT_GROUND) !== 0 && (onto & HEIGHT_GROUND) === 0) f *= GROUND.height;
  return f;
}

const DEFAULTS = {
  maxSpeed: 10,
  maxForce: 50,
  slowingRadius: 2,
  waypointArrivalRadius: 2,
  collisionIterations: 4,
  attackDamagePerSecond: 2,
  contactRange: 0.1,
  leashRadius: 3,
  engageReach: 10,
  regenPerSecond: 0.5,
  regenDelay: 4,
  regenBlockRange: 2,
  reinforcementPool: 0,
  respawnDelay: 5,
  captureRate: 0.1,
  decayRate: 0.05,
  spawnRearMargin: 4,
  spawnSideMargin: 4,
  spawnGridSpacing: 2.2,
  timeLimit: Infinity,
} as const;

/** Within this distance of its spawn anchor a dot counts as still at the muster, not part of the army a reinforcement rallies to. */
const RALLY_MUSTER_RADIUS = 12;
/** How far (world units) the soldier a follower walks after may move from its route's end before it re-plans. */
const FOLLOW_SLACK = 8;
/** How far (world units) short of the soldier it follows a follower stops. */
const FOLLOW_GAP = 5;
/** How far (world units) an escort follower's spot may move from its route's end before it re-plans. */
const ESCORT_SLACK = 1.5;

/**
 * How near a dot must come to a waypoint before drawing level with the next one
 * moves it on. Without it a dot shoved a little inside a sharp corner counts as
 * level long before the corner and cuts it.
 */
const WAYPOINT_CORNER_RADIUS = 6;

/**
 * The progress watchdog (see {@link Simulation.watchProgress}). A dot en route that has
 * not drawn `PROGRESS_STEP` nearer its active point for `SKIP_CORNER_SECONDS` moves on to
 * the next point if it can walk straight to it; for `REPLAN_SECONDS` without a straight
 * walk to its point, it re-threads its route from where it stands; for `SETTLE_SECONDS`,
 * nearly at its slot or blocked by its own side's dots already holding there, it comes to rest.
 */
const PROGRESS_STEP = 0.25;
const SKIP_CORNER_SECONDS = 0.4;
const REPLAN_SECONDS = 0.6;
const SETTLE_SECONDS = 1.5;
/** How long a dot en route goes without progress before holding dots of its order make way for it, and for how long they then do. */
const JAMMED_SECONDS = 0.15;
const YIELD_TICKS = 60;
/** How often (ticks, staggered by id) a stalled dot's watchdog checks run. */
const STALLED_CHECK_TICKS = 3;
/** A foe this near (beyond touching) means a fight, not a stall: the watchdog leaves the dot be. */
const WATCH_FOE_NEAR = 6;
/** How often (ticks) the watchdog checks a dot can still walk straight to its point. */
const SIGHT_CHECK_TICKS = 15;
/** Within this of its slot a blocked dot settles even with no holding dot in front of it. */
const SETTLE_NEAR = 3;
/** How far beyond touching a holding dot may be and still count as blocking a dot's way. */
const SETTLE_TOUCH_GAP = 0.4;
/** A formation's slot spacing, a little over a dot diameter (see `src/input/order.ts`). */
const FORMATION_SLOT_GAP = 2.2;

/** Files (perpendicular to the lane) a reinforcement muster grid fills before it steps back a rank. */
const SPAWN_GRID_COLS = 4;
/** Ranks (toward the team's rear) the muster grid wraps through before cycling — bounds the footprint. */
const SPAWN_GRID_ROWS = 4;

/**
 * How close an armed dot may come before a wild animal bolts — inside
 * a dot's sight, so a hunter sees the deer before it runs.
 */
export const WILD_FLEE_RADIUS = 18;

/** How near an enemy soldier is in sight of a side, for a loss pool's warning; the fog's vision radius. */
export const LOSS_POOL_SIGHT = 26;
/** Seconds between a side's checks of its ordered routes against newly scouted cover (hidden maps). */
export const REPLAN_INTERVAL = 1;
/** The most units a side re-plans in one step (hidden maps); the rest follow on the next steps. */
export const REPLAN_BUDGET = 8;
/** Seconds between files of a village company coming out of the village. */
const VILLAGE_FILE_SECONDS = 0.4;
/** The health a pool dot struck down while its pool is shut is left on. */
const LOSS_POOL_FLOOR_HP = 0.001;
/** Slack for comparing seconds summed tick by tick. */
const LOSS_POOL_EPSILON = 1e-6;
/** How near a herd-mate must be for an animal with no threat near to go along with it. */
const HERD_REACH = 8;
/** How near herd-mates must be for a fleeing animal to keep toward them. */
const HERD_GATHER = 16;
/**
 * How strongly a fleeing animal keeps toward its herd-mates, against the unit pull away from the threat.
 * Under 1, so the leaders still run on ahead of a herd pressed from behind.
 */
const HERD_COHESION = 0.7;
/** Seconds a guard stays alerted after the last call (see {@link GuardAlert}). */
const ALERT_SECONDS = 3;
/** The share of its herd-mates' mean velocity an animal goes along at, so a herd left alone slows to a stop. */
const HERD_FOLLOW = 0.9;
/** Below this speed (units/s) a herd-mate is standing, and draws no one along. */
const HERD_STILL = 0.5;
/**
 * How one-sided the threats on a wild animal are decides how fast it runs: the length of their
 * weighted push over the sum of its weights, 1 when every threat is on one side and 0 when they
 * balance (for two equal threats an angle θ apart, cos(θ/2)). At or above `WILD_FREE` (two
 * within about 50° of each other) it runs at its top speed, at or below `WILD_PINNED` (two
 * 120° or more apart) it stands pinned, and between them its pace falls off in proportion.
 * Playtest note: with a deer running only from the nearest threat, two groups closing from
 * opposite sides never took one, since it slipped out between them; any number on one side
 * still meet a deer running as fast as they do.
 */
const WILD_PINNED = 0.5;
/** See {@link WILD_PINNED}. */
const WILD_FREE = 0.9;
/** How far ahead a fleeing animal checks that its heading is open ground. */
const WILD_LOOKAHEAD = 6;
/**
 * Headings a fleeing animal tries, in order, as (cos, sin) turns off straight away from
 * the threat — 0, ±45°, ±90°, ±135° — the first with open ground ahead winning, so a deer
 * driven at a wall or the edge of the world runs along it instead of pressing into it.
 * Exact literals rather than `Math.cos`/`Math.sin`, which engines need not round alike.
 */
const WILD_HEADINGS: readonly (readonly [number, number])[] = [
  [1, 0],
  [Math.SQRT1_2, Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
  [0, 1],
  [0, -1],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2],
];

/**
 * The two ends of the linear-cp lane: side A musters toward the first point / its
 * own flank, side B toward the last. Only the 2-side lane geometry
 * (`updateSpawnAnchors`) uses this fixed pair; the N-side reinforcement draining
 * iterates the match's actual `sides`. Generalizing the lane to N sides is a later
 * slice (the capture-clock rewrite).
 */
const LANE_SIDES: readonly SideId[] = ['A', 'B'];

/** `limit({ x, y }, max)` written into `out`. */
function limitInto(x: number, y: number, max: number, out: Vec2): Vec2 {
  const lenSq = x * x + y * y;
  if (lenSq <= max * max) {
    out.x = x;
    out.y = y;
  } else {
    const s = max / Math.sqrt(lenSq);
    out.x = x * s;
    out.y = y * s;
  }
  return out;
}

function isNegativeZero(v: number): boolean {
  return v === 0 && 1 / v < 0;
}

/** World-cell size of the obstacle buckets obstacle collision reads. */
const OBSTACLE_CELL = 8;
/** The largest dot radius the obstacle buckets serve; a larger dot scans every obstacle. */
const OBSTACLE_CELL_DOT_MARGIN = 2;

/**
 * A place the counter-attack side comes back for (see {@link GuardCounter}): a capture
 * point (`point`) — once the side has held it (`ours`) — or a lookout (`region`), with
 * how long foes have stood on it (`held`) and how long it has been clear (`clear`).
 */
interface CounterSpot {
  pos: Vec2;
  /** How far a responder dug in on it reaches: the point's radius, or the region's half-size. */
  reach: number;
  point: CapturePoint | null;
  region: Region | null;
  held: number;
  clear: number;
  ours: boolean;
}

export class Simulation {
  readonly dots: Dot[] = [];
  /** Capture points in fixed A→B order; empty when capture is disabled. */
  readonly capturePoints: CapturePoint[];
  /** Villages and their live state; empty unless the match plays with villages. */
  readonly villages: VillageState[];
  private readonly villageRules: VillageRules | null;
  /** Living men raised by villages: their deaths never draw on the reinforcement pool. */
  private readonly levies = new Set<number>();
  private readonly raisedBySide: Record<SideId, number> = {};
  /** Static obstacles (circle or rectangle footprint) dots are pushed out of; empty when none configured. */
  readonly scenery: import('./map').MapScenery[];
  /** The obstacles switched on, in map order — the only ones that block or are drawn. */
  readonly obstacles: Obstacle[];
  /** Every obstacle, on or off, in map order. */
  private readonly allObstacles: Obstacle[];
  /** Escort payloads, in entity order; empty when no escort objective is configured. */
  readonly payloads: Payload[];
  /** Capture-the-flag flags, in entity order; empty when no flag objective is configured. */
  readonly flags: Flag[];
  /** Trigger / goal regions, in entity order; empty when none is configured. */
  readonly regions: Region[];
  /** The regions whose ground changes a fight or a march (see {@link GROUND}); none on most maps. */
  private readonly groundRegions: Region[];
  /** Per `Ruleset.lossPools` entry: when its last dot fell, and when a foe first came in sight (seconds). */
  private readonly lossPoolState: { lastLoss: number; seenAt: number | null }[] = [];
  /**
   * Navigation grid for routing around the obstacles switched on, or `null` when no
   * `world` bounds (or no obstacles) were configured. Built from the obstacles, and
   * rebuilt whenever a `setObstacles` effect switches any; move-order routing consults it.
   */
  navGrid: NavGrid | null;
  /** Each side's knowledge of the ground on a hidden map; null on a known map. */
  private readonly knowledge: Map<SideId, SideKnowledge> | null;
  /** Whether the knowledge has been brought up to date at least once. */
  private scoutedOnce = false;
  /** `side/regionId` of each lookout a side has already used. */
  private readonly lookoutsUsed = new Set<string>();
  /** The grid each side routes its orders over on a hidden map: cover it has not scouted is open. */
  private knownGrids: Map<SideId, NavGrid> | null = null;
  /** When (elapsed seconds) each side next checks its ordered routes against newly scouted cover; absent when none is pending. */
  private readonly replanAt = new Map<SideId, number>();
  /** When (elapsed seconds) each side last checked its routes. */
  private readonly lastReplan = new Map<SideId, number>();

  private readonly marchScale: number;
  private readonly maxSpeed: number;
  readonly woundedPace: number;
  readonly targetedEscortPace?: true;
  private bombardments: Bombardment[] = [];
  private notices: { text: string; until: number }[] = [];
  private readonly escorts = new Map<number, EscortRequirement & { routeKey: string; started?: true }>();
  private readonly pendingFreeRoutes = new Map<number, { until: number; route: Vec2[] }>();
  /** Arriving dots still walking in (see `spawnUnits`), by id: what each takes up on reaching its slot. */
  private readonly landings = new Map<number, Landing>();
  private readonly emerging: Emergence[] = [];
  private readonly reserveGroups = new Map<number, { ids: number[]; at: number; dismissed: boolean }>();
  private readonly maxForce: number;
  private readonly slowingRadius: number;
  private readonly waypointArrivalRadius: number;
  private readonly collisionIterations: number;
  private readonly attackDamagePerSecond: number;
  private readonly contactRange: number;
  private readonly leashRadius: number;
  private readonly engageReach: number;
  private readonly classicCombat: boolean;
  private readonly regenPerSecond: number;
  private readonly regenDelay: number;
  private readonly regenBlockRange: number;
  private readonly respawnDelay: number;
  private readonly respawnArrivals: boolean;
  private readonly captureRate: number;
  private readonly captureCrowd: number;
  private readonly respawnPerPoint: number;
  private readonly rallySides: ReadonlySet<SideId>;
  private readonly guardAlert: GuardAlert | null;
  private readonly guardCounter: GuardCounter | null;
  /** The counter-attack side's spots, capture points first, then lookouts, in entity order (see {@link GuardCounter}). */
  private readonly counterSpots: CounterSpot[];
  private readonly decayRate: number;
  private readonly spawnRearMargin: number;
  private readonly spawnSideMargin: number;
  private readonly spawnGridSpacing: number;
  private readonly timeLimit: number;
  /** Configured play-area bounds, or `null` when the match is unbounded. */
  private readonly world: { width: number; height: number } | null;
  /**
   * The obstacles each coarse world cell could push a dot out of (in obstacle-array
   * order), or `null` without a world. See {@link obstaclesNear}.
   */
  private obstacleCells: readonly (readonly Obstacle[])[] | null;
  /**
   * Per-step working storage, reused every step so stepping allocates as little as
   * possible. Nothing here outlives the call that fills it.
   */
  private readonly steerGrid = new SpatialGrid();
  private readonly collideGrid = new SpatialGrid();
  private readonly combatGrid = new SpatialGrid();
  private readonly cohesionScratch = new CohesionScratch();
  private readonly engagementScratch = new EngagementScratch();
  private collideDx = new Float64Array(0);
  private collideDy = new Float64Array(0);
  private combatIncoming = new Float64Array(0);
  private combatTargets = new Int32Array(0);
  private combatNearEnemy = new Uint8Array(0);
  private readonly guardScratch: Dot[] = [];
  private readonly callerScratch: Dot[] = [];
  private readonly pushOut: Vec2 = { x: 0, y: 0 };
  /** Whether {@link steerGrid} holds this step's dots, and its cell size (read by the collision pass, see {@link makesWay}). */
  private steerGridReady = false;
  private steerCell = 1;
  /** Steering steps run, the watchdog's clock (the match clock does not run in every sim). */
  private steerTicks = 0;
  /** Each en-route dot's progress toward its active point, by id (see {@link watchProgress}). */
  private readonly progress = new Map<number, { target: Vec2; order: number | undefined; best: number; stalled: number; sightIn: number; yieldUntil: number }>();
  private readonly desiredScratch: Vec2 = { x: 0, y: 0 };
  private readonly velScratch: Vec2 = { x: 0, y: 0 };
  private readonly velScratch2: Vec2 = { x: 0, y: 0 };
  /** Squared distance to the foe the last {@link nearestEnemy} / {@link guardIntruder} call found. */
  private foundDistSq = 0;
  /** Unit vector along the A→B lane (from the first to the last capture point); `(1,0)` with no lane. */
  private readonly laneAxis: Vec2;
  /** Unit vector perpendicular to the lane (`perp(laneAxis)`); the axis reinforcements muster off to the side along. */
  private readonly sideAxis: Vec2;
  /** Whether reinforcements are enabled (initial pool > 0); gates the ground-out loss. */
  private readonly reinforcementsEnabled: boolean;
  /** The sides contesting the match, in ascending-id order (deterministic iteration). */
  private readonly sides: readonly SideId[];
  /** Accumulated match time in seconds, summed from `dt`; drives the buzzer. */
  private elapsed = 0;
  /** The resolved match outcome, or `null` while the match is still ongoing. */
  private matchResult: MatchResult | null = null;
  /** The data-driven ruleset that resolves the match, or `null` for the built-in resolution. */
  private readonly rules: Ruleset | null;
  /** Runtime state for the ruleset engine (timers, scores, triggers), or `null` when no ruleset. */
  private readonly rulesState: RulesState | null;
  /** The engine's read/actuate view of this sim, built once, or `null` when no ruleset. */
  private readonly rulesWorld: RulesWorld | null;
  /** A mode's coded end-resolver consulted on a terminal ruleset outcome, or `null`. */
  private readonly endResolver: MatchEndResolver | null;
  /** Remaining reinforcement budget per side; drawn down as dots die. */
  private readonly pool: Record<SideId, number>;
  /** Per-side world-space anchor reinforcements spawn at. */
  private readonly spawn: Record<SideId, Vec2>;
  /** Countdown timers (seconds) for reinforcements awaiting respawn, FIFO. */
  private readonly pendingRespawns: Record<SideId, number[]>;
  /** Monotonic per-side respawn counter; indexes each reinforcement into its muster-grid cell. */
  private readonly spawnSeq: Record<SideId, number>;
  /** Per-side capture-the-flag capture count; incremented as a carried flag reaches its goal. */
  private readonly flagCapturesBySide: Record<SideId, number>;
  /** Monotonic id source for sim-created dots; never collides with `addDot` ids. */
  private nextId = 0;
  private assaultRound = 1;
  private setupTicks = 0;
  private roundTicks = 0;
  private bestProgress = 0;
  private bestTicks = 0;
  private assaultAttacker: SideId = '';
  private assaultResults: { side: SideId; progress: number; ticks: number }[] = [];
  private initialArmy: Dot[] | null = null;
  private initialPool: Record<SideId, number> = {};
  /** Every authored entity id a dot has carried, so a vanished one reads as destroyed. */
  private readonly placedEntities = new Set<string>();
  /** Authored entity ids whose dot left the field by evacuation — gone, but not destroyed. */
  private readonly evacuatedEntities = new Set<string>();
  /** How many times the whole board has been replaced (an assault's second leg). */
  private boardResets = 0;
  /** Ids of the dots taken off the field by evacuation (see `wasEvacuated`). */
  private readonly evacuatedDots = new Set<number>();
  /** Per-side deaths so far, split by role (civilian deaths are permanent; combatant deaths may respawn). */
  private readonly losses: Record<SideId, RoleTally> = {};
  private initialSpawns: Record<SideId, Vec2> = {};
  /** Each side's spawn anchor as the match starts: its rear, where arriving replacements come from. */
  private homeSpawns: Record<SideId, Vec2> = {};


  constructor(options: SimulationOptions = {}) {
    // Scale travel and steering together so turning and braking take the same time.
    this.marchScale = options.marchScale ?? 1;
    this.maxSpeed = (options.maxSpeed ?? DEFAULTS.maxSpeed) * this.marchScale;
    this.woundedPace = options.woundedPace ?? WOUNDED_PACE;
    if (options.targetedEscortPace === true) this.targetedEscortPace = true;
    this.maxForce = (options.maxForce ?? DEFAULTS.maxForce) * this.marchScale;
    this.slowingRadius = (options.slowingRadius ?? DEFAULTS.slowingRadius) * this.marchScale;
    this.waypointArrivalRadius =
      options.waypointArrivalRadius ?? DEFAULTS.waypointArrivalRadius;
    this.collisionIterations =
      options.collisionIterations ?? DEFAULTS.collisionIterations;
    this.attackDamagePerSecond =
      options.attackDamagePerSecond ?? DEFAULTS.attackDamagePerSecond;
    this.contactRange = options.contactRange ?? DEFAULTS.contactRange;
    this.leashRadius = options.leashRadius ?? DEFAULTS.leashRadius;
    this.classicCombat = options.classicCombat === true;
    this.engageReach = this.classicCombat ? this.leashRadius : options.engageReach ?? DEFAULTS.engageReach;
    this.regenPerSecond = options.regenPerSecond ?? DEFAULTS.regenPerSecond;
    this.regenDelay = options.regenDelay ?? DEFAULTS.regenDelay;
    this.regenBlockRange = options.regenBlockRange ?? DEFAULTS.regenBlockRange;
    this.respawnDelay = options.respawnDelay ?? DEFAULTS.respawnDelay;
    this.respawnArrivals = options.respawnArrivals === true;
    this.captureRate = options.captureRate ?? DEFAULTS.captureRate;
    this.captureCrowd = options.captureCrowd ?? Infinity;
    this.respawnPerPoint = options.respawnPerPoint ?? 0;
    this.rallySides = new Set(options.rallySides ?? []);
    this.guardAlert = options.guardAlert === undefined ? null : { ...options.guardAlert };
    this.guardCounter = options.guardCounter === undefined ? null : { ...options.guardCounter };
    this.decayRate = options.decayRate ?? DEFAULTS.decayRate;
    this.spawnRearMargin = options.spawnRearMargin ?? DEFAULTS.spawnRearMargin;
    this.spawnSideMargin = options.spawnSideMargin ?? DEFAULTS.spawnSideMargin;
    this.spawnGridSpacing = options.spawnGridSpacing ?? DEFAULTS.spawnGridSpacing;
    this.timeLimit = options.timeLimit ?? DEFAULTS.timeLimit;
    this.world = options.world
      ? { width: options.world.width, height: options.world.height }
      : null;

    // Sides drive every per-side loop; sort them once so iteration order (and the
    // float-summation order it implies) is identical on every peer and replay.
    // The default `['A', 'B']` already sorts to `['A', 'B']`, so the two-side
    // reinforcement order — and Slice A's golden parity — is unchanged.
    this.sides = (options.sides ?? ['A', 'B']).slice().sort();
    const pool = options.reinforcementPool ?? DEFAULTS.reinforcementPool;
    const poolFor = (side: SideId): number => (typeof pool === 'number' ? pool : (pool[side] ?? 0));
    this.reinforcementsEnabled = this.sides.some((side) => poolFor(side) > 0) || (options.villages?.sites.length ?? 0) > 0;
    this.pool = {};
    this.spawn = {};
    this.pendingRespawns = {};
    this.spawnSeq = {};
    this.flagCapturesBySide = {};
    for (const side of this.sides) {
      this.pool[side] = poolFor(side);
      this.spawn[side] = { x: 0, y: 0 };
      this.pendingRespawns[side] = [];
      this.spawnSeq[side] = 0;
      this.flagCapturesBySide[side] = 0;
      this.losses[side] = { combatant: 0, civilian: 0 };
    }
    // The two lane ends may be given explicit start anchors (used by tests without
    // capture points; with points the capture pass drives the anchors instead).
    if (options.spawnA && this.spawn['A']) this.spawn['A'] = { x: options.spawnA.x, y: options.spawnA.y };
    if (options.spawnB && this.spawn['B']) this.spawn['B'] = { x: options.spawnB.x, y: options.spawnB.y };

    this.capturePoints = (options.capturePoints ?? []).map(createCapturePoint);
    this.villageRules = options.villages === undefined ? null : cloneVillageRules(options.villages);
    this.villages = (this.villageRules?.sites ?? []).map((site): VillageState => ({
      site, owner: null, capturingSide: null, progress: 0, untilCompany: 0, contested: false, mustering: null, revealed: false,
    }));
    // Lane axis = the A→B direction (first to last point); reinforcements muster
    // off perpendicular to it. Falls back to world +x when there is no lane (no
    // points, or a degenerate single-point map), so the muster grid still forms.
    const n = this.capturePoints.length;
    const rawAxis =
      n >= 2 ? normalize(sub(this.capturePoints[n - 1]!.pos, this.capturePoints[0]!.pos)) : { x: 0, y: 0 };
    this.laneAxis = rawAxis.x === 0 && rawAxis.y === 0 ? { x: 1, y: 0 } : rawAxis;
    this.sideAxis = { x: -this.laneAxis.y, y: this.laneAxis.x };
    this.scenery = (options.scenery ?? []).map(cloneScenery);
    this.allObstacles = (options.obstacles ?? []).map(createObstacle);
    this.obstacles = this.allObstacles.filter((o) => o.inactive !== true);
    this.payloads = (options.payloads ?? []).map(createPayload);
    this.flags = (options.flags ?? []).map(createFlag);
    // Regions are plain geometry the sim never mutates; deep-copy so it owns its state.
    this.regions = (options.regions ?? []).map(cloneRegion);
    this.groundRegions = this.regions.filter((r) => r.ground !== undefined);
    this.counterSpots =
      this.guardCounter === null
        ? []
        : [
            ...this.capturePoints.map((point): CounterSpot => ({ pos: point.pos, reach: point.radius, point, region: null, held: 0, clear: 0, ours: false })),
            ...this.regions
              .filter((r) => r.vantage !== undefined)
              .map((region): CounterSpot => ({ pos: region.pos, reach: region.shape === 'circle' ? region.radius : Math.min(region.width, region.height) / 2, point: null, region, held: 0, clear: 0, ours: true })),
          ];
    this.obstacleCells = null;
    this.navGrid = null;
    this.buildObstacleIndexes(options.ruleset?.assault?.setupTicks ? options.ruleset.assault.barrierX : undefined);
    // With capture points configured, ownership drives the spawn anchors from
    // the start of the match; without them the anchors stay manual.
    if (this.capturePoints.length > 0 && !options.ruleset?.assault?.roleSpawns) this.updateSpawnAnchors();

    // The ruleset engine (spec §1.5) is optional: with a ruleset the sim owns the
    // engine's runtime state and a stable world view built once (its closures read
    // live sim state each tick); without one the built-in resolution runs unchanged.
    this.rules = options.ruleset ?? null;
    this.rulesState = this.rules === null ? null : initRulesState(this.rules, this.sides);
    this.rulesWorld = this.rules === null ? null : this.makeRulesWorld();
    this.endResolver = options.endResolver ?? null;
    if (this.rules?.assault) {
      this.assaultAttacker = this.rules.assault.attacker;
      this.setupTicks = this.rules.assault.setupTicks;
      this.initialPool = { ...this.pool };
      this.initialSpawns = Object.fromEntries(this.sides.map(side => [side, { ...this.spawn[side]! }]));
      this.updateAssaultSpawns();
    }
    this.homeSpawns = Object.fromEntries(this.sides.map(side => [side, { ...this.spawn[side]! }]));
    this.knowledge = options.hiddenMap === true && this.world !== null
      ? new Map(this.sides.map((side) => [side, new SideKnowledge(this.world!, KNOWLEDGE_CELL * this.marchScale)]))
      : null;
  }

  /** Setup and its release are measured against this leg's simulation clock. */
  get setupBarrier() {
    const rules = this.rules?.assault;
    if (rules?.barrierX === undefined || !rules.setupTicks || !this.world) return null;
    return { x: rules.barrierX, remaining: this.setupTicks, total: rules.setupTicks, sinceDrop: this.roundTicks };
  }

  /** The last automatic delivery survives the immediate board reset for presentation. */
  automaticDelivery: { round: number; side: SideId } | null = null;

  /** Live role on courses with fixed deployments, including the return leg. */
  get courseAttacker(): SideId | undefined {
    return this.rules?.assault?.roleSpawns ? this.assaultAttacker : undefined;
  }

  /**
   * What a side knows of the ground on a hidden map (`null` on a known map): scouted by its
   * own units, kept up to date at the end of every step.
   */
  knowledgeOf(side: SideId): SideKnowledge | null {
    if (this.knowledge === null) return null;
    if (!this.scoutedOnce) this.scout();
    return this.knowledge.get(side) ?? null;
  }

  /**
   * The grid a side's orders route over: the true grid on a known map; on a hidden map one
   * where only the cover the side has scouted blocks (unscouted ground is taken as open).
   */
  navGridFor(side: SideId): NavGrid | null {
    if (this.knowledge === null || this.navGrid === null) return this.navGrid;
    if (!this.scoutedOnce) this.scout();
    return this.knownGrids?.get(side) ?? this.navGrid;
  }

  /** Rebuild every side's known grid from all it has scouted (the true grid changed). */
  private rebuildKnownGrids(): void {
    if (this.knowledge === null || this.navGrid === null) {
      this.knownGrids = null;
      return;
    }
    const truth = this.navGrid;
    this.knownGrids = new Map();
    for (const side of this.sides) {
      const k = this.knowledge.get(side)!;
      const grid = NavGrid.unscouted(truth);
      const cells: number[] = [];
      for (let i = 0; i < k.scouted.length; i++) if (k.scouted[i] === 1) cells.push(i);
      grid.reveal(truth, cells, k.cellSize, k.cols);
      this.knownGrids.set(side, grid);
    }
  }

  /**
   * Whether a side knows where a village is and who holds it: always on a known map; on a
   * hidden map once it has scouted the village's centre, holds it, or the village has changed hands.
   */
  knowsVillage(side: SideId, village: VillageState): boolean {
    return village.revealed || village.owner === side || this.knows(side, village.site.pos);
  }

  /** Whether a side knows the ground at a point: always on a known map. */
  knows(side: SideId, p: Vec2): boolean {
    const k = this.knowledgeOf(side);
    return k === null || k.knows(p);
  }

  /**
   * Bring every side's knowledge up to date: its base and spawn are known, and every one of
   * its living units on the field (and any lookout one stands in) sees round it.
   */
  private scout(): void {
    const knowledge = this.knowledge;
    if (knowledge === null) return;
    const world = this.world!;
    if (!this.scoutedOnce) {
      this.scoutedOnce = true;
      for (const side of this.sides) knowledge.get(side)!.see(this.homeSpawns[side]!);
    }
    for (const dot of this.dots) {
      if (dot.hp <= 0 || dot.wild === true) continue;
      const k = knowledge.get(dot.side);
      if (k === undefined) continue;
      const p = dot.pos;
      if (p.x < 0 || p.y < 0 || p.x > world.width || p.y > world.height) continue;
      k.see(p);
    }
    for (const region of this.regions) {
      if (region.vantage === undefined) continue;
      for (const side of this.sides) {
        const key = `${side}/${region.id}`;
        if (this.lookoutsUsed.has(key)) continue;
        if (!this.dots.some((d) => d.side === side && d.hp > 0 && pointInRegion(d.pos, region))) continue;
        this.lookoutsUsed.add(key);
        const k = knowledge.get(side)!;
        if (region.vantage === 'map') k.seeAll();
        else k.seeCircle(region.pos, region.vantage);
      }
    }
    if (this.navGrid === null) return;
    if (this.knownGrids === null) this.rebuildKnownGrids();
    for (const side of this.sides) {
      const k = knowledge.get(side)!;
      const fresh = k.drainFresh();
      if (fresh.length === 0) continue;
      if (this.knownGrids!.get(side)!.reveal(this.navGrid, fresh, k.cellSize, k.cols) && !this.replanAt.has(side)) {
        this.replanAt.set(side, Math.max(this.elapsed, (this.lastReplan.get(side) ?? -Infinity) + REPLAN_INTERVAL));
      }
    }
  }

  /**
   * Units on a hidden map route through ground their side has not scouted as if it were
   * open. Once the side scouts cover that lies across one of its ordered routes, each unit
   * walking such a route re-plans it over what the side now knows: legs still clear are
   * kept, blocked ones go round. Checked at most every {@link REPLAN_INTERVAL} seconds per side, {@link REPLAN_BUDGET} units a step.
   */
  private replanOnDiscovery(): void {
    if (this.knownGrids === null || this.replanAt.size === 0) return;
    for (const side of this.sides) {
      const at = this.replanAt.get(side);
      if (at === undefined || this.elapsed + 1e-9 < at) continue;
      this.replanAt.delete(side);
      const grid = this.knownGrids.get(side)!;
      let budget = REPLAN_BUDGET;
      for (const dot of this.dots) {
        if (dot.side !== side || dot.hp <= 0 || dot.target === null || dot.order === undefined) continue;
        if (dot.scripted === true || dot.guard !== undefined || dot.wild === true) continue;
        let cur = dot.pos;
        let clear = true;
        for (const p of [dot.target, ...dot.waypoints]) {
          if (!grid.lineOfSight(cur, p)) {
            clear = false;
            break;
          }
          cur = p;
        }
        if (clear) continue;
        if (budget-- === 0) {
          // The rest re-plan next step, so a big army's re-plan is spread over a few steps.
          this.replanAt.set(side, this.elapsed);
          break;
        }
        const routed = threadRoute(grid, dot.pos, [dot.target, ...dot.waypoints], true);
        dot.target = routed[0]!;
        dot.waypoints = routed.slice(1);
        if (dot.unreached !== undefined) dot.unreached.from = routed[routed.length - 1]!;
      }
      if (!this.replanAt.has(side)) this.lastReplan.set(side, this.elapsed);
    }
  }

  addDot(dot: Dot): Dot {
    this.dots.push(dot);
    if (dot.entityId !== undefined) this.placedEntities.add(dot.entityId);
    // Keep the sim's id source ahead of every caller-assigned id so respawned
    // dots never collide with existing ones.
    if (dot.id >= this.nextId) this.nextId = dot.id + 1;
    return dot;
  }

  /** The match's side ids, in ascending order (a copy). */
  getSides(): SideId[] {
    return this.sides.slice();
  }

  /** Current reinforcement budget remaining for a side. */
  getPool(side: SideId): number {
    return this.pool[side] ?? 0;
  }

  /** Current world-space reinforcement spawn anchor for a side (a copy). */
  getSpawn(side: SideId): Vec2 {
    const anchor = this.spawn[side] ?? { x: 0, y: 0 };
    return { x: anchor.x, y: anchor.y };
  }

  /**
   * Configured play-area bounds (a copy), or `null` when the match is unbounded.
   * Exposed so AI perception and the logger can reason about the world extent.
   */
  getBounds(): { width: number; height: number } | null {
    return this.world === null ? null : { width: this.world.width, height: this.world.height };
  }

  /** The configured match time limit in seconds (`Infinity` when no buzzer is set). */
  getTimeLimit(): number {
    return this.timeLimit;
  }

  /** How many of a side's reinforcements are currently queued awaiting respawn. */
  getPendingRespawns(side: SideId): number {
    return (this.pendingRespawns[side] ?? []).length;
  }

  /**
   * The resolved match outcome (a copy), or `null` while the match is ongoing.
   * Once this is non-null the simulation is frozen and `step` is a no-op.
   */
  getMatchResult(): MatchResult | null {
    return this.matchResult === null
      ? null
      : { winner: this.matchResult.winner, reason: this.matchResult.reason };
  }

  /** How many of `side`'s dots (of `role`, when given) have died; `0` for a side that has lost none. */
  private lostCount(side: SideId, role?: 'combatant' | 'civilian'): number {
    const lost = this.losses[side];
    if (lost === undefined) return 0;
    return role === undefined ? lost.combatant + lost.civilian : lost[role];
  }

  /** An objective counter's live `done / target`, read from the state the rules judge. */
  private objectiveProgress(counter: ObjectiveCounter): ObjectiveProgress {
    const progress = this.counterProgress(counter);
    return counter.label === undefined ? progress : { ...progress, label: counter.label };
  }

  private counterProgress(counter: ObjectiveCounter): { done: number; target?: number } {
    if (counter.kind === 'lost') return withTarget(this.lostCount(counter.side, counter.role), counter.target);
    if (counter.kind === 'nearEntity') {
      const entity = this.livingEntityDot(counter.entityId);
      return withTarget(entity === undefined ? 0 : this.countNear(entity, counter.side, counter.radius, counter.role), counter.target);
    }
    if (counter.kind === 'inRegion') return withTarget(this.countInRegion(counter.side, counter.regionId, counter.role), counter.target);
    if (counter.kind === 'pointsOwned') {
      const done = counter.pointIds.filter((id) => this.findCapturePoint(id)?.owner === counter.side).length;
      return { done, target: counter.pointIds.length };
    }
    if (counter.kind === 'timer') {
      const startTicks = this.rules!.timers.find((t) => t.id === counter.timerId)?.startTicks ?? 0;
      const remaining = this.rulesState!.timers[counter.timerId]?.remainingTicks ?? startTicks;
      return { done: Math.max(0, Math.floor((startTicks - remaining) / 60)), target: Math.floor(startTicks / 60) };
    }
    return withTarget(evacuatedCount(this.rulesState!, counter.side, counter.role), counter.target);
  }

  /**
   * A read-only snapshot of the match's ruleset-facing state for the HUD (spec
   * §1.11): running round timers with their remaining ticks, per-side control
   * score, per-side owned-point counts, per-side flag captures, payload progress,
   * the match result, and the derived `overtime` flag (a round timer has run out
   * but the match is unresolved — a mode's overtime grace holding the buzzer open).
   * Freshly built each call so callers cannot mutate sim state. Sides are reported
   * in the sim's sorted order; a ruleset-less sim reports empty timers, zero
   * scores, and `overtime: false` (its outcome still comes through `result`).
   */
  getMatchStatus(): MatchStatus {
    let timers =
      this.rules === null || this.rulesState === null
        ? []
        : this.rules.timers
            .filter((t) => this.rulesState!.timers[t.id]?.running === true)
            .map((t) => ({ id: t.id, remainingTicks: this.rulesState!.timers[t.id]!.remainingTicks }))
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const scores = this.sides.map((side) => ({
      side,
      score: this.rulesState?.scores[side] ?? 0,
    }));
    const pointsOwned = this.sides.map((side) => ({
      side,
      count: this.capturePoints.filter((p) => p.owner === side).length,
    }));
    const flagCaptures = this.sides.map((side) => ({
      side,
      captures: this.flagCapturesBySide[side] ?? 0,
    }));
    const payloads = this.payloads.map((p) => ({
      id: p.id,
      progress: p.progressTicks > 0 ? p.progress / p.progressTicks : 1,
    }));
    const result = this.getMatchResult();
    // Overtime is a pure re-derivation (no stored flag, spec §1.11 determinism):
    // the match is still live while a round timer has run out (remainingTicks <= 0,
    // the same predicate `roundTimerExpired` uses — an expired timer keeps counting
    // as expired because the decrement halts at 0 and leaves it `running`). For a
    // mode with no overtime grace the buzzer resolves on the expiry tick, so
    // `result` is already set and this reads false; a timerless mode (koth /
    // domination) has no round timer.
    let overtime =
      result === null &&
      this.rules !== null &&
      this.rulesState !== null &&
      this.rules.timers.some(
        (t) => t.kind === 'round' && (this.rulesState!.timers[t.id]?.remainingTicks ?? 1) <= 0,
      );
    const assault = this.rules?.assault ? {
      round: this.assaultRound, attacker: this.assaultAttacker, setupTicks: this.setupTicks,
      best: this.bestProgress, results: this.assaultResults.map(r => ({ ...r })),
    } : undefined;
    if (this.rules?.assault) {
      timers = [{ id: this.setupTicks > 0 ? 'setup' : 'round', remainingTicks: this.setupTicks > 0 ? this.setupTicks : Math.max(0, this.rules.assault.roundTicks - this.roundTicks) }];
      overtime = result === null && this.setupTicks === 0 && this.roundTicks >= this.rules.assault.roundTicks;
    }
    const current = this.rulesState?.objective ?? null;
    const objective =
      current === null
        ? undefined
        : {
            text: current.text,
            progress:
              current.counter === undefined
                ? null
                : this.objectiveProgress(current.counter),
            ...(current.also === undefined ? {} : { also: current.also.map((c) => this.objectiveProgress(c)) }),
          };
    const rule = this.rules?.scoring;
    const scoring = rule === undefined ? undefined : {
      target: rule.target,
      rates: this.sides.map((side) => ({ side, perSecond: (this.rulesState?.scoreGain?.[side] ?? 0) * 60 })),
    };
    return {
      ...(assault ? { assault } : {}),
      ...(objective ? { objective } : {}),
      ...(scoring ? { scoring } : {}),
      timers,
      scores,
      pointsOwned,
      flagCaptures,
      payloads,
      result,
      overtime,
    };
  }

  /**
   * How many ticks a ruleset timer has run (counted down) so far — its length less what
   * remains, so it holds still while the timer is stopped and an `addTime` winds it back;
   * `0` for a timer the ruleset does not declare. The tick-exact clock a timetabled train
   * is drawn from.
   */
  getTimerRun(timerId: string): number {
    const timer = this.rules?.timers.find((t) => t.id === timerId);
    const state = this.rulesState?.timers[timerId];
    return timer === undefined || state === undefined ? 0 : timer.startTicks - state.remainingTicks;
  }

  /** What the mission's characters have said from `sinceSeq` on, in order; detached copies (render-only). */
  getDialogue(sinceSeq = 0): DialogueEntry[] {
    const said = this.rulesState?.dialogue ?? [];
    return said.slice(sinceSeq).map(e => ({ ...e, lines: e.lines.map(l => ({ ...l })), target: e.target === null ? null : { ...e.target } }));
  }

  /** Notices use simulation time and never replace the current objective. */
  getNotices(): MissionNotice[] {
    if (this.matchResult !== null) return [];
    return this.notices.filter(n => n.until > this.elapsed).map(n => ({ text: n.text, remainingSeconds: n.until - this.elapsed }));
  }

  getRegionTimerBars(): RegionTimerBar[] {
    if (this.matchResult !== null) return [];
    return (this.rules?.hud?.regionTimerBars ?? []).flatMap(bar => {
      const region = this.regionById(bar.regionId);
      const timer = this.rules?.timers.find(t => t.id === bar.timerId);
      return region === undefined || timer === undefined ? [] : [{ regionId: region.id, pos: { ...region.pos }, label: bar.label, elapsedSeconds: this.getTimerRun(timer.id) / 60, totalSeconds: timer.startTicks / 60 }];
    });
  }

  getReserveMarkers(): ReserveMarker[] {
    if (this.matchResult !== null) return [];
    return (this.rules?.hud?.reserveMarkers ?? []).flatMap((marker, index) => {
      if (this.elapsed + 1e-8 < marker.fromSeconds || this.elapsed >= marker.untilSeconds - 1e-8) return [];
      const region = this.regionById(marker.regionId);
      const group = this.reserveGroups.get(index);
      if (region === undefined || group === undefined || group.dismissed || this.elapsed - group.at >= 10 - 1e-8) return [];
      const dots = this.dots.filter(d => group.ids.includes(d.id) && d.hp > 0);
      if (dots.length === 0 || dots.some(d => d.target !== null)) return [];
      const radius = region.shape === 'circle' ? region.radius : Math.max(region.width, region.height) / 2;
      return [{ regionId: region.id, pos: { ...region.pos }, radius, label: 'New company' }];
    });
  }

  getEscortRings(): EscortRing[] {
    if (this.matchResult !== null) return [];
    return this.dots.flatMap(dot => {
      const escort = this.escorts.get(dot.id);
      return escort === undefined || escort.started === true || dot.hp <= 0 || dot.scripted !== true ? [] : [{ pos: { ...dot.pos }, radius: escort.radius, count: this.countNear(dot, escort.side, escort.radius, 'combatant'), target: escort.atLeast }];
    });
  }

  private countNear(entity: Dot, side: SideId, radius: number, role?: 'combatant' | 'civilian'): number {
    let count = 0;
    for (const dot of this.dots) {
      if (dot === entity || dot.side !== side || dot.hp <= 0 || (role !== undefined && (dot.role ?? 'combatant') !== role)) continue;
      if (distanceSq(dot.pos, entity.pos) <= radius * radius) count++;
    }
    return count;
  }

  /** How many of `side`'s dots (of `role`, when given) have died so far. Read-only, for the result screen. */
  getLostCount(side: SideId, role?: 'combatant' | 'civilian'): number {
    return this.lostCount(side, role);
  }

  /**
   * Whether the dot with this id left the field by evacuation rather than dying.
   * Read-only, for the battle effects to tell an exit from a death.
   */
  wasEvacuated(dotId: number): boolean {
    return this.evacuatedDots.has(dotId);
  }

  /**
   * How many times every dot has been cleared and the armies set out afresh (an
   * assault's second leg). Read-only, for the battle effects to tell that from a battle.
   */
  getBoardResets(): number {
    return this.boardResets;
  }

  /** Whether a ruleset trigger can still fire: enabled, and not a spent `once`. Read-only, for the HUD. */
  isTriggerArmed(triggerId: string): boolean {
    const trigger = this.rules?.triggers.find((t) => t.id === triggerId);
    const state = this.rulesState?.triggers[triggerId];
    return trigger !== undefined && state !== undefined && state.enabled && !(trigger.once && state.fired);
  }

  /**
   * Elapsed match time in seconds, summed from the `dt` of each live step. It
   * advances only while a capture match is being contested and freezes the
   * instant the match resolves, so a late render frame reads a stable final time.
   */
  getElapsed(): number {
    return this.elapsed;
  }

  /**
   * Move a team's reinforcement spawn anchor. When capture points are
   * configured, the capture pass drives this to trail the front; it may also be
   * set directly (a manual set persists until the next ownership flip).
   */
  setSpawn(side: SideId, pos: Vec2): void {
    const safe = this.rules?.assault && this.navGrid ? this.navGrid.nearestFreeCell(pos) : pos;
    this.spawn[side] = { x: safe.x, y: safe.y };
  }

  step(dt: number): void {
    // Once the match is resolved the simulation is frozen: no further mutation,
    // so replays and late render frames observe a stable end state.
    if (this.matchResult !== null) return;

    if (this.rules?.assault && this.initialArmy === null) {
      this.initialArmy = this.dots.map(d => createDot(d));
    }
    const barrier = this.setupTicks > 0 ? this.setupBarrier : null;
    if (this.setupTicks > 0 && !barrier) {
      // Legacy recordings. Defenders may deploy; attackers stay at their spawn with orders queued.
      const held = this.dots.filter(d => d.side === this.assaultAttacker).map(d => ({ d, pos: { ...d.pos }, target: d.target, waypoints: d.waypoints }));
      for (const { d } of held) { d.target = null; d.waypoints = []; d.vel = { x: 0, y: 0 }; }
      this.applySteering(dt);
      this.resolveObstacleCollisions();
      for (const h of held) { h.d.pos = h.pos; h.d.target = h.target; h.d.waypoints = h.waypoints; }
      if (this.courseAttacker !== undefined) {
        this.scout();
        this.replanOnDiscovery();
      }
      this.setupTicks--;
      this.elapsed += dt;
      return;
    }
    this.applySteering(dt, barrier !== null);
    // Radii are constant within a step, so the grid cell size is computed once
    // and reused across relaxation passes.
    const cellSize = this.cellSize();
    for (let i = 0; i < this.collisionIterations; i++) {
      this.resolveCollisions(cellSize);
      // Obstacle push-out runs after dot-vs-dot within each pass, so the hard
      // non-penetration constraint gets the last word and no dot ends a step
      // embedded in an obstacle (a neighbor's shove can't leave it inside one).
      this.resolveObstacleCollisions();
      if (barrier) this.holdBarrier(barrier.x);
    }
    // Each side sees round its units where they now stand, and units re-plan round cover
    // their side has just found (hidden maps only).
    this.scout();
    this.replanOnDiscovery();
    if (barrier) {
      if (this.villageRules) this.resolveVillages(dt);
      this.elapsed += dt;
      if (--this.setupTicks === 0) this.buildObstacleIndexes();
      return;
    }
    // Combat reads the settled, post-collision positions so "in contact"
    // reflects where dots actually ended up this step. It reports which dots
    // have an enemy near them; regen then heals the rest. Capture runs next, counting the
    // living dots (dead-this-step dots still have `hp <= 0` and are excluded, and
    // no reinforcements have spawned yet) and possibly moving a spawn anchor.
    // Reinforcements run before the final match check: they commit a respawn for
    // each dot that died this step, remove the dead (so regen can never revive a
    // dot that dropped to zero this step), and spawn any reinforcements whose
    // delay has elapsed — reading the anchor capture may have just moved.
    // Match resolution runs last, over fully-settled ownership / pool / living
    // state, and freezes the sim once a winner (or draw) is decided.
    const nearEnemy = this.resolveCombat(dt, cellSize);
    this.resolveBombardments(dt, nearEnemy);
    this.resolveLossPools();
    this.resolveRegen(dt, nearEnemy);
    // Recruitment reads the settled post-combat positions: a neutral civilian
    // touched by a rostered-side dot joins that side before capture/objective
    // presence is counted this step.
    this.resolveRecruits();
    this.resolveCapture(dt);
    if (this.villageRules !== null) this.resolveVillages(dt);
    // Payload/flag objectives resolve at the fixed phase after capture (spec §1.5),
    // reading the same living-dot presence the capture clock did — and, for flags,
    // before reinforcements removes a dead carrier, so a drop reads its death pos.
    this.resolvePayloads();
    this.resolveFlags();
    this.resolveReinforcements(dt);
    // Match resolution runs last, over fully-settled state. With a ruleset the
    // engine owns victory (spec §1.5); without one the built-in resolution runs
    // byte-for-byte as before, so today's linear game is unchanged.
    if (this.rules?.assault) this.resolveAssault(dt);
    else if (this.rules === null) this.resolveMatch(dt);
    else this.resolveRules(dt);
  }

  /** Collision push-out can displace even idle units across a route boundary. */
  private holdBarrier(x: number): void {
    for (const d of this.dots) {
      const west = d.side === this.assaultAttacker;
      const limit = west ? x - d.radius : x + d.radius;
      if (west ? d.pos.x <= limit : d.pos.x >= limit) continue;
      d.pos.x = limit;
      d.vel.x = 0;
    }
  }

  /**
   * Steering: walk each dot along its route, with combat engagement layered on.
   *
   * A *moving* dot (still en route) follows its route — intermediate waypoints use
   * plain seek (full speed, no corner deceleration), the final one uses arrive
   * (ease to a stop). The route already threads obstacles (its waypoints come from
   * the pathfinder in `applyMoveOrder`), so steering is a straight seek toward the
   * active waypoint. It never diverts toward an enemy — unless it fights its way along
   * (`attackMove`, a routed wave's `engage`), when it turns on a foe it can walk straight
   * to within its reach, and goes on along its route once none is. Contact limits inward and
   * sideways movement, with a short release period after separation; deliberate
   * outward movement keeps full speed, so a dot pulled out of a fight by a fresh
   * order actually leaves. It only latches `arrived` when it
   * *exhausts its route*, i.e. reaches where it was told to go and is now idle.
   *
   * An *arrived* (idle/holding) dot defends its post. Only now — "standing around,
   * not doing anything" — does it lunge: it leans toward the nearest enemy within
   * `engageReach`, so a group halted just short of the enemy closes and fights, but its aim is clamped into a disk of radius `leashRadius` around the
   * post and its position is hard-clamped there after integration, so it holds
   * ground and never chases. With no enemy in reach it returns to the post.
   *
   * A dot with no `target` holds in place (respawns awaiting orders); it neither
   * moves nor leashes.
   *
   * A watchman (`watching`) with a foe in its reach walks after him instead of all of
   * this (see `steerWatch`); once it has walked back to a post it holds there like any
   * arrived dot.
   */
  private applySteering(dt: number, protectedSetup = false): void {
    const dots = this.dots;
    for (const group of this.reserveGroups.values()) {
      if (!group.dismissed && dots.some(d => group.ids.includes(d.id) && d.target !== null)) group.dismissed = true;
    }
    if (!protectedSetup) updateEngagement(dots, this.contactRange, dt, this.engagementScratch);
    const n = dots.length;
    const maxR = this.maxRadius();
    // Widest steering query is a holding dot acquiring an enemy within its engage
    // reach; a cell that size lets the 3x3 neighbor scan cover it.
    const cell = 2 * maxR + Math.max(this.leashRadius, this.engageReach);
    const grid = n > 1 ? this.buildGrid(this.steerGrid, cell) : null;
    this.steerGridReady = grid !== null;
    this.steerCell = cell;
    this.steerTicks++;
    if (this.guardAlert !== null) this.callGuards(this.guardAlert, dt);
    if (this.guardCounter !== null) this.counterGuards(this.guardCounter, dt);

    for (let i = 0; i < n; i++) {
      const dot = dots[i]!;
      const pending = this.pendingFreeRoutes.get(dot.id);
      if (pending !== undefined) {
        if (dot.target !== null) this.pendingFreeRoutes.delete(dot.id);
        else if (this.elapsed + 1e-8 >= pending.until) {
          const route = this.navGrid === null ? pending.route : threadRoute(this.navGrid, dot.pos, pending.route);
          dot.target = route[0] ?? null;
          dot.waypoints = route.slice(1);
          dot.arrived = false;
          this.pendingFreeRoutes.delete(dot.id);
        }
      }
      const escort = this.escorts.get(dot.id);
      if (escort !== undefined && escort.started !== true && dot.scripted === true) {
        if (this.countNear(dot, escort.side, escort.radius, 'combatant') < escort.atLeast) {
          dot.vel = { x: 0, y: 0 };
          continue;
        }
        if (escort.departureOnly === true) escort.started = true;
      }
      if (dot.halted !== undefined) {
        // A wounded dot under attack stops dead until a moment after the last blow.
        dot.vel = { x: 0, y: 0 };
        dot.halted -= dt;
        if (dot.halted <= 0) delete dot.halted;
        continue;
      }
      if (dot.wild === true) {
        this.steerWild(dot, dt);
        continue;
      }
      if (dot.guard !== undefined) {
        this.steerGuard(dot, dot.guard, dt);
        continue;
      }
      if (!protectedSetup && dot.watching !== undefined && this.steerWatch(dot, dot.watching, dt)) continue;
      if (dot.hunter !== undefined) this.updateHunter(dot);
      if (dot.follower?.escort === true) this.updateEscortFollower(dot);
      else if (dot.follower !== undefined) this.updateFollower(dot);
      this.advanceWaypoints(dot);
      if (dot.target === null) continue;

      // Latch "arrived" (switch from path-following to holding a post) only when
      // the dot exhausts its route: it has reached its commanded destination and
      // is now idle. A dot still en route is "doing something" — it keeps seeking
      // its target and never latches on contact, so a new order always retasks it.
      // A hunter never holds: it hunts on once its route is done.
      if (!dot.arrived && dot.hunter === undefined) {
        const settled = this.watchProgress(dot, dt, i, grid, cell);
        const routeDone =
          settled ||
          (dot.waypoints.length === 0 &&
            distanceSq(dot.pos, dot.target) <=
              this.waypointArrivalRadius * this.waypointArrivalRadius);
        if (routeDone) {
          this.progress.delete(dot.id);
          dot.arrived = true; // hold at the drawn destination
          this.escorts.delete(dot.id);
          delete dot.scripted; // a scripted march ends here; the dot takes orders again
          delete dot.pace;
          delete dot.attackMove;
          if (dot.digIn !== undefined) {
            // ...unless it digs in here: an entrenched guard takes no orders.
            dot.guard = { post: { ...dot.pos }, radius: dot.digIn };
            delete dot.digIn;
          }
          const landing = this.landings.get(dot.id);
          if (landing !== undefined) {
            // An arriving dot that walked in to its slot takes up its wave's orders; one
            // that was sent elsewhere on the way in has had its orders already.
            this.landings.delete(dot.id);
            if (dot.target.x === landing.end.x && dot.target.y === landing.end.y) {
              this.land(dot, landing);
              continue;
            }
          }
          // A dot that came to rest short of its slot holds where it stands.
          if (settled) {
            dot.target = { x: dot.pos.x, y: dot.pos.y };
            dot.waypoints = [];
            if (dot.unreached !== undefined) dot.unreached.from = dot.target;
          }
        }
      }

      const top = this.topSpeed(dot);
      let desired: Vec2;
      if (dot.arrived) {
        // Idle/holding: lean toward the nearest enemy in reach, but clamp the aim
        // into the leash disk around the post, so the dot defends its ground and
        // never chases past `leashRadius`.
        const post = dot.target;
        let aim = post;
        const enemy = protectedSetup || grid === null ? -1 : this.nearestEnemy(grid, cell, i);
        if (enemy >= 0) {
          const e = dots[enemy]!;
          const reach = dot.radius + e.radius + this.engageReach;
          if (this.foundDistSq <= reach * reach) {
            const off = limit(sub(e.pos, post), this.leashRadius);
            aim = add(post, off);
          }
        }
        desired = this.steerDesired(dot.pos, aim, true, top);
      } else {
        // Moving: seek the active waypoint (arrive on the final leg). The route
        // itself already threads obstacles (waypoints come from the pathfinder),
        // so steering is a straight seek; the obstacle push-out keeps a dot that
        // is shoved off its route by neighbors from penetrating cover. A dot that
        // fights its way along turns on a foe in reach instead.
        const foe = protectedSetup || dot.attackMove === undefined ? null : this.foeInReach(dot, dot.attackMove.reach);
        desired = this.steerDesired(dot.pos, foe?.pos ?? dot.target, foe === null && dot.waypoints.length === 0, top);
      }

      this.accelerate(dot, desired, top, dt);
      dot.pos = { x: dot.pos.x + dot.vel.x * dt, y: dot.pos.y + dot.vel.y * dt };

      // Hard leash: a holding dot's lunge can never carry it beyond `leashRadius`
      // of its post. The collision passes run after this, so a neighbour's shove
      // can still leave it slightly past the leash for one step; the next step's
      // clamp pulls it back.
      if (dot.arrived) {
        const off = sub(dot.pos, dot.target);
        const dSq = off.x * off.x + off.y * off.y;
        if (dSq > this.leashRadius * this.leashRadius) {
          const s = this.leashRadius / Math.sqrt(dSq);
          dot.pos = { x: dot.target.x + off.x * s, y: dot.target.y + off.y * s };
        }
      }
    }
  }

  /**
   * The foe nearest a dot that fights its way along (`engage`) within `reach` of it, or
   * `null` — a living dot of another side, not a wild animal or a neutral civilian, that it
   * can walk straight to (one behind cover or across water is no foe of its; ties to the
   * lowest id). As the last foe in reach goes, the dot's onward route is threaded afresh
   * from where the fight left it, so it goes on round any cover in the way.
   */
  private foeInReach(dot: Dot, reach: number): Dot | null {
    let foe: Dot | null = null;
    let bestSq = Infinity;
    for (const d of this.dots) {
      if (d.side === dot.side || d.hp <= 0 || d.wild === true) continue;
      if (d.role === 'civilian' && d.side === NEUTRAL_SIDE) continue;
      const r = reach + dot.radius + d.radius;
      const dSq = distanceSq(d.pos, dot.pos);
      if (dSq > r * r) continue;
      if (!this.canWalkStraight(dot.pos, d.pos)) continue;
      if (dSq < bestSq || (dSq === bestSq && foe !== null && d.id < foe.id)) {
        bestSq = dSq;
        foe = d;
      }
    }
    const attackMove = dot.attackMove!;
    const sideGrid = this.navGridFor(dot.side);
    if (foe === null && attackMove.engaging && dot.target !== null && sideGrid !== null) {
      const route = threadRoute(sideGrid, dot.pos, [dot.target, ...dot.waypoints]);
      dot.target = { x: route[0]!.x, y: route[0]!.y };
      dot.waypoints = route.slice(1).map((p) => ({ x: p.x, y: p.y }));
    }
    attackMove.engaging = foe !== null;
    return foe;
  }

  /**
   * Whether a dot at `from` can walk straight to `to` round no cover. An end standing
   * in the margin the nav grid keeps round cover (a foe pressed against a wall) is
   * judged from the nearest open cell to it, so a foe is not lost from sight for
   * being shoved up against cover.
   */
  private canWalkStraight(from: Vec2, to: Vec2): boolean {
    const grid = this.navGrid;
    if (grid === null) return true;
    const a = grid.isBlockedAt(from) ? grid.nearestFreeCell(from) : from;
    const b = grid.isBlockedAt(to) ? grid.nearestFreeCell(to) : to;
    return grid.lineOfSight(a, b);
  }

  /**
   * A watchman's step while a foe is in its reach: walk after the nearest foe within
   * `reach` of it that it can walk straight to (a living dot of another side, not a wild
   * animal or a neutral civilian; ties to the lowest id), and return `true`. With none,
   * return `false` and leave the step to the ordinary steering — and as the last foe goes,
   * thread its way back afresh from where it stands: on along its route, or to the post
   * it stood at when it has none.
   */
  private steerWatch(dot: Dot, watch: WatchState, dt: number): boolean {
    let foe: Dot | null = null;
    let bestSq = watch.reach * watch.reach;
    for (const d of this.dots) {
      if (d.side === dot.side || d.hp <= 0 || d.wild === true) continue;
      if (d.role === 'civilian' && d.side === NEUTRAL_SIDE) continue;
      const dSq = distanceSq(d.pos, dot.pos);
      if (dSq > bestSq || (dSq === bestSq && foe !== null && d.id > foe.id)) continue;
      if (!this.canWalkStraight(dot.pos, d.pos)) continue;
      bestSq = dSq;
      foe = d;
    }
    if (foe === null) {
      if (watch.following) this.resumeAfterWatch(dot, watch);
      return false;
    }
    watch.following = true;
    const top = this.topSpeed(dot);
    const desired = this.steerDesired(dot.pos, foe.pos, false, top);
    this.accelerate(dot, desired, top, dt);
    dot.pos = add(dot.pos, scale(dot.vel, dt));
    return true;
  }

  /**
   * A watchman's way back once it is after no one (its chase over, or its watch ended):
   * its route — or the post it stood at, when it has none — threaded afresh from where it
   * stands, so it walks back rather than leaning on a leash to a post it has left.
   */
  private resumeAfterWatch(dot: Dot, watch: WatchState): void {
    watch.following = false;
    const back = [dot.target ?? watch.post, ...dot.waypoints];
    const route = this.navGrid === null ? back : threadRoute(this.navGrid, dot.pos, back);
    dot.target = { x: route[0]!.x, y: route[0]!.y };
    dot.waypoints = route.slice(1).map((p) => ({ x: p.x, y: p.y }));
    dot.arrived = false;
  }

  /**
   * A wild animal's step: bolt from the armed dots of any side (its own included, so a side's
   * soldiers drive its herd) within `WILD_FLEE_RADIUS`, along the first heading off the way
   * their push points with open ground ahead (standing at bay when there is none). Each pushes
   * straight away from itself, weighted `1 - d / WILD_FLEE_RADIUS`, and the animal runs at its top
   * speed only while the push is one-sided, faltering to a stand when it is pinned between
   * threats (see {@link WILD_PINNED}). With no threat near it comes
   * to go along with its herd when none is near (see `herdDrift`). Driven off by a `march`, it runs its route at
   * full speed heedless of any threat, and grazes where the route ends.
   * It takes no orders and never lunges. `maxForce` bounds its acceleration directly, so
   * it breaks into a run (and pulls up) within a fraction of a second.
   */
  private steerWild(dot: Dot, dt: number): void {
    const top = this.topSpeed(dot);
    if (dot.scripted === true && dot.target !== null) {
      this.advanceWaypoints(dot);
      const last = dot.waypoints.length === 0;
      if (last && distanceSq(dot.pos, dot.target) <= this.waypointArrivalRadius * this.waypointArrivalRadius) {
        dot.target = null;
        delete dot.scripted;
      } else {
        const desired = this.steerDesired(dot.pos, dot.target, last, top);
        dot.vel = limit(add(dot.vel, limit(sub(desired, dot.vel), this.maxForce * dt)), top);
        dot.pos = add(dot.pos, scale(dot.vel, dt));
        return;
      }
    }
    // Every armed dot in reach pushes it away, the nearer the harder (falling to nothing at the radius).
    let push = { x: 0, y: 0 };
    let pressure = 0;
    for (const d of this.dots) {
      if (d.role === 'civilian') continue;
      const off = sub(dot.pos, d.pos);
      const dSq = lengthSq(off);
      if (dSq >= WILD_FLEE_RADIUS * WILD_FLEE_RADIUS) continue;
      const dist = Math.sqrt(dSq);
      const weight = 1 - dist / WILD_FLEE_RADIUS;
      push = add(push, dist > 0 ? scale(off, weight / dist) : { x: weight, y: 0 });
      pressure += weight;
    }
    let desired: Vec2;
    if (pressure === 0) desired = this.herdDrift(dot, top);
    else if (lengthSq(push) === 0) desired = { x: 0, y: 0 };
    else {
      const oneSided = length(push) / pressure;
      const pace = Math.min(1, Math.max(0, (oneSided - WILD_PINNED) / (WILD_FREE - WILD_PINNED)));
      desired = scale(this.fleeHeading(dot, push), top * pace);
    }
    dot.vel = limit(add(dot.vel, limit(sub(desired, dot.vel), this.maxForce * dt)), top);
    dot.pos = add(dot.pos, scale(dot.vel, dt));
  }

  /**
   * The way an animal with no threat near goes with its herd: after the mean velocity of the
   * moving wild dots of its own side within `HERD_REACH` (a little slower, so a herd set going
   * comes to a stop once nothing drives it), or standing to graze when none is moving, or when
   * that way has no open ground ahead.
   */
  private herdDrift(dot: Dot, top: number): Vec2 {
    let sum = { x: 0, y: 0 };
    let mates = 0;
    for (const d of this.dots) {
      if (d === dot || d.wild !== true || d.side !== dot.side || d.hp <= 0) continue;
      if (distanceSq(d.pos, dot.pos) > HERD_REACH * HERD_REACH || length(d.vel) < HERD_STILL) continue;
      sum = add(sum, d.vel);
      mates++;
    }
    if (mates === 0) return { x: 0, y: 0 };
    const drift = scale(sum, HERD_FOLLOW / mates);
    if (length(drift) < HERD_STILL) return { x: 0, y: 0 };
    const heading = normalize(drift);
    const ahead = add(dot.pos, scale(heading, WILD_LOOKAHEAD));
    return this.isOpenGround(ahead, dot.radius) ? limit(drift, top) : { x: 0, y: 0 };
  }

  /**
   * A follower's plan for this step: every {@link HUNT_REPLAN_TICKS} ticks it finds the
   * nearest living dot of its owner that takes orders (not a follower, a civilian, a wild
   * animal, a hunter, a scripted marcher or a guard; ties to the lowest id) and, unless its
   * route already ends within {@link FOLLOW_SLACK} of him, re-threads its route to a spot
   * {@link FOLLOW_GAP} short of him on its own side. With no one to
   * follow it keeps whatever route it has.
   */
  private updateFollower(dot: Dot): void {
    const follower = dot.follower!;
    if (follower.replanIn > 0) {
      follower.replanIn--;
      return;
    }
    follower.replanIn = HUNT_REPLAN_TICKS - 1;
    let leader: Dot | null = null;
    let bestSq = Infinity;
    for (const d of this.dots) {
      if (d === dot || d.owner !== dot.owner || d.hp <= 0 || d.follower !== undefined || d.role === 'civilian' || d.wild === true || d.hunter !== undefined || d.scripted === true || d.guard !== undefined) continue;
      const dSq = distanceSq(d.pos, dot.pos);
      if (dSq < bestSq || (dSq === bestSq && leader !== null && d.id < leader.id)) {
        bestSq = dSq;
        leader = d;
      }
    }
    if (leader === null) return;
    const end = dot.waypoints[dot.waypoints.length - 1] ?? dot.target;
    if (end !== null && distanceSq(end, leader.pos) <= FOLLOW_SLACK * FOLLOW_SLACK) return;
    // Stand off him on the side it comes from, so followers gather round him rather than shove him off his ground.
    const away = sub(dot.pos, leader.pos);
    const gap = length(away);
    const spot = gap <= FOLLOW_GAP ? { x: dot.pos.x, y: dot.pos.y } : add(leader.pos, scale(away, FOLLOW_GAP / gap));
    const grid = this.navGridFor(dot.side);
    const at = grid !== null && grid.isBlockedAt(spot) ? leader.pos : spot;
    const route = grid === null ? [at] : threadRoute(grid, dot.pos, [at]);
    dot.target = { x: route[0]!.x, y: route[0]!.y };
    dot.waypoints = route.slice(1).map((p) => ({ x: p.x, y: p.y }));
    dot.arrived = false;
  }

  /**
   * An escort follower's plan for this step (see `planEscortFollow`): while it walks where it was
   * sent, or on a scripted march, it leaves its route alone; once there it holds until a group
   * by it marches off. Every {@link ESCORT_REPLAN_TICKS} ticks it sets its pace and, unless its
   * route already ends within {@link ESCORT_SLACK} of the plan's last stop, re-threads its route
   * through the plan's stops.
   */
  private updateEscortFollower(dot: Dot): void {
    const follower = dot.follower!;
    if (dot.scripted === true) return;
    if (follower.sent === true) {
      if (!dot.arrived) return;
      delete follower.sent;
      delete follower.group;
      follower.holding = true;
    }
    if (follower.replanIn > 0) {
      follower.replanIn--;
      return;
    }
    follower.replanIn = ESCORT_REPLAN_TICKS - 1;
    const plan = planEscortFollow(dot, this.dots, follower.group ?? null, follower.holding === true, this.woundedPace);
    if (plan.group === null) delete follower.group;
    else follower.group = plan.group;
    if (plan.holding) follower.holding = true;
    else delete follower.holding;
    if (plan.pace < ownPace(dot, this.woundedPace)) dot.pace = plan.pace;
    else delete dot.pace;
    const stops = plan.stops.map((p) => (this.navGrid !== null && this.navGrid.isBlockedAt(p) ? this.navGrid.nearestFreeCell(p) : p));
    const spot = stops[stops.length - 1]!;
    const end = dot.waypoints[dot.waypoints.length - 1] ?? (dot.arrived || dot.target === null ? dot.pos : dot.target);
    if (distanceSq(end, spot) <= ESCORT_SLACK * ESCORT_SLACK) return;
    const route = this.navGrid === null ? stops : threadRoute(this.navGrid, dot.pos, stops);
    dot.target = { x: route[0]!.x, y: route[0]!.y };
    dot.waypoints = route.slice(1).map((p) => ({ x: p.x, y: p.y }));
    dot.arrived = false;
  }

  /**
   * A hunter's plan for this step: once its route is done (none left to walk, or at its
   * end) it turns to the hunt, and while hunting re-threads its route to the
   * nearest foe it can walk to — a living dot of another side, hostile civilians included,
   * neutral civilians not, and wild animals only for a hunter after civilians (a herd
   * counts among them) (ties to the lowest id) — every
   * {@link HUNT_REPLAN_TICKS} ticks; with no foe left it stands.
   */
  private updateHunter(dot: Dot): void {
    const hunter = dot.hunter!;
    if (!hunter.hunting) {
      const routeDone =
        dot.target === null ||
        (dot.waypoints.length === 0 &&
          distanceSq(dot.pos, dot.target) <= this.waypointArrivalRadius * this.waypointArrivalRadius);
      if (!routeDone) return;
      hunter.hunting = true;
    }
    if (hunter.replanIn > 0) {
      hunter.replanIn--;
      return;
    }
    hunter.replanIn = HUNT_REPLAN_TICKS - 1;
    let quarry: Dot | null = null;
    let bestSq = Infinity;
    // Only a foe the hunter can walk to: one across water or rock it cannot reach is no quarry.
    const home = this.navGrid === null ? -1 : this.navGrid.componentAt(dot.pos);
    // A hunter after civilians takes the nearest of them while any are left (`civilianFound`).
    let civilianFound = false;
    for (const d of this.dots) {
      if (d.side === dot.side || d.hp <= 0 || (d.wild === true && hunter.quarry !== 'civilian')) continue;
      if (d.role === 'civilian' && d.side === NEUTRAL_SIDE) continue;
      if (this.navGrid !== null && this.navGrid.componentAt(d.pos) !== home) continue;
      const civilian = hunter.quarry === 'civilian' && d.role === 'civilian';
      if (civilianFound && !civilian) continue;
      const dSq = distanceSq(d.pos, dot.pos);
      if ((civilian && !civilianFound) || dSq < bestSq || (dSq === bestSq && quarry !== null && d.id < quarry.id)) {
        bestSq = dSq;
        quarry = d;
        civilianFound ||= civilian;
      }
    }
    if (quarry === null) {
      dot.target = null;
      dot.waypoints = [];
      return;
    }
    const grid = this.navGridFor(dot.side);
    const route = grid === null ? [quarry.pos] : threadRoute(grid, dot.pos, [quarry.pos]);
    dot.target = { x: route[0]!.x, y: route[0]!.y };
    dot.waypoints = route.slice(1).map((p) => ({ x: p.x, y: p.y }));
  }

  /**
   * The alert's pass for this step: every combatant guard of the alert's side counts down
   * its alert, and each with a foe on its own ground calls every such guard posted within
   * the alert's radius of its post (itself included) — a guard that is only called passes
   * no call on.
   */
  private callGuards(alert: GuardAlert, dt: number): void {
    const guards = this.guardScratch;
    guards.length = 0;
    for (const d of this.dots) if (d.guard !== undefined && d.side === alert.side && d.role !== 'civilian') guards.push(d);
    for (const g of guards) {
      if (g.alerted === undefined) continue;
      g.alerted -= dt;
      if (g.alerted <= 0) delete g.alerted;
    }
    const callers = this.callerScratch;
    callers.length = 0;
    for (const g of guards) if (this.guardIntruder(g, g.guard!, 0) !== null) callers.push(g);
    for (const caller of callers) {
      const from = caller.guard!.post;
      for (const g of guards) {
        if (distanceSq(g.guard!.post, from) <= alert.radius * alert.radius) g.alerted = ALERT_SECONDS;
      }
    }
  }

  /**
   * The counter-attack's pass for this step. Each spot times how long foe combatants have
   * stood on it, and how long it has been clear. A spot held `delay` seconds with none of
   * the side's guards out to it sends every idle combatant guard of the side posted within
   * `radius` of it (and off it) along the nav grid to dig in on it; responders go home once
   * their spot has been clear twice the delay, and are posts again on arriving there.
   */
  private counterGuards(counter: GuardCounter, dt: number): void {
    for (const spot of this.counterSpots) {
      if (spot.point !== null && spot.point.owner === counter.side) spot.ours = true;
      const held = spot.ours && this.dots.some((d) => d.side !== counter.side && d.side !== NEUTRAL_SIDE && d.hp > 0 && d.wild !== true && d.role !== 'civilian' && this.onSpot(spot, d.pos));
      spot.held = held ? spot.held + dt : 0;
      spot.clear = held ? 0 : spot.clear + dt;
    }
    const guards = this.dots.filter((d) => d.side === counter.side && d.hp > 0 && d.role !== 'civilian');
    for (const g of guards) {
      if (g.counter === undefined || g.guard === undefined) continue;
      if (g.counter.phase === 'home') {
        g.guard = { post: { ...g.counter.home.post }, radius: g.counter.home.radius };
        delete g.counter;
      } else if (this.counterSpots[g.counter.spot]!.clear >= 2 * counter.delay) {
        g.counter.phase = 'home';
        this.sendGuard(g, [g.counter.home.post], g.counter.home.radius);
      }
    }
    this.counterSpots.forEach((spot, k) => {
      if (spot.held < counter.delay) return;
      if (guards.some((g) => g.counter?.spot === k && g.counter.phase === 'out')) return;
      const responders = guards.filter(
        (g) =>
          g.guard !== undefined &&
          g.counter === undefined &&
          g.alerted === undefined &&
          distanceSq(g.guard.post, spot.pos) <= counter.radius * counter.radius &&
          !this.onSpot(spot, g.guard.post) &&
          this.guardIntruder(g, g.guard, 0) === null,
      );
      const perRow = Math.ceil(Math.sqrt(responders.length));
      responders.forEach((g, i) => {
        const slot = {
          x: spot.pos.x + ((i % perRow) - (perRow - 1) / 2) * this.spawnGridSpacing,
          y: spot.pos.y + (Math.floor(i / perRow) - (perRow - 1) / 2) * this.spawnGridSpacing,
        };
        g.counter = { spot: k, phase: 'out', home: { post: { ...g.guard!.post }, radius: g.guard!.radius } };
        this.sendGuard(g, [slot], spot.reach);
      });
    });
  }

  /** Whether `p` stands on a counter-attack spot. */
  private onSpot(spot: CounterSpot, p: Vec2): boolean {
    return spot.region !== null ? pointInRegion(p, spot.region) : distanceSq(p, spot.pos) <= spot.reach * spot.reach;
  }

  /** Take a guard off its post along the nav grid through `stops`, to dig in with `reach` where it ends. */
  private sendGuard(g: Dot, stops: Vec2[], reach: number): void {
    const walk = this.navGrid === null ? stops : threadRoute(this.navGrid, g.pos, stops);
    g.target = { ...walk[0]! };
    g.waypoints = walk.slice(1).map((p) => ({ ...p }));
    g.arrived = false;
    g.scripted = true;
    g.digIn = reach;
    delete g.guard;
    delete g.alerted;
  }

  /**
   * The foe nearest a guard's post that it can strike from its ground stretched by `chase`
   * — within that much past the post's radius, plus a touch (his squared distance from the
   * post left in `foundDistSq`) — or `null`. A foe past the
   * post's own ground counts only if the guard can walk straight to him. Ties go to the
   * lowest id; a guard ignores wild animals and neutral civilians, and a dug-in civilian
   * has no foe.
   */
  private guardIntruder(dot: Dot, guard: GuardPost, chase: number): Dot | null {
    if (dot.role === 'civilian') return null;
    let intruder: Dot | null = null;
    let bestSq = Infinity;
    for (const d of this.dots) {
      if (d.side === dot.side || d.hp <= 0 || d.wild === true) continue;
      if (d.role === 'civilian' && d.side === NEUTRAL_SIDE) continue;
      const touch = dot.radius + d.radius + this.contactRange;
      const reach = guard.radius + chase + touch;
      const dSq = distanceSq(d.pos, guard.post);
      if (dSq > reach * reach) continue;
      if (dSq > bestSq || (dSq === bestSq && intruder !== null && d.id > intruder.id)) continue;
      const own = guard.radius + touch;
      if (dSq > own * own && this.navGrid !== null && !this.navGrid.lineOfSight(dot.pos, d.pos)) continue;
      bestSq = dSq;
      intruder = d;
    }
    if (intruder !== null) this.foundDistSq = bestSq;
    return intruder;
  }

  /**
   * An entrenched guard's step: close on the foe nearest its post that it can strike
   * from the ground it guards (see `guardIntruder`; an alerted guard's ground stretches
   * by the alert's chase) — or arrive back on the post when there is none. Its aim and
   * position are clamped into that ground, so the leash is measured from the post, not
   * the chase: a foe that steps out of reach is let go. A guard caught past its ground as
   * its alert lapses walks home, never further out.
   */
  private steerGuard(dot: Dot, guard: GuardPost, dt: number): void {
    const chase = dot.alerted === undefined || this.guardAlert === null ? 0 : this.guardAlert.chase;
    const ground = guard.radius + chase;
    const foe = this.guardIntruder(dot, guard, chase);
    const inside = foe !== null && this.foundDistSq <= ground * ground;
    const aim = foe === null ? guard.post : inside ? foe.pos : add(guard.post, limit(sub(foe.pos, guard.post), ground));
    const top = this.topSpeed(dot);
    const desired = this.steerDesired(dot.pos, aim, !inside, top);
    this.accelerate(dot, desired, top, dt);
    // Hard leash: momentum never carries the guard off its ground (so it cannot shove a
    // foe it is fighting out of its own reach); a neighbour's shove is pulled back next step.
    const post = guard.post;
    let leash = ground;
    if (this.guardAlert !== null) {
      const ox = dot.pos.x - post.x;
      const oy = dot.pos.y - post.y;
      leash = Math.max(ground, Math.min(Math.sqrt(ox * ox + oy * oy), guard.radius + this.guardAlert.chase));
    }
    const off = limitInto(dot.pos.x + dot.vel.x * dt - post.x, dot.pos.y + dot.vel.y * dt - post.y, leash, this.velScratch);
    dot.pos = { x: post.x + off.x, y: post.y + off.y };
  }

  /**
   * The unit heading a wild animal flees along, or zero (stand at bay) when every heading is shut:
   * along the (nonzero) `push` of the threats on it, bent toward the middle of its herd-mates within `HERD_GATHER`, so a herd
   * pressed from behind runs on as a body instead of splitting round the one pressing it.
   */
  private fleeHeading(dot: Dot, push: Vec2): Vec2 {
    let away = normalize(push);
    const toMates = this.towardHerd(dot);
    if (toMates !== null) {
      const bent = add(away, scale(toMates, HERD_COHESION));
      if (length(bent) > 0) away = normalize(bent);
    }
    for (const [c, s] of WILD_HEADINGS) {
      const heading = { x: away.x * c - away.y * s, y: away.x * s + away.y * c };
      const near = add(dot.pos, scale(heading, WILD_LOOKAHEAD / 2));
      const far = add(dot.pos, scale(heading, WILD_LOOKAHEAD));
      if (this.isOpenGround(near, dot.radius) && this.isOpenGround(far, dot.radius)) return heading;
    }
    return { x: 0, y: 0 };
  }

  /** The unit way from a wild animal to the middle of the living wild dots of its side within `HERD_GATHER`, or null with none, or none apart from it. */
  private towardHerd(dot: Dot): Vec2 | null {
    let sum = { x: 0, y: 0 };
    let mates = 0;
    for (const d of this.dots) {
      if (d === dot || d.wild !== true || d.side !== dot.side || d.hp <= 0) continue;
      if (distanceSq(d.pos, dot.pos) > HERD_GATHER * HERD_GATHER) continue;
      sum = add(sum, d.pos);
      mates++;
    }
    if (mates === 0) return null;
    const off = sub(scale(sum, 1 / mates), dot.pos);
    return length(off) > 0 ? normalize(off) : null;
  }

  /** Whether a dot of radius `r` could stand at `p`: inside the world and clear of obstacles. */
  private isOpenGround(p: Vec2, r: number): boolean {
    const w = this.world;
    if (w !== null && (p.x < r || p.y < r || p.x > w.width - r || p.y > w.height - r)) return false;
    return this.navGrid === null || !this.navGrid.isBlockedAt(p);
  }

  /** A dot's top speed: the sim's, scaled by its whole-army `pace` while it has one, else by its own `speed` and wounded pace shares. */
  private topSpeed(dot: Dot): number {
    const top = dot.pace !== undefined
      ? this.maxSpeed * dot.pace
      : this.maxSpeed * (dot.speed ?? 1) * (dot.wounded === true ? this.woundedPace : 1);
    return this.groundRegions.length > 0 && (this.groundAt(dot.pos) & SLOW_GROUND) !== 0 ? top * GROUND.slow : top;
  }

  /** The ground under `p`, as {@link COVER_GROUND} / {@link HEIGHT_GROUND} / {@link SLOW_GROUND} bits. */
  private groundAt(p: Vec2): number {
    let bits = 0;
    for (const r of this.groundRegions) {
      if (pointInRegion(p, r)) bits |= r.ground === 'cover' ? COVER_GROUND : r.ground === 'height' ? HEIGHT_GROUND : SLOW_GROUND;
    }
    return bits;
  }

  /**
   * Turn a dot's velocity toward `desired` under contact resistance. Each step the
   * change is capped at `maxForce·dt`, so a dot is up to speed or turned round in a
   * fraction of a second; under classic combat it instead closes the gap at `dt` of
   * it per step (a one-second lag).
   */
  private accelerate(dot: Dot, desired: Vec2, top: number, dt: number): void {
    const t = this.velScratch;
    engagedVelocityInto(dot, desired.x, desired.y, desired, top, t);
    const gx = t.x - dot.vel.x;
    const gy = t.y - dot.vel.y;
    if (this.classicCombat) {
      limitInto(gx, gy, this.maxForce, t);
      t.x *= dt;
      t.y *= dt;
    } else {
      limitInto(gx, gy, this.maxForce * dt, t);
    }
    limitInto(dot.vel.x + t.x, dot.vel.y + t.y, top, t);
    const vel = engagedVelocityInto(dot, t.x, t.y, desired, top, this.velScratch2);
    dot.vel = { x: vel.x, y: vel.y };
  }

  /**
   * Arrive/seek desired velocity toward a point. `final` ramps the speed down
   * inside the slowing radius (ease to a stop); otherwise it seeks at full speed.
   * A zero-length offset yields a zero desired (no divide-by-zero, no orbiting).
   * The result is scratch, overwritten by the next call.
   */
  private steerDesired(pos: Vec2, target: Vec2, final: boolean, top: number): Vec2 {
    const out = this.desiredScratch;
    const ox = target.x - pos.x;
    const oy = target.y - pos.y;
    const dist = Math.sqrt(ox * ox + oy * oy);
    if (dist <= 0) {
      out.x = 0;
      out.y = 0;
      return out;
    }
    // A dot above the normal pace (a rider) starts braking further out, as stopping distance
    // grows with the square of speed; at or below the normal pace the radius is unchanged.
    const over = top / this.maxSpeed;
    const slowing = over > 1 ? this.slowingRadius * over * over : this.slowingRadius;
    const speed = final && dist < slowing ? top * (dist / slowing) : top;
    const k = speed / dist;
    out.x = ox * k;
    out.y = oy * k;
    return out;
  }

  /**
   * Index of the nearest enemy of dot `i` within the 3x3 neighborhood of the given
   * grid (its squared distance left in `foundDistSq`), or -1 if none. Ties break by lowest id, matching the combat pass, so the
   * choice is deterministic across lockstep peers.
   */
  private nearestEnemy(
    grid: SpatialGrid,
    cell: number,
    i: number,
  ): number {
    const dots = this.dots;
    const a = dots[i]!;
    // A civilian is a non-combatant: it never lunges at anyone.
    if (a.role === 'civilian') return -1;
    const items = grid.items;
    const cx = Math.floor(a.pos.x / cell);
    const cy = Math.floor(a.pos.y / cell);
    let index = -1;
    let bestSq = Infinity;
    let bestId = Infinity;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const slot = grid.find(cellKey(cx + ox, cy + oy));
        if (slot < 0) continue;
        for (let k = grid.start(slot), end = grid.end(slot); k < end; k++) {
          const j = items[k]!;
          const b = dots[j]!;
          if (b.side === a.side) continue;
          // An unrescued neutral civilian is a threat to no one: never lunge at it.
          if (b.role === 'civilian' && b.side === NEUTRAL_SIDE) continue;
          const rx = b.pos.x - a.pos.x;
          const ry = b.pos.y - a.pos.y;
          const distSq = rx * rx + ry * ry;
          if (distSq < bestSq || (distSq === bestSq && b.id < bestId)) {
            bestSq = distSq;
            bestId = b.id;
            index = j;
          }
        }
      }
    }
    if (index >= 0) this.foundDistSq = bestSq;
    return index;
  }

  /**
   * The progress watchdog for a dot en route: steering alone can leave it pressed against
   * cover it was shoved behind, queued behind a crowd turning at the same corner, or
   * blocked from its slot by its own side's dots already holding round it. It measures how
   * long the dot has gone without drawing {@link PROGRESS_STEP} nearer its active point and
   * then, in turn: moves it on to the next point once it can walk straight there (no one
   * needs to touch the corner); re-threads its route from where it stands when it cannot
   * walk straight to its point, or past a corner it is circling; and reports it settled (it
   * comes to rest where it stands) when it is nearly at its slot or a holding dot of its
   * side, whose own post is no further from the dot's slot than the dot is, is in its way.
   * A dot with a foe within {@link WATCH_FOE_NEAR}, fighting its way along, following or
   * hunting is left to its own steering, and a scripted march never settles short. Returns
   * whether the dot settled. Deterministic: plain per-dot state, compared in fixed order.
   */
  private watchProgress(dot: Dot, dt: number, i: number, crowd: SpatialGrid | null, cell: number): boolean {
    const target = dot.target;
    if (
      target === null ||
      dot.engagement !== undefined ||
      dot.follower !== undefined ||
      dot.attackMove?.engaging === true ||
      (crowd !== null && this.foeNear(crowd, cell, i, WATCH_FOE_NEAR))
    ) {
      this.progress.delete(dot.id);
      return false;
    }
    const d = Math.sqrt(distanceSq(dot.pos, target));
    const watch = this.progress.get(dot.id);
    if (watch === undefined || watch.target !== target) {
      // A new point on the same order keeps its give-way window (the watchdog moved it on itself).
      const yieldUntil = watch !== undefined && watch.order === dot.order ? watch.yieldUntil : -1;
      this.progress.set(dot.id, { target, order: dot.order, best: d, stalled: 0, sightIn: dot.id % SIGHT_CHECK_TICKS, yieldUntil });
      return false;
    }
    const grid = this.navGrid;
    // A point on ground the dot cannot reach (a march pressing at a shut gate) is left alone:
    // no re-plan can find a way that is not there.
    const sealed = grid !== null && grid.componentAt(target) !== grid.componentAt(dot.pos);
    // Every few ticks (staggered by id), an ordered dot that has been nudged out of sight of its
    // point — round the end of a fence it was skirting — threads its route afresh from where it
    // is, before it slides on along the fence into a dead end. (A scripted march keeps to the
    // road it was given, which may run through gaps narrower than the nav grid sees.)
    if (grid !== null && dot.scripted !== true && --watch.sightIn <= 0) {
      watch.sightIn = SIGHT_CHECK_TICKS;
      if (!sealed && !this.canWalkStraight(dot.pos, target)) {
        this.rethread(dot, grid, [target, ...dot.waypoints]);
        return false;
      }
    }
    if (d < watch.best - PROGRESS_STEP) {
      watch.best = d;
      watch.stalled = 0;
      return false;
    }
    watch.stalled += dt;
    if (watch.stalled >= JAMMED_SECONDS) watch.yieldUntil = this.steerTicks + YIELD_TICKS;
    // Past this, a stalled dot's checks (each a line of sight or a scan) run every few ticks, not every tick.
    if (watch.stalled < SKIP_CORNER_SECONDS || (this.steerTicks + dot.id) % STALLED_CHECK_TICKS !== 0) return false;
    if (dot.waypoints.length > 0 && this.canWalkStraight(dot.pos, dot.waypoints[0]!)) {
      dot.target = dot.waypoints.shift()!;
      return false;
    }
    if (watch.stalled >= REPLAN_SECONDS && grid !== null && !sealed) {
      // Circling a corner it cannot turn tightly enough to touch (a fast dot), it counts the
      // corner as passed and threads on to the next point from where it is.
      const circling = dot.waypoints.length > 0 && d <= WAYPOINT_CORNER_RADIUS;
      if (circling || !this.canWalkStraight(dot.pos, target)) {
        this.rethread(dot, grid, circling ? dot.waypoints : [target, ...dot.waypoints]);
        return false;
      }
    }
    // A scripted march (a wave walking to its post, sappers to their wall) never settles short:
    // the mission reads where it ends.
    if (watch.stalled < SETTLE_SECONDS || dot.scripted === true) return false;
    if (dot.waypoints.length === 0 && d <= SETTLE_NEAR) return true;
    const slot = dot.waypoints[dot.waypoints.length - 1] ?? target;
    const toSlot = Math.sqrt(distanceSq(dot.pos, slot));
    return crowd !== null && this.touching(crowd, cell, i, (o) => o.side === dot.side && o.arrived && o.target !== null && Math.sqrt(distanceSq(o.target, slot)) <= toSlot + FORMATION_SLOT_GAP);
  }

  /**
   * Thread a dot's remaining stops afresh from where it stands. The stops keep their own sense: a
   * route that ends on reachable ground still does, and one that presses on at a shut gate still
   * does, so the watchdog never turns a march into an order that rests short.
   */
  private rethread(dot: Dot, grid: NavGrid, stops: Vec2[]): void {
    const route = threadRoute(grid, dot.pos, stops);
    dot.target = route[0]!;
    dot.waypoints = route.slice(1);
  }

  /**
   * Whether the holding dot at index `holder` makes way for `mover`: only for a latecomer of the
   * same move order walking to its slot, and only away from any fight — the mover is one the
   * progress watchdog is watching (on its way, no foe within {@link WATCH_FOE_NEAR}) and no foe
   * stands that near the holder — so a battle line is never shoved about by its own
   * reinforcements or by another company passing through.
   */
  private makesWay(holder: number, mover: Dot): boolean {
    if (mover.target === null || mover.order === undefined || this.dots[holder]!.order !== mover.order) return false;
    const watch = this.progress.get(mover.id);
    if (watch === undefined || this.steerTicks >= watch.yieldUntil) return false;
    const grid = this.steerGridReady ? this.steerGrid : null;
    return grid === null || !this.foeNear(grid, this.steerCell, holder, WATCH_FOE_NEAR);
  }

  /**
   * Whether a fighting foe of dot `i` — another side's combatant, not a wild animal — stands
   * within `reach` of it, found in the 3x3 neighbourhood of the steering grid.
   */
  private foeNear(grid: SpatialGrid, cell: number, i: number, reach: number): boolean {
    const dots = this.dots;
    const a = dots[i]!;
    const cx = Math.floor(a.pos.x / cell);
    const cy = Math.floor(a.pos.y / cell);
    const items = grid.items;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const slot = grid.find(cellKey(cx + ox, cy + oy));
        if (slot < 0) continue;
        for (let k = grid.start(slot), end = grid.end(slot); k < end; k++) {
          const b = dots[items[k]!]!;
          if (b.side === a.side || b.role === 'civilian' || b.wild === true || b.hp <= 0) continue;
          const r = reach + a.radius + b.radius;
          if (distanceSq(a.pos, b.pos) <= r * r) return true;
        }
      }
    }
    return false;
  }

  /** Whether a living dot that `which` picks is touching dot `i` (within {@link SETTLE_TOUCH_GAP}), found in the steering grid's 3x3 neighbourhood. */
  private touching(grid: SpatialGrid, cell: number, i: number, which: (o: Dot) => boolean): boolean {
    const dots = this.dots;
    const dot = dots[i]!;
    const cx = Math.floor(dot.pos.x / cell);
    const cy = Math.floor(dot.pos.y / cell);
    const items = grid.items;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const slot = grid.find(cellKey(cx + ox, cy + oy));
        if (slot < 0) continue;
        for (let k = grid.start(slot), end = grid.end(slot); k < end; k++) {
          const o = dots[items[k]!]!;
          if (o === dot || o.hp <= 0) continue;
          const reach = dot.radius + o.radius + SETTLE_TOUCH_GAP;
          if (distanceSq(o.pos, dot.pos) > reach * reach) continue;
          if (which(o)) return true;
        }
      }
    }
    return false;
  }

  /**
   * Advance a dot's `target` through the waypoints it has made progress past.
   * A dot moves on from the current vertex the moment it is within
   * `WAYPOINT_CORNER_RADIUS` of it and at least as close to the *next* vertex as the
   * current vertex is to it — i.e. it has drawn level with the corner — or when it
   * physically reaches the vertex (the `arrivalRadius`
   * fallback covers tiny final segments). This is progress-based, not
   * proximity-based: a dot shoved off the exact point by a neighbor's push or an
   * obstacle detour still advances, so a crowd never stalls orbiting a waypoint it
   * cannot all occupy. A fast dot past densely-drawn points can clear several at
   * once. (Level with a corner on the wrong side of a fence, a dot turns early into the
   * fence; the progress watchdog's sight check re-threads it round.) All compares are
   * squared-distance in fixed order, so it stays bit-identical across lockstep peers.
   */
  private advanceWaypoints(dot: Dot): void {
    if (dot.target === null) return;
    const reachedSq = this.waypointArrivalRadius * this.waypointArrivalRadius;
    while (dot.waypoints.length > 0) {
      const next = dot.waypoints[0]!;
      const posToNext = distanceSq(dot.pos, next);
      const targetToNext = distanceSq(dot.target, next);
      const toTarget = distanceSq(dot.pos, dot.target);
      if ((posToNext <= targetToNext && (this.classicCombat || toTarget <= WAYPOINT_CORNER_RADIUS * WAYPOINT_CORNER_RADIUS)) || toTarget <= reachedSq) {
        dot.target = dot.waypoints.shift()!;
      } else {
        break;
      }
    }
  }

  /**
   * One relaxation pass of soft-body separation. A uniform spatial hash grid
   * (cell size = largest dot diameter) restricts pair checks to each dot's own
   * cell plus its eight neighbors. Overlapping equal-mass dots are each pushed
   * half the penetration depth apart. Corrections are accumulated and applied
   * after the whole pass, so the outcome is independent of pair order.
   */
  private resolveCollisions(cellSize: number): void {
    const dots = this.dots;
    const n = dots.length;
    if (n < 2) return;

    const grid = this.buildGrid(this.collideGrid, cellSize);
    const items = grid.items;

    if (this.collideDx.length < n) {
      this.collideDx = new Float64Array(n * 2);
      this.collideDy = new Float64Array(n * 2);
    }
    const dx = this.collideDx;
    const dy = this.collideDy;
    dx.fill(0, 0, n);
    dy.fill(0, 0, n);

    for (let i = 0; i < n; i++) {
      const a = dots[i]!;
      const cx = Math.floor(a.pos.x / cellSize);
      const cy = Math.floor(a.pos.y / cellSize);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const slot = grid.find(cellKey(cx + ox, cy + oy));
          if (slot < 0) continue;
          for (let k = grid.start(slot), end = grid.end(slot); k < end; k++) {
            const j = items[k]!;
            if (j <= i) continue; // process each unordered pair once
            const b = dots[j]!;
            const minDist = a.radius + b.radius;
            const rx = b.pos.x - a.pos.x;
            const ry = b.pos.y - a.pos.y;
            const distSq = rx * rx + ry * ry;
            if (distSq >= minDist * minDist) continue; // not overlapping

            let nx: number;
            let ny: number;
            let penetration: number;
            if (distSq === 0) {
              // Coincident centers: pick a fixed direction for determinism.
              nx = 1;
              ny = 0;
              penetration = minDist;
            } else {
              const dist = Math.sqrt(distSq);
              nx = rx / dist;
              ny = ry / dist;
              penetration = minDist - dist;
            }

            // A halted wounded dot stands its ground: whoever presses into it takes the
            // whole push, so an attacker cannot shove it along.
            const aHeld = a.halted !== undefined;
            let shareA = aHeld === (b.halted !== undefined) ? 0.5 : aHeld ? 0 : 1;
            // Away from any fight, a dot holding its post makes way for a latecomer of its own
            // order (its leash brings it back), so a company's latecomers are not shut out of their
            // slots — or off a bridge — by the dots that got there first. (A dot standing with no
            // post at all is not shoved off: it has nowhere to come back to.)
            if (shareA === 0.5 && a.side === b.side && a.engagement === undefined && b.engagement === undefined) {
              const holder = a.arrived && a.target !== null && !b.arrived ? i : b.arrived && b.target !== null && !a.arrived ? j : -1;
              const mover = holder === i ? b : holder === j ? a : null;
              if (mover !== null && this.makesWay(holder, mover)) shareA = holder === i ? 1 : 0;
            }
            dx[i]! -= nx * penetration * shareA;
            dy[i]! -= ny * penetration * shareA;
            dx[j]! += nx * penetration * (1 - shareA);
            dy[j]! += ny * penetration * (1 - shareA);
          }
        }
      }
    }

    for (let i = 0; i < n; i++) {
      const d = dots[i]!;
      const ox = dx[i]!;
      const oy = dy[i]!;
      // An unpushed dot keeps its position record; adding zero would only turn a -0 into 0.
      if (ox === 0 && oy === 0 && !isNegativeZero(d.pos.x) && !isNegativeZero(d.pos.y)) continue;
      d.pos = { x: d.pos.x + ox, y: d.pos.y + oy };
    }
  }

  /**
   * Push each dot out of every static obstacle it overlaps. Obstacles are
   * immovable, so an overlapping dot absorbs the *full* penetration along the
   * footprint's outward surface normal (dot-vs-dot splits it in half between two
   * equal masses; here the obstacle's share is zero). The per-footprint correction
   * — a circle's center normal, a rectangle's nearest-face normal, and a fixed
   * `(1, 0)` fallback at a coincident center — comes from `footprintPushOut`. A
   * dot's corrections across all obstacles are summed (Jacobi: read from the
   * un-mutated position, apply once) so a dot wedged between two obstacles is
   * pushed out along their combined normal; the summation runs in fixed
   * obstacle-array order, which — float addition being non-associative — is what
   * keeps it lockstep-deterministic.
   *
   * After pushing a dot out, the component of its velocity pointing *into* the
   * obstacles (along the push-out normal) is removed, so the dot slides along the
   * surface toward its goal instead of pressing back in and stalling — the fix
   * for dots wedging against a wall when crowded at a choke.
   *
   * Each dot only visits the obstacles bucketed under it ({@link obstaclesNear}):
   * every other obstacle's push-out is exactly zero, so the sum — still taken in
   * obstacle-array order — is bit-identical to a scan of them all.
   */
  private resolveObstacleCollisions(): void {
    if (this.obstacles.length === 0) return;
    for (const dot of this.dots) {
      let cdx = 0;
      let cdy = 0;
      const near = this.obstaclesNear(dot);
      const corr = this.pushOut;
      for (let k = 0; k < near.length; k++) {
        const obs = near[k]!;
        footprintPushOutInto(obs.footprint, obs.pos, dot.pos, dot.radius, corr);
        cdx += corr.x;
        cdy += corr.y;
      }
      if (cdx !== 0 || cdy !== 0) {
        dot.pos = { x: dot.pos.x + cdx, y: dot.pos.y + cdy };
        // Slide: drop the into-obstacle component of velocity along the push-out
        // normal, leaving only the along-surface motion.
        const nLen = Math.sqrt(cdx * cdx + cdy * cdy);
        const nx = cdx / nLen;
        const ny = cdy / nLen;
        const vn = dot.vel.x * nx + dot.vel.y * ny;
        if (vn < 0) {
          dot.vel = { x: dot.vel.x - vn * nx, y: dot.vel.y - vn * ny };
        }
      }
    }
  }

  /** Build the collision buckets and the nav grid from the obstacles switched on. */
  private buildObstacleIndexes(barrierX?: number): void {
    const world = this.world;
    this.obstacleCells = world && this.obstacles.length > 0 ? this.bucketObstacles(world) : null;
    this.navGrid =
      world && (this.allObstacles.length > 0 || barrierX !== undefined)
        ? new NavGrid({ width: world.width, height: world.height, obstacles: this.obstacles, barrierX, cellSize: DEFAULT_DOT_RADIUS / 2 * this.marchScale })
        : null;
    if (this.knownGrids !== null) this.rebuildKnownGrids();
  }

  /**
   * Switch the listed obstacles on or off (the `setObstacles` effect), keeping the
   * switched-on list in map order, and rebuild the collision buckets and the nav grid.
   * Then fit the dots to the new ground: one now standing on blocked ground moves to
   * the nearest open cell (a push-out alone can wedge it where the new obstacle meets
   * an old one), and every dot still walking a route has it threaded afresh through
   * the same stops, so nobody keeps marching at a blown bridge.
   */
  private setObstaclesActive(ids: readonly string[], active: boolean): void {
    const wanted = new Set(ids);
    let changed = false;
    for (const obs of this.allObstacles) {
      if (!wanted.has(obs.id) || (obs.inactive !== true) === active) continue;
      if (active) delete obs.inactive;
      else obs.inactive = true;
      changed = true;
    }
    if (!changed) return;
    this.obstacles.length = 0;
    for (const obs of this.allObstacles) if (obs.inactive !== true) this.obstacles.push(obs);
    this.buildObstacleIndexes();
    const grid = this.navGrid;
    if (grid === null) return;
    for (const dot of this.dots) {
      if (grid.isBlockedAt(dot.pos)) {
        dot.pos = grid.nearestFreeCell(dot.pos);
        dot.vel = { x: 0, y: 0 };
      }
      if (dot.guard !== undefined) continue;
      const unreached = dot.unreached;
      if (unreached !== undefined) {
        // Still resting (or walking) where its order was cut short, with no new task since: set off
        // again for where it was really sent, over the new ground. Sent elsewhere since, it forgets.
        const end = dot.waypoints[dot.waypoints.length - 1] ?? dot.target;
        delete dot.unreached;
        if (end !== null && end.x === unreached.from.x && end.y === unreached.from.y && dot.scripted !== true) {
          const route = threadRoute(grid, dot.pos, [unreached.to], true);
          dot.target = route[0]!;
          dot.waypoints = route.slice(1);
          dot.arrived = false;
          const here = grid.componentAt(dot.pos);
          if (here !== -1 && grid.componentAt(unreached.to) !== here) dot.unreached = { to: unreached.to, from: route[route.length - 1]! };
          continue;
        }
      }
      if (dot.target === null || dot.arrived) continue;
      const stops = [dot.target, ...dot.waypoints];
      const end = stops[stops.length - 1]!;
      // A move order's route settles short of ground the switch cut off (and remembers it); a march,
      // hunt or follower presses on as before.
      const ordered = dot.order !== undefined && dot.scripted !== true && dot.hunter === undefined && dot.follower === undefined && dot.watching === undefined;
      const route = threadRoute(grid, dot.pos, stops, ordered);
      dot.target = route[0] ?? null;
      dot.waypoints = route.slice(1);
      const here = grid.componentAt(dot.pos);
      if (ordered && here !== -1 && grid.componentAt(end) !== here) dot.unreached = { to: { x: end.x, y: end.y }, from: route[route.length - 1]! };
    }
  }

  /**
   * Bucket every obstacle under each {@link OBSTACLE_CELL}-sized world cell its
   * reach overlaps — its bounding radius plus {@link OBSTACLE_CELL_DOT_MARGIN}, the
   * largest dot the buckets serve — so a dot in a cell can only touch obstacles in
   * that cell's list. Obstacles are visited in array order, so each list keeps it.
   */
  private bucketObstacles(world: { width: number; height: number }): Obstacle[][] {
    const cols = Math.max(1, Math.ceil(world.width / OBSTACLE_CELL));
    const rows = Math.max(1, Math.ceil(world.height / OBSTACLE_CELL));
    const cells: Obstacle[][] = Array.from({ length: cols * rows }, () => []);
    for (const obs of this.obstacles) {
      const reach = footprintBoundingRadius(obs.footprint) + OBSTACLE_CELL_DOT_MARGIN;
      const x0 = Math.max(0, Math.floor((obs.pos.x - reach) / OBSTACLE_CELL));
      const x1 = Math.min(cols - 1, Math.floor((obs.pos.x + reach) / OBSTACLE_CELL));
      const y0 = Math.max(0, Math.floor((obs.pos.y - reach) / OBSTACLE_CELL));
      const y1 = Math.min(rows - 1, Math.floor((obs.pos.y + reach) / OBSTACLE_CELL));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) cells[y * cols + x]!.push(obs);
    }
    return cells;
  }

  /**
   * The obstacles that could push `dot` out: its cell's bucket, or every obstacle
   * when there are no buckets, the dot is off the world, or it is larger than the
   * buckets allow for.
   */
  private obstaclesNear(dot: Dot): readonly Obstacle[] {
    const world = this.world;
    const cells = this.obstacleCells;
    if (cells === null || world === null || dot.radius > OBSTACLE_CELL_DOT_MARGIN) return this.obstacles;
    const { x, y } = dot.pos;
    if (!(x >= 0 && y >= 0 && x < world.width && y < world.height)) return this.obstacles;
    const cols = Math.max(1, Math.ceil(world.width / OBSTACLE_CELL));
    return cells[Math.floor(y / OBSTACLE_CELL) * cols + Math.floor(x / OBSTACLE_CELL)]!;
  }

  /**
   * Combat: each dot deals `attackDamagePerSecond * dt` to the single nearest
   * enemy within contact range, reduced by formation cohesion loss,
   * and takes damage from every enemy that targeted
   * it. Damage is computed from the pre-damage state into a per-dot buffer and
   * applied afterward (Jacobi), so a surrounded dot takes damage from all of its
   * attackers, a dot that dies this step still lands its blow, and the result is
   * independent of iteration order.
   *
   * Returns a per-dot `nearEnemy` flag (aligned with `dots` by index): whether an
   * enemy is within `regenBlockRange` (which subsumes contact, so a fighting dot
   * is always flagged). The regen pass uses it to gate healing, so a dot heals
   * only after a full pullback from the enemy, not the instant it stops trading
   * blows. The dead are removed later by `removeDead`.
   *
   * Contact and proximity use the same uniform spatial hash as collision, sized to
   * the larger of the two ranges so a 3x3 neighbor scan cannot miss a reachable
   * enemy.
   */
  private resolveCombat(dt: number, collisionCellSize: number): Uint8Array {
    const dots = this.dots;
    const n = dots.length;
    for (const dot of dots) civilianStrikes.delete(dot);
    if (this.combatNearEnemy.length < n) {
      this.combatNearEnemy = new Uint8Array(n * 2);
      this.combatIncoming = new Float64Array(n * 2);
      this.combatTargets = new Int32Array(n * 2);
    }
    const nearEnemy = this.combatNearEnemy;
    const incoming = this.combatIncoming;
    const targets = this.combatTargets;
    nearEnemy.fill(0, 0, n);
    incoming.fill(0, 0, n);
    targets.fill(-1, 0, n);
    if (n < 2) {
      updateCohesion(dots, targets, dt, this.classicCombat, this.cohesionScratch);
      return nearEnemy;
    }

    const damage = this.attackDamagePerSecond * dt;
    const proxGap = Math.max(this.regenBlockRange, this.contactRange);
    const cellSize = collisionCellSize + proxGap;
    const grid = this.buildGrid(this.combatGrid, cellSize);
    const items = grid.items;
    for (let i = 0; i < n; i++) {
      const a = dots[i]!;
      const cx = Math.floor(a.pos.x / cellSize);
      const cy = Math.floor(a.pos.y / cellSize);

      let targetIndex = -1;
      let bestDistSq = Infinity;
      let bestId = Infinity;
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const slot = grid.find(cellKey(cx + ox, cy + oy));
          if (slot < 0) continue;
          for (let k = grid.start(slot), end = grid.end(slot); k < end; k++) {
            const j = items[k]!;
            const b = dots[j]!;
            if (b.side === a.side) continue; // no friendly fire
            // An unrescued neutral civilian is a threat to no one and is targeted
            // by no one: skip it entirely so it neither draws fire nor blocks regen.
            if (b.role === 'civilian' && b.side === NEUTRAL_SIDE) continue;
            const rx = b.pos.x - a.pos.x;
            const ry = b.pos.y - a.pos.y;
            const distSq = rx * rx + ry * ry;
            const prox = a.radius + b.radius + proxGap;
            if (distSq <= prox * prox) nearEnemy[i] = 1; // near enough to block regen
            const reach = a.radius + b.radius + this.contactRange;
            if (distSq > reach * reach) continue; // out of contact for damage
            // Nearest enemy wins; ties resolve by lowest id for determinism.
            if (distSq < bestDistSq || (distSq === bestDistSq && b.id < bestId)) {
              bestDistSq = distSq;
              bestId = b.id;
              targetIndex = j;
            }
          }
        }
      }

      // A civilian is a non-combatant: it never acquires a target, so it deals no
      // damage and adds no cohesion pressure to any enemy formation.
      targets[i] = a.role === 'civilian' ? -1 : targetIndex;
    }

    const flank = updateCohesion(dots, targets, dt, this.classicCombat, this.cohesionScratch);
    const vulnerability = this.classicCombat ? 0 : COHESION.maxVulnerability;
    const flankBonus = this.classicCombat ? 0 : FLANK.bonus;
    const ground = this.groundRegions.length > 0 ? dots.map((d) => this.groundAt(d.pos)) : null;
    for (let i = 0; i < n; i++) {
      const target = targets[i]!;
      if (target < 0) continue;
      if (dots[target]!.role === 'civilian') civilianStrikes.set(dots[i]!, { target: dots[target]!, reach: dots[i]!.radius + dots[target]!.radius + this.contactRange });
      const blow = damage *
        (1 - COHESION.maxDamagePenalty * (dots[i]!.cohesionLoss ?? 0)) *
        (1 + vulnerability * (dots[target]!.cohesionLoss ?? 0)) *
        (1 + flankBonus * flank[i]!);
      incoming[target]! += ground === null ? blow : blow * groundFactor(ground[i]!, ground[target]!);
    }
    for (let i = 0; i < n; i++) {
      const d = dots[i]!;
      if (d.shield !== undefined && incoming[i]! > 0 && this.shielded(d, d.shield)) incoming[i] = 0;
      d.hp -= incoming[i]!;
      // A wounded dot that is hit stands where it is (see `applySteering`).
      if (d.wounded === true && incoming[i]! > 0) d.halted = WOUNDED_HALT_SECONDS;
    }

    return nearEnemy;
  }

  /**
   * Hold a loss pool's dots struck down this step on their feet while the pool is shut (see
   * {@link LossPool}): within `minGap` of its last loss, or before `warn` seconds have passed
   * since a foe first came in sight. An open pool lets one fall (the first in dot order).
   */
  private resolveLossPools(): void {
    const pools = this.rules?.lossPools;
    if (pools === undefined) return;
    const now = this.elapsed;
    for (const [k, pool] of pools.entries()) {
      const state = (this.lossPoolState[k] ??= { lastLoss: -Infinity, seenAt: null });
      if (state.seenAt === null && this.threatInSight(pool.side)) state.seenAt = now;
      const open = state.seenAt !== null
        && now - state.seenAt >= (pool.warn ?? 0) - LOSS_POOL_EPSILON
        && now - state.lastLoss >= pool.minGap - LOSS_POOL_EPSILON;
      let falls = open ? 1 : 0;
      for (const d of this.dots) {
        if (d.hp > 0 || d.side !== pool.side || (d.role ?? 'combatant') !== pool.role) continue;
        if (falls > 0) {
          falls--;
          state.lastLoss = now;
        } else {
          d.hp = LOSS_POOL_FLOOR_HP;
        }
      }
    }
  }

  /** Whether a living enemy soldier stands within {@link LOSS_POOL_SIGHT} of any living dot of `side`. */
  private threatInSight(side: SideId): boolean {
    const reachSq = LOSS_POOL_SIGHT * LOSS_POOL_SIGHT;
    for (const foe of this.dots) {
      if (foe.hp <= 0 || foe.side === side || foe.side === NEUTRAL_SIDE || foe.wild === true || foe.role === 'civilian') continue;
      for (const d of this.dots) {
        if (d.side !== side || d.hp <= 0) continue;
        if (distanceSq(d.pos, foe.pos) <= reachSq) return true;
      }
    }
    return false;
  }

  /** Whether at least `shield.guards` of `vip`'s side's living combatants stand within `shield.radius` of him. */
  private shielded(vip: Dot, shield: Shield): boolean {
    const radiusSq = shield.radius * shield.radius;
    let guards = 0;
    for (const d of this.dots) {
      if (d === vip || d.side !== vip.side || d.hp <= 0 || d.role === 'civilian') continue;
      const dx = d.pos.x - vip.pos.x;
      const dy = d.pos.y - vip.pos.y;
      if (dx * dx + dy * dy <= radiusSq && ++guards >= shield.guards) return true;
    }
    return false;
  }

  /**
   * Out-of-combat regeneration. A dot with an enemy near it this step has its
   * timer reset to zero; otherwise the timer accumulates and, once it reaches
   * `regenDelay`, the dot heals `regenPerSecond * dt` toward `maxHp` (clamped).
   * Because mere proximity (not just contact) resets the timer, a dot must pull
   * fully back from the enemy to heal. The timer lives on each dot, so
   * replays/snapshots reproduce it exactly.
   */
  private resolveRegen(dt: number, nearEnemy: Uint8Array): void {
    const dots = this.dots;
    for (let i = 0; i < dots.length; i++) {
      const d = dots[i]!;
      if (nearEnemy[i]) {
        d.timeSinceCombat = 0;
        continue;
      }
      d.timeSinceCombat += dt;
      if (d.timeSinceCombat >= this.regenDelay && d.hp < d.maxHp) {
        d.hp = Math.min(d.maxHp, d.hp + this.regenPerSecond * dt);
      }
    }
  }

  /**
   * Recruitment: an unrescued neutral civilian is converted to the side (and owner)
   * of the lowest-id living, rostered-side combatant touching it. This single
   * primitive backs both single-player rescue (only your dots roam the field) and a
   * multi-team race to recruit. Deterministic: civilians are scanned in index order,
   * ties break by lowest recruiter id, each conversion mutates the dot in place (its
   * stable id is preserved, per lockstep discipline), and no randomness or wall clock
   * is read. A no-op when no neutral civilian is present, so existing matches and
   * golden replays are byte-for-byte unchanged.
   */
  private resolveRecruits(): void {
    const dots = this.dots;
    for (let i = 0; i < dots.length; i++) {
      const civ = dots[i]!;
      if (civ.hp <= 0) continue;
      if (civ.role !== 'civilian' || civ.side !== NEUTRAL_SIDE) continue;
      let recruiter: Dot | null = null;
      for (let j = 0; j < dots.length; j++) {
        const d = dots[j]!;
        if (d.hp <= 0) continue;
        if (d.role === 'civilian') continue; // a civilian cannot recruit
        if (d.side === NEUTRAL_SIDE) continue; // only a rostered side recruits
        const rx = d.pos.x - civ.pos.x;
        const ry = d.pos.y - civ.pos.y;
        const reach = d.radius + civ.radius + this.contactRange;
        if (rx * rx + ry * ry > reach * reach) continue;
        if (recruiter === null || d.id < recruiter.id) recruiter = d;
      }
      if (recruiter !== null) {
        civ.side = recruiter.side;
        civ.owner = recruiter.owner;
      }
    }
  }

  /**
   * Remove dead dots (`hp <= 0`). Iterate backward so splicing does not shift
   * unvisited indices; survivors keep their insertion order.
   */
  private removeDead(): void {
    const dots = this.dots;
    for (let i = dots.length - 1; i >= 0; i--) {
      if (dots[i]!.hp <= 0) {
        this.landings.delete(dots[i]!.id);
        dots.splice(i, 1);
      }
    }
  }

  /**
   * Reinforcements: commit a respawn for each dot that died this step, remove the
   * dead, then spawn any queued reinforcements whose delay has elapsed. A death
   * draws its side's pool down by one (while budget remains) and enqueues a
   * `respawnDelay` countdown; the dot is created fresh — full health, at rest, out
   * of combat — into the side's muster grid (a cell off the spawn anchor, filled
   * by a monotonic per-side counter) once the timer runs out. Sides are processed
   * in ascending-id order, each queue drains FIFO, new dots take ids from a monotonic
   * counter, and the grid cell is a pure function of that counter, so respawns are
   * fully deterministic.
   */
  private resolveReinforcements(dt: number): void {
    const dots = this.dots;
    // Enqueue in ascending dot order for a deterministic spawn sequence.
    for (let i = 0; i < dots.length; i++) {
      const d = dots[i]!;
      if (d.hp > 0) continue;
      const lost = (this.losses[d.side] ??= { combatant: 0, civilian: 0 });
      lost[d.role ?? 'combatant'] += 1;
      // A civilian is excluded from the reinforcement pool: its death is permanent
      // and never draws down the pool or enqueues a respawn.
      if (d.role === 'civilian') continue;
      // A village's man is extra to the pool: his death is not replaced from it.
      if (this.levies.delete(d.id)) continue;
      const side = d.side;
      if ((this.pool[side] ?? 0) > 0) {
        this.pool[side] = this.pool[side]! - 1;
        const owned = this.respawnPerPoint === 0 ? 0 : this.capturePoints.filter((p) => p.owner === side).length;
        this.pendingRespawns[side]!.push(this.respawnDelay / (1 + this.respawnPerPoint * owned));
      }
    }

    this.removeDead();

    for (const side of this.sides) {
      const pending = this.pendingRespawns[side]!;
      if (pending.length === 0) continue;
      const muster = this.forwardMuster(side);
      const anchor = muster ?? this.spawn[side]!;
      const remaining: number[] = [];
      const due = pending.filter((t) => t - dt <= 0).length;
      let arrived = 0;
      for (let i = 0; i < pending.length; i++) {
        const timeLeft = pending[i]! - dt;
        if (timeLeft <= 0) {
          let pos = this.spawnGridPos(side, anchor, this.spawnSeq[side]!);
          if (muster !== null && this.world !== null) {
            pos = { x: Math.max(2, Math.min(this.world.width - 2, pos.x)), y: Math.max(2, Math.min(this.world.height - 2, pos.y)) };
            if (this.navGrid !== null) pos = this.navGrid.nearestFreeCell(pos);
          }
          this.spawnSeq[side] = this.spawnSeq[side]! + 1;
          const dot = (this.respawnArrivals || this.rules?.arrivals === 'enter') && this.world !== null
            ? this.arrivingRespawn(side, pos, arrived++, due, muster ?? undefined)
            : createDot({ id: this.nextId, side, pos });
          if (this.rallySides.has(side)) {
            this.landings.delete(dot.id);
            this.rally(dot);
          }
          this.dots.push(dot);
          this.nextId += 1;
        } else {
          remaining.push(timeLeft);
        }
      }
      this.pendingRespawns[side] = remaining;
    }
    this.emitEmerging();
  }

  /**
   * A reserve-pool replacement under arrivals: the `index`-th of `count` due this tick, it
   * starts beyond the map edge nearest its side's starting anchor (its rear) and walks up to
   * stand on its muster cell `pos`, as an appearing respawn would. Coming up from the rear, it
   * never enters on a flank beside a forward muster.
   */
  private arrivingRespawn(side: SideId, pos: Vec2, index: number, count: number, from?: Vec2): Dot {
    let rear = from ?? this.homeSpawns[side] ?? pos;
    if (this.rules?.assault?.barrierX !== undefined) {
      rear = { x: side === this.assaultAttacker ? 0 : this.world!.width, y: rear.y };
    }
    const lane = entryLane(rear, this.world!, this.navGrid, pos);
    const { start, gate } = columnPlace(lane, index, count, this.spawnGridSpacing);
    const walk = [gate, ...(this.navGrid === null ? [pos] : threadRoute(this.navGrid, gate, [pos]))];
    this.landings.set(this.nextId, { end: walk[walk.length - 1]!, path: [], spec: {}, routeKey: '[]', markers: [] });
    return createDot({ id: this.nextId, side, pos: start, target: walk[0], waypoints: walk.slice(1) });
  }

  /**
   * The forward muster `side`'s replacements gather on now (see `Ruleset.musters`): the
   * centre of an owned muster point with no living foe on it — of several, the one nearest
   * the side's army centre (ties by point order) — or `null` to muster at the rear.
   */
  private forwardMuster(side: SideId): Vec2 | null {
    const ids = this.rules?.musters?.pointIds;
    if (ids === undefined) return null;
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (const d of this.dots) {
      if (d.side !== side || d.hp <= 0 || d.role === 'civilian') continue;
      sx += d.pos.x;
      sy += d.pos.y;
      n++;
    }
    const centre = n > 0 ? { x: sx / n, y: sy / n } : this.homeSpawns[side] ?? null;
    let best: CapturePoint | null = null;
    let bestSq = Infinity;
    for (const point of this.capturePoints) {
      if (point.owner !== side || !ids.includes(point.id)) continue;
      const r2 = point.radius * point.radius;
      if (this.dots.some((d) => d.side !== side && d.hp > 0 && distanceSq(d.pos, point.pos) <= r2)) continue;
      const dSq = centre === null ? 0 : distanceSq(point.pos, centre);
      if (dSq < bestSq) {
        bestSq = dSq;
        best = point;
      }
    }
    return best === null ? null : { x: best.pos.x, y: best.pos.y };
  }

  /**
   * Send a fresh reinforcement up to its army: the centre of its side's living dots
   * that take orders (not scripted, guarding, wild or civilian) and stand clear of the
   * muster (`RALLY_MUSTER_RADIUS` from the spawn anchor), so reinforcements still at or
   * walking up from the base do not pull the rally back; if every such dot is at the
   * muster, the centre of all of them. Threaded round cover. With no such dot on the
   * field it stays at the muster grid.
   */
  private rally(dot: Dot): void {
    const anchor = this.spawn[dot.side]!;
    const sum = { x: 0, y: 0, n: 0 };
    const away = { x: 0, y: 0, n: 0 };
    for (const d of this.dots) {
      if (d.side !== dot.side || d.hp <= 0 || d.scripted === true || d.guard !== undefined || d.wild === true || d.role === 'civilian') continue;
      sum.x += d.pos.x;
      sum.y += d.pos.y;
      sum.n++;
      if (distanceSq(d.pos, anchor) <= RALLY_MUSTER_RADIUS * RALLY_MUSTER_RADIUS) continue;
      away.x += d.pos.x;
      away.y += d.pos.y;
      away.n++;
    }
    const body = away.n > 0 ? away : sum;
    if (body.n === 0) return;
    const centre = { x: body.x / body.n, y: body.y / body.n };
    const route = this.navGrid === null ? [centre] : threadRoute(this.navGrid, dot.pos, [centre]);
    dot.target = { x: route[0]!.x, y: route[0]!.y };
    dot.waypoints = route.slice(1).map((p) => ({ x: p.x, y: p.y }));
  }

  /**
   * Capture: advance each point's capture clock, flip ownership when it reaches 1,
   * decay progress when abandoned, and move spawn anchors when ownership changes.
   * The clock is N-side and data-driven — a point's rule fields (`capturableBy`,
   * `requires`, `lockOnCapture`) decide who may capture it, in place of the old
   * hardcoded two-side sequential-front lock.
   *
   * TF2-style capture clock: each point tracks which side is capturing
   * (`capturingSide`) and how far along it is (`captureProgress`, 0→1). At 1 the
   * point flips directly to the capturing side — no neutral intermediate.
   * Ownership is latched (it only changes on capture completion).
   *
   * Per point, presence is accumulated per side (order-independent) and then the
   * clock decides once:
   * - **Contested freeze:** two or more distinct sides present ⇒ nothing moves,
   *   regardless of eligibility (a side that cannot capture still blocks).
   * - **Passive decay:** nobody present and there is progress ⇒ it decays at
   *   `decayRate` per second (not count-scaled).
   * - **Owner defends:** the owner present alone reverts a challenger's standing
   *   progress at `captureRate * count` (regardless of `capturableBy`/lock). Every
   *   count-scaled change, here and below, counts at most `captureCrowd` dots.
   * - **Eligible challenger:** a single non-owner present that is
   *   {@link isEligible} first reverts a different side's progress, then advances
   *   its own; at 1 it takes the point (and, if `lockOnCapture`, empties
   *   `capturableBy` so the point can never flip again). An ineligible challenger
   *   does nothing.
   */
  private resolveCapture(dt: number): void {
    const points = this.capturePoints;
    const n = points.length;
    if (n === 0) return;

    const dots = this.dots;
    const sides = this.sides;
    let flipped = false;
    for (let k = 0; k < n; k++) {
      const point = points[k]!;
      const radiusSq = point.radius * point.radius;

      // Accumulate living-dot counts per side present on the point. Presence is
      // read back over the sorted `sides` array so nothing depends on object key
      // order (V8 reorders integer-like keys — a lockstep desync source).
      const counts: Record<SideId, number> = {};
      for (let i = 0; i < dots.length; i++) {
        const d = dots[i]!;
        if (d.hp <= 0) continue;
        const rx = d.pos.x - point.pos.x;
        const ry = d.pos.y - point.pos.y;
        if (rx * rx + ry * ry > radiusSq) continue;
        counts[d.side] = (counts[d.side] ?? 0) + 1;
      }
      let distinctSides = 0;
      let presentSide: SideId | null = null;
      let presentCount = 0;
      for (const side of sides) {
        const c = counts[side] ?? 0;
        if (c > 0) {
          distinctSides += 1;
          presentSide = side;
          presentCount = c;
        }
      }

      // Two or more distinct sides ⇒ contested; the clock freezes.
      if (distinctSides >= 2) continue;

      // Abandoned ⇒ passive decay of any standing progress (not count-scaled).
      if (distinctSides === 0) {
        this.revertProgress(point, this.decayRate * dt);
        continue;
      }

      const side = presentSide!;
      const delta = this.captureRate * Math.min(presentCount, this.captureCrowd) * dt;

      // The owner defends: revert a challenger's standing progress.
      if (side === point.owner) {
        if (point.capturingSide !== null) this.revertProgress(point, delta);
        continue;
      }

      // A challenger acts only if it is eligible to capture this point.
      if (!this.isEligible(point, side, k)) continue;

      // Revert a different side's standing progress before starting its own.
      if (point.capturingSide !== null && point.capturingSide !== side) {
        this.revertProgress(point, delta);
        continue;
      }

      if (point.capturingSide === null) point.capturingSide = side;
      point.captureProgress += delta;
      if (point.captureProgress >= 1) {
        point.owner = side;
        point.captureProgress = 0;
        point.capturingSide = null;
        if (point.lockOnCapture) point.capturableBy = [];
        flipped = true;
      }
    }

    if (flipped) this.updateSpawnAnchors();
  }

  /**
   * Villages: each one's capture clock, then its company clock. A side
   * alone in a village it does not hold advances its claim at `1 / captureSeconds` per second
   * with a full crowd (proportionally slower with fewer men); both sides in it freeze it; the
   * holder alone, or a second challenger, first wears a standing claim down; an empty village
   * lets a claim fade at half that rate. Taking it reveals it to every side (`revealed`) and restarts its company clock, which runs only
   * while it is held and uncontested. When the clock runs out the company files out of the
   * village two abreast and marches to its holder (a human's army, else the muster), each man
   * extra to the reinforcement pool. A company still filing out when the village falls is lost.
   */
  private resolveVillages(dt: number): void {
    const rules = this.villageRules!;
    const full = 1 / rules.captureSeconds;
    const dots = this.dots;
    for (const v of this.villages) {
      const { pos, radius } = v.site;
      const rSq = radius * radius;
      const counts: Record<SideId, number> = {};
      for (let i = 0; i < dots.length; i++) {
        const d = dots[i]!;
        if (d.hp <= 0 || d.role === 'civilian' || d.side === NEUTRAL_SIDE) continue;
        const dx = d.pos.x - pos.x;
        const dy = d.pos.y - pos.y;
        if (dx * dx + dy * dy > rSq) continue;
        counts[d.side] = (counts[d.side] ?? 0) + 1;
      }
      let distinct = 0;
      let present: SideId | null = null;
      let count = 0;
      for (const side of this.sides) {
        const c = counts[side] ?? 0;
        if (c === 0) continue;
        distinct++;
        present = side;
        count = c;
      }
      v.contested = distinct >= 2;
      const wear = (amount: number): void => {
        v.progress = Math.max(0, v.progress - amount);
        if (v.progress === 0) v.capturingSide = null;
      };
      if (distinct === 0) wear(full * 0.5 * dt);
      else if (distinct === 1) {
        const delta = full * (Math.min(count, rules.crowd) / rules.crowd) * dt;
        if (present === v.owner || (v.capturingSide !== null && v.capturingSide !== present)) wear(delta);
        else {
          v.capturingSide = present;
          v.progress += delta;
          if (v.progress >= 1) {
            v.owner = present;
            v.revealed = true;
            v.progress = 0;
            v.capturingSide = null;
            v.untilCompany = rules.periodSeconds;
            v.mustering = null;
          }
        }
      }
      if (v.owner === null || v.contested) continue;
      if (v.mustering === null) {
        v.untilCompany -= dt;
        if (v.untilCompany <= 0) {
          v.mustering = { side: v.owner, left: v.site.company[v.owner] ?? 0, wait: 0 };
          v.untilCompany = rules.periodSeconds;
        }
      }
      const m = v.mustering;
      if (m === null) continue;
      m.wait -= dt;
      if (m.wait > 0) continue;
      const files = Math.min(2, m.left);
      for (let f = 0; f < files; f++) this.raiseVillager(v, m.side, f, files);
      m.left -= files;
      m.wait = VILLAGE_FILE_SECONDS;
      if (m.left <= 0) v.mustering = null;
    }
  }

  /** Assault companies march in from their role's rear. Other villages muster locally. */
  private raiseVillager(v: VillageState, side: SideId, file: number, files: number): void {
    const fromRear = this.rules?.assault?.barrierX !== undefined && this.world;
    const lateral = (file - (files - 1) / 2) * this.spawnGridSpacing;
    const spot = fromRear ? this.spawn[side]! : { x: v.site.pos.x + lateral, y: v.site.pos.y };
    const at = this.navGrid !== null && this.navGrid.isBlockedAt(spot) ? this.navGrid.nearestFreeCell(spot) : spot;
    const dot = fromRear
      ? this.arrivingRespawn(side, at, file, files)
      : createDot({ id: this.nextId, side, pos: at });
    if (this.rallySides.has(side)) {
      this.landings.delete(dot.id);
      this.rally(dot);
    }
    if (dot.target === null) {
      const home = this.spawn[side]!;
      const route = this.navGrid === null ? [home] : threadRoute(this.navGrid, at, [home]);
      dot.target = { x: route[0]!.x, y: route[0]!.y };
      dot.waypoints = route.slice(1).map((p) => ({ x: p.x, y: p.y }));
    }
    this.levies.add(dot.id);
    this.raisedBySide[side] = (this.raisedBySide[side] ?? 0) + 1;
    this.addDot(dot);
  }

  /** How many men villages have raised for a side so far. */
  getVillagersRaised(side: SideId): number {
    return this.raisedBySide[side] ?? 0;
  }

  /** Whether a dot was raised by a village (and so is extra to the reinforcement pool). */
  isVillager(dotId: number): boolean {
    return this.levies.has(dotId);
  }

  /**
   * Reduce a point's standing capture progress by `amount` (clamped at 0), and
   * clear `capturingSide` once it hits 0. Shared by passive decay and by both the
   * owner-defend and challenger-revert cases.
   */
  private revertProgress(point: CapturePoint, amount: number): void {
    if (point.captureProgress === 0) return;
    point.captureProgress = Math.max(0, point.captureProgress - amount);
    if (point.captureProgress === 0) point.capturingSide = null;
  }

  /**
   * Payload escort (spec §1.3 / R-5 / §6): advance each cart one whole tick along
   * its path while — and only while — its escorting side outnumbers every other side
   * together on its head (living dots within the cart's radius). A cart where the
   * escort is present but not in the majority freezes: no progress, no regress.
   * When the escorting side is **absent** (the cart is empty or held only by the
   * enemy) it can **roll back**: after `rollbackGraceTicks` consecutive absent ticks
   * the cart loses `rollbackPerTick` progress each tick, floored at the last
   * checkpoint it has reached (`checkpointFloor`; the start, `0`, when none is
   * configured or reached — `rollbackPerTick = 0` disables rollback, the spec §6
   * default). The grace counter (`unattendedTicks`) resets the moment the escort
   * touches the cart, so
   * advance and rollback are mutually exclusive per tick and a brief lapse costs
   * nothing. Presence is accumulated per side over the sorted `sides` array (never
   * object keys, which V8 reorders — a lockstep desync source), mirroring the
   * capture clock; progress and the grace counter are integers, so both advance and
   * rollback are bit-identical across peers. The world `pos` is recovered from the
   * integer progress by interpolating along the polyline once, whenever it changes.
   */
  private resolvePayloads(): void {
    const payloads = this.payloads;
    if (payloads.length === 0) return;
    const dots = this.dots;
    const sides = this.sides;
    for (const payload of payloads) {
      if (payload.progress >= payload.progressTicks) continue; // already at goal
      const radiusSq = payload.radius * payload.radius;
      const counts: Record<SideId, number> = {};
      for (let i = 0; i < dots.length; i++) {
        const d = dots[i]!;
        if (d.hp <= 0) continue;
        const rx = d.pos.x - payload.pos.x;
        const ry = d.pos.y - payload.pos.y;
        if (rx * rx + ry * ry > radiusSq) continue;
        counts[d.side] = (counts[d.side] ?? 0) + 1;
      }
      const attackers = counts[payload.side] ?? 0;
      const defenders = sides.reduce((n, side) => n + (side === payload.side ? 0 : counts[side] ?? 0), 0);
      const escortPresent = attackers > 0;
      if (attackers > defenders) {
        const fromX = payload.pos.x;
        const fromY = payload.pos.y;
        this.setPayloadProgress(payload, payload.progress + 1);
        payload.unattendedTicks = 0;
        if (payload.escortsFollow) this.carryEscorts(payload, fromX, fromY, radiusSq);
      } else if (escortPresent) {
        payload.unattendedTicks = 0; // contested: frozen, but the escort is here
      } else {
        payload.unattendedTicks += 1; // empty or enemy-only: the escort has left
        if (payload.rollbackPerTick > 0 && payload.unattendedTicks > payload.rollbackGraceTicks) {
          const floor = checkpointFloor(payload.checkpoints, payload.progress);
          if (payload.progress > floor) {
            this.setPayloadProgress(payload, Math.max(floor, payload.progress - payload.rollbackPerTick));
          }
        }
      }
    }
  }

  /**
   * Carry along the destination of each of the cart's own side's dots that was told to
   * stand on it (destination within the cart radius of where the cart was), by the
   * cart's step from (`fromX`, `fromY`), so its escorts walk with it. Guards and scripted
   * marchers keep their own ground. Each carried point is a fresh vector: one order's
   * path point can be shared by every dot it moved.
   */
  private carryEscorts(payload: Payload, fromX: number, fromY: number, radiusSq: number): void {
    const dx = payload.pos.x - fromX;
    const dy = payload.pos.y - fromY;
    const dots = this.dots;
    for (let i = 0; i < dots.length; i++) {
      const d = dots[i]!;
      if (d.hp <= 0 || d.side !== payload.side || d.guard !== undefined || d.scripted === true) continue;
      const last = d.waypoints.length - 1;
      const dest = last >= 0 ? d.waypoints[last]! : d.target;
      if (dest === null) continue;
      const rx = dest.x - fromX;
      const ry = dest.y - fromY;
      if (rx * rx + ry * ry > radiusSq) continue;
      const carried = { x: dest.x + dx, y: dest.y + dy };
      if (last >= 0) d.waypoints[last] = carried;
      else d.target = carried;
    }
  }

  /**
   * Set a cart's integer `progress` and re-derive its render position. Only reached
   * with `0 <= progress < progressTicks` (callers `continue` past a cart already at
   * goal, so `progressTicks > 0` here), which keeps the fraction division safe.
   */
  private setPayloadProgress(payload: Payload, progress: number): void {
    payload.progress = progress;
    payload.pos = payloadPosition(payload.path, progress / payload.progressTicks);
  }

  /** The payload with the given id, or `undefined` when none matches. */
  private payloadById(id: string): Payload | undefined {
    return this.payloads.find((p) => p.id === id);
  }

  /**
   * Whether a cart is being pushed: it is short of its goal and its escorting side
   * has at least one living dot within the cart radius. Presence-based, so a
   * contested (frozen) cart still reads as pushed while the escort is present — this
   * is the escort "overtime" signal that suspends the defender's buzzer win until the
   * escort abandons the cart. A read-only mirror of the {@link resolvePayloads}
   * occupancy test (integer squared-distance over the ordered `dots`, never object
   * keys), kept separate so that mutating pass stays byte-identical.
   */
  private escortPushingPayload(payload: Payload): boolean {
    if (payload.progress >= payload.progressTicks) return false;
    const radiusSq = payload.radius * payload.radius;
    for (const d of this.dots) {
      if (d.hp <= 0 || d.side !== payload.side) continue;
      const rx = d.pos.x - payload.pos.x;
      const ry = d.pos.y - payload.pos.y;
      if (rx * rx + ry * ry <= radiusSq) return true;
    }
    return false;
  }

  /**
   * Capture-the-flag resolution (spec §1.3 / R-5 / §6). Each flag is handled once
   * per tick, as carried XOR loose:
   *
   *  - **Carried:** if the carrier is gone or dead this tick (still in `dots` with
   *    `hp <= 0`, since reinforcements has not removed it yet), the flag **drops**
   *    at the carrier's position with its return timer armed. Otherwise it rides the
   *    carrier; if the carrier stands inside the flag's goal region, that carrier's
   *    side **scores** a capture and the flag resets home.
   *  - **Loose & dropped** (`returnTimer > 0`): a living dot of the flag's **own**
   *    side within contact radius **returns** it home instantly (a defender reclaims
   *    it); else the lowest-id living **enemy** within radius **picks it up**; else
   *    the timer counts down and auto-returns the flag at zero.
   *  - **Loose & at home** (`returnTimer === 0`): only an enemy pickup applies.
   *
   * Determinism: flags iterate in entity order; the pickup tie-break is the lowest
   * dot id; capture counts and the return timer are integers; presence is a plain
   * distance test. No wall clock, no float tie-break. Inert when no flag is
   * configured, so non-CTF scenarios (and golden parity) are unaffected.
   */
  private resolveFlags(): void {
    const flags = this.flags;
    if (flags.length === 0) return;
    const dots = this.dots;
    for (const flag of flags) {
      if (flag.carrier !== null) {
        const carrier = dots.find((d) => d.id === flag.carrier);
        if (carrier === undefined || carrier.hp <= 0) {
          // Carrier died: drop the flag where it fell and arm the return timer.
          if (carrier !== undefined) flag.pos = { x: carrier.pos.x, y: carrier.pos.y };
          flag.carrier = null;
          flag.returnTimer = flag.returnTicks;
          continue;
        }
        // Ride the carrier; score + reset home once delivered to the goal region.
        flag.pos = { x: carrier.pos.x, y: carrier.pos.y };
        if (this.entityInRegion(flag.id, flag.goalRegionId)) {
          this.flagCapturesBySide[carrier.side] = (this.flagCapturesBySide[carrier.side] ?? 0) + 1;
          this.returnFlagHome(flag);
        }
        continue;
      }

      // Loose: the lowest-id living enemy touching it, and whether a defender is.
      const radiusSq = flag.radius * flag.radius;
      let grabber: number | null = null;
      let defenderPresent = false;
      for (const d of dots) {
        if (d.hp <= 0) continue;
        const rx = d.pos.x - flag.pos.x;
        const ry = d.pos.y - flag.pos.y;
        if (rx * rx + ry * ry > radiusSq) continue;
        if (d.side === flag.side) defenderPresent = true;
        else if (grabber === null || d.id < grabber) grabber = d.id;
      }

      const dropped = flag.returnTimer > 0;
      if (dropped && defenderPresent) {
        this.returnFlagHome(flag); // a defender reclaims the dropped flag
      } else if (grabber !== null) {
        flag.carrier = grabber; // an enemy picks it up (from home or the field)
        flag.returnTimer = 0;
      } else if (dropped) {
        flag.returnTimer -= 1;
        if (flag.returnTimer <= 0) this.returnFlagHome(flag); // auto-return on timeout
      }
    }
  }

  /** Reset a flag to its home base, clearing any carrier and return timer. */
  private returnFlagHome(flag: Flag): void {
    flag.pos = { x: flag.home.x, y: flag.home.y };
    flag.carrier = null;
    flag.returnTimer = 0;
  }

  /** The flag with the given id, or `undefined` when none matches. */
  private flagById(id: string): Flag | undefined {
    return this.flags.find((f) => f.id === id);
  }

  /** The region with the given id, or `undefined` when none matches. */
  private regionById(id: string): Region | undefined {
    return this.regions.find((r) => r.id === id);
  }

  /**
   * Whether the entity `entityId` currently lies inside region `regionId`. Backs the
   * `entityInRegion` condition and the flag's goal-region scoring test. A flag or a
   * living authored unit is position-resolvable (a flag id wins a shared id); an
   * unknown entity or region answers the inert `false`.
   */
  private entityInRegion(entityId: string, regionId: string): boolean {
    const region = this.regionById(regionId);
    if (region === undefined) return false;
    const pos = this.flagById(entityId)?.pos ?? this.payloadById(entityId)?.pos ?? this.livingEntityDot(entityId)?.pos;
    return pos !== undefined && pointInRegion(pos, region);
  }

  /** The living dot placed from authored entity `entityId`, or `undefined`. */
  private livingEntityDot(entityId: string): Dot | undefined {
    return this.dots.find((d) => d.entityId === entityId && d.hp > 0);
  }

  /** Living dots of `side` (of `role`, when given; untagged dots are combatants) inside region `regionId`. */
  private countInRegion(side: SideId, regionId: string, role?: 'combatant' | 'civilian'): number {
    const region = this.regionById(regionId);
    if (region === undefined) return 0;
    let count = 0;
    for (const d of this.dots) {
      if (d.side !== side || d.hp <= 0) continue;
      if (role !== undefined && (d.role ?? 'combatant') !== role) continue;
      if (pointInRegion(d.pos, region)) count += 1;
    }
    return count;
  }

  /** Whether no living dot of `side` (of `role`, when given) stands on the field outside region `exceptRegionId` (anywhere, when absent). */
  private noneOnField(side: SideId, role?: 'combatant' | 'civilian', exceptRegionId?: string): boolean {
    const except = exceptRegionId === undefined ? undefined : this.regionById(exceptRegionId);
    return !this.dots.some(
      (d) =>
        d.side === side &&
        d.hp > 0 &&
        (role === undefined || (d.role ?? 'combatant') === role) &&
        (except === undefined || !pointInRegion(d.pos, except)),
    );
  }

  /** Whether a living dot of `side` (of `role`, when given) is within `radius` of the living unit placed from `entityId`. */
  private sideNearEntity(entityId: string, side: SideId, radius: number, role?: 'combatant' | 'civilian'): boolean {
    const watcher = this.livingEntityDot(entityId);
    if (watcher === undefined) return false;
    const r2 = radius * radius;
    return this.dots.some((d) => {
      if (d.side !== side || d.hp <= 0) return false;
      if (role !== undefined && (d.role ?? 'combatant') !== role) return false;
      const dx = d.pos.x - watcher.pos.x;
      const dy = d.pos.y - watcher.pos.y;
      return dx * dx + dy * dy <= r2;
    });
  }

  /**
   * Whether `side` may capture `point` right now (its dots being the only side
   * present). Two orthogonal gates, both required:
   * - `capturableBy`: `'all'`, or the list must include `side`. A `lockOnCapture`
   *   point has had its `capturableBy` emptied on the flip, so nothing is eligible.
   * - `requires` (TF2 `team_previouspoint`): a self-reference ⇒ independent (always
   *   capturable — KOTH / domination); explicit ids ⇒ own every listed point
   *   (pyramid); empty/absent ⇒ own all preceding points in the linear chain.
   */
  private isEligible(point: CapturePoint, side: SideId, index: number): boolean {
    if (point.capturableBy !== 'all' && !point.capturableBy.includes(side)) return false;
    const req = point.requires[side];
    if (req !== undefined && req.length > 0) {
      if (req.includes(point.id)) return true; // self-reference ⇒ independent
      for (const reqId of req) {
        const prereq = this.findCapturePoint(reqId);
        if (prereq === null || prereq.owner !== side) return false;
      }
      return true;
    }
    return this.ownsAllPreceding(side, index);
  }

  /** The capture point with the given id, or `null`. */
  private findCapturePoint(id: string): CapturePoint | null {
    for (const p of this.capturePoints) if (p.id === id) return p;
    return null;
  }

  /**
   * The empty-`requires` linear-chain default: `side` must own every capture point
   * between the target and its home end. The first (lowest) side advances from the
   * low-index end, every other side from the high-index end — reproducing today's
   * two-side 5cp default (A ascends, B descends). Non-linear or >2-side layouts set
   * explicit `requires` / self-references instead of relying on this default.
   */
  private ownsAllPreceding(side: SideId, index: number): boolean {
    const points = this.capturePoints;
    if (side === this.sides[0]) {
      for (let j = 0; j < index; j++) if (points[j]!.owner !== side) return false;
    } else {
      for (let j = index + 1; j < points.length; j++) if (points[j]!.owner !== side) return false;
    }
    return true;
  }

  /**
   * Set each team's reinforcement spawn anchor to a point *near but not on* the
   * point one step behind its forward-most owned point (the spec's trailing
   * spawn). For A that trailing point is the highest owned index minus one; for B
   * the lowest owned index plus one — both clamped to the base point, so a team
   * pushed to its last point spawns right there (doorstep defense). A team that
   * owns no point keeps its anchor.
   *
   * The anchor is then offset off the trailing point's arena edge in two axes: the
   * team's rear along the A→B lane (A toward index `0`, B toward index `n−1`) by
   * `radius + spawnRearMargin`, AND off to the team's own flank perpendicular to
   * the lane (A toward `+perp`, B toward `−perp`, so the two musters are
   * 180°-rotationally symmetric) by `radius + spawnSideMargin`. So reinforcements
   * assemble behind and to the side of the objective — off the centerline main
   * line, strictly outside the arena, so a fresh dot is not counted present and
   * cannot instantly contest the point. The offset is pure geometry over static
   * point data on the precomputed lane/side axes (no RNG / wall-clock), so it
   * stays lockstep-deterministic.
   */
  private updateSpawnAnchors(): void {
    if (this.rules?.assault) { this.updateAssaultSpawns(); return; }
    if (this.rules?.musters !== undefined) return;
    const points = this.capturePoints;
    const n = points.length;
    const axis = this.laneAxis;
    const perp = this.sideAxis;
    for (const side of LANE_SIDES) {
      if (side === 'A') {
        let front = -1;
        for (let k = n - 1; k >= 0; k--) {
          if (points[k]!.owner === 'A') {
            front = k;
            break;
          }
        }
        if (front < 0) continue;
        const p = points[front > 0 ? front - 1 : 0]!;
        const rear = -(p.radius + this.spawnRearMargin); // A's rear is toward index 0
        const flank = p.radius + this.spawnSideMargin; // A musters toward +perp
        this.setSpawn('A', add(add(p.pos, scale(axis, rear)), scale(perp, flank)));
      } else {
        let front = -1;
        for (let k = 0; k < n; k++) {
          if (points[k]!.owner === 'B') {
            front = k;
            break;
          }
        }
        if (front < 0) continue;
        const p = points[front < n - 1 ? front + 1 : n - 1]!;
        const rear = p.radius + this.spawnRearMargin; // B's rear is toward index n−1
        const flank = -(p.radius + this.spawnSideMargin); // B musters toward −perp
        this.setSpawn('B', add(add(p.pos, scale(axis, rear)), scale(perp, flank)));
      }
    }
  }

  /**
   * World position for the `seq`-th reinforcement of `team`, laid out as a compact
   * muster grid whose slot-0 corner is the spawn `anchor` (spec §"the respawning
   * units should spawn in a grid"). Successive respawns fill `SPAWN_GRID_COLS`
   * files along the team's own flank (the side axis; A toward `+perp`, B toward
   * `−perp`) and then step back a rank toward the team's rear along the lane,
   * wrapping through a bounded `COLS×ROWS` footprint so the muster never grows
   * without limit. Corner-anchored (not centered) so the first respawn lands
   * exactly on the anchor. Pure integer/vector math on the precomputed axes — a
   * monotonic non-negative counter, fixed grid dims, no RNG or wall-clock — so the
   * layout is bit-identical across lockstep peers and replays.
   */
  private spawnGridPos(side: SideId, anchor: Vec2, seq: number): Vec2 {
    const slot = seq % (SPAWN_GRID_COLS * SPAWN_GRID_ROWS);
    const file = slot % SPAWN_GRID_COLS;
    const rank = Math.floor(slot / SPAWN_GRID_COLS);
    const sideSign = side === (this.courseAttacker ?? 'A') ? 1 : -1;
    const rearSign = -sideSign;
    const flank = file * this.spawnGridSpacing * sideSign;
    const rear = rank * this.spawnGridSpacing * rearSign;
    const pos = {
      x: anchor.x + this.sideAxis.x * flank + this.laneAxis.x * rear,
      y: anchor.y + this.sideAxis.y * flank + this.laneAxis.y * rear,
    };
    if (this.rules?.assault && this.world) {
      pos.x = Math.max(2, Math.min(this.world.width - 2, pos.x));
      pos.y = Math.max(2, Math.min(this.world.height - 2, pos.y));
      return this.navGrid ? this.navGrid.nearestFreeCell(pos) : pos;
    }
    return pos;
  }

  /**
   * Ruleset-driven match resolution: the final phase when a ruleset is configured.
   * Advances the round clock, runs the ruleset engine (timers, scoring, triggers)
   * over fully-settled state; on a terminal outcome it consults the mode's optional
   * end-resolver hook (spec §1.6) for the last word — the escape hatch for a win rule
   * the closed vocabulary cannot express (e.g. linear-cp's furthest-front buzzer) —
   * then latches the result. If no trigger resolved it, the universal ground-out rule
   * still applies (a side that can no longer field a dot drops; the last side standing
   * wins), so an opponent wiped out still loses regardless of the ruleset (spec R-1).
   * Runs even with no capture points, so escort/ctf-style maps still resolve (spec §6).
   */
  /** Stage anchors follow captured objectives, using the same course in both legs. */
  private updateAssaultSpawns(): void {
    if (!this.rules?.assault) return;
    const attacker = this.assaultAttacker;
    const defender = this.sides.find(s => s !== attacker)!;
    if (this.rules.assault.roleSpawns) {
      // Neither the muster nor the entrance moves when a point falls.
      return;
    }
    const cart = this.payloads[0];
    if (cart) {
      const floor = checkpointFloor(cart.checkpoints, cart.progress);
      const next = cart.checkpoints.find(c => c > cart.progress) ?? cart.progressTicks;
      this.setSpawn(attacker, payloadPosition(cart.path, floor / cart.progressTicks));
      this.setSpawn(defender, payloadPosition(cart.path, Math.min(1, next / cart.progressTicks + 0.08)));
    } else if (this.capturePoints.length) {
      const next = this.capturePoints.find(p => p.owner !== attacker) ?? this.capturePoints[this.capturePoints.length - 1]!;
      const previous = [...this.capturePoints].reverse().find(p => p.owner === attacker);
      // Close defense at the active point; retreat as each objective falls.
      this.setSpawn(defender, add(next.pos, scale(this.laneAxis, next.radius + 6)));
      this.setSpawn(attacker, previous ? add(previous.pos, scale(this.laneAxis, -previous.radius - 6)) : this.initialSpawns[this.rules.assault.attacker]!);
    }
  }

  /** Reinforcements count only after entering the field, even when their
   * reservation has already consumed the last unit in the pool. */
  private canDeliverEarly(): boolean {
    const defender = this.sides.find(s => s !== this.assaultAttacker)!;
    if (this.getPool(defender) !== 0) return false;
    let lead = 0;
    for (const { side, hp, role, pos } of this.dots) {
      if (hp <= 0 || role === 'civilian') continue;
      if (this.world && (pos.x < 0 || pos.x > this.world.width || pos.y < 0 || pos.y > this.world.height)) continue;
      if (side === this.assaultAttacker) lead++;
      else if (side === defender) lead--;
    }
    return lead > 0;
  }

  private resolveAssault(dt: number): void {
    const config = this.rules!.assault!;
    this.elapsed += dt;
    this.roundTicks++;
    const cart = this.payloads[0];
    if (config.autoDelivery && cart && cart.progress < cart.progressTicks && this.canDeliverEarly()) {
      this.setPayloadProgress(cart, cart.progressTicks);
      this.automaticDelivery = { round: this.assaultRound, side: this.assaultAttacker };
    }
    const progress = config.kind === 'escort' ? cart?.progress ?? 0 : this.capturePoints.filter(p => p.owner === this.assaultAttacker).length;
    const goal = config.kind === 'escort' ? cart?.progressTicks ?? 1 : this.capturePoints.length;
    if (progress > this.bestProgress) { this.bestProgress = progress; this.bestTicks = this.roundTicks; }
    this.updateAssaultSpawns();
    const pushing = cart !== undefined && this.escortPushingPayload(cart);
    const expired = this.roundTicks >= config.roundTicks && (!pushing || this.roundTicks >= config.roundTicks + config.overtimeTicks);
    const groundOut = this.reinforcementsEnabled && this.isGroundOut(this.assaultAttacker);
    if (progress < goal && !expired && !groundOut) return;
    this.assaultResults.push({ side: this.assaultAttacker, progress: this.bestProgress, ticks: this.bestTicks });
    if (this.assaultRound === 2) {
      const [a, b] = this.assaultResults;
      const advantage = b!.progress - a!.progress || a!.ticks - b!.ticks;
      this.matchResult = { winner: advantage > 0 ? b!.side : advantage < 0 ? a!.side : null, reason: 'assault-comparison' };
      return;
    }
    this.assaultRound = 2;
    this.assaultAttacker = this.sides.find(s => s !== this.assaultAttacker)!;
    this.setupTicks = config.setupTicks;
    this.roundTicks = 0;
    this.bestProgress = 0;
    this.bestTicks = 0;
    const defender = this.sides.find(s => s !== this.assaultAttacker)!;
    for (let i = 0; i < this.capturePoints.length; i++) {
      const p = this.capturePoints[i]!;
      Object.assign(p, createCapturePoint({ ...p, owner: defender, capturableBy: [this.assaultAttacker],
        requires: { [this.assaultAttacker]: i === 0 ? [p.id] : [this.capturePoints[i - 1]!.id] }, lockOnCapture: true }));
    }
    for (const p of this.payloads) Object.assign(p, createPayload({ ...p, side: this.assaultAttacker }));
    // The villages start the second leg empty, like the board.
    for (const v of this.villages) Object.assign(v, { owner: null, capturingSide: null, progress: 0, untilCompany: 0, contested: false, mustering: null });
    if (config.roleSpawns) {
      // The armies trade ends. Keep the anchors tied to the course, not to the side ids.
      const firstDefender = this.sides.find(s => s !== config.attacker)!;
      this.spawn[defender] = this.initialSpawns[firstDefender]!;
      this.spawn[this.assaultAttacker] = this.initialSpawns[config.attacker]!;
      this.homeSpawns = { ...this.spawn };
      this.landings.clear();
      for (const v of this.villages) v.revealed = false;
      this.knowledge?.forEach(k => k.reset());
      this.scoutedOnce = false;
      this.knownGrids = null;
      this.lookoutsUsed.clear();
      this.replanAt.clear();
      this.lastReplan.clear();
    }
    if (this.setupTicks > 0 && config.barrierX !== undefined) this.buildObstacleIndexes(config.barrierX);
    this.levies.clear();
    for (const side of this.sides) {
      this.pool[side] = this.initialPool[side] ?? 0;
      this.pendingRespawns[side] = [];
      this.spawnSeq[side] = 0;
    }
    this.updateAssaultSpawns();
    this.emerging.length = 0;
    this.dots.length = 0;
    this.boardResets++;
    // Fresh IDs invalidate stale selections and orders. Keep controller ownership.
    const counts: Record<SideId, number> = {};
    for (const original of this.initialArmy ?? []) {
      const seq = counts[original.side] ?? 0;
      counts[original.side] = seq + 1;
      const anchor = this.spawn[original.side]!;
      // Transfer the centered opening formation, including the match's starting spacing.
      const pos = config.roleSpawns
        ? add(anchor, sub(original.pos, this.initialSpawns[original.side]!))
        : this.spawnGridPos(original.side, anchor, seq);
      // A soldier still waiting for orders keeps watch from where he now stands.
      const watching = original.watching === undefined ? undefined : { ...original.watching, post: pos, following: false };
      this.addDot(createDot({ ...original, id: this.nextId++, pos, target: null, waypoints: [], hp: original.maxHp, ...(watching ? { watching } : {}) }));
    }
    if (config.roleSpawns) this.scout();
  }

  private resolveRules(dt: number): void {
    this.elapsed += dt;
    const outcome = stepRules(this.rules!, this.rulesState!, this.rulesWorld!);
    if (outcome !== null) {
      // A mode's end-resolver gets the last word on a terminal outcome — e.g.
      // linear-cp upgrades the round-timer draw into the furthest-front winner (spec
      // §1.6). Reads are the live capture-point state (structurally the resolver's
      // read view); with no resolver the ruleset's own outcome stands.
      const final =
        this.endResolver === null
          ? outcome
          : this.endResolver(outcome, {
              capturePoints: this.capturePoints,
              flagCaptures: this.sides.map((side) => ({
                side,
                captures: this.flagCapturesBySide[side] ?? 0,
              })),
              scores: this.sides.map((side) => ({ side, score: this.rulesState!.scores[side] ?? 0 })),
            });
      this.matchResult = { winner: final.winner, reason: final.reason };
      return;
    }
    if (this.reinforcementsEnabled) {
      const alive = this.sides.filter((s) => !this.isGroundOut(s));
      if (alive.length === 0) {
        this.matchResult = { winner: null, reason: 'groundOut' };
        return;
      }
      if (alive.length === 1) {
        this.matchResult = { winner: alive[0]!, reason: 'groundOut' };
      }
    }
  }

  /** A detached snapshot so presentation cannot change an attack's aim or clock. */
  getBombardments(): BombardmentView[] {
    return this.bombardments.map(({ regionId, side, warningTicks, remainingTicks }) => ({ regionId, side, warningTicks, remainingTicks }));
  }

  private bombard(side: SideId, regionIds: readonly string[], dps: number, warnTicks: number, ticks: number): void {
    let regionId: string | undefined;
    let most = -1;
    for (const id of regionIds) {
      if (!this.regions.some(r => r.id === id)) continue;
      const count = this.countInRegion(side, id);
      if (count > most) { regionId = id; most = count; }
    }
    if (regionId !== undefined) this.bombardments.push({ regionId, side, dps, warningTicks: warnTicks, remainingTicks: ticks });
  }

  private resolveBombardments(dt: number, nearEnemy: Uint8Array): void {
    for (const attack of this.bombardments) {
      if (attack.warningTicks > 0) { attack.warningTicks--; continue; }
      const region = this.regions.find(r => r.id === attack.regionId);
      if (region !== undefined) for (let i = 0; i < this.dots.length; i++) {
        const dot = this.dots[i]!;
        if (dot.side !== attack.side || dot.hp <= 0 || !pointInRegion(dot.pos, region)) continue;
        dot.hp -= attack.dps * dt;
        nearEnemy[i] = 1;
        if (dot.wounded === true) dot.halted = WOUNDED_HALT_SECONDS;
      }
      attack.remainingTicks--;
    }
    if (this.bombardments.some(b => b.remainingTicks <= 0)) this.bombardments = this.bombardments.filter(b => b.remainingTicks > 0);
  }

  /**
   * Build the ruleset engine's view of this sim. The closures read live state each
   * tick, so the view is built once. Reads answer conditions; the actuators apply
   * entity effects. Every subsystem is live; a read simply reports the inert default
   * (0 / false) when its objective is not configured on this map.
   */
  private makeRulesWorld(): RulesWorld {
    return {
      sides: this.sides,
      capturePointIds: () => this.capturePoints.map((p) => p.id),
      pointOwner: (id) => this.capturePointById(id)?.owner ?? null,
      pointContested: (id) => {
        const point = this.capturePointById(id);
        return point !== undefined && this.pointDistinctSides(point) >= 2;
      },
      pointOutnumbered: (id, side) => {
        const point = this.capturePointById(id);
        if (point === undefined) return false;
        const counts = this.pointPresence(point);
        const own = counts[side] ?? 0;
        return this.sides.some((other) => other !== side && (counts[other] ?? 0) > 0 && (counts[other] ?? 0) >= own);
      },
      payloadAtGoal: (id) => {
        const payload = this.payloadById(id);
        return payload !== undefined && payload.progress >= payload.progressTicks;
      },
      payloadPushed: (id) => {
        const payload = this.payloadById(id);
        return payload !== undefined && this.escortPushingPayload(payload);
      },
      flagCaptures: (side) => this.flagCapturesBySide[side] ?? 0,
      anyFlagCarried: () => this.flags.some((f) => f.carrier !== null),
      flagDropped: id => { const flag = this.flagById(id); return flag !== undefined && flag.carrier === null && flag.returnTimer > 0; },
      notify: (text, seconds) => {
        this.notices = this.notices.filter(n => n.until > this.elapsed && n.text !== text);
        this.notices.push({ text, until: this.elapsed + seconds });
      },
      entityInRegion: (entityId, regionId) => this.entityInRegion(entityId, regionId),
      entityAlive: (entityId) => this.livingEntityDot(entityId) !== undefined,
      entityDestroyed: (entityId) =>
        this.placedEntities.has(entityId) &&
        !this.evacuatedEntities.has(entityId) &&
        this.livingEntityDot(entityId) === undefined,
      countInRegion: (side, regionId, role) => this.countInRegion(side, regionId, role),
      sideNearEntity: (entityId, side, radius, role) => this.sideNearEntity(entityId, side, radius, role),
      forceExhausted: (side) => this.sides.includes(side) && this.isGroundOut(side),
      noneOnField: (side, role, exceptRegionId) => this.noneOnField(side, role, exceptRegionId),
      lostCount: (side, role) => this.lostCount(side, role),
      setPointCapturable: (id, sides) => {
        const point = this.capturePointById(id);
        if (point !== undefined) point.capturableBy = sides === 'all' ? 'all' : [...sides];
      },
      setPointOwner: (id, side) => {
        const point = this.capturePointById(id);
        if (point === undefined) return;
        point.owner = side;
        point.captureProgress = 0;
        point.capturingSide = null;
        this.updateSpawnAnchors();
      },
      resetFlag: (id) => {
        const flag = this.flagById(id);
        if (flag !== undefined) this.returnFlagHome(flag);
      },
      spawnUnits: (side, regionId, count, role, route, hunt, guard, quarry, speed, wounded, engage, free, escort, holdSeconds, follow, enter, emerge) =>
        this.spawnUnits(side, regionId, count, { role, hunt, guard, quarry, speed, wounded, engage, free, escort, holdSeconds, follow }, route, enter, emerge),
      evacuate: (side, regionId, role) => this.evacuate(side, regionId, role),
      march: (side, regionId, route, role, guard, free, escort) => this.march(side, regionId, route, role, guard, free, escort),
      bombard: (side, ids, dps, warnTicks, ticks) => this.bombard(side, ids, dps, warnTicks, ticks),
      setObstaclesActive: (ids, active) => this.setObstaclesActive(ids, active),
      escortFollow: (ids) => {
        for (const d of this.dots) {
          if (d.hp <= 0 || d.entityId === undefined || !ids.includes(d.entityId) || d.follower?.escort === true) continue;
          d.follower = { replanIn: d.id % ESCORT_REPLAN_TICKS, escort: true, ...(d.target !== null && !d.arrived ? { sent: true as const } : { holding: true as const }) };
        }
      },
      endWatch: (side) => {
        for (const d of this.dots) {
          if (d.side !== side || d.watching === undefined) continue;
          if (d.watching.following) this.resumeAfterWatch(d, d.watching);
          delete d.watching;
        }
      },
      setRegionsMarked: (ids, marked) => {
        for (const region of this.regions) if (ids.includes(region.id)) region.marked = marked;
      },
    };
  }

  /**
   * Field `count` new dots of `side` as a compact grid centred on a region (the
   * `spawnUnits` effect). A slot inside an obstacle moves to the nearest free nav
   * cell. Ids come from the sim's own counter in slot order, so the wave is
   * bit-identical across lockstep peers and replays. With a `route`, the wave marches
   * through each named region's centre in order (unknown ids are skipped) keeping its
   * grid shape — each dot walks the route shifted by its own slot's offset, so the
   * wave never piles onto one point — with each leg threaded around cover. A routed
   * dot is `scripted` (deaf to move orders) until it arrives; a `hunt` dot stays
   * scripted for good and hunts the nearest foe (the enemy's civilians first, with
   * `quarry`) once its route is done. A `guard` dot digs in where its route ends — where
   * it lands, unrouted — guarding that post within the given radius. With `speed`, every
   * dot of the wave moves at that share of the normal top speed for good; a `wounded` wave
   * moves at half pace and stands still while it is hit. With `engage`, a routed dot turns
   * on any foe within that reach on its way, and goes on along its route once none is. A
   * `free` wave's route is only its first order: it takes its side's orders on the way, and
   * holds where the route ends if none comes.
   *
   * With `Ruleset.arrivals` (and a world), the wave does not appear in its slots: it starts
   * beyond the map edge nearest the region (or nearest an authored `enter` region, which it
   * then walks through), files in as a column (see `columnPlace`), and walks to its slots.
   * Each dot takes up its orders above once it reaches its slot ({@link land}). On the way
   * it is deaf to orders unless the wave would take them on landing (a `free` wave, or a
   * plain unrouted one); such a dot ordered on the way in goes where it is sent instead.
   * `enter: false` fields the wave in place, as without arrivals. With `emerge`, the wave
   * comes out of that in-world region instead, one dot at a time ({@link emitEmerging}).
   */
  private spawnUnits(side: SideId, regionId: string, count: number, spec: WaveSpec, route?: readonly string[], enter?: string | false, emerge?: string): void {
    const region = this.regionById(regionId);
    if (region === undefined) return;
    const path = (route ?? []).flatMap((id) => {
      const stop = this.regionById(id);
      return stop === undefined ? [] : [stop.pos];
    });
    const routeKey = JSON.stringify(route ?? []);
    const via = typeof enter === 'string' ? this.regionById(enter) : undefined;
    const arriving = this.rules?.arrivals === 'enter' && this.world !== null && enter !== false;
    const door = arriving && emerge !== undefined ? this.regionById(emerge) : undefined;
    const lane = arriving && door === undefined ? entryLane((via ?? region).pos, this.world!, this.navGrid, region.pos) : null;
    const emergence: Emergence | null = door === undefined ? null : {
      side, door: this.navGrid !== null && this.navGrid.isBlockedAt(door.pos) ? this.navGrid.nearestFreeCell(door.pos) : { ...door.pos },
      across: (() => {
        const dx = region.pos.x - door.pos.x;
        const dy = region.pos.y - door.pos.y;
        const len = Math.hypot(dx, dy);
        return len < 1e-9 ? { x: 0, y: 1 } : { x: -dy / len, y: dx / len };
      })(),
      spec, routeKey, every: Math.max(1, Math.ceil(this.spawnGridSpacing / (this.maxSpeed * (spec.speed ?? 1) * (spec.wounded === true ? 0.5 : 1)) * 60)),
      wait: 0, dots: [],
    };
    const orderable = spec.free === true || (path.length === 0 && spec.hunt !== true && spec.guard === undefined);
    const perRow = Math.ceil(Math.sqrt(count));
    for (let i = 0; i < count; i++) {
      const id = this.nextId;
      const markers = (this.rules?.hud?.reserveMarkers ?? []).flatMap((marker, index) =>
        marker.regionId !== regionId || this.elapsed + 1e-8 < marker.fromSeconds || this.elapsed >= marker.untilSeconds ? [] : [index]);
      const col = i % perRow;
      const row = Math.floor(i / perRow);
      const slot = {
        x: region.pos.x + (col - (perRow - 1) / 2) * this.spawnGridSpacing,
        y: region.pos.y + (row - (perRow - 1) / 2) * this.spawnGridSpacing,
      };
      const pos = this.navGrid !== null && this.navGrid.isBlockedAt(slot) ? this.navGrid.nearestFreeCell(slot) : slot;
      const dx = slot.x - region.pos.x;
      const dy = slot.y - region.pos.y;
      const shifted = path.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      if (emergence !== null) {
        emergence.dots.push({ slot: pos, shifted, markers });
        continue;
      }
      if (lane === null) {
        this.joinReserveMarkers(id, markers);
        this.addDot(this.deployDot(id, side, pos, shifted, spec, routeKey));
        continue;
      }
      const { start, gate } = columnPlace(lane, i, count, this.spawnGridSpacing);
      const stops = via === undefined ? [pos] : [{ x: via.pos.x + dx, y: via.pos.y + dy }, pos];
      const walk = [gate, ...(this.navGrid === null ? stops : threadRoute(this.navGrid, gate, stops))];
      this.landings.set(id, { end: walk[walk.length - 1]!, path: shifted, spec, routeKey, markers });
      this.addDot(createDot({
        id, side, pos: start, role: spec.role, speed: spec.speed, wounded: spec.wounded,
        target: walk[0], waypoints: walk.slice(1), scripted: !orderable, engage: spec.engage,
      }));
    }
    if (emergence !== null) this.emerging.push(emergence);
  }

  /**
   * Bring out the next rank of every wave still filing out of an in-world source, up to
   * {@link ARRIVAL_FILES} abreast across the source, one rank per wave every `every` ticks. Ids are taken at emission, in queue order, so
   * lockstep peers and replays agree. A following wave goes after its side at once; any
   * other walks from the door to its slot and lands there as an edge arrival would.
   */
  private emitEmerging(): void {
    for (let i = 0; i < this.emerging.length;) {
      const wave = this.emerging[i]!;
      if (wave.wait > 0) {
        wave.wait--;
        i++;
        continue;
      }
      const files = Math.min(ARRIVAL_FILES, wave.dots.length);
      for (let file = 0; file < files; file++) {
        const next = wave.dots.shift()!;
        const id = this.nextId;
        const lateral = (file - (files - 1) / 2) * this.spawnGridSpacing;
        const spot = { x: wave.door.x + wave.across.x * lateral, y: wave.door.y + wave.across.y * lateral };
        const at = this.navGrid !== null && this.navGrid.isBlockedAt(spot) ? this.navGrid.nearestFreeCell(spot) : spot;
        if (wave.spec.follow === true) {
          this.joinReserveMarkers(id, next.markers);
          this.addDot(this.deployDot(id, wave.side, at, next.shifted, wave.spec, wave.routeKey));
        } else {
          const walk = this.navGrid === null ? [next.slot] : threadRoute(this.navGrid, at, [next.slot]);
          const orderable = wave.spec.free === true || (next.shifted.length === 0 && wave.spec.hunt !== true && wave.spec.guard === undefined);
          this.landings.set(id, { end: walk[walk.length - 1]!, path: next.shifted, spec: wave.spec, routeKey: wave.routeKey, markers: next.markers });
          this.addDot(createDot({
            id, side: wave.side, pos: at, role: wave.spec.role, speed: wave.spec.speed, wounded: wave.spec.wounded,
            target: walk[0], waypoints: walk.slice(1), scripted: !orderable, engage: wave.spec.engage,
          }));
        }
      }
      wave.wait = wave.every - 1;
      if (wave.dots.length === 0) this.emerging.splice(i, 1);
      else i++;
    }
  }

  /**
   * One dot of a `spawnUnits` wave standing at `pos`, given its orders (see
   * {@link spawnUnits}): its escort requirement and any wait for a first order are
   * registered with the sim; the dot itself is returned unfielded.
   */
  private deployDot(id: number, side: SideId, pos: Vec2, shifted: readonly Vec2[], spec: WaveSpec, routeKey: string): Dot {
    const { role, hunt = false, guard, quarry, speed, wounded = false, engage, free = false, escort, holdSeconds, follow = false } = spec;
    if (escort !== undefined) this.escorts.set(id, { ...escort, routeKey });
    if (shifted.length === 0) {
      const post = guard === undefined ? undefined : { post: { ...pos }, radius: guard };
      return createDot({ id, side, pos, role, scripted: hunt, hunt, quarry, guard: post, speed, wounded, follow });
    }
    const march = this.navGrid === null ? [...shifted] : threadRoute(this.navGrid, pos, shifted);
    const waiting = free && holdSeconds !== undefined && holdSeconds > 0;
    if (waiting) this.pendingFreeRoutes.set(id, { until: this.elapsed + holdSeconds, route: [...shifted] });
    return createDot({ id, side, pos, role, target: waiting ? null : march[0], waypoints: waiting ? [] : march.slice(1), scripted: !free, hunt, quarry, digIn: guard, speed, wounded, engage });
  }

  /** Count a fielded dot into the reserve markers whose window its wave fired in. */
  private joinReserveMarkers(id: number, markers: readonly number[]): void {
    for (const index of markers) {
      const group = this.reserveGroups.get(index) ?? { ids: [], at: this.elapsed, dismissed: false };
      group.ids.push(id);
      this.reserveGroups.set(index, group);
    }
  }

  /**
   * An arriving dot has reached its slot: from here it behaves as a dot of its wave
   * fielded on this spot would, keeping its health and momentum.
   */
  private land(dot: Dot, landing: Landing): void {
    const fresh = this.deployDot(dot.id, dot.side, dot.pos, landing.path, landing.spec, landing.routeKey);
    for (const key of LANDING_RESET) delete (dot as Partial<Dot>)[key];
    Object.assign(dot, Object.fromEntries(LANDING_RESET.filter((key) => key in fresh).map((key) => [key, fresh[key]])));
    this.joinReserveMarkers(dot.id, landing.markers);
  }

  /**
   * Send `side`'s living dots (of `role`, when given) inside a region along a route (the
   * `march` effect): they file through each route region's centre — a ford or a gate takes
   * them one behind another — and form up on the last in a compact grid like a spawned
   * wave's, each leg threaded around cover. Like a routed wave they are `scripted` until
   * they arrive; a dug-in dot leaves its post for good, and with a `guard` reach every
   * marcher digs in afresh where it forms up. Hunters are left alone; wild animals run
   * the route as a stampede (see `steerWild`). Dots are taken in array order, so the
   * march is deterministic. The end grid is laid out afresh by every march, so two
   * marches onto the same region overlap — meant for a way out (an evacuation edge), not
   * for a second group joining a first. A `free` march takes its side's orders on the way.
   */
  private march(side: SideId, regionId: string, route: readonly string[], role?: 'combatant' | 'civilian', guard?: number, free = false, escort?: EscortRequirement): void {
    const region = this.regionById(regionId);
    if (region === undefined) return;
    const path = route.flatMap((id) => {
      const stop = this.regionById(id);
      return stop === undefined ? [] : [stop.pos];
    });
    if (path.length === 0) return;
    const marchers = this.dots.filter(
      (d) =>
        d.side === side &&
        d.hp > 0 &&
        d.hunter === undefined &&
        (role === undefined || (d.role ?? 'combatant') === role) &&
        pointInRegion(d.pos, region),
    );
    const end = path[path.length - 1]!;
    const perRow = Math.ceil(Math.sqrt(marchers.length));
    marchers.forEach((d, i) => {
      if (escort === undefined) this.escorts.delete(d.id);
      else {
        const previous = this.escorts.get(d.id);
        const routeKey = JSON.stringify(route);
        const started = escort.departureOnly === true && previous?.started === true &&
          d.scripted === true && !d.arrived && previous.routeKey === routeKey &&
          previous.side === escort.side && previous.radius === escort.radius && previous.atLeast === escort.atLeast;
        this.escorts.set(d.id, { ...escort, routeKey, ...(started ? { started: true as const } : {}) });
      }
      const slot = {
        x: end.x + ((i % perRow) - (perRow - 1) / 2) * this.spawnGridSpacing,
        y: end.y + (Math.floor(i / perRow) - (perRow - 1) / 2) * this.spawnGridSpacing,
      };
      const stops = [...path.slice(0, -1), slot];
      const walk = this.navGrid === null ? stops : threadRoute(this.navGrid, d.pos, stops);
      d.target = walk[0]!;
      d.waypoints = walk.slice(1);
      d.arrived = false;
      if (d.follower?.escort === true) {
        d.follower.sent = true;
        delete d.pace;
      }
      if (free) delete d.scripted;
      else d.scripted = true;
      delete d.guard;
      delete d.alerted;
      delete d.counter;
      if (guard === undefined) delete d.digIn;
      else d.digIn = guard;
    });
  }

  /**
   * Take `side`'s living dots (of `role`, when given) inside a region off the field
   * (the `evacuate` effect) and report how many left, by role. A removal, not a
   * death: it spends no reinforcement and queues no respawn, and an evacuated
   * authored unit never reads as destroyed.
   */
  private evacuate(side: SideId, regionId: string, role?: 'combatant' | 'civilian'): RoleTally {
    const tally: RoleTally = { combatant: 0, civilian: 0 };
    const region = this.regionById(regionId);
    if (region === undefined) return tally;
    for (let i = this.dots.length - 1; i >= 0; i--) {
      const d = this.dots[i]!;
      const dotRole = d.role ?? 'combatant';
      if (d.side !== side || d.hp <= 0) continue;
      if (role !== undefined && dotRole !== role) continue;
      if (!pointInRegion(d.pos, region)) continue;
      this.dots.splice(i, 1);
      tally[dotRole] += 1;
      this.evacuatedDots.add(d.id);
      if (d.entityId !== undefined) this.evacuatedEntities.add(d.entityId);
    }
    return tally;
  }

  /** The capture point with the given id, or `undefined` when none matches. */
  private capturePointById(id: string): CapturePoint | undefined {
    return this.capturePoints.find((p) => p.id === id);
  }

  /**
   * How many distinct sides have a living dot on the point — the same presence test
   * the capture clock uses to detect a contest (spec §1.4). Kept separate from
   * `resolveCapture` so that pass stays byte-identical; reads back over the sorted
   * `sides` array (never object keys) for determinism.
   */
  private pointDistinctSides(point: CapturePoint): number {
    const counts = this.pointPresence(point);
    let distinct = 0;
    for (const side of this.sides) {
      if ((counts[side] ?? 0) > 0) distinct += 1;
    }
    return distinct;
  }

  /** Living men of each side standing on a point (read back over the sorted sides only). */
  private pointPresence(point: CapturePoint): Record<SideId, number> {
    const radiusSq = point.radius * point.radius;
    const counts: Record<SideId, number> = {};
    for (const d of this.dots) {
      if (d.hp <= 0) continue;
      const rx = d.pos.x - point.pos.x;
      const ry = d.pos.y - point.pos.y;
      if (rx * rx + ry * ry > radiusSq) continue;
      counts[d.side] = (counts[d.side] ?? 0) + 1;
    }
    return counts;
  }

  /**
   * Built-in match resolution — the **ruleset-less fallback** (no `ruleset` supplied):
   * the final phase, run over fully-settled state (ownership, pools, and the living set
   * are final for the step). End conditions are checked in a fixed priority order; the
   * first to fire latches `matchResult`, after which `step` early-returns and the sim
   * stops mutating. Any sim built with a `ruleset` resolves through `resolveRules`
   * instead; this path serves the ruleset-less definitions that still exist — the
   * `linearCpMatchDefinition` used by the online room, the arena, and the golden
   * reference, plus bare-`Simulation` unit tests that drive the sim without a mode.
   *
   * Gated on capture points existing (no map ⇒ no match). Priority:
   *   1. Capture — a side that owns *every* capture point has swept the map and
   *      wins outright. (Under the linear-chain `requires` default this fires on
   *      the same tick as owning the enemy's far base; stated as "owns all" it is
   *      correct for N sides and non-linear layouts too.)
   *   2. Ground out — a team whose pool is empty with no living dots and no
   *      pending respawns has been ground out and loses. Evaluated only when
   *      reinforcements are enabled (a permanent-death match has no pool to run
   *      dry — this also keeps single-team scenarios from resolving instantly).
   *      Simultaneous double-exhaustion resolves by the front metric.
   *   3. Buzzer — at the time limit the team whose front is furthest advanced
   *      wins, scored by the summed capture progress; an exact tie is a draw.
   */
  private resolveMatch(dt: number): void {
    const points = this.capturePoints;
    const n = points.length;
    if (n === 0) return; // no map => no match to resolve

    this.elapsed += dt;

    // 1. Primary win: a side that owns every capture point has swept the map.
    const sweeper = this.sideOwningAllPoints();
    if (sweeper !== null) {
      this.matchResult = { winner: sweeper, reason: 'capture' };
      return;
    }

    // 2. Secondary loss: sides ground out one at a time. A side that can no longer
    // field a dot simply drops; the rest fight on, and the last side left standing
    // wins by ground-out. With two sides this is exactly the old "the other team
    // wins" rule. `sides` is sorted, so a same-tick multi-elimination resolves
    // deterministically (all sides out → by the front metric; else lowest id left).
    if (this.reinforcementsEnabled) {
      const alive = this.sides.filter((s) => !this.isGroundOut(s));
      if (alive.length === 0) {
        this.matchResult = this.resolveByFront('groundOut');
        return;
      }
      if (alive.length === 1) {
        this.matchResult = { winner: alive[0]!, reason: 'groundOut' };
        return;
      }
    }

    // 3. Buzzer fallback: the furthest-advanced front wins at the time limit.
    if (this.elapsed >= this.timeLimit) {
      this.matchResult = this.resolveByFront('buzzer');
    }
  }

  /**
   * A team is "ground out" when it can no longer replace losses (empty pool, no
   * pending respawn) and has no living dots left on the field. Runs after
   * reinforcements, so the dead are already removed and due respawns spawned.
   */
  private isGroundOut(side: SideId): boolean {
    if ((this.pool[side] ?? 0) > 0) return false;
    if ((this.pendingRespawns[side] ?? []).length > 0) return false;
    if (this.emerging.some((w) => w.side === side && w.spec.role !== 'civilian')) return false;
    if (this.villages.some((v) => v.mustering?.side === side)) return false;
    for (const d of this.dots) {
      // Civilians are non-combatants: a side left with only civilians can no longer
      // fight, so they do not keep it from grounding out.
      if (d.side === side && d.role !== 'civilian') return false;
    }
    return true;
  }

  /**
   * The side that owns every capture point, or `null` when ownership is split or
   * any point is neutral. Called with at least one point (a no-map match returns
   * before this runs).
   */
  private sideOwningAllPoints(): SideId | null {
    const owner = this.capturePoints[0]!.owner;
    if (owner === null) return null;
    for (let k = 1; k < this.capturePoints.length; k++) {
      if (this.capturePoints[k]!.owner !== owner) return null;
    }
    return owner;
  }

  /**
   * Resolve by furthest-advanced front (the shared {@link frontRunner} metric: each
   * owned point ±1, plus active capture progress toward the capturing side; a tie is a
   * draw), tagged with the given reason. Shared with linear-cp's end-resolver hook so
   * the built-in and ruleset paths decide a buzzer identically.
   */
  private resolveByFront(reason: MatchEndReason): MatchResult {
    return { winner: frontRunner(this.capturePoints), reason };
  }

  /**
   * Build a uniform spatial hash of dot indices for the given cell size: each
   * dot is bucketed by its `(floor(x/cell), floor(y/cell))` cell. Shared by the
   * collision and combat passes so both stay O(n) with a 3x3 neighbor scan.
   */
  private buildGrid(grid: SpatialGrid, cellSize: number): SpatialGrid {
    const dots = this.dots;
    grid.reset();
    for (let i = 0; i < dots.length; i++) {
      const d = dots[i]!;
      grid.add(cellKey(Math.floor(d.pos.x / cellSize), Math.floor(d.pos.y / cellSize)), i);
    }
    grid.finish();
    return grid;
  }

  /** Grid cell size: the largest dot diameter, so any colliding pair shares or
   * neighbors a cell. */
  private cellSize(): number {
    return this.maxRadius() * 2;
  }

  /** The largest dot radius currently on the field (at least the default). */
  private maxRadius(): number {
    let maxRadius = DEFAULT_DOT_RADIUS;
    for (const d of this.dots) {
      if (d.radius > maxRadius) maxRadius = d.radius;
    }
    return maxRadius;
  }
}
