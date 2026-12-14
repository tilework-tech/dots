/**
 * Viewports and the visible-sheet helper shared by the framing tests. `inset` is the left
 * column's right edge in CSS px, measured from the live menu (the campaign column is the
 * same `.menu-column`): re-measure in a browser when `menu.css` changes the column width
 * (`width: clamp(280px, 33vw, 440px)` plus padding at the time of writing).
 */
import { fitShot } from './shots';
import type { Shot } from './shots';

export const PROFILES = [
  { name: 'desktop', width: 1280, height: 800, inset: 423 },
  { name: 'wide', width: 1440, height: 900, inset: 440 },
  { name: 'phone', width: 844, height: 390, inset: 321 },
  { name: 'small phone', width: 667, height: 375, inset: 254 },
] as const;
export type Profile = (typeof PROFILES)[number];
export type Rect = { x: number; y: number; width: number; height: number };

/** The sheet area visible right of the column for `shot`. */
export function visible(shot: Shot, p: Profile): Rect {
  const { s, tx, ty } = fitShot(shot, p.width, p.height, p.inset);
  return { x: (p.inset - tx) / s, y: -ty / s, width: (p.width - p.inset) / s, height: p.height / s };
}

export const inside = (r: Rect, v: Rect): boolean =>
  r.x >= v.x && r.y >= v.y && r.x + r.width <= v.x + v.width && r.y + r.height <= v.y + v.height;
