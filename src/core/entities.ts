/**
 * The typed, id-addressed entities a map is built from (spec §1.3 "The map:
 * terrain + typed entities"). Every entity is a member of the {@link Entity}
 * discriminated union, tagged by a literal {@link EntityKind} `kind` and carrying
 * a stable `id` the ruleset references — so a map is one flat, serializable,
 * hand-authorable list of things rather than a fixed set of typed arrays.
 *
 * Four variants live in their own modules because the simulation owns their
 * per-step behavior — `CapturePoint` (`./capture`), `Obstacle` (`./obstacle`),
 * `Payload` (`./payload`), and `Flag` (`./flag`); all `extends EntityBase`. The
 * remaining implemented variants (`SpawnZone`, `Region`, `Unit`) are plain data
 * defined here. `structure` and `protectedUnit` are reserved tags only — no
 * variant, no code — until a future mode needs them.
 *
 * Field names are normative (spec §1.3); the map validator (`./validate`) and,
 * later, the mode/sim layers read entities by `kind` off this union.
 */

import type { CapturePoint } from './capture';
import type { Obstacle } from './obstacle';
import type { Payload } from './payload';
import type { Flag } from './flag';
import type { ParticipantId, SideId } from './matchdef';
import type { Vec2 } from './vec2';

/**
 * Every entity kind. `capturePoint`, `obstacle`, `spawnZone`, `region`,
 * `payload`, `flag`, and `unit` are implemented; `structure` and `protectedUnit`
 * are reserved tags with no variant in {@link Entity} and no sim code yet.
 */
export type EntityKind =
  | 'capturePoint'
  | 'obstacle'
  | 'spawnZone'
  | 'region'
  | 'payload'
  | 'flag'
  | 'unit'
  | 'structure'
  | 'protectedUnit';

/** The two fields every entity shares: its `kind` discriminant and stable `id`. */
export interface EntityBase {
  /** Discriminates the {@link Entity} union. */
  kind: EntityKind;
  /** Stable, map-unique identifier the ruleset and other entities reference. */
  id: string;
}

/**
 * Where a side (and, via `slot`, one participant within it) musters its army.
 * Non-physical: dots pass through it. `slot` is the participant index within the
 * side; absent ⇒ one zone per side.
 */
export interface SpawnZone extends EntityBase {
  kind: 'spawnZone';
  pos: Vec2;
  radius: number;
  side: SideId;
  /** Participant index within `side`; absent ⇒ the side's single fallback zone. */
  slot?: number;
}

/**
 * What a region shows the player (render-only; the sim never reads it). `owner` is ground
 * a side holds — it always sees the region in its fog. `vantage` makes the region a
 * lookout: while one of the viewer's dots stands in it, the viewer sees `vantage` world
 * units round its centre, or the whole map for `'map'`. `marked` draws the region's area
 * for the player, as a place to go (a landing, a way out); `marked: false` is a marker held
 * back until a `setMarked` effect shows it — neither drawn nor, though owned, in sight.
 */
interface RegionSight {
  owner?: SideId;
  vantage?: number | 'map';
  marked?: boolean;
  /** What the ground in the region does in a fight or on a march (sim-read); see {@link Ground}. */
  ground?: Ground;
  /** Concealing ground (a culvert, a thicket): an enemy in it is drawn only to a viewer with a dot close by (render-only). */
  concealed?: true;
}

/**
 * Ground that changes a fight or a march, for a region drawn as such: `cover` (a wood's
 * edge, a wall: blows on a dot standing in it land at {@link GROUND.cover} of their weight),
 * `height` (a crest, an earthwork: a dot standing in it strikes one that is not at
 * {@link GROUND.height}), `slow` (marsh, reeds, a ford: a dot in it moves at
 * {@link GROUND.slow} of its pace).
 */
export type Ground = 'cover' | 'height' | 'slow';
export const GROUNDS: readonly Ground[] = ['cover', 'height', 'slow'];

/** The multipliers each {@link Ground} applies. */
export const GROUND = { cover: 0.7, height: 1.25, slow: 0.6 } as const;

/** A non-physical circular trigger / goal zone; dots pass through it. */
export interface CircleRegion extends EntityBase, RegionSight {
  kind: 'region';
  shape: 'circle';
  pos: Vec2;
  radius: number;
}

/** A non-physical rectangular trigger / goal zone (`pos` is its center). */
export interface RectRegion extends EntityBase, RegionSight {
  kind: 'region';
  shape: 'rect';
  pos: Vec2;
  width: number;
  height: number;
}

/** A trigger / goal zone the ruleset tests presence in (spec §1.3). */
export type Region = CircleRegion | RectRegion;

/**
 * A single authored unit placed on the map at a fixed position — the generic
 * placement primitive a map builder emits to seed one dot (as opposed to a
 * {@link SpawnZone}, which musters a participant's whole army). `role` selects a
 * normal combatant or a non-combatant `civilian`. `side` may be the reserved
 * {@link NEUTRAL_SIDE} for an unrescued neutral. `owner` is the only participant
 * that may order it and defaults to `side` (so a player-side unit is the player's
 * to command); setting a non-player controller yields a unit the player cannot
 * command (a scripted unit). `path` is an optional
 * authored route the unit walks from its start position. `wild` makes it a wild
 * animal: always a civilian, seeded fragile, taking no orders and fleeing any armed dot
 * of any side — a deer on its own non-rostered side (e.g. `wild`), since a
 * {@link NEUTRAL_SIDE} civilian can be neither hurt nor hunted, or a herd on a player's
 * side, which that side's soldiers drive without harming it. `guard` entrenches a
 * combatant at its start position (its post): it takes no orders from anyone, closes
 * on the foe nearest the post that comes within `guard` of it, and walks back to the
 * post once none is. `wounded` marks a civilian that moves at half pace and stands
 * still while it is hit. `watch` puts a combatant on watch: it walks after the nearest
 * foe within `watch` of it that it can walk straight to, and once none is left goes back
 * to its post (its start position) or on along its `path`, until an `endWatch` effect
 * takes its side off watch. `speed` is the share of the normal pace it moves at (a slow
 * herd's cattle), the normal pace when absent; `hp` is the health it is seeded with (cattle
 * sturdier than a deer), the usual for its kind when absent. `shield` marks a civilian
 * his own soldiers shield (an escorted VIP): while at least `guards` of his side's
 * combatants stand within `radius` of him, no blow reaches him. `follow` makes a civilian
 * with no path an escorted character: whenever it is not walking where it was sent, it keeps a
 * little way behind the nearest group of its side's soldiers (`Dot.follower`).
 */
export interface Unit extends EntityBase {
  kind: 'unit';
  pos: Vec2;
  side: SideId;
  role: 'combatant' | 'civilian';
  owner?: ParticipantId;
  path?: Vec2[];
  wild?: true;
  guard?: number;
  wounded?: true;
  watch?: number;
  speed?: number;
  hp?: number;
  shield?: Shield;
  follow?: true;
}

/** A VIP's bodyguard rule: at least `guards` of his own combatants within `radius` of him keep every blow off him. */
export interface Shield {
  radius: number;
  guards: number;
}

/**
 * The map's entity union. `capturePoint`/`obstacle`/`payload`/`flag` come from
 * their own modules; `spawnZone`/`region`/`unit` are plain data here; the reserved
 * `structure`/`protectedUnit` tags have no member here.
 */
export type Entity = CapturePoint | Obstacle | SpawnZone | Region | Payload | Flag | Unit;
