/**
 * The table behind the menu, the mode previews and the campaign intro. It paints the
 * wood and the sheet, shows the flat view at once, then loads three.js in the background
 * and crossfades to the 3D table when its first frame is drawn. Callers talk to the
 * stage as one `TableView`; it replays framing, dots and overlays onto whichever view is
 * live, and falls back to the flat view if WebGL is missing or its context is lost.
 */
import { HOME_SHOT } from '../../menu/shots';
import type { Shot } from '../../menu/shots';
import { createFlatTable } from './flat';
import { loadCanvasFonts } from './fonts';
import { paintSheet } from './paper';
import type { SheetPaint } from './paper';
import type { TableDot, TableOverlay, TableView } from './view';
import { paintWood } from './wood';

interface OverlayRecord {
  canvas: HTMLCanvasElement;
  rect: { x: number; y: number; width: number; height: number };
  opacity: number;
  live: TableOverlay | null;
  /** The flat view's handle, kept while the 3D view is live so the flat view stays in step for a fallback. */
  flat: TableOverlay | null;
}

const prefersReducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The 3D table's canvas and its WebGL2 context, created once (null without WebGL2). */
function webglContext(): { canvas: HTMLCanvasElement; context: WebGL2RenderingContext } | null {
  const canvas = document.createElement('canvas');
  try {
    const context = canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'high-performance' });
    return context ? { canvas, context } : null;
  } catch {
    return null;
  }
}

/** Painted once per page: the sheet only changes when the front moves. */
let sheetCache: { frontX: number; paint: Promise<SheetPaint> } | null = null;
let woodUrl: Promise<string> | null = null;

function sheetScale(): number {
  const longSide = Math.max(screen.width, screen.height) * (window.devicePixelRatio || 1);
  return longSide >= 1800 ? 3 : 2;
}

/** The painted sheet for `frontX`, shared by every screen that shows the table. */
export function sheetFor(frontX: number): Promise<SheetPaint> {
  if (sheetCache?.frontX !== frontX) {
    sheetCache = { frontX, paint: loadCanvasFonts().then(() => paintSheet(frontX, sheetScale())) };
  }
  return sheetCache.paint;
}

/** The wood as an image URL ('' if it could not be encoded), for CSS backgrounds. */
export function woodImage(): Promise<string> {
  woodUrl ??= new Promise((resolve) => {
    paintWood(1024, 512, 5, true).toBlob((blob) => resolve(blob ? URL.createObjectURL(blob) : ''), 'image/webp', 0.86);
  });
  return woodUrl;
}

/** A left column's right edge in CSS px, so the table frames its shots beside it (0 on narrow portrait screens). */
export function columnInset(column: HTMLElement): number {
  const r = column.getBoundingClientRect();
  return window.innerWidth > 700 || window.innerWidth > window.innerHeight ? r.right : 0;
}

export interface StageOptions {
  frontX: number;
  initial?: Shot;
  inset?: number;
  /** Told when the live view changes (`flat`, then `3d` when it is up). */
  onView?: (kind: TableView['kind']) => void;
  /** The table has settled on its final view (3D up, or flat for good). */
  onReady?: () => void;
}

export class TableStage {
  readonly element: HTMLElement;
  readonly reducedMotion = prefersReducedMotion();
  private view: TableView | null = null;
  private flat: TableView | null = null;
  private target: Shot;
  private inset: number;
  private ambient: boolean;
  /** Landing on a match: a view adopted from now on looks straight down at once. */
  private landing = false;
  private dots: ((now: number) => readonly TableDot[]) | null = null;
  private dotsAmbient = false;
  /** The 3D table could not keep up: decorative motion stops and the flat table carries on. */
  private lowPower = false;
  private readonly overlays = new Set<OverlayRecord>();
  private disposed = false;

  constructor(host: HTMLElement, private readonly options: StageOptions) {
    this.target = options.initial ?? HOME_SHOT;
    this.inset = options.inset ?? 0;
    this.ambient = !this.reducedMotion;
    this.element = document.createElement('div');
    this.element.className = 'table-stage';
    this.element.setAttribute('aria-hidden', 'true');
    this.element.dataset.table = 'loading';
    const vignette = document.createElement('div');
    vignette.className = 'table-vignette';
    this.element.append(vignette);
    host.prepend(this.element);
    void woodImage().then((url) => { if (url) this.element.style.setProperty('--wood', `url(${url})`); });
    void this.start();
  }

  private async start(): Promise<void> {
    const sheet = await sheetFor(this.options.frontX);
    if (this.disposed) return;
    this.flat = createFlatTable(this.element, sheet, this.target, this.inset);
    this.adopt(this.flat);
    // WebGL and three.js wait until the menu has painted and the page has gone idle.
    await new Promise<void>((resolve) => {
      if ('requestIdleCallback' in window) requestIdleCallback(() => resolve(), { timeout: 1200 });
      else setTimeout(resolve, 300);
    });
    if (this.disposed) return;
    const gl = webglContext();
    if (!gl) { this.options.onReady?.(); return; }
    const release = (): void => { gl.context.getExtension('WEBGL_lose_context')?.loseContext(); };
    const { createTableScene } = await import('./scene');
    if (this.disposed) { release(); return; }
    const wood = paintWood(2048, 1024, 6);
    let scene: TableView;
    try {
      scene = createTableScene({
        host: this.element,
        gl,
        sheet,
        wood,
        initial: this.view?.current() ?? this.target,
        inset: this.inset,
        ambient: this.ambient,
        onLost: () => this.fallBack(),
        onSlow: () => { this.lowPower = true; this.element.dataset.slow = 'true'; this.fallBack(); },
      });
    } catch (error) {
      console.warn('table: WebGL unavailable, keeping the flat table', error);
      release();
      this.options.onReady?.();
      return;
    }
    scene.frame(this.target, 0);
    this.adopt(scene);
    // Settle in from a little higher, unless motion is reduced.
    // A table landing on a match stays where it is: settling in now would move the camera under the game's frame.
    if (!this.reducedMotion && !this.landing) {
      scene.frame({ ...this.target, width: this.target.width * 1.06 }, 0);
      scene.frame(this.target, 1600);
    }
    const shown = (): void => {
      if (this.disposed || this.view !== scene) return;
      if (!scene.element.classList.contains('ready')) { requestAnimationFrame(shown); return; }
      this.element.dataset.table = '3d';
      this.options.onView?.('3d');
      this.options.onReady?.();
      setTimeout(() => { if (this.view === scene && this.flat) this.flat.element.hidden = true; }, 700);
    };
    requestAnimationFrame(shown);
  }

  private adopt(view: TableView): void {
    const previous = this.view;
    this.view = view;
    view.setInset(this.inset);
    view.setAmbient(this.ambient);
    if (this.landing) view.setTopDown(0);
    view.setDots(this.liveDots());
    for (const record of this.overlays) {
      if (view === this.flat) {
        record.flat ??= view.addOverlay(record.canvas, record.rect);
        record.live = record.flat;
      } else {
        record.live = view.addOverlay(record.canvas, record.rect);
      }
      record.live.fade(record.opacity, 0);
    }
    // Keep a 3D view on screen for two more frames, so the flat table under it has painted first.
    if (previous && previous !== this.flat) requestAnimationFrame(() => requestAnimationFrame(() => previous.dispose()));
    if (previous === this.flat && this.flat && view !== this.flat) this.flat.setDots(null);
    if (view.kind === 'flat') {
      this.element.dataset.table = 'flat';
      this.options.onView?.('flat');
    }
  }

  private fallBack(): void {
    if (this.disposed || !this.flat) return;
    // Showing it again would replay its entrance fade over bare wood; it takes over at once.
    this.flat.element.style.animation = 'none';
    this.flat.element.hidden = false;
    this.flat.frame(this.target, 0);
    this.adopt(this.flat);
  }

  /** Move the camera to `shot` over `ms` (a cut under reduced motion), flying through `via` when given. */
  frame(shot: Shot, ms: number, via?: Shot): void {
    this.target = shot;
    this.view?.frame(shot, this.reducedMotion ? 0 : ms, via);
    if (this.view && this.view !== this.flat) this.flat?.frame(shot, 0);
  }

  /**
   * Land on `shot` for a match: idle life stops (no breathe, flicker or breeze to move
   * the picture), the camera eases to look straight down, and frames `shot` after `ms`.
   */
  land(shot: Shot, ms: number, via?: Shot): void {
    this.ambient = false;
    this.landing = true;
    this.view?.setAmbient(false);
    this.view?.setTopDown(this.reducedMotion ? 0 : ms);
    this.frame(shot, ms, via);
  }

  /**
   * The column covering the left of the screen, eased over `ms` when a screen with a
   * different column takes the table over (default a cut, as on resize). Setting the
   * inset it already has, or is easing to, changes nothing, so an easing is never cut short.
   */
  setInset(px: number, ms = 0): void {
    if (px === this.inset) return;
    this.inset = px;
    this.view?.setInset(px, this.reducedMotion ? 0 : ms);
    if (this.view !== this.flat) this.flat?.setInset(px);
  }

  /**
   * Dots drawn on the paper each frame. `ambient` dots are decoration (the home screen's
   * marching column): they stop under reduced motion and in low-power mode.
   */
  setDots(provider: ((now: number) => readonly TableDot[]) | null, ambient = false): void {
    this.dots = provider;
    this.dotsAmbient = ambient;
    this.view?.setDots(this.liveDots());
  }

  private liveDots(): ((now: number) => readonly TableDot[]) | null {
    return this.dotsAmbient && (this.lowPower || this.reducedMotion) ? null : this.dots;
  }

  /** Lay `canvas` on the paper over `rect`; the returned handle follows the stage across views. */
  addOverlay(canvas: HTMLCanvasElement, rect: OverlayRecord['rect']): TableOverlay {
    const live = this.view?.addOverlay(canvas, rect) ?? null;
    const record: OverlayRecord = { canvas, rect, opacity: 0, live, flat: this.view === this.flat ? live : null };
    this.overlays.add(record);
    // Screens hand the table on with fades still running; once it is gone their late calls do nothing.
    return {
      fade: (opacity, ms) => {
        if (this.disposed) return;
        record.opacity = opacity;
        record.live?.fade(opacity, this.reducedMotion ? Math.min(ms, 200) : ms);
        if (record.flat && record.flat !== record.live) record.flat.fade(opacity, 0);
      },
      refresh: () => {
        if (this.disposed) return;
        record.live?.refresh();
        if (record.flat && record.flat !== record.live) record.flat.refresh();
      },
      dispose: () => {
        if (this.disposed) return;
        record.live?.dispose();
        if (record.flat && record.flat !== record.live) record.flat.dispose();
        this.overlays.delete(record);
      },
    };
  }

  /** The camera's framing now (mid-move included), or where it is going before a view is up. */
  current(): Shot {
    return this.view?.current() ?? this.target;
  }

  project(x: number, y: number): { x: number; y: number } | null {
    return this.view?.project(x, y) ?? null;
  }

  dispose(): void {
    this.disposed = true;
    if (this.view && this.view !== this.flat) this.view.dispose();
    this.flat?.dispose();
    this.element.remove();
  }
}
