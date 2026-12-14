/**
 * Thumb offset for touch: a finger drawing a route covers the very point
 * it is placing, so on touch the active point is drawn a little way off the finger —
 * above it, or sideways near the top edge where there is no room above — and a loupe
 * beside it magnifies the ground there. Mouse and pen input are left exactly where the
 * pointer is. Pure screen-space geometry in CSS pixels; the app feeds the result to the
 * gesture as a sample's `aim`, through the same screen→world projection as the finger.
 */

import type { Vec2 } from '../core/vec2';

/** How far (CSS px) the active point sits from a finger. */
export const THUMB_OFFSET_PX = 40;
/** Within this distance (CSS px) of the top edge the point is fully sideways; within `EDGE_PX + TURN_PX` it is turning. */
const EDGE_PX = 70;
const TURN_PX = 40;

/**
 * Which way the point turns near the top edge for a drag beginning at `start`: left
 * (toward the middle for a right thumb), or right when it begins in the top-left corner.
 * Decided once per drag so the point never jumps across the finger mid-stroke.
 */
export function thumbSide(start: Vec2, viewport: { width: number; height: number }): 1 | -1 {
  return start.x < Math.min(EDGE_PX, viewport.width / 2) ? 1 : -1;
}

/**
 * Where a pointer at `finger` really points: touch input is offset by
 * {@link THUMB_OFFSET_PX}, turning toward `side` near the top edge; mouse and pen are
 * not offset. The offset is full from the first move: the gesture shifts the whole
 * stroke by it, start included, so it neither jumps nor bends the route.
 */
export function activePoint(
  finger: Vec2,
  viewport: { width: number; height: number },
  pointerType: string,
  side: 1 | -1 = thumbSide(finger, viewport),
): Vec2 {
  if (pointerType !== 'touch') return { x: finger.x, y: finger.y };
  const reach = THUMB_OFFSET_PX;
  const up = Math.min(1, Math.max(0, (finger.y - EDGE_PX) / TURN_PX));
  if (up >= 1) return { x: finger.x, y: finger.y - reach };
  if (up <= 0) return { x: finger.x + side * reach, y: finger.y };
  const angle = (up * Math.PI) / 2;
  return { x: finger.x + side * Math.cos(angle) * reach, y: finger.y - Math.sin(angle) * reach };
}

/** The loupe's radius (CSS px) and how many times it magnifies. */
export const LOUPE_RADIUS_PX = 48;
export const LOUPE_ZOOM = 2;
/** A fingertip's reach (CSS px): the loupe keeps this clear round the finger. */
const FINGER_PX = 22;
/** Gap (CSS px) between the active point and the loupe's rim. */
const GAP_PX = 24;

/**
 * Where to centre a loupe of `radius` showing `active`: beside it on the side away from
 * the finger (left when the finger is straight below), else the other side, else above
 * or below — always fully on screen, never over the finger or the point it shows.
 */
export function loupePlacement(active: Vec2, finger: Vec2, viewport: { width: number; height: number }, radius = LOUPE_RADIUS_PX): Vec2 {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const fits = (c: Vec2) =>
    c.x - radius >= 0 && c.x + radius <= viewport.width && c.y - radius >= 0 && c.y + radius <= viewport.height &&
    Math.hypot(c.x - finger.x, c.y - finger.y) >= radius + FINGER_PX && Math.hypot(c.x - active.x, c.y - active.y) > radius;
  const away = active.x - finger.x > 0.5 ? 1 : -1;
  const y = clamp(active.y, radius, viewport.height - radius);
  // Beside (away from the finger, then the other side), then above, below and the diagonals, stepping further out.
  const directions: Vec2[] = [
    { x: away, y: 0 }, { x: -away, y: 0 }, { x: 0, y: -1 }, { x: 0, y: 1 },
    { x: away * Math.SQRT1_2, y: -Math.SQRT1_2 }, { x: -away * Math.SQRT1_2, y: -Math.SQRT1_2 },
    { x: away * Math.SQRT1_2, y: Math.SQRT1_2 }, { x: -away * Math.SQRT1_2, y: Math.SQRT1_2 },
  ];
  const candidates: Vec2[] = [];
  for (const step of [0, 30, 60]) {
    for (const d of directions) {
      const at = { x: active.x + d.x * (radius + GAP_PX + step), y: active.y + d.y * (radius + GAP_PX + step) };
      // Beside the point the loupe may slide up or down to stay on screen.
      candidates.push(d.y === 0 ? { x: at.x, y } : at);
    }
  }
  return candidates.find(fits) ?? { x: clamp(candidates[0]!.x, radius, viewport.width - radius), y };
}
