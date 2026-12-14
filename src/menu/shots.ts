/**
 * Camera framing for the menu's table scene, in sheet units: the paper sheet is the
 * overworld map (1000 × 560, see `campaign/overworld.ts`) with a margin round it, and a
 * shot is the point the camera looks at plus how much of the sheet's width it shows.
 * Pure, so the 3D scene and the flat (no-WebGL) fallback frame the same way.
 */

export interface Shot {
  /** Centre of the frame on the sheet. */
  x: number;
  y: number;
  /** Sheet width visible across the frame. */
  width: number;
}

/** The paper sheet: the map plus a lettered margin; `mapX`/`mapY` is where map (0, 0) sits. */
export const SHEET = Object.freeze({ width: 1100, height: 660, mapX: 50, mapY: 50 });

/** The whole sheet with table round it, beside the menu column. */
export const HOME_SHOT: Shot = Object.freeze({ x: SHEET.width / 2, y: SHEET.height / 2 + 6, width: 1170 });
/** Keep the title and scale inside the intro’s two 7vh bars, with room for camera drift. */
export const FULL_SHOT: Shot = Object.freeze({ x: SHEET.width / 2, y: SHEET.height / 2, width: SHEET.width / 0.84 });

/** A point on the overworld map, in sheet units. */
export function mapToSheet(x: number, y: number): { x: number; y: number } {
  return { x: x + SHEET.mapX, y: y + SHEET.mapY };
}

export interface ShotMove {
  from: Shot;
  to: Shot;
  /** A wider shot the camera passes through on the way (a flight over the map), if any. */
  via?: Shot;
  /** Start time and length, in ms. */
  start: number;
  duration: number;
}

const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** The framing at time `now` during (or before, or after) a move. */
export function shotAt(move: ShotMove, now: number): Shot {
  const raw = move.duration <= 0 ? 1 : (now - move.start) / move.duration;
  const t = easeInOutCubic(Math.min(1, Math.max(0, raw)));
  const { from, to, via } = move;
  if (via) {
    // A quadratic curve whose midpoint is `via`: one continuous flight, no stop at the waypoint.
    const c = (a: number, b: number, v: number): number => 2 * v - (a + b) / 2;
    const q = (a: number, b: number, v: number): number => (1 - t) ** 2 * a + 2 * (1 - t) * t * c(a, b, v) + t ** 2 * b;
    return { x: q(from.x, to.x, via.x), y: q(from.y, to.y, via.y), width: q(from.width, to.width, via.width) };
  }
  return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, width: from.width + (to.width - from.width) * t };
}

/** A change of the table's left inset (the column beside it) over time, in CSS px. */
export interface InsetMove {
  from: number;
  to: number;
  start: number;
  duration: number;
}

/** The inset at `now`, eased like a camera move. */
export function insetAt(move: InsetMove, now: number): number {
  const raw = move.duration <= 0 ? 1 : (now - move.start) / move.duration;
  return move.from + (move.to - move.from) * easeInOutCubic(Math.min(1, Math.max(0, raw)));
}

/** The idle camera's slow breathing: a fraction of a percent of zoom and drift. */
export function breathe(shot: Shot, now: number): Shot {
  const a = (now / 9000) * Math.PI * 2;
  const b = (now / 13_000) * Math.PI * 2;
  return {
    x: shot.x + Math.sin(b) * shot.width * 0.0015,
    y: shot.y + Math.sin(a * 0.7 + 1) * shot.width * 0.002,
    width: shot.width * (1 + Math.sin(a) * 0.004),
  };
}

/**
 * The CSS-pixel transform (screen = t + sheet · s) that frames `shot` centred in the
 * area right of `inset`: the shot's width across that area, or its sheet-shaped frame
 * fitted to the height when the area is relatively short.
 */
export function fitShot(shot: Shot, width: number, height: number, inset: number): { s: number; tx: number; ty: number } {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const region = Math.max(1, w - inset);
  const s = Math.min(region / shot.width, h / (shot.width * (SHEET.height / SHEET.width)));
  return { s, tx: inset + region / 2 - shot.x * s, ty: h / 2 - shot.y * s };
}

/**
 * Which copy of the sheet to show at `needed` device pixels per sheet unit: the smallest
 * whose resolution (`levels`, pixels per unit, largest first) is still at least that, or
 * the full-resolution one when none is.
 */
export function sheetLevel(levels: readonly number[], needed: number): number {
  let pick = 0;
  levels.forEach((scale, i) => { if (scale >= needed) pick = i; });
  return pick;
}
