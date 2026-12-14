/**
 * Pencil marks for the player's own gestures: the grab ring, the drawn route, the drop pin
 * and order marks. Every mark is drawn as graphite on the paper map — a filled stroke whose
 * width follows the pencil's pressure, a faint second "searching" line beside it, ends that
 * overshoot, and hatching for filled areas.
 *
 * The hand wobble comes from smooth noise keyed by a per-mark `seed` and by distance along
 * the stroke, so a mark keeps its exact shape from frame to frame (and as a route grows,
 * the part already drawn never changes). `progress` draws a mark on from its start, as if
 * the pencil were still moving. Sizes are in the context's current units (device pixels on
 * an unscaled overlay, CSS pixels once it has been scaled).
 */
import type { Vec2 } from '../core/vec2';
import type { Canvas2D } from './renderer';

/** A seeded hash of `(seed, i)` in [0, 1). */
export function hash01(seed: number, i: number): number {
  let h = Math.imul(seed | 0, 374761393) ^ Math.imul(i | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in [-1, 1] along `s`, fixed for a given `seed`. */
export function wobble(seed: number, s: number): number {
  const i = Math.floor(s);
  const f = s - i;
  const t = f * f * (3 - 2 * f);
  return (hash01(seed, i) * (1 - t) + hash01(seed, i + 1) * t) * 2 - 1;
}

/** A stable seed for a mark from a few numbers that identify it (an id, a point). */
export function markSeed(...parts: readonly number[]): number {
  let h = 0x9e3779b9;
  for (const p of parts) h = Math.imul(h ^ Math.round(p * 16), 2654435761) ^ (h >>> 15);
  return h | 0;
}

/** `rgba(r, g, b, a)` from a `#rrggbb` colour. */
export function inkRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

export interface SketchStyle {
  /** The pencil's colour, `#rrggbb`. */
  ink: string;
  /** Opacity of the graphite, 0..1. */
  alpha: number;
  /** Stroke width at full pressure. */
  width: number;
  seed: number;
  /** How far the hand strays sideways from the line (0 for a line that is already wobbly). */
  wobble?: number;
  /** How far the stroke runs on past each end (0 for none). */
  overshoot?: number;
  /** How much of the stroke has been drawn so far, 0..1 (1, the default, is the whole mark). */
  progress?: number;
  /** Graphite dashes `[on, off]`, or none for a solid line. */
  dash?: readonly [number, number];
  /** Draw the faint second line beside the stroke (default true). */
  searching?: boolean;
  /** The pixel ratio that `width`, `wobble` and `overshoot` are scaled by; sets the sampling step. */
  scale?: number;
}

/** At most this many samples along one stroke; longer strokes sample more coarsely. */
const MAX_SAMPLES = 180;

/** Reused per stroke: the sampled centre line, its normals, widths and arc lengths. */
const sx: number[] = [];
const sy: number[] = [];
const snx: number[] = [];
const sny: number[] = [];
const sw: number[] = [];
const ss: number[] = [];
const ext: Vec2[] = [];

/**
 * Sample the polyline `points` (extended by the seeded overshoot), wobble it sideways and
 * record each sample's half-width. Returns the number of samples kept (≤ progress).
 */
function sample(points: readonly Vec2[], style: SketchStyle, closedWobble: boolean): number {
  const scale = style.scale ?? 1;
  const over = style.overshoot ?? style.width * 1.6;
  ext.length = 0;
  const first = points[0]!;
  const second = points[1]!;
  const last = points[points.length - 1]!;
  const before = points[points.length - 2]!;
  const d0 = Math.hypot(second.x - first.x, second.y - first.y) || 1;
  const d1 = Math.hypot(last.x - before.x, last.y - before.y) || 1;
  const o0 = over * (0.3 + 0.7 * hash01(style.seed, 91));
  const o1 = over * (0.5 + 0.8 * hash01(style.seed, 92));
  const hook = over * 0.5 * (hash01(style.seed, 93) - 0.5);
  ext.push({ x: first.x - ((second.x - first.x) / d0) * o0, y: first.y - ((second.y - first.y) / d0) * o0 });
  for (const p of points) ext.push(p);
  const ux = (last.x - before.x) / d1, uy = (last.y - before.y) / d1;
  ext.push({ x: last.x + ux * o1 - uy * hook, y: last.y + uy * o1 + ux * hook });

  let total = 0;
  for (let i = 1; i < ext.length; i++) total += Math.hypot(ext[i]!.x - ext[i - 1]!.x, ext[i]!.y - ext[i - 1]!.y);
  if (total <= 0.01) return 0;
  const step = Math.max(3.5 * scale, total / MAX_SAMPLES);
  const drawn = total * Math.max(0, Math.min(1, style.progress ?? 1));
  const amp = closedWobble ? 0 : (style.wobble ?? 1.1 * scale);
  const wavelength = 30 * scale;
  const taperLength = 7 * scale;

  let n = 0;
  let seg = 1;
  let segStart = 0;
  let segLength = Math.hypot(ext[1]!.x - ext[0]!.x, ext[1]!.y - ext[0]!.y);
  for (let s = 0; ; s = Math.min(drawn, s + step)) {
    while (seg < ext.length - 1 && s > segStart + segLength) {
      segStart += segLength;
      seg++;
      segLength = Math.hypot(ext[seg]!.x - ext[seg - 1]!.x, ext[seg]!.y - ext[seg - 1]!.y);
    }
    const a = ext[seg - 1]!, b = ext[seg]!;
    const t = segLength > 0 ? Math.min(1, (s - segStart) / segLength) : 0;
    const tx = segLength > 0 ? (b.x - a.x) / segLength : 1;
    const ty = segLength > 0 ? (b.y - a.y) / segLength : 0;
    const off = amp * (wobble(style.seed, s / wavelength) + 0.35 * wobble(style.seed + 3, (s * 3.3) / wavelength));
    sx[n] = a.x + (b.x - a.x) * t - ty * off;
    sy[n] = a.y + (b.y - a.y) * t + tx * off;
    snx[n] = -ty;
    sny[n] = tx;
    const pressure = 0.78 + 0.3 * wobble(style.seed + 5, s / (wavelength * 1.4));
    const taper = Math.min(1, 0.3 + (0.7 * Math.min(s, drawn - s)) / taperLength);
    sw[n] = (style.width / 2) * pressure * Math.max(0.3, taper);
    ss[n] = s;
    n++;
    if (s >= drawn) break;
  }
  return n;
}

/** Fill the graphite body of samples [from, to) as one outline. */
function bodyRun(ctx: Canvas2D, from: number, to: number): void {
  ctx.moveTo(sx[from]! + snx[from]! * sw[from]!, sy[from]! + sny[from]! * sw[from]!);
  for (let i = from + 1; i < to; i++) ctx.lineTo(sx[i]! + snx[i]! * sw[i]!, sy[i]! + sny[i]! * sw[i]!);
  for (let i = to - 1; i >= from; i--) ctx.lineTo(sx[i]! - snx[i]! * sw[i]!, sy[i]! - sny[i]! * sw[i]!);
}

/**
 * One pencil stroke along `points` (at least two): a graphite body of varying width with
 * tapered, overshooting ends, and a fainter searching line beside it. Draws nothing for a
 * degenerate line or a `progress` of 0.
 */
export function sketchStroke(ctx: Canvas2D, points: readonly Vec2[], style: SketchStyle, closedWobble = false): void {
  if (points.length < 2 || (style.progress ?? 1) <= 0 || style.alpha <= 0) return;
  const n = sample(points, style, closedWobble);
  if (n < 2) return;
  ctx.fillStyle = inkRgba(style.ink, style.alpha);
  ctx.beginPath();
  if (style.dash === undefined) bodyRun(ctx, 0, n);
  else {
    const [on, off] = style.dash;
    let start = 0;
    for (let i = 1; i < n; i++) {
      const into = (ss[i]! - ss[start]!);
      if (into >= on) {
        bodyRun(ctx, start, i + 1);
        // Skip the gap, with a little seeded irregularity in each dash.
        const gap = off * (0.7 + 0.6 * hash01(style.seed, i));
        let j = i + 1;
        while (j < n && ss[j]! - ss[i]! < gap) j++;
        start = j;
        i = j;
      }
    }
    if (start < n - 1) bodyRun(ctx, start, n);
  }
  ctx.fill();
  if (style.searching === false || style.dash !== undefined) return;
  const scale = style.scale ?? 1;
  const drift = (0.5 + 0.6 * hash01(style.seed, 7)) * scale * (hash01(style.seed, 8) < 0.5 ? -1 : 1);
  const from = Math.floor(n * (0.06 + 0.12 * hash01(style.seed, 9)));
  const to = n - Math.floor(n * 0.1 * hash01(style.seed, 10));
  if (to - from < 2) return;
  ctx.strokeStyle = inkRgba(style.ink, style.alpha * 0.4);
  ctx.lineWidth = Math.max(0.5 * scale, style.width * 0.32);
  ctx.beginPath();
  for (let i = from; i < to; i++) {
    const lean = drift * (0.6 + 0.4 * wobble(style.seed + 2, i / 6));
    const x = sx[i]! + snx[i]! * lean, y = sy[i]! + sny[i]! * lean;
    if (i === from) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

/** Reused: a ring's loop points. */
const loop: Vec2[] = [];

/**
 * A hand-drawn loop round (cx, cy): a slightly uneven circle of radius `r` that starts at a
 * seeded angle and runs on past where it began, as a pencil circle does.
 */
export function sketchRing(ctx: Canvas2D, cx: number, cy: number, r: number, style: SketchStyle): void {
  if (r <= 0) return;
  const scale = style.scale ?? 1;
  const start = Math.PI * 2 * hash01(style.seed, 1);
  const sweep = Math.PI * 2 + 0.3 + 0.35 * hash01(style.seed, 2);
  const count = Math.max(12, Math.min(96, Math.ceil((sweep * r) / (4 * scale))));
  const squash = 1 + 0.05 * (hash01(style.seed, 3) - 0.5);
  const drift = (0.03 + 0.03 * hash01(style.seed, 4)) * r;
  const bulge = Math.min(0.05 * r, 2.5 * scale);
  loop.length = 0;
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const a = start + sweep * t;
    const rr = r + bulge * wobble(style.seed + 11, a * 1.3) - drift * (t - 0.5);
    loop.push({ x: cx + Math.cos(a) * rr * squash, y: cy + Math.sin(a) * rr / squash });
  }
  sketchStroke(ctx, loop, { ...style, overshoot: 0 }, true);
}

/**
 * Hatch the disc of radius `r` round (cx, cy) with parallel pencil lines `spacing` apart, at a
 * seeded slant near 45°, each line stopping a little short of the edge. One stroke for all.
 */
export function sketchHatch(ctx: Canvas2D, cx: number, cy: number, r: number, style: SketchStyle & { spacing: number }): void {
  if (r <= 0 || style.alpha <= 0) return;
  const lines = Math.floor((2 * r) / style.spacing);
  if (lines < 1) return;
  const shown = Math.ceil(lines * Math.max(0, Math.min(1, style.progress ?? 1)));
  const angle = -Math.PI / 4 + 0.25 * (hash01(style.seed, 21) - 0.5);
  const ux = Math.cos(angle), uy = Math.sin(angle);
  ctx.strokeStyle = inkRgba(style.ink, style.alpha);
  ctx.lineWidth = style.width;
  ctx.beginPath();
  for (let k = 0; k < shown; k++) {
    const d = -r + style.spacing * (k + 0.5 + 0.3 * (hash01(style.seed, 40 + k) - 0.5));
    const half = Math.sqrt(Math.max(0, r * r - d * d));
    const a = half * (0.7 + 0.3 * hash01(style.seed, 80 + k));
    const b = half * (0.7 + 0.3 * hash01(style.seed, 120 + k));
    const px = cx - uy * d, py = cy + ux * d;
    ctx.moveTo(px - ux * a, py - uy * a);
    ctx.lineTo(px + ux * b, py + uy * b);
  }
  ctx.stroke();
}

/** A pencil "×" of half-size `h` at (x, y): two crossing strokes that overshoot. */
export function sketchCross(ctx: Canvas2D, x: number, y: number, h: number, style: SketchStyle): void {
  const p = style.progress ?? 1;
  sketchStroke(ctx, [{ x: x - h, y: y - h }, { x: x + h, y: y + h }], { ...style, progress: Math.min(1, p * 2) });
  if (p > 0.5) sketchStroke(ctx, [{ x: x + h, y: y - h }, { x: x - h, y: y + h }], { ...style, seed: style.seed + 1, progress: (p - 0.5) * 2 });
}

/** A pencil rectangle: four edges, each run on past its corners, drawn in turn. */
export function sketchBox(ctx: Canvas2D, x: number, y: number, w: number, h: number, style: SketchStyle): void {
  const corners = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  const p = Math.max(0, Math.min(1, style.progress ?? 1)) * 4;
  for (let i = 0; i < 4 && p > i; i++) {
    sketchStroke(ctx, [corners[i]!, corners[(i + 1) % 4]!], { ...style, seed: style.seed + i * 17, progress: Math.min(1, p - i) });
  }
}

/** A pencil arrowhead at `tip`, pointing along `from → tip`: two short strokes from the tip back. */
export function sketchArrowhead(ctx: Canvas2D, from: Vec2, tip: Vec2, length: number, halfWidth: number, style: SketchStyle): void {
  const dx = tip.x - from.x, dy = tip.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len <= 0) return;
  const ux = dx / len, uy = dy / len;
  const bx = tip.x - ux * length, by = tip.y - uy * length;
  sketchStroke(ctx, [{ x: bx - uy * halfWidth, y: by + ux * halfWidth }, tip], { ...style, seed: style.seed + 31 });
  sketchStroke(ctx, [tip, { x: bx + uy * halfWidth, y: by - ux * halfWidth }], { ...style, seed: style.seed + 32 });
}

/** How long the pencil takes to draw a new mark on, in seconds. */
export const DRAW_ON_SECONDS = 0.14;

/**
 * How much of a mark the pencil has drawn `age` seconds after it appeared, 0..1, easing out
 * like a quick hand. With reduced motion a mark is simply there, whole.
 */
export function drawnFraction(age: number, reducedMotion: boolean): number {
  if (reducedMotion || age >= DRAW_ON_SECONDS) return 1;
  const t = Math.max(0, age) / DRAW_ON_SECONDS;
  return 1 - (1 - t) * (1 - t);
}
