/**
 * The key of a spatial-hash cell `(cx, cy)` as one number, so building and probing a
 * grid allocates no strings. Distinct for every cell with |cy| < 2^21, far beyond any
 * map, including dots off its edge.
 */
export function cellKey(cx: number, cy: number): number {
  return cx * 4_194_304 + cy;
}
