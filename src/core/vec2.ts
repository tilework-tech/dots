/**
 * 2D vector math for the simulation core.
 *
 * Vectors are plain `{ x, y }` records. Every function is pure and returns a
 * new vector; nothing mutates its arguments. This keeps the core easy to reason
 * about and deterministic.
 */

export interface Vec2 {
  x: number;
  y: number;
}

export function vec(x: number, y: number): Vec2 {
  return { x, y };
}

export function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function sub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function scale(a: Vec2, s: number): Vec2 {
  return { x: a.x * s, y: a.y * s };
}

export function lengthSq(a: Vec2): number {
  return a.x * a.x + a.y * a.y;
}

export function length(a: Vec2): number {
  return Math.sqrt(lengthSq(a));
}

export function distanceSq(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function distance(a: Vec2, b: Vec2): number {
  return Math.sqrt(distanceSq(a, b));
}

/** Unit vector in the same direction; the zero vector maps to itself. */
export function normalize(a: Vec2): Vec2 {
  const len = length(a);
  if (len === 0) return { x: 0, y: 0 };
  return { x: a.x / len, y: a.y / len };
}

/** Clamp a vector's magnitude to `max`, leaving shorter vectors unchanged. */
export function limit(a: Vec2, max: number): Vec2 {
  const lenSq = lengthSq(a);
  if (lenSq <= max * max) return { x: a.x, y: a.y };
  const s = max / Math.sqrt(lenSq);
  return { x: a.x * s, y: a.y * s };
}
