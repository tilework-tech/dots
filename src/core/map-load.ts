/**
 * The authored-map JSON loader (spec §1.10). `parseMapData` turns the versioned,
 * hand-authorable JSON map format into a hydrated {@link MapData} — the same format
 * the generator (`./terrain` `generateMapData`) emits and a future editor would
 * write. Authored files store the compact *params* form (bounds, symmetry, and a
 * flat list of typed entities by their factory inputs, e.g. a payload's `path`, a
 * flag's `home`); the loader hydrates each entity through its core factory
 * (`createCapturePoint` / `createObstacle` / `createPayload` / `createFlag`; spawn
 * zones and regions are plain data), so runtime/derived state (`progress`, `pos`,
 * `carrier`, …) is recomputed on load rather than stored — keeping authored files
 * compact and round-trippable.
 *
 * This is a system boundary: the input is authored / semi-trusted JSON, so the one
 * `JSON.parse` is guarded, every field is validated with small hand-written type
 * guards (no schema dependency), entity ids are checked for uniqueness, and the
 * result is a structured {@link MapLoadResult} — the loader never throws, so the
 * lobby can surface a clear reason instead of crashing (the same philosophy as
 * `validateMap`). A loaded map is not yet validated against a mode; pass it to
 * `validateMap` for that gate.
 */

import { MAX_UNIT_SPEED } from './dot';
import { createCapturePoint } from './capture';
import { createObstacle } from './obstacle';
import { circleFootprint, rectFootprint } from './footprint';
import type { Footprint } from './footprint';
import { createFlag } from './flag';
import { createPayload } from './payload';
import type { Entity, Ground, Region, SpawnZone, Unit } from './entities';
import { GROUNDS } from './entities';
import { MAP_DATA_VERSION, clonePresentation } from './map';
import type { MapPresentation } from './map';
import type { MapData, MapSymmetry } from './map';
import type { SideId } from './matchdef';
import type { Vec2 } from './vec2';

/** The verdict of loading an authored map: the hydrated map, or a human-readable reason. */
export type MapLoadResult = { ok: true; map: MapData } | { ok: false; reason: string };

/** The result of hydrating one entity: the entity, or why it was rejected. */
type EntityResult = { ok: true; entity: Entity } | { ok: false; reason: string };

const SYMMETRIES: ReadonlySet<string> = new Set<MapSymmetry>(['rot180', 'mirrorX', 'none']);

/**
 * Parse and hydrate an authored map from its JSON text. Returns `{ ok: true, map }`
 * on success, or `{ ok: false, reason }` for malformed JSON, a structurally invalid
 * map (missing bounds / bad symmetry / non-array entities), a duplicate entity id,
 * or an entity with an unknown kind or a missing required field. Never throws.
 */
export function parseMapData(raw: string): MapLoadResult {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return fail('map JSON is not parseable');
  }

  if (!isRecord(value)) return fail('map is not a JSON object');
  const { bounds, symmetry, entities: rawEntities, version } = value;
  if (!isRecord(bounds) || !isNumber(bounds.width) || !isNumber(bounds.height)) {
    return fail('map is missing numeric bounds.width / bounds.height');
  }
  if (typeof symmetry !== 'string' || !SYMMETRIES.has(symmetry)) {
    return fail(`map has an invalid symmetry '${String(symmetry)}'`);
  }
  if (!Array.isArray(rawEntities)) return fail('map.entities is not an array');

  if (value.presentation !== undefined && !isPresentation(value.presentation)) return fail('invalid map presentation');

  const entities: Entity[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < rawEntities.length; i++) {
    const hydrated = hydrateEntity(rawEntities[i], i);
    if (!hydrated.ok) return hydrated;
    if (ids.has(hydrated.entity.id)) return fail(`two entities share the id '${hydrated.entity.id}'`);
    ids.add(hydrated.entity.id);
    entities.push(hydrated.entity);
  }

  return {
    ok: true,
    map: {
      ...(isPresentation(value.presentation) ? { presentation: clonePresentation(value.presentation) } : {}),
      version: isNumber(version) ? version : MAP_DATA_VERSION,
      bounds: { width: bounds.width, height: bounds.height },
      symmetry: symmetry as MapSymmetry,
      entities,
    },
  };
}

/** Hydrate one authored entity through its factory, validating its required fields. */
function hydrateEntity(raw: unknown, index: number): EntityResult {
  if (!isRecord(raw)) return failEntity(`entity[${index}] is not an object`);
  const { kind, id } = raw;
  if (typeof id !== 'string' || id.length === 0) {
    return failEntity(`entity[${index}] is missing a string id`);
  }

  switch (kind) {
    case 'capturePoint': {
      if (!isVec2(raw.pos)) return failEntity(`capturePoint '${id}' is missing pos`);
      return okEntity(
        createCapturePoint({
          id,
          pos: raw.pos,
          radius: isNumber(raw.radius) ? raw.radius : undefined,
          owner: isSideOrNull(raw.owner) ? raw.owner : undefined,
          capturableBy: isCapturableBy(raw.capturableBy) ? raw.capturableBy : undefined,
          requires: isRequires(raw.requires) ? raw.requires : undefined,
          lockOnCapture: typeof raw.lockOnCapture === 'boolean' ? raw.lockOnCapture : undefined,
        }),
      );
    }
    case 'obstacle': {
      if (!isVec2(raw.pos)) return failEntity(`obstacle '${id}' is missing pos`);
      if (raw.footprint !== undefined) {
        const fp = parseFootprint(raw.footprint);
        if (!fp.ok) return failEntity(`obstacle '${id}' has an invalid footprint: ${fp.reason}`);
        return okEntity(createObstacle({ id, pos: raw.pos, footprint: fp.footprint, appearance: typeof raw.appearance === 'string' ? raw.appearance : undefined, inactive: raw.inactive === true, opens: raw.opens === true }));
      }
      return okEntity(createObstacle({ id, pos: raw.pos, radius: isNumber(raw.radius) ? raw.radius : undefined, appearance: typeof raw.appearance === 'string' ? raw.appearance : undefined, inactive: raw.inactive === true, opens: raw.opens === true }));
    }
    case 'spawnZone': {
      if (!isVec2(raw.pos)) return failEntity(`spawnZone '${id}' is missing pos`);
      if (!isNumber(raw.radius)) return failEntity(`spawnZone '${id}' is missing radius`);
      if (!isSide(raw.side)) return failEntity(`spawnZone '${id}' is missing side`);
      const zone: SpawnZone = { kind: 'spawnZone', id, pos: copyVec(raw.pos), radius: raw.radius, side: raw.side };
      if (isNumber(raw.slot)) zone.slot = raw.slot;
      return okEntity(zone);
    }
    case 'region':
      return hydrateRegion(raw, id);
    case 'payload': {
      if (!isVec2Array(raw.path) || raw.path.length < 2) {
        return failEntity(`payload '${id}' needs a path of at least two waypoints`);
      }
      if (!isNumber(raw.progressTicks)) return failEntity(`payload '${id}' is missing progressTicks`);
      if (!isSide(raw.side)) return failEntity(`payload '${id}' is missing side`);
      return okEntity(
        createPayload({
          id,
          path: raw.path,
          progressTicks: raw.progressTicks,
          side: raw.side,
          radius: isNumber(raw.radius) ? raw.radius : undefined,
          rollbackPerTick: isNumber(raw.rollbackPerTick) ? raw.rollbackPerTick : undefined,
          rollbackGraceTicks: isNumber(raw.rollbackGraceTicks) ? raw.rollbackGraceTicks : undefined,
          checkpoints: isNumberArray(raw.checkpoints) ? raw.checkpoints : undefined,
          escortsFollow: raw.escortsFollow === true ? true : undefined,
        }),
      );
    }
    case 'flag': {
      if (!isVec2(raw.home)) return failEntity(`flag '${id}' is missing home`);
      if (!isSide(raw.side)) return failEntity(`flag '${id}' is missing side`);
      return okEntity(
        createFlag({
          id,
          home: raw.home,
          side: raw.side,
          goalRegionId: isString(raw.goalRegionId) ? raw.goalRegionId : undefined,
          radius: isNumber(raw.radius) ? raw.radius : undefined,
          returnTicks: isNumber(raw.returnTicks) ? raw.returnTicks : undefined,
          dropped: isVec2(raw.dropped) ? raw.dropped : undefined,
        }),
      );
    }
    case 'unit': {
      if (!isVec2(raw.pos)) return failEntity(`unit '${id}' is missing pos`);
      if (!isSide(raw.side)) return failEntity(`unit '${id}' is missing side`);
      const unit: Unit = {
        kind: 'unit',
        id,
        pos: copyVec(raw.pos),
        side: raw.side,
        role: raw.role === 'civilian' ? 'civilian' : 'combatant',
      };
      if (isString(raw.owner)) unit.owner = raw.owner;
      if (isVec2Array(raw.path)) unit.path = raw.path.map(copyVec);
      if (raw.wild === true) {
        unit.wild = true;
        unit.role = 'civilian';
      }
      if (raw.guard !== undefined) {
        if (!isNumber(raw.guard) || !Number.isFinite(raw.guard) || raw.guard <= 0) {
          return failEntity(`unit '${id}' has a guard radius that is not a positive finite number`);
        }
        if (unit.role === 'civilian' || raw.path !== undefined) {
          return failEntity(`unit '${id}' cannot guard a post: only a combatant with no path can`);
        }
        unit.guard = raw.guard;
      }
      if (raw.watch !== undefined) {
        if (!isNumber(raw.watch) || !Number.isFinite(raw.watch) || raw.watch <= 0) {
          return failEntity(`unit '${id}' has a watch reach that is not a positive finite number`);
        }
        if (unit.role === 'civilian' || unit.guard !== undefined) {
          return failEntity(`unit '${id}' cannot keep watch: only a combatant that guards no post can`);
        }
        unit.watch = raw.watch;
      }
      if (raw.wounded !== undefined) {
        if (raw.wounded !== true || unit.role !== 'civilian' || unit.wild === true) {
          return failEntity(`unit '${id}' cannot be wounded: only a civilian that is not a wild animal can`);
        }
        unit.wounded = true;
      }
      if (raw.shield !== undefined) {
        const shield = raw.shield as Record<string, unknown> | null;
        const radius = typeof shield === 'object' && shield !== null ? shield.radius : undefined;
        const guards = typeof shield === 'object' && shield !== null ? shield.guards : undefined;
        if (unit.role !== 'civilian' || !isNumber(radius) || !Number.isFinite(radius) || radius <= 0 || !isNumber(guards) || !Number.isInteger(guards) || guards < 1) {
          return failEntity(`unit '${id}' has a shield that is not a civilian's { radius > 0, guards: a whole number from 1 }`);
        }
        unit.shield = { radius, guards };
      }
      if (raw.speed !== undefined) {
        if (!isNumber(raw.speed) || !(raw.speed > 0 && raw.speed <= MAX_UNIT_SPEED)) {
          return failEntity(`unit '${id}' has a speed that is not a share of the normal pace (above 0, at most ${MAX_UNIT_SPEED})`);
        }
        unit.speed = raw.speed;
      }
      if (raw.hp !== undefined) {
        if (!isNumber(raw.hp) || !Number.isFinite(raw.hp) || raw.hp <= 0) {
          return failEntity(`unit '${id}' has an hp that is not a positive finite number`);
        }
        unit.hp = raw.hp;
      }
      if (raw.follow !== undefined) {
        if (raw.follow !== true || unit.role !== 'civilian' || unit.wild === true || unit.path !== undefined) {
          return failEntity(`unit '${id}' cannot follow an escort: only a civilian with no path that is not a wild animal can`);
        }
        unit.follow = true;
      }
      return okEntity(unit);
    }
    default:
      return failEntity(`entity '${id}' has an unrecognized kind '${String(kind)}'`);
  }
}

/** Hydrate a circle or rect region (plain data — no factory), with what it shows in the fog. */
function hydrateRegion(raw: Record<string, unknown>, id: string): EntityResult {
  if (!isVec2(raw.pos)) return failEntity(`region '${id}' is missing pos`);
  let region: Region;
  if (raw.shape === 'circle') {
    if (!isNumber(raw.radius)) return failEntity(`circle region '${id}' is missing radius`);
    region = { kind: 'region', shape: 'circle', id, pos: copyVec(raw.pos), radius: raw.radius };
  } else if (raw.shape === 'rect') {
    if (!isNumber(raw.width) || !isNumber(raw.height)) {
      return failEntity(`rect region '${id}' is missing width / height`);
    }
    region = { kind: 'region', shape: 'rect', id, pos: copyVec(raw.pos), width: raw.width, height: raw.height };
  } else {
    return failEntity(`region '${id}' has an invalid shape '${String(raw.shape)}'`);
  }
  if (raw.owner !== undefined) {
    if (!isSide(raw.owner)) return failEntity(`region '${id}' has an owner that is not a side id`);
    region.owner = raw.owner;
  }
  if (raw.vantage !== undefined) {
    const reach = raw.vantage === 'map' || (isNumber(raw.vantage) && raw.vantage > 0);
    if (!reach) return failEntity(`region '${id}' has a vantage that is neither 'map' nor a positive finite radius`);
    region.vantage = raw.vantage as number | 'map';
  }
  if (raw.marked !== undefined) {
    if (typeof raw.marked !== 'boolean') return failEntity(`region '${id}' has a marked flag that is not true or false`);
    region.marked = raw.marked;
  }
  if (raw.ground !== undefined) {
    if (!GROUNDS.includes(raw.ground as Ground)) return failEntity(`region '${id}' has a ground that is not one of ${GROUNDS.join(', ')}`);
    region.ground = raw.ground as Ground;
  }
  if (raw.concealed !== undefined) {
    if (raw.concealed !== true) return failEntity(`region '${id}' has a concealed flag that is not true`);
    region.concealed = true;
  }
  return okEntity(region);
}

/** Parse an authored obstacle footprint (circle or oriented rect); never throws. */
function parseFootprint(raw: unknown): { ok: true; footprint: Footprint } | { ok: false; reason: string } {
  if (!isRecord(raw)) return { ok: false, reason: 'footprint is not an object' };
  if (raw.kind === 'circle') {
    if (!isNumber(raw.radius)) return { ok: false, reason: 'circle footprint is missing radius' };
    return { ok: true, footprint: circleFootprint(raw.radius) };
  }
  if (raw.kind === 'rect') {
    if (!isNumber(raw.halfWidth) || !isNumber(raw.halfHeight)) {
      return { ok: false, reason: 'rect footprint is missing halfWidth / halfHeight' };
    }
    const axis = isVec2(raw.axis) ? raw.axis : undefined;
    return { ok: true, footprint: rectFootprint(raw.halfWidth, raw.halfHeight, axis) };
  }
  return { ok: false, reason: `unknown footprint kind '${String(raw.kind)}'` };
}

function okEntity(entity: Entity): EntityResult {
  return { ok: true, entity };
}
function failEntity(reason: string): EntityResult {
  return { ok: false, reason };
}
function fail(reason: string): MapLoadResult {
  return { ok: false, reason };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
function isString(v: unknown): v is string {
  return typeof v === 'string';
}
function isSide(v: unknown): v is SideId {
  return typeof v === 'string' && v.length > 0;
}
function isSideOrNull(v: unknown): v is SideId | null {
  return v === null || isSide(v);
}
function isVec2(v: unknown): v is Vec2 {
  return isRecord(v) && isNumber(v.x) && isNumber(v.y);
}
function isVec2Array(v: unknown): v is Vec2[] {
  return Array.isArray(v) && v.every(isVec2);
}
function isNumberArray(v: unknown): v is number[] {
  return Array.isArray(v) && v.every(isNumber);
}
function isCapturableBy(v: unknown): v is SideId[] | 'all' {
  return v === 'all' || (Array.isArray(v) && v.every(isSide));
}
function isRequires(v: unknown): v is Record<SideId, string[]> {
  return isRecord(v) && Object.values(v).every((x) => Array.isArray(x) && x.every(isString));
}
function copyVec(v: Vec2): Vec2 {
  return { x: v.x, y: v.y };
}

function isPresentation(v: unknown): v is MapPresentation {
  if (!isRecord(v) || !isString(v.id) || !isString(v.name) || !isString(v.description) || !Array.isArray(v.scenery)) return false;
  return v.scenery.every(s => {
    if (!isRecord(s)) return false;
    if (s.kind === 'rail') return isVec2Array(s.points) && s.points.length >= 2;
    if (s.kind === 'road') return isVec2Array(s.points) && s.points.length >= 2 && isNumber(s.width) && s.width > 0;
    if (s.kind === 'train') {
      return isVec2Array(s.points) && s.points.length >= 2 && isString(s.timerId) && s.timerId.length > 0
        && isNumber(s.firstSeconds) && s.firstSeconds >= 0 && isNumber(s.everySeconds) && s.everySeconds > 0
        && isNumber(s.travelSeconds) && s.travelSeconds > 0 && Number.isInteger(s.count) && (s.count as number) >= 1
        && (s.dwellSeconds === undefined || (isNumber(s.dwellSeconds) && s.dwellSeconds >= 0))
        && (s.vehicle === undefined || s.vehicle === 'boat');
    }
    if (!isVec2(s.pos)) return false;
    if (s.kind === 'label') return isString(s.text);
    if (s.kind === 'bridge' && ((s.angle !== undefined && !isNumber(s.angle))
      || (s.closedBy !== undefined && (!isString(s.closedBy) || s.closedBy.length === 0)))) return false;
    return ['floor', 'paving', 'platform', 'bridge', 'cottage'].includes(String(s.kind))
      && isNumber(s.width) && s.width > 0 && isNumber(s.height) && s.height > 0;
  });
}
