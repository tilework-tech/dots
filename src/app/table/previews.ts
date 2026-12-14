/**
 * The mode previews on the table: each skirmish mode's ground inked straight onto the war
 * map at its spot (name, field marks; no backing card, so the map's
 * terrain runs through it), with the chosen mode's men, point rings, flags and tallies
 * acting it out on top. Scripts and layout are pure, in `menu/mode-previews.ts`; this
 * file paints the fields and drives the stage.
 */
import type { MapData } from '../../core/map';
import { FIELD_SCALE, MODE_PREVIEWS, PREVIEW_FIELD, previewDots, previewField, previewLayout } from '../../menu/mode-previews';
import type { PreviewLayout } from '../../menu/mode-previews';
import type { SoloModeId } from '../../menu/menu';
import { paintPlan, planCanvasRect } from './plan-ink';
import { TITLE, loadCanvasFonts } from './fonts';
import { seeded } from './rand';
import type { TableStage } from './stage';
import type { TableDot, TableOverlay } from './view';

const INK = '#26313b';
/** Canvas pixels per field unit: the lettering and the selected map's plan share one canvas. */
const PX = 4;
const HALO = 'rgba(243,234,214,.92)';
/** Bare paper round a plan, sheet units. */
const PLAN_MARGIN = 5;
/** A map change: the new plan fades in over the old. */
const SWAP_MS = 380;

/** Lettering over the map, knocked out of the ink beneath with a halo of paper (as the map's own labels are). */
function letter(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, halo: number): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = HALO;
  ctx.lineWidth = halo;
  ctx.strokeText(text, x, y);
  ctx.restore();
  ctx.fillText(text, x, y);
}

const planOptions = (mode: SoloModeId, layout: PreviewLayout, px: number) => ({ plan: layout.plan, px, margin: PLAN_MARGIN, hill: mode === 'koth' });

/**
 * A mode's ground, inked straight onto the map: its name, the selected map's plan
 * (`plan-ink.ts`) on one canvas (a new canvas costs a main-thread copy the
 * first time it is composited, so each ground is one). Transparent everywhere else.
 */
function paintField(mode: SoloModeId, name: string, map: MapData, layout: PreviewLayout, into?: HTMLCanvasElement): HTMLCanvasElement {
  const { width, height, arenaX } = PREVIEW_FIELD;
  const canvas = into ?? document.createElement('canvas');
  canvas.width = width * PX;
  canvas.height = height * PX;
  const ctx = canvas.getContext('2d')!;
  const field = previewField(mode);
  const px = PX / FIELD_SCALE;
  const options = planOptions(mode, layout, px);
  const at = planCanvasRect(options);
  ctx.drawImage(paintPlan(map, { ...options, name: false }), Math.round((at.x - field.x) * px), Math.round((at.y - field.y) * px));
  ctx.scale(PX, PX);
  const rand = seeded(mode.length * 31 + name.length);
  ctx.fillStyle = INK;
  ctx.font = `14px ${TITLE}`;
  ctx.letterSpacing = '0.6px';
  letter(ctx, name, arenaX, 15, 3.2);
  ctx.letterSpacing = '0px';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  ctx.moveTo(arenaX + (rand() - 0.5) * 0.7, 18);
  ctx.lineTo(arenaX + ctx.measureText(name).width + 18, 18 + (rand() - 0.5) * 0.7);
  ctx.stroke();
  return canvas;
}

export interface Previews {
  /** Ink every mode's ground on the map, `mode` strongest with its action running; null clears the map. */
  show(mode: SoloModeId | null): void;
  /** `mode`'s selected map changed: its plan is redrawn and the action moves onto it. */
  mapChanged(mode: SoloModeId): void;
  /** The layout of `mode`'s selected map on the sheet. */
  layout(mode: SoloModeId): PreviewLayout;
  /**
   * A match is starting on `mode`'s selected map: its plan is redrawn sharp enough for the
   * landing (`px` per sheet unit), every other mark on the map fades and the men fade
   * off, leaving the bare map for the game to take over. Returns its layout.
   */
  land(mode: SoloModeId, px: number): PreviewLayout;
  dispose(): void;
}

/** How strongly the other modes' grounds show while one is being played out. */
const OTHERS = 0.3;

interface Ground {
  /** Lettering and the selected map's plan, one overlay. */
  field: TableOverlay;
  /** The map id the plan shows. */
  mapId: string;
  layout: PreviewLayout;
  opacity: number;
}

/**
 * `first` lists the modes whose grounds are painted (in idle time, one per callback) before
 * anything asks for them, so choosing a screen never waits for painting. `mapOf` is the
 * map each mode has selected.
 */
export function createPreviews(stage: TableStage, names: Record<SoloModeId, string>, mapOf: (mode: SoloModeId) => { id: string; map: MapData }, first: readonly SoloModeId[] = []): Previews {
  const grounds = new Map<SoloModeId, Ground>();
  const modes = Object.keys(MODE_PREVIEWS) as SoloModeId[];
  let shown: SoloModeId | null = null;
  let disposed = false;
  /** Grounds painted before the fonts arrived, repainted once they do. */
  const early = new Map<SoloModeId, { canvas: HTMLCanvasElement; map: MapData; layout: PreviewLayout }>();
  // Canvas lettering falls back silently while a face is loading; grounds painted before then are repainted.
  let fontsReady = false;
  const addField = (mode: SoloModeId, map: MapData, layout: PreviewLayout): TableOverlay => {
    const canvas = paintField(mode, names[mode], map, layout);
    if (!fontsReady) early.set(mode, { canvas, map, layout });
    return stage.addOverlay(canvas, previewField(mode));
  };
  const repaint = (): void => {
    fontsReady = true;
    if (disposed) return;
    for (const [mode, { canvas, map, layout }] of early) {
      if (grounds.get(mode)?.layout !== layout) continue;
      paintField(mode, names[mode], map, layout, canvas);
      grounds.get(mode)?.field.refresh();
    }
    early.clear();
  };
  // A face that misses the load timeout is lettered once it does arrive.
  void loadCanvasFonts().then((ok) => {
    if (ok) repaint();
    else if ('fonts' in document) void document.fonts.ready.then(repaint);
  });
  const ground = (mode: SoloModeId): Ground => {
    let g = grounds.get(mode);
    if (!g) {
      const { id, map } = mapOf(mode);
      const layout = previewLayout(mode, map);
      g = { field: addField(mode, map, layout), mapId: id, layout, opacity: 0 };
      grounds.set(mode, g);
    }
    return g;
  };
  const fade = (g: Ground, opacity: number, ms: number): void => {
    g.opacity = opacity;
    g.field.fade(opacity, ms);
  };
  /** When the loop now playing started. */
  let loopStart = 0;
  const play = (mode: SoloModeId): void => {
    const since = performance.now();
    loopStart = since;
    const { layout } = ground(mode);
    stage.setDots((now): readonly TableDot[] => previewDots(mode, (now - since) / 1000, layout));
  };
  const queue = [...new Set([...first, ...modes])];
  const warm = (): void => {
    if (disposed) return;
    const mode = queue.shift();
    if (!mode) return;
    if (!grounds.has(mode)) fade(ground(mode), shown === null ? 0 : mode === shown ? 1 : OTHERS, 0);
    if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 5000 });
    else setTimeout(warm, 200);
  };
  if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 5000 });
  else setTimeout(warm, 200);
  return {
    show(mode) {
      if (mode === shown) return;
      const from = shown;
      shown = mode;
      if (mode === null) {
        for (const g of grounds.values()) fade(g, 0, 350);
        stage.setDots(null);
        return;
      }
      // The chosen ground is inked at once, so its points are on the map for the whole camera move.
      fade(ground(mode), 1, stage.reducedMotion ? 0 : 200);
      for (const [other, g] of grounds) if (other !== mode) fade(g, OTHERS, from === null ? 500 : 300);
      play(mode);
    },
    mapChanged(mode) {
      // Painted after the next frame, so the map choice updates first.
      requestAnimationFrame(() => setTimeout(() => {
        const g = grounds.get(mode);
        if (disposed || !g) return;
        const { id, map } = mapOf(mode);
        if (id === g.mapId) return;
        const layout = previewLayout(mode, map);
        const old = g.field;
        const ms = stage.reducedMotion ? 0 : SWAP_MS;
        g.field = addField(mode, map, layout);
        g.mapId = id;
        g.layout = layout;
        g.field.fade(g.opacity, ms);
        old.fade(0, ms);
        setTimeout(() => old.dispose(), ms + 50);
        if (shown === mode) play(mode);
      }, 0));
    },
    layout: (mode) => ground(mode).layout,
    land(mode, px) {
      const g = ground(mode);
      const { map } = mapOf(mode);
      const options = planOptions(mode, g.layout, px);
      const sharp = stage.addOverlay(paintPlan(map, options), planCanvasRect(options));
      sharp.fade(1, 0);
      // The sharp plan covers this ground's own plan; its lettering and every other ground go.
      const ms = stage.reducedMotion ? 0 : 450;
      for (const o of grounds.values()) fade(o, 0, ms);
      const since = performance.now();
      const { layout } = g;
      stage.setDots((now): readonly TableDot[] => {
        const k = ms === 0 ? 0 : Math.max(0, 1 - (now - since) / ms);
        return k <= 0 ? [] : previewDots(mode, (now - loopStart) / 1000, layout).map((d) => ({ ...d, r: (d.r ?? 2.6) * k }));
      });
      // No more idle painting or map swaps: the table now belongs to the landing, which disposes it.
      disposed = true;
      return layout;
    },
    dispose() {
      disposed = true;
      for (const g of grounds.values()) g.field.dispose();
      grounds.clear();
    },
  };
}
