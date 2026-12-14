/**
 * Where an arriving column comes onto the field (`Ruleset.arrivals`). A wave or a respawn
 * starts beyond the map edge nearest where it is wanted and files in, a few abreast,
 * through a gate just inside that edge. Pure geometry: a function of its inputs only, so
 * arrivals stay bit-identical across lockstep peers and replays.
 */
import type { NavGrid } from './navgrid';
import type { Vec2 } from './vec2';

/** Dots abreast in an arriving column. */
export const ARRIVAL_FILES = 3;
/** How far beyond the edge the column's head starts. */
export const ARRIVAL_OUTSET = 2;
/** How far inside the edge each file's gate lies: its first waypoint on the field. */
const ARRIVAL_INSET = 1.5;

/** A way onto the field: a point on the world's edge, the inward normal there, and the edge's direction. */
export interface EntryLane {
  edge: Vec2;
  inward: Vec2;
  along: Vec2;
}

/**
 * The way onto the field over the edge nearest `toward` (ties in the order left, right,
 * top, bottom). With a nav grid, the lane slides along that edge to the nearest open
 * ground connected to `dest`, so a column never enters across water or a cliff from the
 * place it is going.
 */
export function entryLane(toward: Vec2, world: { width: number; height: number }, grid: NavGrid | null, dest: Vec2): EntryLane {
  const sides: EntryLane[] = [
    { edge: { x: 0, y: toward.y }, inward: { x: 1, y: 0 }, along: { x: 0, y: 1 } },
    { edge: { x: world.width, y: toward.y }, inward: { x: -1, y: 0 }, along: { x: 0, y: 1 } },
    { edge: { x: toward.x, y: 0 }, inward: { x: 0, y: 1 }, along: { x: 1, y: 0 } },
    { edge: { x: toward.x, y: world.height }, inward: { x: 0, y: -1 }, along: { x: 1, y: 0 } },
  ];
  const gaps = [toward.x, world.width - toward.x, toward.y, world.height - toward.y];
  let best = 0;
  for (let i = 1; i < 4; i++) if (gaps[i]! < gaps[best]!) best = i;
  const lane = sides[best]!;
  const edge = {
    x: Math.max(0, Math.min(world.width, lane.edge.x)),
    y: Math.max(0, Math.min(world.height, lane.edge.y)),
  };
  if (grid === null) return { ...lane, edge };
  const goal = grid.isBlockedAt(dest) ? grid.nearestFreeCell(dest) : dest;
  const inside = { x: edge.x + lane.inward.x * ARRIVAL_INSET, y: edge.y + lane.inward.y * ARRIVAL_INSET };
  const open = grid.nearestCellOn(inside, grid.componentAt(goal));
  // Keep the edge; take the open cell's place along it.
  const slid = lane.along.x !== 0 ? { x: open.x, y: edge.y } : { x: edge.x, y: open.y };
  return { ...lane, edge: slid };
}

/**
 * The `index`-th dot of an arriving column: where it starts beyond the edge and the gate
 * just inside it that it walks to first. Ranks of {@link ARRIVAL_FILES} file in one
 * `spacing` behind another.
 */
export function columnPlace(lane: EntryLane, index: number, count: number, spacing: number): { start: Vec2; gate: Vec2 } {
  const files = Math.max(1, Math.min(ARRIVAL_FILES, count));
  const rank = Math.floor(index / files);
  const lateral = ((index % files) - (files - 1) / 2) * spacing;
  const depth = ARRIVAL_OUTSET + rank * spacing;
  const x = lane.edge.x + lane.along.x * lateral;
  const y = lane.edge.y + lane.along.y * lateral;
  return {
    start: { x: x - lane.inward.x * depth, y: y - lane.inward.y * depth },
    gate: { x: x + lane.inward.x * ARRIVAL_INSET, y: y + lane.inward.y * ARRIVAL_INSET },
  };
}
