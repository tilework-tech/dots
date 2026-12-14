/**
 * `MapData` — the one versioned, serializable, hand-authorable map format (spec
 * §1.3). A map is its `bounds`, a declared `symmetry` (for the validator), and a
 * flat list of typed {@link Entity} values. It generalizes today's `MapLayout`
 * (`./terrain`), which stays in place until the generator emits `MapData`
 * directly (a later slice); this module only introduces the format and the typed
 * accessors the validator (`./validate`) reads it through.
 *
 * Plain data — no functions, no class instances — so it clones cleanly across the
 * transport and serializes into a replay header.
 */

import { createCapturePoint } from './capture';
import type { CapturePoint } from './capture';
import { createObstacle } from './obstacle';
import type { Obstacle } from './obstacle';
import { createPayload } from './payload';
import type { Payload } from './payload';
import { createFlag } from './flag';
import type { CreateFlagParams, Flag } from './flag';
import type { Entity, EntityKind, Region, SpawnZone, Unit } from './entities';

/**
 * The declared symmetry of a map. `rot180` (180° rotation about the center) is
 * the fair default for symmetric modes; `mirrorX` reflects across the vertical
 * center axis; `none` for asymmetric modes (attack/defend, escort). The validator
 * only enforces it for modes that demand symmetry.
 */
export type MapSymmetry = 'rot180' | 'mirrorX' | 'none';

/**
 * Walkable authored ground details, excluded from collision geometry. A `train` is a
 * timetable on a track: `count` trains, the first when the ruleset timer `timerId` has
 * run `firstSeconds` and one every `everySeconds` after, each running the `points` from
 * end to end in `travelSeconds` (and, with `dwellSeconds`, standing at the end that long
 * before it is gone) — drawn where the timer's run puts it, so a stopped timer halts it
 * on the track. With `vehicle: 'boat'` the timetable is a boat sailing its course as a
 * single hull instead of a train on rails. A `road` is a cart track `width` units wide
 * along its `points`, drawn only: it changes no route or pathing.
 */
export type MapScenery =
  | { kind: 'rail'; points: { x: number; y: number }[] }
  | { kind: 'road'; points: { x: number; y: number }[]; width: number }
  | {
      kind: 'train';
      points: { x: number; y: number }[];
      timerId: string;
      firstSeconds: number;
      everySeconds: number;
      count: number;
      travelSeconds: number;
      dwellSeconds?: number;
      vehicle?: 'boat';
    }
  | { kind: 'bridge'; pos: { x: number; y: number }; width: number; height: number; angle?: number; closedBy?: string }
  | { kind: 'cottage'; pos: { x: number; y: number }; width: number; height: number }
  | { kind: 'label'; text: string; pos: { x: number; y: number } }
  | { kind: 'floor' | 'paving' | 'platform'; pos: { x: number; y: number }; width: number; height: number };

export interface MapPresentation {
  id: string;
  name: string;
  description: string;
  scenery: MapScenery[];
}

export function clonePresentation(p: MapPresentation): MapPresentation {
  return { ...p, scenery: p.scenery.map(cloneScenery) };
}

/** Deep-copy one scenery item: a track's points or a placed item's position. */
export function cloneScenery(s: MapScenery): MapScenery {
  return s.kind === 'rail' || s.kind === 'road' || s.kind === 'train' ? { ...s, points: s.points.map(p => ({ ...p })) } : { ...s, pos: { ...s.pos } };
}

/** The serializable map format: bounds, declared symmetry, and typed entities. */
export interface MapData {
  presentation?: MapPresentation;
  /** Map format version, for migration. */
  version: number;
  /** Play-area size in world units. */
  bounds: { width: number; height: number };
  /** Declared symmetry, checked by the validator for symmetric modes. */
  symmetry: MapSymmetry;
  /** The typed, id-addressed entities the map is built from. */
  entities: Entity[];
}

/** Current `MapData` format version. */
export const MAP_DATA_VERSION = 1;

/** The map's capture points, in entity order. */
export function capturePointsOf(map: MapData): CapturePoint[] {
  return map.entities.filter((e): e is CapturePoint => e.kind === 'capturePoint');
}

/** The map's static obstacles, in entity order. */
export function obstaclesOf(map: MapData): Obstacle[] {
  return map.entities.filter((e): e is Obstacle => e.kind === 'obstacle');
}

/** The map's spawn zones, in entity order. */
export function spawnZonesOf(map: MapData): SpawnZone[] {
  return map.entities.filter((e): e is SpawnZone => e.kind === 'spawnZone');
}

/** The map's trigger/goal regions, in entity order. */
export function regionsOf(map: MapData): Region[] {
  return map.entities.filter((e): e is Region => e.kind === 'region');
}

/** The map's payloads, in entity order. */
export function payloadsOf(map: MapData): Payload[] {
  return map.entities.filter((e): e is Payload => e.kind === 'payload');
}

/** The map's flags, in entity order. */
export function flagsOf(map: MapData): Flag[] {
  return map.entities.filter((e): e is Flag => e.kind === 'flag');
}

/** The map's authored single-unit placements, in entity order. */
export function unitsOf(map: MapData): Unit[] {
  return map.entities.filter((e): e is Unit => e.kind === 'unit');
}

/** Whether the map contains at least one entity of `kind`. */
export function hasEntityKind(map: MapData, kind: EntityKind): boolean {
  return map.entities.some((e) => e.kind === kind);
}

/** Deep-copy a region, keeping what it shows in the fog only when authored. */
export function cloneRegion(region: Region): Region {
  const copy: Region =
    region.shape === 'circle'
      ? { kind: 'region', id: region.id, shape: 'circle', pos: { x: region.pos.x, y: region.pos.y }, radius: region.radius }
      : { kind: 'region', id: region.id, shape: 'rect', pos: { x: region.pos.x, y: region.pos.y }, width: region.width, height: region.height };
  if (region.owner !== undefined) copy.owner = region.owner;
  if (region.vantage !== undefined) copy.vantage = region.vantage;
  if (region.marked !== undefined) copy.marked = region.marked;
  if (region.ground !== undefined) copy.ground = region.ground;
  if (region.concealed === true) copy.concealed = true;
  return copy;
}

/**
 * Deep-copy one entity so a `MapData` copy owns its own state. The behavior-owning
 * variants (`capturePoint`/`obstacle`/`payload`/`flag`) round-trip through their
 * factories, which copy every vector/record and re-derive runtime fields from the
 * authored ones (a map is always in its initial state); the plain-data variants
 * (`spawnZone`/`region`) are copied field by field.
 */
function cloneEntity(entity: Entity): Entity {
  switch (entity.kind) {
    case 'capturePoint':
      return createCapturePoint({
        id: entity.id,
        pos: entity.pos,
        radius: entity.radius,
        owner: entity.owner,
        capturableBy: entity.capturableBy,
        requires: entity.requires,
        lockOnCapture: entity.lockOnCapture,
      });
    case 'obstacle':
      return createObstacle({ id: entity.id, pos: entity.pos, footprint: entity.footprint, appearance: entity.appearance, inactive: entity.inactive === true, opens: entity.opens === true });
    case 'payload':
      return createPayload({
        id: entity.id,
        path: entity.path,
        progressTicks: entity.progressTicks,
        side: entity.side,
        radius: entity.radius,
        rollbackPerTick: entity.rollbackPerTick,
        rollbackGraceTicks: entity.rollbackGraceTicks,
        checkpoints: entity.checkpoints,
        escortsFollow: entity.escortsFollow,
      });
    case 'flag': {
      const params: CreateFlagParams = {
        id: entity.id,
        home: entity.home,
        side: entity.side,
        goalRegionId: entity.goalRegionId,
        radius: entity.radius,
        returnTicks: entity.returnTicks,
      };
      // A flag authored already dropped in the field (return timer armed, no
      // carrier) round-trips via the `dropped` seed so the copy keeps that state.
      if (entity.carrier === null && entity.returnTimer > 0) params.dropped = entity.pos;
      return createFlag(params);
    }
    case 'spawnZone':
      return entity.slot === undefined
        ? { kind: 'spawnZone', id: entity.id, pos: { x: entity.pos.x, y: entity.pos.y }, radius: entity.radius, side: entity.side }
        : { kind: 'spawnZone', id: entity.id, pos: { x: entity.pos.x, y: entity.pos.y }, radius: entity.radius, side: entity.side, slot: entity.slot };
    case 'region':
      return cloneRegion(entity);
    case 'unit': {
      const unit: Unit = { kind: 'unit', id: entity.id, pos: { x: entity.pos.x, y: entity.pos.y }, side: entity.side, role: entity.role };
      if (entity.owner !== undefined) unit.owner = entity.owner;
      if (entity.path !== undefined) unit.path = entity.path.map((p) => ({ x: p.x, y: p.y }));
      if (entity.wild === true) unit.wild = true;
      if (entity.guard !== undefined) unit.guard = entity.guard;
      if (entity.wounded === true) unit.wounded = true;
      if (entity.watch !== undefined) unit.watch = entity.watch;
      if (entity.speed !== undefined) unit.speed = entity.speed;
      if (entity.hp !== undefined) unit.hp = entity.hp;
      if (entity.shield !== undefined) unit.shield = { ...entity.shield };
      if (entity.follow === true) unit.follow = true;
      return unit;
    }
  }
}

/**
 * Deep-copy a `MapData` — bounds and every entity are copied — so a definition
 * handed across a boundary (the transport, a log header) cannot be mutated through
 * the sender's map. Companion to `cloneMatchDefinition` (`./matchdef`).
 */
export function cloneMapData(map: MapData): MapData {
  return {
    ...(map.presentation ? { presentation: clonePresentation(map.presentation) } : {}),
    version: map.version,
    bounds: { width: map.bounds.width, height: map.bounds.height },
    symmetry: map.symmetry,
    entities: map.entities.map(cloneEntity),
  };
}
