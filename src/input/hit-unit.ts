import type { Dot } from '../core/dot';
import type { ParticipantId } from '../core/matchdef';
import type { Vec2 } from '../core/vec2';
import { grabbable } from './order';

/** Closest living unit under the pointer that a move order would take; id breaks overlap ties. */
export function hitOwnedUnit(dots: readonly Dot[], owner: ParticipantId, point: Vec2, tolerance = 0): { id: number; radius: number } | undefined {
  let hit: Dot | undefined;
  let bestDistance = Infinity;
  for (const dot of dots) {
    if (!grabbable(dot, owner)) continue;
    const distance = Math.hypot(dot.pos.x - point.x, dot.pos.y - point.y);
    if (distance > dot.radius + tolerance) continue;
    if (distance < bestDistance || (distance === bestDistance && hit && dot.id < hit.id)) {
      hit = dot;
      bestDistance = distance;
    }
  }
  return hit ? { id: hit.id, radius: hit.radius } : undefined;
}

/**
 * The player's own living units within `reach` of a press (edge to point) that will not
 * take a move order — a scripted march or an entrenched guard — so the app can say so
 * instead of silently grabbing nothing. Wild animals are not counted: they were never
 * the player's to order.
 */
export function lockedUnitsAt(dots: readonly Dot[], owner: ParticipantId, point: Vec2, reach: number): Dot[] {
  return unorderableUnits(dots, owner).filter((dot) => Math.hypot(dot.pos.x - point.x, dot.pos.y - point.y) <= dot.radius + reach);
}

/** The player's own living units that will not take a move order (scripted marches, entrenched guards); never wild animals. */
export function unorderableUnits(dots: readonly Dot[], owner: ParticipantId): Dot[] {
  return dots.filter((dot) => dot.owner === owner && dot.hp > 0 && dot.wild !== true && !grabbable(dot, owner));
}

/**
 * Centre-to-centre distance within which two of a side's units stand in one company.
 * Missions field companies as blocks about 4 units apart and keep separate companies
 * at least 7 apart, so 6 links a block without merging its neighbours.
 */
export const COMPANY_LINK = 6;

/** A company as a selection: its members' ids, centre and enclosing radius. */
export interface Company { center: Vec2; radius: number; ids: number[] }

/** Where a unit's route ends (its last waypoint, else its target), or null when it has none. */
function destination(dot: Dot): Vec2 | null {
  return dot.waypoints[dot.waypoints.length - 1] ?? dot.target;
}

/**
 * How far apart (centre to centre) two units bound for one place may stand and still be one
 * company: a column strung out on the road, or stragglers behind a company that has arrived.
 * Parties sent to one place from across the map stay apart until they close up.
 */
export const COMPANY_STRIDE = 40;

/**
 * Whether two units within {@link COMPANY_STRIDE} of each other are bound for one place:
 * route ends at most {@link COMPANY_LINK} apart. One order sends its dots to neighbouring
 * slots, so this keeps a column strung out on the march, a block scattered by a fight, and
 * its stragglers one company.
 */
function boundTogether(a: Dot, b: Dot): boolean {
  if (Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y) > COMPANY_STRIDE) return false;
  const p = destination(a), q = destination(b);
  return p !== null && q !== null && Math.hypot(p.x - q.x, p.y - q.y) <= COMPANY_LINK;
}

/**
 * The owner's units a move order would take that stand in one company with any of
 * `seeds`: linked through neighbours at most {@link COMPANY_LINK} apart, bound for one
 * place (see {@link boundTogether}), or sharing a sim cohesion group. Returned in `dots` order.
 */
function companiesOf(dots: readonly Dot[], owner: ParticipantId, seeds: readonly Dot[]): Dot[] {
  const pool = dots.filter((dot) => grabbable(dot, owner));
  const taken = new Set<Dot>(seeds);
  const groups = new Set(seeds.map((dot) => dot.cohesionGroupId).filter((g) => g !== undefined));
  const queue = [...seeds];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const a = queue[cursor]!;
    for (const b of pool) {
      if (taken.has(b)) continue;
      const linked = Math.hypot(b.pos.x - a.pos.x, b.pos.y - a.pos.y) <= COMPANY_LINK || boundTogether(a, b) || (b.cohesionGroupId !== undefined && groups.has(b.cohesionGroupId));
      if (!linked) continue;
      taken.add(b);
      if (b.cohesionGroupId !== undefined) groups.add(b.cohesionGroupId);
      queue.push(b);
    }
  }
  return pool.filter((dot) => taken.has(dot));
}

function asCompany(members: readonly Dot[]): Company {
  const center = {
    x: members.reduce((sum, d) => sum + d.pos.x, 0) / members.length,
    y: members.reduce((sum, d) => sum + d.pos.y, 0) / members.length,
  };
  const radius = Math.max(...members.map((d) => Math.hypot(d.pos.x - center.x, d.pos.y - center.y) + d.radius));
  return { center, radius, ids: members.map((d) => d.id) };
}

/** Every company with a unit a ring would grab (centre within it), as one selection; null when the ring holds no one. */
export function companiesInRing(dots: readonly Dot[], owner: ParticipantId, center: Vec2, radius: number): Company | null {
  const seeds = dots.filter((dot) => grabbable(dot, owner) && Math.hypot(dot.pos.x - center.x, dot.pos.y - center.y) <= radius);
  return seeds.length === 0 ? null : asCompany(companiesOf(dots, owner, seeds));
}

/**
 * The company (see {@link companiesInRing}) of the closest unit a move order would take
 * within `reach` of `point` (edge to point); or null, also when `point` is on one of the
 * owner's units that take no orders.
 */
export function nearestGroup(dots: readonly Dot[], owner: ParticipantId, point: Vec2, reach: number): Company | null {
  // A press on a unit that takes no orders was aimed at it, not a near miss of its neighbours.
  if (lockedUnitsAt(dots, owner, point, 1).length > 0) return null;
  let best: Dot | null = null;
  let bestDistance = Infinity;
  for (const dot of dots) {
    if (!grabbable(dot, owner)) continue;
    const distance = Math.hypot(dot.pos.x - point.x, dot.pos.y - point.y) - dot.radius;
    if (distance <= reach && (distance < bestDistance || (distance === bestDistance && best && dot.id < best.id))) {
      best = dot;
      bestDistance = distance;
    }
  }
  return best === null ? null : asCompany(companiesOf(dots, owner, [best]));
}

/** The whole company (see {@link companiesInRing}) the given units stand in, or null when none of them is one a move order would take. */
export function companyOf(dots: readonly Dot[], owner: ParticipantId, ids: readonly number[]): Company | null {
  const wanted = new Set(ids);
  const seeds = dots.filter((dot) => wanted.has(dot.id) && grabbable(dot, owner));
  return seeds.length === 0 ? null : asCompany(companiesOf(dots, owner, seeds));
}

/** Finds the unit a press is on and where it has since moved, so a held ring can ride with it. */
export interface UnitFollower {
  /** The closest unit a move order would take within `reach` of `point` (edge to point), or null. */
  nearest(point: Vec2, reach: number): number | null;
  /** Where unit `id` stands now, or null once it cannot take orders. */
  position(id: number): Vec2 | null;
}

/** A {@link UnitFollower} over the owner's units; `dots` is read afresh on every call. */
export function unitFollower(dots: () => readonly Dot[], owner: ParticipantId): UnitFollower {
  return {
    nearest(point, reach) {
      let best: Dot | null = null;
      let bestDistance = Infinity;
      for (const dot of dots()) {
        if (!grabbable(dot, owner)) continue;
        const distance = Math.hypot(dot.pos.x - point.x, dot.pos.y - point.y) - dot.radius;
        if (distance <= reach && (distance < bestDistance || (distance === bestDistance && best && dot.id < best.id))) {
          best = dot;
          bestDistance = distance;
        }
      }
      return best === null ? null : best.id;
    },
    position(id) {
      const dot = dots().find((d) => d.id === id && grabbable(d, owner));
      return dot === undefined ? null : { x: dot.pos.x, y: dot.pos.y };
    },
  };
}

/** What an area grab keeps of the dots it caught: see {@link areaGrab}. */
export interface AreaGrab {
  /** A ring's own catch: its soldiers, or its civilians when it caught no soldier. */
  ids(caught: readonly number[]): number[];
  /**
   * A company the grab expanded to from `aimed` (the ring's own catch, or the unit a near miss
   * snapped to): its soldiers when `aimed` holds a soldier, else only its civilians.
   */
  company(caught: Company | null, aimed: readonly number[]): Company | null;
}

/**
 * Area grabs (a ring, a full ring's companies, a near-miss snap) take soldiers, not the
 * civilians and escortees standing among them, unless the press starts on a civilian (the
 * closest unit a move order would take within `reach` of `press` is one; then the grab takes
 * everything it caught, escort and all). A grab aimed only at civilians takes only them.
 */
export function areaGrab(dots: readonly Dot[], owner: ParticipantId, press: Vec2, reach: number): AreaGrab {
  const pressed = unitFollower(() => dots, owner).nearest(press, reach);
  const civilian = new Set(dots.filter((dot) => dot.owner === owner && dot.role === 'civilian').map((dot) => dot.id));
  const withCivilians = pressed !== null && civilian.has(pressed);
  /** Of `ids`, the soldiers when `soldiers`, else the civilians. */
  const pick = (ids: readonly number[], soldiers: boolean): number[] => ids.filter((id) => civilian.has(id) !== soldiers);
  const aimsAtSoldier = (ids: readonly number[]): boolean => ids.some((id) => !civilian.has(id));
  return {
    ids: (caught) => (withCivilians ? [...caught] : pick(caught, aimsAtSoldier(caught))),
    company(caught, aimed) {
      if (caught === null || withCivilians) return caught;
      const kept = pick(caught.ids, aimsAtSoldier(aimed));
      if (kept.length === caught.ids.length || kept.length === 0) return caught;
      const wanted = new Set(kept);
      return asCompany(dots.filter((dot) => wanted.has(dot.id)));
    },
  };
}
