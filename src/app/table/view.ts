/**
 * What the menu, the mode previews and the campaign intro ask of the table, whichever
 * way it is drawn: the three.js scene (`scene.ts`) or the flat CSS fallback
 * (`flat.ts`) used before WebGL is up, without WebGL, or after the context is lost.
 * Positions are sheet units (`menu/shots.ts`).
 */
import type { Shot } from '../../menu/shots';

export interface TableDot {
  x: number;
  y: number;
  side: 'a' | 'b' | 'ink';
  /** Radius in sheet units (default 2.6); a ring's radius; ignored by flags. */
  r?: number;
  /**
   * What is drawn: a man (`dot`, the default) or a capture `tick` as a filled disc, the
   * holder's `ring` round a point, a `flag` standing on `x, y`, or a score `tally` mark.
   */
  shape?: 'dot' | 'ring' | 'tick' | 'flag' | 'tally';
}

/** A transparent drawing laid on the paper over `rect` (sheet units), e.g. a mode sketch or a wash. */
export interface TableOverlay {
  /** Fade to `opacity` over `ms`. */
  fade(opacity: number, ms: number): void;
  /** The canvas was redrawn. */
  refresh(): void;
  dispose(): void;
}

export interface TableView {
  readonly kind: '3d' | 'flat';
  readonly element: HTMLElement;
  /** Frame `shot` after a move of `ms` (0 cuts), flying through the wider `via` shot when given. */
  frame(shot: Shot, ms: number, via?: Shot): void;
  /** The current framing (mid-move included). */
  current(): Shot;
  /** CSS pixels on the left covered by the menu column; shots are framed in the rest of the screen. Eased over `ms` (default a cut). */
  setInset(leftPx: number, ms?: number): void;
  /** Idle life: camera breathe, candle flicker, paper breeze. Off for reduced motion. */
  setAmbient(on: boolean): void;
  /** Ease the camera to look straight down over `ms`, as the game looks at its map (the flat view always does). */
  setTopDown(ms: number): void;
  /** Dots drawn on the paper each frame. */
  setDots(provider: ((now: number) => readonly TableDot[]) | null): void;
  addOverlay(canvas: HTMLCanvasElement, rect: { x: number; y: number; width: number; height: number }): TableOverlay;
  /** Sheet point → CSS pixel position in the viewport. */
  project(x: number, y: number): { x: number; y: number };
  dispose(): void;
}
