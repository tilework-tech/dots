/**
 * Where an escorted character (a dot with an escort `follower`, e.g. Corran's marshal) walks
 * next: a little way behind the group of its side's soldiers it keeps with. Pure: the
 * simulation threads the route and sets the pace.
 */
import type { Dot } from './dot';
import { ownPace } from './dot';
import { distanceSq } from './vec2';
import type { Vec2 } from './vec2';

/** Standing soldiers within this of one another (world units) stand as one group. */
const LINK = 10;
/** Marching soldiers within this of one another whose route ends lie within {@link BOUND} march as one group. */
const STRIDE = 40;
/** Route ends at most this far apart (world units) are one place: one order's neighbouring slots. */
const BOUND = 6;
/** A group whose nearest man comes within this of a waiting escortee takes it up. */
const PICKUP = 16;
/** Another group takes the escortee over only when its nearest man is this much nearer than its own group's. */
const SWITCH_MARGIN = 8;
/** How far behind its group's rear (world units) the escortee walks. */
const GAP = 3;
/** An escortee lets its group go once the group's nearest man is further than this from it. */
const LEASH = 40;
/** A member counts as marching while further than this from where it is going. */
const MARCHING = 2;
/** Further than this beyond `GAP` behind its group's rear, an escortee walks at its own pace to catch up. */
const CATCH_UP = 6;
/** The share of its group's pace an escortee walks at while among its men or closer than `GAP` behind them. */
const EASE = 0.8;
/** A man moving faster than this (world units a second) is going the way his velocity points. */
const MOVING = 0.5;

/** The escortee's next move: the group it keeps with (by the man nearest it), and where to stand. */
export interface EscortPlan {
  /** The ids of the group it keeps with, or `null` when no group has it. */
  group: number[] | null;
  /**
   * The stops the escortee should walk through, the last where it ends (its own position alone
   * to stand).
   */
  stops: Vec2[];
  /** The pace (share of top speed) to walk at: its group's when it is close behind, else its own. */
  pace: number;
  /** Whether it still holds where it was sent: until a group it keeps with marches off. */
  holding: boolean;
}

/** A dot an escortee may keep with: a living soldier of its owner who takes orders and walks free. */
function leads(d: Dot, escortee: Dot): boolean {
  return d !== escortee && d.owner === escortee.owner && d.hp > 0 && d.role !== 'civilian' && d.follower === undefined &&
    d.wild !== true && d.hunter === undefined && d.scripted !== true && d.guard === undefined;
}

/** Where a man's route ends, or `null` once he stands (arrived, or with nowhere to go). */
function bound(d: Dot): Vec2 | null {
  if (d.arrived || d.target === null) return null;
  return d.waypoints[d.waypoints.length - 1] ?? d.target;
}

/**
 * Whether two men are in one group: both standing within {@link LINK} of each other, or both
 * marching to one place (route ends within {@link BOUND}) within {@link STRIDE} of each other.
 * A man marching off never stays in a group with men who stay, or with men bound elsewhere.
 */
function linked(a: Dot, b: Dot): boolean {
  const p = bound(a);
  const q = bound(b);
  if (p === null && q === null) return distanceSq(a.pos, b.pos) <= LINK * LINK;
  return p !== null && q !== null && distanceSq(p, q) <= BOUND * BOUND && distanceSq(a.pos, b.pos) <= STRIDE * STRIDE;
}

/** The groups of `soldiers` (see {@link linked}), each chained man to man. */
function groupsOf(soldiers: readonly Dot[]): Dot[][] {
  const seen = new Set<Dot>();
  const groups: Dot[][] = [];
  for (const first of soldiers) {
    if (seen.has(first)) continue;
    seen.add(first);
    const group = [first];
    for (let i = 0; i < group.length; i++) {
      for (const d of soldiers) {
        if (!seen.has(d) && linked(group[i]!, d)) {
          seen.add(d);
          group.push(d);
        }
      }
    }
    groups.push(group);
  }
  return groups;
}

/** The group's man nearest `p` and his squared distance. */
function nearestOf(group: readonly Dot[], p: Vec2): { man: Dot; dSq: number } {
  let man = group[0]!;
  let dSq = Infinity;
  for (const d of group) {
    const e = distanceSq(d.pos, p);
    if (e < dSq || (e === dSq && d.id < man.id)) {
      dSq = e;
      man = d;
    }
  }
  return { man, dSq };
}

const centroid = (group: readonly Dot[]): Vec2 => ({
  x: group.reduce((s, d) => s + d.pos.x, 0) / group.length,
  y: group.reduce((s, d) => s + d.pos.y, 0) / group.length,
});

/**
 * The unit direction a group marches in (its marching men's mean direction of travel, by their
 * velocity, else toward their next stop), or `null` once every man of it stands (or they scatter).
 */
function heading(group: readonly Dot[]): Vec2 | null {
  let x = 0;
  let y = 0;
  let marching = 0;
  for (const d of group) {
    if (d.arrived || d.target === null) continue;
    const dx = d.target.x - d.pos.x;
    const dy = d.target.y - d.pos.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len <= MARCHING && d.waypoints.length === 0) continue;
    const speed = Math.sqrt(d.vel.x * d.vel.x + d.vel.y * d.vel.y);
    const [ux, uy] = speed > MOVING ? [d.vel.x / speed, d.vel.y / speed] : len > 0 ? [dx / len, dy / len] : [0, 0];
    x += ux;
    y += uy;
    marching++;
  }
  if (marching === 0) return null;
  const len = Math.sqrt(x * x + y * y);
  return len < marching * 0.3 ? null : { x: x / len, y: y / len };
}

/** The group's men's projections on `dir` from `c`: the rearmost and the foremost. */
function extent(group: readonly Dot[], c: Vec2, dir: Vec2): { rear: number; front: number } {
  const along = group.map((d) => (d.pos.x - c.x) * dir.x + (d.pos.y - c.y) * dir.y);
  return { rear: Math.min(...along), front: Math.max(...along) };
}

/** Where the group is going: the mean of its men's route ends, and how far from it the furthest of them will stand. */
function destination(group: readonly Dot[]): { at: Vec2; spread: number } {
  const ends = group.map((d) => d.waypoints[d.waypoints.length - 1] ?? d.target ?? d.pos);
  const at = { x: ends.reduce((s, p) => s + p.x, 0) / ends.length, y: ends.reduce((s, p) => s + p.y, 0) / ends.length };
  return { at, spread: Math.sqrt(Math.max(...ends.map((p) => distanceSq(p, at)))) };
}

/**
 * Plan an escortee's next move. It keeps with the group holding most of `previous` (the men of
 * the group it kept with; the nearer group on a tie, so when its escort splits it stays with the
 * main body), while that group's nearest man is within {@link LEASH}, unless another group's
 * nearest man is {@link SWITCH_MARGIN} nearer; with none it waits until a group's man comes within
 * {@link PICKUP}, standing where it is, groups of two or more before a lone man. `holding` (where
 * it was sent, or where it started) it stands while its group stands or closes up round it, and
 * goes once the group marches elsewhere. Following a marching group it walks the road of the
 * group's man nearest it to the rear of where the group will stand, about {@link GAP} behind its
 * rearmost man. By a halted group it stands among the men, stepping in to the group's centre
 * when outside them.
 */
export function planEscortFollow(escortee: Dot, dots: readonly Dot[], previous: readonly number[] | null, holding: boolean, woundedPace: number): EscortPlan {
  const own = ownPace(escortee, woundedPace);
  const groups = groupsOf(dots.filter((d) => leads(d, escortee))).map((members) => ({ members, ...nearestOf(members, escortee.pos) }));
  const kept = new Set(previous ?? []);
  const share = (g: (typeof groups)[number]): number => g.members.filter((d) => kept.has(d.id)).length;
  const current = groups
    .filter((g) => g.dSq <= LEASH * LEASH && share(g) > 0)
    .sort((a, b) => share(b) - share(a) || a.dSq - b.dSq || a.man.id - b.man.id)[0];
  const near = groups
    .filter((g) => g.dSq <= PICKUP * PICKUP)
    .sort((a, b) => Number(a.members.length < 2) - Number(b.members.length < 2) || a.dSq - b.dSq || a.man.id - b.man.id);
  const challenger = near.find((g) => g !== current);
  const group = current === undefined
    ? challenger
    : challenger !== undefined && Math.sqrt(challenger.dSq) + SWITCH_MARGIN < Math.sqrt(current.dSq) ? challenger : current;
  if (group === undefined) return { group: null, stops: [{ ...escortee.pos }], pace: own, holding };

  const ids = group.members.map((d) => d.id);
  const dir = heading(group.members);
  if (dir !== null) {
    // On the march it walks the group's road to the rear of where the group will stand, its pace
    // keeping it a little behind the rearmost man: it stands while ahead of the foremost, drops
    // back through the group and while too close behind it, keeps the group's pace behind it,
    // and catches up when far back.
    const c = centroid(group.members);
    const { rear, front } = extent(group.members, c, dir);
    const end = destination(group.members);
    // Holding where it was sent, it stays while the group closes up round it, and goes only when the group marches elsewhere.
    if (holding && distanceSq(end.at, escortee.pos) <= (end.spread + GAP + CATCH_UP) ** 2) return { group: ids, stops: [{ ...escortee.pos }], pace: own, holding };
    const ownAlong = (escortee.pos.x - c.x) * dir.x + (escortee.pos.y - c.y) * dir.y;
    if (ownAlong > front) return { group: ids, stops: [{ ...escortee.pos }], pace: own, holding };
    const behind = rear - ownAlong;
    const spot = { x: end.at.x - dir.x * (end.spread + GAP), y: end.at.y - dir.y * (end.spread + GAP) };
    // The road the man it keeps with still has to walk, so it goes the way the group goes.
    const road = group.man.target === null || group.man.arrived ? [] : [group.man.target, ...group.man.waypoints.slice(0, -1)];
    const groupPace = Math.min(...group.members.map((d) => d.pace ?? ownPace(d, woundedPace)));
    const pace = behind < GAP ? groupPace * EASE : behind <= GAP + CATCH_UP ? groupPace : own;
    return { group: ids, stops: [...road.map((p) => ({ ...p })), spot], pace: Math.min(own, pace), holding: false };
  }
  // By a halted group it stands where it was sent, or among the men; from outside it steps in among them.
  if (holding) return { group: ids, stops: [{ ...escortee.pos }], pace: own, holding };
  const c = centroid(group.members);
  const spread = Math.sqrt(Math.max(...group.members.map((d) => distanceSq(d.pos, c))));
  if (distanceSq(escortee.pos, c) <= spread * spread) return { group: ids, stops: [{ ...escortee.pos }], pace: own, holding };
  return { group: ids, stops: [c], pace: own, holding: false };
}
