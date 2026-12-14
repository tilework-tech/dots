/**
 * Backing-store scale for the game canvas (device pixels per CSS pixel).
 *
 * Canvas fill cost grows with the square of the scale, and a phone's devicePixelRatio
 * (2.5-3.5) makes the field's full-screen layers several times larger than the screen
 * needs. Touch screens start at {@link TOUCH_SCALE_CAP}; {@link RenderScale} then steps
 * the scale down while frames keep arriving slower than {@link SLOW_FRAME_MS}, never
 * below one CSS pixel (or the display's own ratio, when that is lower).
 */

/** Highest backing-store scale on a coarse-pointer (touch) screen. */
export const TOUCH_SCALE_CAP = 1.5;
/** A window whose median frame interval is above this (below ~50 fps) is slow. */
export const SLOW_FRAME_MS = 20;
/** Frame intervals per judged window (~2 s at 60 fps). */
export const WINDOW_FRAMES = 120;
/** Each slow window multiplies the scale by this. */
export const STEP = 0.8;
/** Intervals this long are a hidden tab, a load or a debugger stall, not render cost. */
const STALL_MS = 100;

export function baseRenderScale(devicePixelRatio: number, coarsePointer: boolean): number {
  const dpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
  return coarsePointer ? Math.min(dpr, TOUCH_SCALE_CAP) : dpr;
}

/** Tracks frame intervals and lowers the scale while the frame rate stays low. */
export class RenderScale {
  private factor = 1;
  private intervals: number[] = [];
  private last: number | null = null;

  /** The scale to size the canvas with, for this display. */
  scale(devicePixelRatio: number, coarsePointer: boolean): number {
    const base = baseRenderScale(devicePixelRatio, coarsePointer);
    return Math.max(Math.min(1, base), base * this.factor);
  }

  /** Forget the previous timestamp, e.g. when the loop starts or the page was hidden. */
  restart(): void {
    this.last = null;
    this.intervals = [];
  }

  /**
   * Record one rendered frame at `nowMs`. Returns true when the scale dropped, so the
   * caller resizes the canvas.
   */
  frame(nowMs: number, devicePixelRatio: number, coarsePointer: boolean): boolean {
    const previous = this.last;
    this.last = nowMs;
    if (previous === null) return false;
    const interval = nowMs - previous;
    if (interval <= 0 || interval >= STALL_MS) return false;
    this.intervals.push(interval);
    if (this.intervals.length < WINDOW_FRAMES) return false;
    const sorted = this.intervals.sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1]!;
    this.intervals = [];
    if (median <= SLOW_FRAME_MS) return false;
    const before = this.scale(devicePixelRatio, coarsePointer);
    this.factor *= STEP;
    return this.scale(devicePixelRatio, coarsePointer) < before;
  }
}
