/**
 * Shared match construction — the one place a `Simulation` is built from a
 * `MatchDefinition`. Both the browser composition root (`main.ts`) and the
 * headless replay/arena engines call this, so a match and its replay build a
 * bit-identical sim from the same definition. DOM-free (core types only), so the
 * replay path never pulls in the browser.
 *
 * Two build paths, chosen by whether the definition carries a `map`:
 * - **map present** (a mode/lobby-minted definition): the sim is built from the
 *   map's entities and each army is mustered at its side's spawn zone.
 * - **map absent** (today's default 1v1): the map derives from `seed` via the
 *   legacy `generateLayout`, exactly as the game plays today.
 */

import {
  capturePointsOf,
  createDot,
  flagsOf,
  generateLayout,
  obstaclesOf,
  payloadsOf,
  regionsOf,
  reinforcementPoolFor,
  Simulation,
  spawnZonesOf,
  unitsOf,
  WILD_DOT_MAX_HP,
} from '../core/index';
import type {
  MapData,
  MatchDefinition,
  MatchEndResolver,
  MatchFog,
  Participant,
  SideId,
  SpawnZone,
  Tuning,
  Vec2,
} from '../core/index';
import { getMode, hasMode, missionMode } from '../modes/index';
import { isProceduralMap, proceduralScale } from '../core/procedural/generate';

/** The mode id campaign missions carry. */
const MISSION_MODE_ID = missionMode.id;

/**
 * Whether a definition plays by classic combat: a campaign mission does until it opts
 * in to manoeuvre combat (`Tuning.manoeuvre`) once retuned; everything else never does.
 */
function classicCombatFor(def: MatchDefinition): boolean {
  return def.modeId === MISSION_MODE_ID && def.tuning.manoeuvre !== true;
}

/** A participant's starting army size: its side's `sideForces` override, else the global one. */
function armySizeFor(tuning: Tuning, side: SideId): number {
  return tuning.sideForces?.[side]?.armySize ?? tuning.armySize;
}

/**
 * The sim's reinforcement-pool option: `Infinity` with unlimited reinforcements, the
 * global number when no side overrides it (the symmetric path every existing definition
 * takes), else a per-side record.
 */
function reinforcementPoolOf(tuning: Tuning, sides: readonly SideId[]): number | Record<SideId, number> {
  if (tuning.unlimitedReinforcements === true) return Infinity;
  const forces = tuning.sideForces;
  if (forces === undefined) return tuning.reinforcementPool;
  return Object.fromEntries(
    sides.map((side) => [side, reinforcementPoolFor(tuning, side)]),
  );
}

/**
 * Whether a participant's army sets off for the middle at the start. An AI's does (until
 * its first plan); a human's waits on watch for its first order, in a skirmish and in a
 * campaign mission alike.
 */
function marchesAtStart(participant: Participant): boolean {
  return participant.kind === 'ai';
}

/**
 * How near (world units) a foe must come to a waiting army's soldier for him to go after
 * the foe: enough to cover the base point beside the muster, so an army left without
 * orders still fights whoever comes to take it. His first order ends the watch.
 */
export const WAITING_ARMY_WATCH = 24;

/** The sides whose reinforcements walk up to rejoin their army: a human's, outside campaign missions. */
function rallySidesOf(def: MatchDefinition): SideId[] {
  if (def.modeId === MISSION_MODE_ID) return [];
  return [...new Set(def.participants.filter((p) => p.kind === 'human').map((p) => p.side))];
}

/** Seed one participant's army as a compact grid around a base point, ordered to MID (or left waiting on watch, see `marchesAtStart`). */
function spawnArmy(
  sim: Simulation,
  id: { next: number },
  participant: Participant,
  center: Vec2,
  mid: Vec2 | null,
  tuning: Tuning,
): void {
  const armySize = armySizeFor(tuning, participant.side);
  const perRow = Math.ceil(Math.sqrt(armySize));
  for (let i = 0; i < armySize; i++) {
    const col = i % perRow;
    const row = Math.floor(i / perRow);
    const pos = {
      x: center.x + (col - (perRow - 1) / 2) * tuning.startSpacing,
      y: center.y + (row - (perRow - 1) / 2) * tuning.startSpacing,
    };
    const dot = createDot({ id: id.next++, side: participant.side, owner: participant.id, pos, target: mid });
    if (mid === null) dot.watching = { reach: tuning.waitingArmyWatch ?? WAITING_ARMY_WATCH, post: { ...pos }, following: false, untilOrdered: true };
    sim.addDot(dot);
  }
}

/**
 * Seed each participant's army into the simulation, so both peers start
 * bit-identical. For the linear-cp layout the two sides muster at the two base
 * ends of the lane (first side → point 0, second side → point 4); each dot is
 * stamped with its participant's side (combat/capture) and id (order control).
 * Participants are seeded in definition order so the dot id assignment is stable.
 */
function seedArmies(
  sim: Simulation,
  points: readonly { pos: Vec2 }[],
  def: MatchDefinition,
  tuning: Tuning,
): void {
  const mid = points[2]!.pos;
  const base: Record<SideId, Vec2> = {};
  base[def.sides[0]!.id] = points[0]!.pos;
  base[def.sides[1]!.id] = points[4]!.pos;
  const id = { next: 1 };
  for (const participant of def.participants) {
    spawnArmy(sim, id, participant, base[participant.side]!, marchesAtStart(participant) ? mid : null, tuning);
  }
}

/** Order spawn zones of one side: by ascending `slot` (absent last), then by id. */
function byZoneOrder(a: SpawnZone, b: SpawnZone): number {
  const sa = a.slot ?? Number.POSITIVE_INFINITY;
  const sb = b.slot ?? Number.POSITIVE_INFINITY;
  if (sa !== sb) return sa - sb;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Seed each participant's army at its side's spawn zone (spec §1.3). A side's
 * participants fill its spawn zones in `slot`/id order, falling back to the side's
 * single zone when it has fewer zones than participants; every army is ordered
 * toward the map center. Participants are seeded in definition order so the dot id
 * assignment is stable across peers.
 */
function seedArmiesFromMap(
  sim: Simulation,
  map: MapData,
  def: MatchDefinition,
  tuning: Tuning,
  id: { next: number },
): void {
  const mid = { x: map.bounds.width / 2, y: map.bounds.height / 2 };
  const zones = spawnZonesOf(map);
  const seededPerSide: Record<SideId, number> = {};
  for (const participant of def.participants) {
    const sideZones = zones.filter((z) => z.side === participant.side).sort(byZoneOrder);
    const i = seededPerSide[participant.side] ?? 0;
    seededPerSide[participant.side] = i + 1;
    const zone = sideZones.length > 0 ? sideZones[i % sideZones.length]! : undefined;
    const center = def.ruleset?.assault ? sim.getSpawn(participant.side) : zone ? zone.pos : mid;
    spawnArmy(sim, id, participant, center, marchesAtStart(participant) && !def.ruleset?.assault?.roleSpawns ? mid : null, tuning);
  }
}

/**
 * Seed each authored `unit` entity as a single dot tagged with the entity's id (so
 * mission rules can reference it), after the armies so unit ids follow the army
 * ids (leaving army seeding — and every golden replay — byte-for-byte unchanged).
 * A unit's authored `path` becomes its route (first point is the initial
 * `target`, the rest are onward waypoints); a `unit` with no path holds its position.
 * `owner` defaults to `side`, so a unit whose authored `owner` is a non-player
 * controller cannot be commanded by the player (a scripted unit). A `guard` unit
 * guards its start position and takes no orders at all. A `watch` unit keeps watch
 * from its start position (or along its path).
 */
function seedUnitsFromMap(sim: Simulation, map: MapData, def: MatchDefinition, id: { next: number }): void {
  const humanOwners = new Set(def.participants.filter(p => p.kind === 'human').map(p => p.id));
  for (const u of unitsOf(map)) {
    const path = u.path ?? [];
    const waitingWatch = def.tuning.authoredWaitingWatch === true && humanOwners.has(u.owner ?? u.side) &&
      u.role === 'combatant' && u.wild !== true && path.length === 0 && u.watch === undefined && u.guard === undefined;
    sim.addDot(
      createDot({
        id: id.next++,
        side: u.side,
        owner: u.owner ?? u.side,
        role: u.wild === true ? 'civilian' : u.role,
        entityId: u.id,
        wild: u.wild === true,
        maxHp: u.hp ?? (u.wild === true ? WILD_DOT_MAX_HP : undefined),
        guard: u.guard === undefined ? undefined : { post: u.pos, radius: u.guard },
        wounded: u.wounded === true,
        shield: u.shield,
        watch: u.watch,
        ...(waitingWatch ? { watching: { reach: def.tuning.waitingArmyWatch ?? WAITING_ARMY_WATCH, post: { ...u.pos }, following: false, untilOrdered: true } } : {}),
        speed: u.speed,
        ...(u.follow === true ? { follow: 'escort' as const } : {}),
        pos: u.pos,
        target: path.length > 0 ? path[0] : null,
        waypoints: path.length > 1 ? path.slice(1) : undefined,
      }),
    );
  }
}

/**
 * The mode's coded end-resolver for a definition (spec §1.6), resolved from the
 * serialized `modeId`, or `undefined` when the mode ships none. This is the seam that
 * keeps the sim (core) free of any mode dependency: the app wires the hook in, and
 * because every launch route (solo, online, replay, arena) rebuilds through
 * `createMatchSimulation`, replays reproduce the hook without their own registry call.
 */
function endResolverFor(def: MatchDefinition): MatchEndResolver | undefined {
  return hasMode(def.modeId) ? getMode(def.modeId).hooks?.resolveEnd : undefined;
}

/** Build the sim from a definition's explicit `map` (a mode/lobby-minted match). */
function simFromMap(
  def: MatchDefinition,
  map: MapData,
): { sim: Simulation; world: { width: number; height: number } } {
  const world = { width: map.bounds.width, height: map.bounds.height };
  const tuning = def.tuning;
  const spawns = spawnZonesOf(map);
  const spawnFor = (side: SideId): Vec2 | undefined => spawns.find((z) => z.side === side)?.pos;
  const sim = new Simulation({
    sides: def.sides.map((s) => s.id),
    capturePoints: capturePointsOf(map),
    obstacles: obstaclesOf(map),
    scenery: map.presentation?.scenery,
    payloads: payloadsOf(map),
    flags: flagsOf(map),
    regions: regionsOf(map),
    world,
    marchScale: proceduralScale(map),
    // Explicit anchors so capture-less maps (escort/ctf) muster reinforcements at
    // the bases; with capture points the ownership pass drives the anchors instead.
    spawnA: spawnFor('A'),
    spawnB: spawnFor('B'),
    reinforcementPool: reinforcementPoolOf(tuning, def.sides.map((s) => s.id)),
    respawnDelay: tuning.respawnDelay,
    ...(tuning.arrivals === true ? { respawnArrivals: true } : {}),
    ...(tuning.maxSpeed === undefined ? {} : { maxSpeed: tuning.maxSpeed }),
    ...(tuning.woundedPace === undefined ? {} : { woundedPace: tuning.woundedPace }),
    ...(tuning.targetedEscortPace === undefined ? {} : { targetedEscortPace: tuning.targetedEscortPace }),
    ...(tuning.attackDamagePerSecond === undefined ? {} : { attackDamagePerSecond: tuning.attackDamagePerSecond }),
    ...(tuning.regenPerSecond === undefined ? {} : { regenPerSecond: tuning.regenPerSecond }),
    ...(tuning.regenDelay === undefined ? {} : { regenDelay: tuning.regenDelay }),
    captureRate: tuning.captureRate,
    ...(tuning.captureCrowd === undefined ? {} : { captureCrowd: tuning.captureCrowd }),
    ...(tuning.respawnPerPoint === undefined ? {} : { respawnPerPoint: tuning.respawnPerPoint }),
    rallySides: rallySidesOf(def),
    ...(tuning.guardAlert === undefined ? {} : { guardAlert: tuning.guardAlert }),
    ...(tuning.guardCounter === undefined ? {} : { guardCounter: tuning.guardCounter }),
    ...(tuning.villages === undefined ? {} : { villages: tuning.villages }),
    classicCombat: classicCombatFor(def),
    timeLimit: tuning.timeLimit,
    ruleset: def.ruleset,
    endResolver: endResolverFor(def),
    ...(matchFog(def) === 'hidden' ? { hiddenMap: true as const } : {}),
  });
  const id = { next: 1 };
  seedArmiesFromMap(sim, map, def, tuning, id);
  seedUnitsFromMap(sim, map, def, id);
  return { sim, world };
}

/**
 * A match's fog: its definition's `fog` when set, else `hidden` on a procedural map and
 * `known` on a fixed one (and on the legacy map-less path).
 */
export function matchFog(def: Pick<MatchDefinition, 'fog' | 'map'>): MatchFog {
  return def.fog ?? (isProceduralMap(def.map) ? 'hidden' : 'known');
}

/**
 * Build a fresh, ready-to-run simulation from a `MatchDefinition`. When the
 * definition carries a `map` the sim is built from those entities and armies
 * muster at the map's spawn zones; otherwise the layout derives from its `seed`
 * (the legacy 1v1 path). The seed/map chooses only the terrain; the match is
 * deterministic after construction. This is the single build seam every launch
 * route (solo, online, replay, arena) goes through.
 */
export function createMatchSimulation(
  def: MatchDefinition,
): { sim: Simulation; world: { width: number; height: number } } {
  if (def.map !== undefined) return simFromMap(def, def.map);

  const layout = generateLayout({ seed: def.seed });
  const world = { width: layout.width, height: layout.height };
  const tuning = def.tuning;
  const sim = new Simulation({
    sides: def.sides.map((s) => s.id),
    capturePoints: layout.capturePoints,
    obstacles: layout.obstacles,
    world,
    reinforcementPool: reinforcementPoolOf(tuning, def.sides.map((s) => s.id)),
    respawnDelay: tuning.respawnDelay,
    ...(tuning.arrivals === true ? { respawnArrivals: true } : {}),
    ...(tuning.maxSpeed === undefined ? {} : { maxSpeed: tuning.maxSpeed }),
    ...(tuning.woundedPace === undefined ? {} : { woundedPace: tuning.woundedPace }),
    ...(tuning.targetedEscortPace === undefined ? {} : { targetedEscortPace: tuning.targetedEscortPace }),
    ...(tuning.attackDamagePerSecond === undefined ? {} : { attackDamagePerSecond: tuning.attackDamagePerSecond }),
    ...(tuning.regenPerSecond === undefined ? {} : { regenPerSecond: tuning.regenPerSecond }),
    ...(tuning.regenDelay === undefined ? {} : { regenDelay: tuning.regenDelay }),
    captureRate: tuning.captureRate,
    ...(tuning.captureCrowd === undefined ? {} : { captureCrowd: tuning.captureCrowd }),
    classicCombat: classicCombatFor(def),
    ...(tuning.respawnPerPoint === undefined ? {} : { respawnPerPoint: tuning.respawnPerPoint }),
    rallySides: rallySidesOf(def),
    timeLimit: tuning.timeLimit,
    ruleset: def.ruleset,
    endResolver: endResolverFor(def),
  });
  seedArmies(sim, layout.capturePoints, def, tuning);
  return { sim, world };
}
