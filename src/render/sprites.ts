/**
 * Which cell of a 3 × 3 field-art sprite sheet (trees, boulders, reeds) an obstacle draws,
 * fixed by where it stands, so a stand always looks the same and neighbouring stands rarely
 * match. Sprites are never turned: their light comes from the north-west, like the field's.
 */

import type { Vec2 } from '../core/vec2';

/** Cells in a field-art sprite sheet (3 × 3). */
export const SPRITE_CELLS = 9;

/** A sheet cell (0–8, row by row) from a hash of the position. */
export function spriteCell(pos: Vec2): number {
  // Integer hash of the position at half-unit resolution (maps snap obstacles to halves).
  let h = (Math.round(pos.x * 2) * 73856093) ^ (Math.round(pos.y * 2) * 19349663);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = (h ^ (h >>> 16)) >>> 0;
  return h % SPRITE_CELLS;
}
