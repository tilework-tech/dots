/**
 * Move orders: the plain-data intent the input layer produces and the sim
 * consumes. An order is fully serializable (an owner, a selection, and a
 * world-space `Vec2` path), so a future lockstep net layer can exchange and replay
 * it. Applying an order is the one sanctioned external write to the simulation — it
 * seeds each grabbed dot's `target` and `waypoints` queue (a slot at the drawn
 * destination, threaded round cover); the deterministic `step` walks the dot through it.
 */

import { ownPace } from '../core/dot';
import type { Dot } from '../core/dot';
import type { ParticipantId, SideId } from '../core/matchdef';
import type { Payload } from '../core/payload';
import { distanceSq } from '../core/vec2';
import type { Vec2 } from '../core/vec2';
import type { NavGrid } from '../core/navgrid';
import { threadRoute } from '../core/pathfind';
import { drawnBends } from '../core/stroke';

/**
 * Which dots an order grabs: those within a world-space ring, the whole army, or
 * an explicit set of dot ids (how the AI addresses exact dots, and a human drag
 * that starts on one dot). Every kind converges the grabbed dots onto the
 * destination.
 */
export type Selection =
  | { kind: 'radius'; center: Vec2; radius: number }
  | { kind: 'all' }
  | { kind: 'ids'; ids: number[] };

/** A grab-and-go move order: send a participant's selected dots to the end of a drawn path. */
export interface MoveOrder {
  /** The participant issuing the order; only dots it owns (and not marching a scripted route or guarding a post) are grabbed. */
  owner: ParticipantId;
  selection: Selection;
  /**
   * The drawn stroke, in world space; the last point is the destination the
   * grabbed dots gather at. With two or more points the first is where the stroke
   * began (never walked to, so a two-point path is a straight charge to its end) and
   * the real bends between are walked through in order.
   * A straight charge is a single-point path. Always non-empty — the gesture emits
   * at least the release point.
   */
  path: Vec2[];
}

/**
 * Whether a world-space position falls within a selection. Radius selection is a
 * center-in-ring test by squared distance (inclusive of the boundary, no `sqrt`);
 * a grab-all selection covers everything. An `ids` selection is not spatial — it
 * is resolved by dot id in `applyMoveOrder`, so it selects nothing by position.
 */
export function selects(selection: Selection, pos: Vec2): boolean {
  if (selection.kind === 'radius') {
    return distanceSq(pos, selection.center) <= selection.radius * selection.radius;
  }
  return selection.kind === 'all';
}

/**
 * Center-to-center spacing between destination slots in a formation, in world
 * units — a little over a dot diameter (radius 1) so settled slots don't overlap
 * and soft collision doesn't fight them. A placeholder tuning value.
 */
const FORMATION_SPACING = 2.2;

/**
 * Deterministic destination-slot offsets for `count` grabbed dots: a spiral of
 * integer lattice cells ordered by ring (Chebyshev distance), then by how far each
 * cell lies ahead along `toward` (the group's approach to the destination), then
 * `(y, x)`. Index `0` is the exact drawn point and the rest fan out around it, and a
 * partial outer ring fills on the side facing the destination — so a group presents
 * the same front whichever way it marches, rather than one direction of travel
 * leading with its spare dots and the opposite one trailing them. A lattice cell
 * `accept` turns down (cover, or ground only reached the long way round) is skipped
 * and the spiral goes on, out to `maxRing`; with fewer slots found than dots, the
 * list is shorter than `count`. Uses only lattice integers, multiplies and adds — no
 * `sqrt`/trig — so it is bit-identical across JS engines, which lockstep peers rely on.
 */
function formationOffsets(count: number, toward: Vec2, accept: (o: Vec2, ring: number) => boolean = () => true, maxRing = Infinity): Vec2[] {
  const offsets: Vec2[] = [];
  for (let ring = 0; offsets.length < count && ring <= maxRing; ring++) {
    const cells: { x: number; y: number; ahead: number }[] = [];
    for (let y = -ring; y <= ring; y++) {
      for (let x = -ring; x <= ring; x++) {
        if (Math.max(Math.abs(x), Math.abs(y)) !== ring) continue; // this ring only
        cells.push({ x, y, ahead: x * toward.x + y * toward.y });
      }
    }
    cells.sort((a, b) => b.ahead - a.ahead || a.y - b.y || a.x - b.x);
    for (const c of cells) {
      const o = { x: c.x * FORMATION_SPACING, y: c.y * FORMATION_SPACING };
      if (!accept(o, ring)) continue;
      offsets.push(o);
      if (offsets.length === count) return offsets;
    }
  }
  return offsets;
}

/**
 * How much further than the straight lattice distance a slot may be to walk to from the
 * group's anchor, as a factor plus a few cells: enough to wrap round a tree, not enough to
 * count ground across a wall or river as "beside" the destination.
 */
const SLOT_DETOUR_FACTOR = 1.5;
const SLOT_DETOUR_CELLS = 4;
/** How many rings past a full square formation the spiral may look for open ground. */
const SLOT_EXTRA_RINGS = 6;

/**
 * Where a group gathers and on which slots, round cover. The anchor is the drawn point,
 * or — when that is on ground the group cannot reach (behind a shut gate, over water) —
 * the reachable point nearest it on the ground most of the group stands on. A slot is
 * kept only when its cell is open and reached by walking from the anchor not much further
 * than its lattice distance, so a company sent into a copse wraps round the trees on the
 * near side rather than piling its slots into the same few cells at the trees' edge.
 */
function formationGround(grabbed: readonly Dot[], endpoint: Vec2, toward: Vec2, grid: NavGrid): { anchor: Vec2; offsets: Vec2[] } {
  const counts = new Map<number, number>();
  for (const dot of grabbed) {
    const c = grid.componentAt(dot.pos);
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  let home = -1;
  let most = 0;
  for (const [c, n] of counts) {
    if (c !== -1 && (n > most || (n === most && c < home))) {
      home = c;
      most = n;
    }
  }
  let anchor: Vec2 = endpoint;
  if (home !== -1 && (grid.isBlockedAt(endpoint) || grid.componentAt(endpoint) !== home)) anchor = grid.nearestCellOn(endpoint, home);
  else if (grid.isBlockedAt(endpoint)) anchor = grid.nearestFreeCell(endpoint);
  const n = grabbed.length;
  const maxRing = Math.ceil(Math.sqrt(n) / 2) + SLOT_EXTRA_RINGS;
  const cs = grid.cellSize;
  const steps = grid.stepsWithin(anchor, Math.ceil((SLOT_DETOUR_FACTOR * maxRing * FORMATION_SPACING) / cs) + SLOT_DETOUR_CELLS);
  const accept = (o: Vec2, ring: number): boolean => {
    const p = { x: anchor.x + o.x, y: anchor.y + o.y };
    if (grid.isBlockedAt(p)) return false;
    const c = grid.cellOf(p);
    const reach = (SLOT_DETOUR_FACTOR * ring * FORMATION_SPACING) / cs + SLOT_DETOUR_CELLS;
    const walked = steps.get(c.iy * grid.cols + c.ix, reach);
    return walked !== undefined && walked <= reach;
  };
  const offsets = formationOffsets(n, toward, accept, maxRing);
  // Nowhere near enough open ground (a dot-wide ledge): the rest share the slots found.
  for (let k = 0; offsets.length < n; k++) offsets.push(offsets[k % Math.max(1, offsets.length)] ?? { x: 0, y: 0 });
  return { anchor, offsets };
}

/**
 * Route a grabbed group along an order's path. The path's last point is the
 * destination; with two or more points its first is where the stroke began (the
 * finger's landing, or an AI squad's centre), which is never walked to. Any real
 * bends between them are kept as waypoints, so a stroke drawn round a flank is
 * walked round the flank, while a roughly straight drag is a straight charge.
 *
 * Each dot gathers on its own *slot* (a spread formation offset around the
 * destination) and walks each bend shifted by the same offset, so the group keeps
 * its shape on the way. Slots are handed out front to front: the dot farthest
 * along the direction of travel takes the foremost slot, so no dot has to push
 * through the formation to reach its place. Bends a dot has already drawn level
 * with are skipped. With a nav grid the slots are laid on open ground the group can
 * reach (see {@link formationGround}), and a dot whose slot is on ground it cannot reach
 * remembers where it was sent (`unreached`).
 */
function routeConverge(grabbed: readonly Dot[], path: readonly Vec2[], grid: NavGrid | null): void {
  const endpoint = path[path.length - 1]!;
  const bends = drawnBends(path, []);
  let cx = 0;
  let cy = 0;
  for (const dot of grabbed) {
    cx += dot.pos.x;
    cy += dot.pos.y;
  }
  const n = grabbed.length;
  const toward = n > 0 ? { x: endpoint.x - cx / n, y: endpoint.y - cy / n } : { x: 0, y: 0 };
  const ground = grid === null || n === 0 ? null : formationGround(grabbed, endpoint, toward, grid);
  const anchor = ground?.anchor ?? endpoint;
  const offsets = ground?.offsets ?? formationOffsets(n, toward);
  const slots = offsets
    .map((o, k) => ({ o, k, ahead: o.x * toward.x + o.y * toward.y }))
    .sort((a, b) => b.ahead - a.ahead || a.k - b.k);
  const movers = grabbed
    .map((dot) => ({ dot, ahead: dot.pos.x * toward.x + dot.pos.y * toward.y }))
    .sort((a, b) => b.ahead - a.ahead || a.dot.id - b.dot.id);
  for (let k = 0; k < movers.length; k++) {
    const dot = movers[k]!.dot;
    const { x: ox, y: oy } = slots[k]!.o;
    const slot = { x: anchor.x + ox, y: anchor.y + oy };
    const route = [...bends.map((b) => ({ x: b.x + ox, y: b.y + oy })), slot];
    while (route.length > 1 && distanceSq(dot.pos, route[1]!) <= distanceSq(route[0]!, route[1]!)) route.shift();
    dot.target = route[0]!;
    dot.waypoints = route.slice(1);
    dot.arrived = false; // a fresh route: the dot is moving again, not holding.
    delete dot.unreached;
    if (grid !== null) {
      // Where the dot was really sent, out of any cover it fell in (so it can ever be reached).
      const raw = anchor === endpoint ? slot : { x: endpoint.x + ox, y: endpoint.y + oy };
      const sentTo = grid.isBlockedAt(raw) ? grid.nearestFreeCell(raw) : raw;
      const here = grid.componentAt(dot.pos);
      if (here !== -1 && grid.componentAt(sentTo) !== here) dot.unreached = { to: sentTo, from: sentTo };
    }
  }
}

/**
 * An escorting whole-army order marches at its slowest member's pace, so it stays with a slow
 * wagon or a wounded litter; any other order lets each dot walk at its own pace. A dot
 * already at the slowest pace gets no cap, so an army of one pace moves exactly as before.
 */
function matchPace(grabbed: readonly Dot[], together: boolean, woundedPace?: number): void {
  let slowest = Infinity;
  if (together) for (const dot of grabbed) slowest = Math.min(slowest, ownPace(dot, woundedPace));
  for (const dot of grabbed) {
    if (together && ownPace(dot, woundedPace) > slowest) dot.pace = slowest;
    else delete dot.pace;
  }
}

/** Explicit match settings and live payload positions used only while applying an order. */
export interface EscortPaceContext {
  targetedEscortPace?: true;
  woundedPace?: number;
  payloads?: readonly Pick<Payload, 'side' | 'pos' | 'radius'>[];
}

const CIVILIAN_ESCORT_RADIUS = 8;

function targetsEscort(grabbed: readonly Dot[], endpoint: Vec2, context: EscortPaceContext): boolean {
  if (grabbed.some(dot => dot.role === 'civilian' && ownPace(dot, context.woundedPace) < 1 && distanceSq(endpoint, dot.pos) <= CIVILIAN_ESCORT_RADIUS * CIVILIAN_ESCORT_RADIUS)) return true;
  return context.payloads?.some(payload => grabbed.some(dot => dot.side === payload.side) && distanceSq(endpoint, payload.pos) <= payload.radius * payload.radius) ?? false;
}

/**
 * Rewrite a dot's route so each leg threads the obstacles (see `threadRoute`): a
 * clear leg is kept, a blocked leg is re-planned around cover, a destination
 * inside cover is snapped out, and one on ground the dot cannot reach is replaced by
 * the nearest point it can, so the dot can arrive and come to rest there.
 */
function routeAround(dot: Dot, navGrid: NavGrid): void {
  if (dot.target === null) return;
  const routed = threadRoute(navGrid, dot.pos, [dot.target, ...dot.waypoints], true);
  dot.target = routed[0]!;
  dot.waypoints = routed.slice(1);
  if (dot.unreached !== undefined) dot.unreached.from = routed[routed.length - 1]!;
}

/** Whether `owner` may order this dot: its own, alive, not a wild animal, and not marching a scripted route or guarding a post. */
/** Whether a move order from `owner` can take this dot (living, its own, and neither wild, scripted nor an entrenched guard). */
export function grabbable(dot: Dot, owner: ParticipantId): boolean {
  return dot.owner === owner && dot.hp > 0 && dot.wild !== true && dot.scripted !== true && dot.guard === undefined;
}

/**
 * The ids of the dots a ring would grab for `owner` now, in `dots` order. The
 * gesture takes this when a drag begins, so the dots in the ring at that moment
 * stay selected even if they walk out of it before release.
 */
export function ringIds(dots: readonly Dot[], owner: ParticipantId, center: Vec2, radius: number): number[] {
  const ring: Selection = { kind: 'radius', center, radius };
  return dots.filter((dot) => grabbable(dot, owner) && selects(ring, dot.pos)).map((dot) => dot.id);
}

/**
 * Apply a move order: route every living dot the order's owner controls that the
 * selection covers, and return how many were grabbed. Whatever the selection, the
 * grabbed dots gather onto a spread of slots at the final drawn point. When a
 * `navGrid` is supplied, each dot's route is then threaded around obstacles
 * (straight legs kept, blocked legs re-planned). Every routed point is copied onto the dot so later mutation of the
 * order cannot re-route them, and any prior route (and its `arrived` hold) is replaced.
 * A soldier still waiting for his first order (`watching.untilOrdered`) leaves his watch.
 * Optional match context restricts whole-army pace matching to explicitly targeted escort rings.
 */
export function applyMoveOrder(
  dots: readonly Dot[],
  order: MoveOrder,
  routing: NavGrid | null | ((side: SideId) => NavGrid | null) = null,
  paceContext?: EscortPaceContext,
): number {
  const selection = order.selection;
  const ids = selection.kind === 'ids' ? new Set(selection.ids) : null;
  const grabbed: Dot[] = [];
  for (const dot of dots) {
    if (!grabbable(dot, order.owner)) continue;
    if (ids !== null ? !ids.has(dot.id) : !selects(selection, dot.pos)) continue;
    grabbed.push(dot);
    if (dot.watching?.untilOrdered === true) delete dot.watching;
    if (dot.follower?.escort === true) dot.follower.sent = true;
    else delete dot.follower;
  }

  // A key no dot on the field has yet: one past the highest, the same on every peer.
  let key = 0;
  for (const dot of dots) if (dot.order !== undefined && dot.order > key) key = dot.order;
  key += 1;
  for (const dot of grabbed) dot.order = key;
  const together = selection.kind === 'all' && (paceContext?.targetedEscortPace !== true || targetsEscort(grabbed, order.path[order.path.length - 1]!, paceContext));
  matchPace(grabbed, together, paceContext?.woundedPace);
  // Each side routes over the ground it knows (on a hidden map, cover it has not scouted is open).
  const navGrid = typeof routing === 'function' ? (grabbed.length === 0 ? null : routing(grabbed[0]!.side)) : routing;
  routeConverge(grabbed, order.path, navGrid);
  if (navGrid !== null) {
    for (const dot of grabbed) routeAround(dot, navGrid);
  }
  return grabbed.length;
}
