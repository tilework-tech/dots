/**
 * Nearest-first grab: a held press takes the N units
 * closest to the press, N growing smoothly and ever faster the longer the hold, with no pauses.
 * The units are ranked once, at the press, so the selection only ever grows and never swaps one
 * man for another as they move.
 */

import type { Dot } from '../core/dot';
import type { ParticipantId } from '../core/matchdef';
import type { Vec2 } from '../core/vec2';
import { companyOf, unitFollower } from './hit-unit';
import { grabbable } from './order';

/** The indicator's tick counts below "all": markers on the gauge only; the hold does not pause at them. */
export const NEAREST_TICKS: readonly number[] = [2, 6, 12, 18, 24];

/** How the held count grows. */
export interface GrowthCurve {
  /** Units taken when the indicator appears. */
  start: number;
  /** Seconds for the count to double (a constant doubling time accelerates in units per second). */
  doubling: number;
}

/** The shipped curve: two men when armed, doubling every 0.2 s, without a pause, until all are taken. */
export const NEAREST_CURVE: GrowthCurve = { start: 2, doubling: 0.2 };

/**
 * How ranked units join:
 * - `unit`: strictly nearest first.
 * - `company`: nearest first, but a company once begun is finished before the next starts.
 */
export type NearestMode = 'unit' | 'company';

/** The units a hold can take, nearest first, and where each company starts in that order. */
export interface NearestRanking {
  ids: number[];
  /** Index into `ids` where the run passes into another company, ascending (starts with 0 when non-empty). */
  starts: number[];
}

/**
 * Rank the owner's units that would take a move order by distance from `press`. Like every area
 * grab, a press that does not start on a civilian (the closest grabbable unit within `reach`)
 * ranks only soldiers; one that does ranks everyone. A side with no soldiers ranks its civilians.
 */
export function rankNearest(dots: readonly Dot[], owner: ParticipantId, press: Vec2, reach: number, mode: NearestMode): NearestRanking {
  const own = dots.filter((dot) => grabbable(dot, owner));
  const follower = unitFollower(() => own, owner);
  const pressedId = follower.nearest(press, reach);
  const onCivilian = own.some((dot) => dot.id === pressedId && dot.role === 'civilian');
  const soldiers = own.filter((dot) => dot.role !== 'civilian');
  const pool = onCivilian || soldiers.length === 0 ? own : soldiers;
  const away = (dot: Dot) => Math.hypot(dot.pos.x - press.x, dot.pos.y - press.y);
  const byDistance = [...pool].sort((a, b) => away(a) - away(b) || a.id - b.id);
  const companyIds = (id: number) => new Set(companyOf(dots, owner, [id])?.ids ?? [id]);
  const ids: number[] = [];
  const starts: number[] = [];
  if (mode === 'unit') {
    let current: Set<number> | null = null;
    byDistance.forEach((dot, i) => {
      ids.push(dot.id);
      if (current?.has(dot.id)) return;
      current = companyIds(dot.id);
      starts.push(i);
    });
    return { ids, starts };
  }
  const placed = new Set<number>();
  for (const dot of byDistance) {
    if (placed.has(dot.id)) continue;
    const company = companyIds(dot.id);
    starts.push(ids.length);
    for (const member of byDistance) {
      if (placed.has(member.id) || !company.has(member.id)) continue;
      placed.add(member.id);
      ids.push(member.id);
    }
  }
  return { ids, starts };
}

/** How many ranked units a hold of `held` seconds takes. */
export function nearestCount(ranking: NearestRanking, held: number, curve: GrowthCurve = NEAREST_CURVE): number {
  const total = ranking.ids.length;
  if (total === 0) return 0;
  const grown = Math.floor(curve.start * Math.pow(2, Math.max(0, held) / curve.doubling) + 1e-9);
  return Math.min(total, Math.max(1, grown));
}

/** The ids a hold of `held` seconds takes, nearest first. */
export function nearestHeld(ranking: NearestRanking, held: number, curve: GrowthCurve = NEAREST_CURVE): number[] {
  return ranking.ids.slice(0, nearestCount(ranking, held, curve));
}
