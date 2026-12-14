/**
 * The table without WebGL. The painted sheet, its shadow and its overlays sit on a
 * "plane": an element in sheet units that the camera moves with a CSS transform, so the
 * compositor pans and zooms it without repainting anything. Once the picture settles
 * (no move, fade or overlay update for a moment) a viewport canvas on top redraws the
 * same framing once with high-quality resampling, which is sharper than the
 * compositor's scaling; it is hidden again as soon as anything moves. Dots are drawn on
 * their own viewport canvas above both. The flat view shows first on every load
 * (before three.js arrives), and stays for browsers without WebGL, after a lost
 * context, or when the 3D table runs too slowly. Implements `TableView`.
 */
import { SHEET, fitShot, insetAt, sheetLevel, shotAt } from '../../menu/shots';
import type { InsetMove, Shot, ShotMove } from '../../menu/shots';
import type { SheetPaint } from './paper';
import type { TableDot, TableOverlay, TableView } from './view';

/** How long the picture must stay unchanged before the sharp canvas is drawn (ms). */
const SETTLE_MS = 300;
const DOT_FILL: Record<TableDot['side'], string> = { a: '#2f62c8', b: '#b8322a', ink: '#26313b' };
const RING_WASH: Record<TableDot['side'], string> = { a: 'rgba(47,98,200,.2)', b: 'rgba(184,50,42,.2)', ink: 'rgba(38,49,59,.15)' };
/** A ring's stroke, as a share of its radius (the 3D view's ring geometry has the same proportions). */
const RING_WIDTH = 0.22;
/** A flag in sheet units: pole height, cloth length and depth. */
const FLAG = { pole: 12, fly: 8, drop: 5.5 };

/** Draw one table mark in sheet units; returns its bounds [x0, y0, x1, y1]. */
function drawDot(ctx: CanvasRenderingContext2D, dot: TableDot): [number, number, number, number] {
  const r = dot.r ?? 2.6;
  const colour = DOT_FILL[dot.side];
  switch (dot.shape) {
    case 'ring':
      ctx.fillStyle = RING_WASH[dot.side];
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = colour;
      ctx.lineWidth = RING_WIDTH * r;
      ctx.stroke();
      return [dot.x - r * 1.2, dot.y - r * 1.2, dot.x + r * 1.2, dot.y + r * 1.2];
    case 'flag':
      ctx.strokeStyle = DOT_FILL.ink;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(dot.x, dot.y + 1);
      ctx.lineTo(dot.x, dot.y - FLAG.pole);
      ctx.stroke();
      ctx.fillStyle = colour;
      ctx.beginPath();
      ctx.moveTo(dot.x, dot.y - FLAG.pole);
      ctx.lineTo(dot.x + FLAG.fly, dot.y - FLAG.pole + FLAG.drop / 2);
      ctx.lineTo(dot.x, dot.y - FLAG.pole + FLAG.drop);
      ctx.fill();
      return [dot.x - 1, dot.y - FLAG.pole - 1, dot.x + FLAG.fly + 1, dot.y + 2];
    case 'tally':
      ctx.fillStyle = colour;
      ctx.fillRect(dot.x - r * 0.3, dot.y - r * 1.6, r * 0.6, r * 3.2);
      return [dot.x - r, dot.y - r * 1.7, dot.x + r, dot.y + r * 1.7];
    default:
      ctx.fillStyle = colour;
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, r, 0, Math.PI * 2);
      ctx.fill();
      return [dot.x - r, dot.y - r, dot.x + r, dot.y + r];
  }
}

interface FlatOverlay {
  canvas: HTMLCanvasElement;
  rect: { x: number; y: number; width: number; height: number };
  from: number;
  to: number;
  start: number;
  ms: number;
}

/** A soft shadow for the sheet, blurred once. */
function sheetShadow(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 220;
  c.height = 140;
  const ctx = c.getContext('2d')!;
  ctx.filter = 'blur(9px)';
  ctx.fillStyle = 'rgba(8,4,2,.75)';
  ctx.fillRect(20, 20, 180, 100);
  return c;
}

/**
 * The sheet as the plane shows it. A 2D canvas pays a main-thread copy the first time it is
 * composited, so the plane shows ImageBitmap snapshots instead: the full sheet, then ½ and ¼
 * copies so the compositor never shrinks a texture by much more than 2x (it has no
 * mipmaps, and thin ink would shimmer). They are made off the main thread, one per idle
 * callback, only while the flat view is on screen (started by its first settle, so not in the
 * table's first frame). Until the full snapshot exists the plane falls back to the 2D canvas.
 */
function sheetCopies(sheet: SheetPaint, wanted: () => boolean, made: () => void): { scales: number[]; canvases: HTMLCanvasElement[]; ready: () => boolean; start: () => void } {
  const scales = [sheet.scale];
  const canvases = [sheet.canvas];
  let ready = false;
  let started = false;
  let failed = typeof createImageBitmap !== 'function';
  const next = (): void => {
    if (failed || scales.length >= 3) return;
    // Not while the 3D table is up or after disposal; the next settle on screen starts again.
    if (!wanted()) { started = false; return; }
    // Each copy is resized from the painted sheet itself, not from the previous copy.
    const k = ready ? 2 ** scales.length : 1;
    void snapshot(sheet.canvas, Math.round(sheet.canvas.width / k), Math.round(sheet.canvas.height / k)).then((c) => {
      if (!ready) { canvases[0] = c; ready = true; }
      else { canvases.push(c); scales.push(sheet.scale / k); }
      made();
      idle(next);
    }, (error: unknown) => {
      // Without snapshots the plane keeps the 2D sheet; slower to start a move, still correct.
      failed = true;
      console.warn('table: sheet snapshot failed, keeping the canvas', error);
    });
  };
  return { scales, canvases, ready: () => ready, start: () => { if (!started) { started = true; idle(next); } } };
}

/**
 * `source` as an ImageBitmap shown by a `bitmaprenderer` canvas, resized to `width` x
 * `height` off the main thread. Compositing it costs no main-thread copy, unlike a 2D canvas.
 */
export async function snapshot(source: HTMLCanvasElement, width = source.width, height = source.height): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(source, width === source.width && height === source.height ? {} : { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('bitmaprenderer');
  if (!ctx) { bitmap.close(); throw new Error('bitmaprenderer unavailable'); }
  ctx.transferFromImageBitmap(bitmap);
  return c;
}

function idle(fn: () => void): void {
  if ('requestIdleCallback' in window) requestIdleCallback(fn, { timeout: 4000 });
  else setTimeout(fn, 500);
}

const place = (el: HTMLElement, rect: { x: number; y: number; width: number; height: number }): void => {
  el.style.cssText = `position:absolute;left:${rect.x}px;top:${rect.y}px;width:${rect.width}px;height:${rect.height}px`;
};

export function createFlatTable(host: HTMLElement, sheet: SheetPaint, initial: Shot, initialInset: number): TableView {
  const element = document.createElement('div');
  element.className = 'table-flat';
  const plane = document.createElement('div');
  plane.className = 'table-plane';
  plane.style.width = `${SHEET.width}px`;
  plane.style.height = `${SHEET.height}px`;
  const shadow = sheetShadow();
  shadow.className = 'table-plane-shadow';
  place(shadow, { x: -10, y: -6, width: SHEET.width + 40, height: SHEET.height + 40 });
  let level = -1;
  const copies = sheetCopies(sheet, () => !disposed && !element.hidden, () => chooseLevel());
  const paper = document.createElement('div');
  place(paper, { x: 0, y: 0, width: SHEET.width, height: SHEET.height });
  plane.append(shadow, paper);
  const base = document.createElement('canvas');
  base.className = 'table-sharp';
  const layer = document.createElement('canvas');
  element.append(plane, base, layer);
  host.append(element);
  // The entrance fade plays once: moving the stage into the campaign intro would replay it over bare wood.
  element.addEventListener('animationend', () => { element.style.animation = 'none'; }, { once: true });
  const baseCtx = base.getContext('2d')!;
  const ctx = layer.getContext('2d')!;

  let insetMove: InsetMove = { from: initialInset, to: initialInset, start: 0, duration: 0 };
  /** When the camera or the inset last stops moving. */
  const moveEnd = (): number => Math.max(move.start + move.duration, insetMove.start + insetMove.duration);
  let move: ShotMove = { from: initial, to: initial, start: 0, duration: 0 };
  let provider: ((now: number) => readonly TableDot[]) | null = null;
  const overlays = new Map<HTMLCanvasElement, FlatOverlay>();
  let disposed = false;
  let scheduled = false;
  let ratio = 1;
  let lastChange = -Infinity;
  /** The framing the plane and the sharp canvas were last set to. */
  let planeKey = '';
  let sharpKey = '';

  const fit = (shot: Shot, now = performance.now()): { s: number; tx: number; ty: number } => fitShot(shot, element.clientWidth, element.clientHeight, insetAt(insetMove, now));
  const current = (now = performance.now()): Shot => shotAt(move, now);
  const opacity = (o: FlatOverlay, now: number): number => {
    const k = o.ms <= 0 ? 1 : Math.min(1, (now - o.start) / o.ms);
    return o.from + (o.to - o.from) * k;
  };

  /**
   * The full sheet always stays in the plane, so it is never uploaded in the middle of a
   * tap; a smaller copy, when one suits the move, lies over it and only its opacity changes.
   */
  function chooseLevel(busy = false): void {
    // Until its snapshot is ready the plane stays empty while still: the sharp canvas covers it,
    // and a 2D canvas on screen would cost a main-thread copy in the table's first frame.
    const still = performance.now() >= moveEnd();
    if (!copies.ready() && still && !busy && !paper.firstChild) return;
    const full = copies.canvases[0]!;
    if (paper.firstChild !== full) {
      full.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
      if (paper.firstChild) paper.replaceChild(full, paper.firstChild);
      else paper.prepend(full);
    }
    for (const copy of copies.canvases.slice(1)) {
      if (copy.parentNode !== paper) {
        copy.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;opacity:0';
        paper.append(copy);
      }
    }
    // The compositor draws the plane at the screen's full pixel ratio, not the canvases' capped one.
    const needed = Math.max(fit(move.from).s, fit(move.to).s) * (window.devicePixelRatio || 1);
    const next = sheetLevel(copies.scales, needed);
    if (next === level) return;
    level = next;
    copies.canvases.forEach((copy, i) => { if (i > 0) copy.style.opacity = i === level ? '1' : '0'; });
  }

  function resize(): void {
    ratio = Math.min(2, window.devicePixelRatio || 1);
    for (const c of [base, layer]) {
      c.width = Math.max(1, Math.round(element.clientWidth * ratio));
      c.height = Math.max(1, Math.round(element.clientHeight * ratio));
    }
    sharpKey = '';
    planeKey = '';
    dirtyBox = null;
    chooseLevel();
  }

  /** Where the dots layer was last drawn, in device pixels, so only that box is cleared. */
  let dirtyBox: { x0: number; y0: number; x1: number; y1: number } | null = null;

  function drawSharp(s: number, tx: number, ty: number, now: number): void {
    baseCtx.setTransform(1, 0, 0, 1, 0, 0);
    baseCtx.clearRect(0, 0, base.width, base.height);
    baseCtx.setTransform(ratio * s, 0, 0, ratio * s, ratio * tx, ratio * ty);
    baseCtx.imageSmoothingQuality = 'high';
    baseCtx.drawImage(sheet.canvas, 0, 0, SHEET.width, SHEET.height);
    for (const o of overlays.values()) {
      const alpha = opacity(o, now);
      if (alpha <= 0.001) continue;
      baseCtx.globalAlpha = alpha;
      baseCtx.drawImage(o.canvas, o.rect.x, o.rect.y, o.rect.width, o.rect.height);
    }
    baseCtx.globalAlpha = 1;
  }

  function draw(now: number): boolean {
    if (element.hidden || !element.clientWidth) return false;
    const r = Math.min(2, window.devicePixelRatio || 1);
    if (base.width !== Math.max(1, Math.round(element.clientWidth * r)) || base.height !== Math.max(1, Math.round(element.clientHeight * r))) resize();
    const shot = current(now);
    const moving = now < moveEnd();
    let fading = false;
    for (const o of overlays.values()) {
      if (o.ms > 0 && now - o.start < o.ms) fading = true;
      o.canvas.style.opacity = String(opacity(o, now));
    }
    const { s, tx, ty } = fit(shot, now);
    const key = `${base.width}x${base.height}:${s.toFixed(5)}:${tx.toFixed(2)}:${ty.toFixed(2)}`;
    if (key !== planeKey) {
      plane.style.transform = `matrix(${s},0,0,${s},${tx},${ty})`;
      planeKey = key;
    }
    const busy = moving || fading || now - lastChange < SETTLE_MS;
    if (busy) {
      if (!paper.firstChild) chooseLevel(true);
      if (base.style.visibility !== 'hidden') base.style.visibility = 'hidden';
      sharpKey = '';
    } else if (sharpKey !== key) {
      drawSharp(s, tx, ty, now);
      base.style.visibility = '';
      sharpKey = key;
      copies.start();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (dirtyBox) ctx.clearRect(dirtyBox.x0, dirtyBox.y0, dirtyBox.x1 - dirtyBox.x0, dirtyBox.y1 - dirtyBox.y0);
    dirtyBox = null;
    if (provider) {
      ctx.setTransform(ratio * s, 0, 0, ratio * s, ratio * tx, ratio * ty);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const dot of provider(now)) {
        const b = drawDot(ctx, dot);
        x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]);
      }
      if (x0 <= x1) {
        const k = ratio * s;
        dirtyBox = { x0: Math.floor(ratio * tx + x0 * k) - 2, y0: Math.floor(ratio * ty + y0 * k) - 2, x1: Math.ceil(ratio * tx + x1 * k) + 2, y1: Math.ceil(ratio * ty + y1 * k) + 2 };
      }
    }
    return busy || sharpKey !== key || provider !== null;
  }

  /** Dots alone repaint at most 30 times a second; camera moves and fades run every frame. */
  let lastDraw = 0;
  function frame(now: number): void {
    scheduled = false;
    if (disposed || !element.isConnected) return;
    const onlyDots = provider !== null && now >= moveEnd() && now - lastChange >= SETTLE_MS &&
      ![...overlays.values()].some((o) => o.ms > 0 && now - o.start < o.ms);
    if (onlyDots && now - lastDraw < 30) { request(); return; }
    lastDraw = now;
    if (draw(now)) request();
  }
  function request(): void {
    if (scheduled || disposed) return;
    scheduled = true;
    requestAnimationFrame(frame);
  }
  const changed = (): void => { lastChange = performance.now(); request(); };

  const onResize = (): void => { resize(); request(); };
  window.addEventListener('resize', onResize);
  resize();
  request();

  return {
    kind: 'flat',
    element,
    frame(shot, ms, via) {
      move = { from: current(), to: shot, ...(via && ms > 0 ? { via } : {}), start: performance.now(), duration: ms };
      chooseLevel();
      request();
    },
    current: () => current(),
    setInset(px, ms = 0) {
      const now = performance.now();
      insetMove = { from: insetAt(insetMove, now), to: px, start: now, duration: ms };
      chooseLevel();
      request();
    },
    setAmbient() { /* The flat table has no idle life beyond its dots. */ },
    setTopDown() { /* The flat table always looks straight down. */ },
    setDots(next) { provider = next; request(); },
    addOverlay(canvas, rect): TableOverlay {
      // A view adopted again (after a 3D fallback) is handed the same canvases; keep one entry each.
      const o: FlatOverlay = overlays.get(canvas) ?? { canvas, rect, from: 0, to: 0, start: 0, ms: 0 };
      o.rect = rect;
      overlays.set(canvas, o);
      place(canvas, rect);
      canvas.style.opacity = String(opacity(o, performance.now()));
      plane.append(canvas);
      // An invisible overlay changes nothing on screen, so it does not unsettle the picture.
      const touched = (): void => { if (opacity(o, performance.now()) > 0.001 || o.to > 0.001) changed(); else request(); };
      touched();
      return {
        fade(target, ms) {
          const now = performance.now();
          // Already there and not fading: nothing on screen changes, so the picture stays settled.
          if (Math.abs(opacity(o, now) - target) < 0.001 && (o.ms <= 0 || now - o.start >= o.ms)) return;
          o.from = opacity(o, now);
          o.to = target;
          o.start = now;
          o.ms = ms;
          if (o.from > 0.001 || target > 0.001) changed();
        },
        refresh: touched,
        dispose() {
          if (overlays.get(canvas) !== o) return;
          const visible = opacity(o, performance.now()) > 0.001;
          overlays.delete(canvas);
          canvas.remove();
          if (visible) changed(); else request();
        },
      };
    },
    project(x, y) {
      const { s, tx, ty } = fit(current());
      return { x: tx + x * s, y: ty + y * s };
    },
    dispose() {
      disposed = true;
      window.removeEventListener('resize', onResize);
      element.remove();
    },
  };
}
