/**
 * Dots walking a road on the table's paper: a column of `count` dots, `spacing` apart,
 * marching at `speed` along a polyline and starting again from its beginning once the
 * whole column has walked off the far end. Pure, in whatever units the path uses.
 */

export type PathPoint = readonly [number, number];

export interface Column {
  count: number;
  spacing: number;
  /** Units per second. */
  speed: number;
}

export function pathLength(path: readonly PathPoint[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]);
  return total;
}

/** The point `distance` along the path (clamped to its ends). */
export function pointAlong(path: readonly PathPoint[], distance: number): { x: number; y: number } {
  let left = Math.max(0, distance);
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]!;
    const [bx, by] = path[i]!;
    const len = Math.hypot(bx - ax, by - ay);
    if (left <= len && len > 0) return { x: ax + ((bx - ax) * left) / len, y: ay + ((by - ay) * left) / len };
    left -= len;
  }
  const [x, y] = path[path.length - 1]!;
  return { x, y };
}

/** The column's dots on the road at `seconds`, leader first. */
export function marchAlong(path: readonly PathPoint[], column: Column, seconds: number): { x: number; y: number }[] {
  const length = pathLength(path);
  const cycle = length + column.count * column.spacing;
  const lead = (column.speed * seconds) % cycle;
  const dots: { x: number; y: number }[] = [];
  for (let i = 0; i < column.count; i++) {
    const at = lead - i * column.spacing;
    if (at >= 0 && at <= length) dots.push(pointAlong(path, at));
  }
  return dots;
}
