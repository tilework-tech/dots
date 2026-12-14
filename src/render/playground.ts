/**
 * The generation-playground screen (spec §"Generation playground"): the
 * development-facing view that draws a preview of a procedurally generated 5CP map,
 * its controls, inspection overlays, and validation results so a developer can
 * evaluate template variation, theme identity, route quality, and readability before
 * playing a map.
 *
 * Like the rest of the render layer these are pure functions of plain data. The map
 * preview is drawn through the world renderer's `Canvas2D` interface (reusing
 * {@link renderFrame} to draw the footprint obstacles + capture arenas from the
 * generated `MapData`, with no live simulation), while the controls and validation
 * report are drawn through the `HudSurface` text interface — so the surface is
 * `Canvas2D & HudSurface`, exactly what the app boundary already narrows the real
 * context to. {@link playgroundLayout} is the single source of truth for the tappable
 * controls: both {@link renderPlayground} and {@link hitTestPlayground} derive from
 * it, so what is drawn and what is tappable can never diverge (the menu/lobby pattern).
 *
 * Overlays follow the standard debug conventions: footprints are outlined (the exact
 * blocking boundary) and passability is a translucent fill of the walkable ground
 * (revealing the open routes between objectives). A rejected generation surfaces the
 * failure reason and each rejected candidate's code + reason, so an invalid seed can
 * be investigated and reproduced.
 */

import { DOT_DIAMETER, capturePointsOf, listThemes, obstaclesOf, spawnZonesOf } from '../core/index';
import type { MapData, Theme } from '../core/index';
import { NavGrid } from '../core/navgrid';
import type { PlaygroundRegion, PlaygroundView } from '../playground/index';
import { fitCamera, worldLengthToScreen, worldToScreen } from './camera';
import type { Camera, Viewport } from './camera';
import { COLORS, teamColor } from './colors';
import type { HudSurface } from './hud';
import type { Rect } from './menu';
import { renderFrame } from './renderer';
import type { Canvas2D } from './renderer';

/** A laid-out playground control: which region it triggers, where it sits, and its label. */
export interface PlaygroundButton {
  region: PlaygroundRegion;
  rect: Rect;
  label: string;
}

/**
 * The playground's own drawing colors, exported so tests can assert an overlay's
 * characteristic marks by color. All are placeholder tuning dials.
 */
export const PLAYGROUND_COLORS = {
  /** Walkable ground under the passability overlay — translucent green (bright = traversable). */
  passability: 'rgba(34, 197, 94, 0.16)',
  /** A blocking footprint's outline under the footprints overlay — red (the collision-debug convention). */
  footprintOutline: '#f87171',
  /** The selected theme's highlight fill. */
  selected: COLORS.teamA,
  /** An unselected control's fill. */
  button: COLORS.obstacle,
  /** The muted "Play this map" fill when the current seed produced no valid map. */
  disabled: '#1e293b',
} as const;

/** Control-bar height as a fraction of viewport height, clamped to a tappable range. */
const BAR_HEIGHT_FRACTION = 0.1;
const MIN_BAR_HEIGHT = 44;
const MAX_BAR_HEIGHT = 88;
/** "Play this map" button width as a fraction of viewport width, clamped. */
const PLAY_WIDTH_FRACTION = 0.5;
const MIN_PLAY_WIDTH = 200;
const MAX_PLAY_WIDTH = 480;
/** Preview padding, header/label/status font sizes — as fractions of viewport height. */
const PREVIEW_PADDING = 16;
const TITLE_FONT_FRACTION = 0.038;
const STATUS_FONT_FRACTION = 0.026;
const LINE_FONT_FRACTION = 0.024;
const LABEL_FONT_FRACTION = 0.32;
/** At most this many rejected candidates are listed (the newest attempts). */
const MAX_REJECTED_LINES = 4;
/** Stroke width (px) of the footprint-outline overlay and spawn markers; placeholder dials. */
const OUTLINE_WIDTH = 2;
const SPAWN_RING_WIDTH = 2;

function clamp(min: number, value: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** A theme slug formatted for display, e.g. `'freight-yard'` → `'FREIGHT YARD'`. */
function themeLabel(theme: Theme): string {
  return theme.replace(/-/g, ' ').toUpperCase();
}

/** The control-bar height for a viewport (also each control's height). */
function barHeight(viewport: Viewport): number {
  return Math.round(clamp(MIN_BAR_HEIGHT, viewport.height * BAR_HEIGHT_FRACTION, MAX_BAR_HEIGHT));
}

/**
 * Lay out the playground's tappable controls for a viewport: a full-width top bar of
 * equal segments (theme picker, seed −/+, random, overlay) and a centered "Play this
 * map" button pinned near the bottom. Pure and deterministic — the same viewport
 * always yields the same rects, and the segments tile the bar at integer boundaries so
 * adjacent controls touch exactly and never overlap.
 */
export function playgroundLayout(viewport: Viewport): PlaygroundButton[] {
  const { width: w, height: h } = viewport;
  const bh = barHeight(viewport);

  const controls: { region: PlaygroundRegion; label: string }[] = [
    ...listThemes().map((theme) => ({ region: { kind: 'theme', theme } as PlaygroundRegion, label: themeLabel(theme) })),
    { region: { kind: 'seed-step', delta: -1 }, label: 'SEED −' },
    { region: { kind: 'seed-step', delta: 1 }, label: 'SEED +' },
    { region: { kind: 'seed-random' }, label: 'RANDOM' },
    { region: { kind: 'overlay' }, label: 'OVERLAY' },
  ];

  const buttons: PlaygroundButton[] = controls.map((c, i) => {
    const left = Math.round((w * i) / controls.length);
    const right = Math.round((w * (i + 1)) / controls.length);
    return { region: c.region, rect: { x: left, y: 0, width: right - left, height: bh }, label: c.label };
  });

  const playW = Math.round(clamp(MIN_PLAY_WIDTH, w * PLAY_WIDTH_FRACTION, MAX_PLAY_WIDTH));
  const margin = Math.round(Math.max(8, h * 0.02));
  const playY = Math.max(bh, h - bh - margin);
  buttons.push({
    region: { kind: 'play' },
    rect: { x: Math.round((w - playW) / 2), y: playY, width: playW, height: bh },
    label: 'PLAY THIS MAP',
  });

  return buttons;
}

/**
 * Resolve a tap to the control it lands on, or `null` if it misses every one. Uses the
 * same layout the renderer draws and half-open bounds `[x, x+w)`, so a tap on the
 * shared edge of two adjacent segments belongs to exactly one.
 */
export function hitTestPlayground(viewport: Viewport, point: { x: number; y: number }): PlaygroundRegion | null {
  for (const { region, rect } of playgroundLayout(viewport)) {
    if (point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height) {
      return region;
    }
  }
  return null;
}

/** Draw a line of text in one call, capturing the active style for the recorder/canvas. */
function drawText(
  ctx: HudSurface,
  text: string,
  x: number,
  y: number,
  fontPx: number,
  color: string,
  align: 'left' | 'center',
): void {
  ctx.font = `${fontPx}px sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}

/**
 * The camera that fits the previewed map into the band between the top text block and
 * the "Play this map" button, so the preview never renders under the controls. Built
 * by fitting the map into a reduced-height viewport, then shifting it down.
 */
function previewCamera(map: MapData, viewport: Viewport, topTextBottom: number, playY: number): Camera {
  const gap = Math.round(viewport.height * 0.02);
  const top = topTextBottom + gap;
  const previewH = Math.max(10, playY - gap - top);
  const cam = fitCamera(map.bounds, { width: viewport.width, height: previewH }, PREVIEW_PADDING);
  return { ...cam, offsetY: cam.offsetY + top };
}

/** Stroke an obstacle footprint's outline in the overlay color — the exact blocking boundary. */
function outlineObstacles(ctx: Canvas2D, map: MapData, cam: Camera): void {
  ctx.strokeStyle = PLAYGROUND_COLORS.footprintOutline;
  ctx.lineWidth = OUTLINE_WIDTH;
  for (const o of obstaclesOf(map)) {
    const fp = o.footprint;
    ctx.beginPath();
    if (fp.kind === 'circle') {
      const p = worldToScreen(cam, o.pos);
      ctx.arc(p.x, p.y, worldLengthToScreen(cam, fp.radius), 0, Math.PI * 2);
    } else {
      const px = -fp.axis.y;
      const py = fp.axis.x;
      const corners = [
        { x: o.pos.x + fp.axis.x * fp.halfWidth + px * fp.halfHeight, y: o.pos.y + fp.axis.y * fp.halfWidth + py * fp.halfHeight },
        { x: o.pos.x + fp.axis.x * fp.halfWidth - px * fp.halfHeight, y: o.pos.y + fp.axis.y * fp.halfWidth - py * fp.halfHeight },
        { x: o.pos.x - fp.axis.x * fp.halfWidth - px * fp.halfHeight, y: o.pos.y - fp.axis.y * fp.halfWidth - py * fp.halfHeight },
        { x: o.pos.x - fp.axis.x * fp.halfWidth + px * fp.halfHeight, y: o.pos.y - fp.axis.y * fp.halfWidth + py * fp.halfHeight },
      ];
      const s0 = worldToScreen(cam, corners[0]!);
      ctx.moveTo(s0.x, s0.y);
      for (let i = 1; i < corners.length; i++) {
        const s = worldToScreen(cam, corners[i]!);
        ctx.lineTo(s.x, s.y);
      }
      ctx.lineTo(s0.x, s0.y); // close the polygon (Canvas2D has no closePath)
    }
    ctx.stroke();
  }
}

/**
 * Fill the walkable ground in the passability overlay color, revealing the open routes
 * between objectives. Samples an occupancy {@link NavGrid} at a coarse (dot-diameter)
 * cell — a visualization of where a dot can stand, sampled more coarsely than the
 * validator's own grid to stay light on the redraw.
 */
function fillPassability(ctx: Canvas2D, map: MapData, cam: Camera): void {
  const grid = new NavGrid({ width: map.bounds.width, height: map.bounds.height, obstacles: obstaclesOf(map), cellSize: DOT_DIAMETER });
  const half = grid.cellSize / 2;
  ctx.fillStyle = PLAYGROUND_COLORS.passability;
  for (let iy = 0; iy < grid.rows; iy++) {
    for (let ix = 0; ix < grid.cols; ix++) {
      if (grid.isBlockedCell(ix, iy)) continue;
      const c = grid.centerOf(ix, iy);
      // Clamp the far corner to the map bounds so a ceil'd edge cell paints no sliver
      // into the letterbox (mirrors renderFog).
      const a = worldToScreen(cam, { x: c.x - half, y: c.y - half });
      const b = worldToScreen(cam, {
        x: Math.min(c.x + half, map.bounds.width),
        y: Math.min(c.y + half, map.bounds.height),
      });
      ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    }
  }
}

/** Ring each side's spawn zone in its team color, so the preview shows where armies muster. */
function drawSpawns(ctx: Canvas2D, map: MapData, cam: Camera): void {
  ctx.lineWidth = SPAWN_RING_WIDTH;
  for (const zone of spawnZonesOf(map)) {
    const p = worldToScreen(cam, zone.pos);
    ctx.strokeStyle = teamColor(zone.side);
    ctx.beginPath();
    ctx.arc(p.x, p.y, worldLengthToScreen(cam, zone.radius), 0, Math.PI * 2);
    ctx.stroke();
  }
}

/**
 * Draw the whole playground for a viewport: the map preview (when the current seed
 * produced a valid map) with any inspection overlay, an opaque control bar, the
 * header (mode · theme · seed), the validation report (validated + attempts, or the
 * failure reason and the rejected candidates), and the "Play this map" button (muted
 * when there is no valid map).
 */
export function renderPlayground(ctx: Canvas2D & HudSurface, view: PlaygroundView, viewport: Viewport): void {
  const { width, height } = viewport;
  const { state, result } = view;
  const buttons = playgroundLayout(viewport);
  const bh = barHeight(viewport);
  const playButton = buttons.find((b) => b.region.kind === 'play')!;

  const titleFont = Math.round(height * TITLE_FONT_FRACTION);
  const statusFont = Math.round(height * STATUS_FONT_FRACTION);
  const lineFont = Math.round(height * LINE_FONT_FRACTION);
  const labelFont = Math.round(bh * LABEL_FONT_FRACTION);

  // The stacked top text block: header line + validation lines. Its bottom bounds the
  // preview band so text never overlaps the map.
  const rejected = result.rejected.slice(-MAX_REJECTED_LINES);
  const statusLines = result.ok
    ? [`VALIDATED · ${result.attempts} attempt(s)`]
    : ['REJECTED', result.reason];
  const rejectedLines = rejected.map((r) => `#${r.attempt} [${r.code}] ${r.reason}`);
  const headerY = bh + Math.round(titleFont * 1.1);
  let textY = headerY + Math.round(titleFont * 1.2);
  const lineStep = Math.round(lineFont * 1.35);
  const topTextBottom = textY + (statusLines.length + rejectedLines.length) * lineStep;

  // 1. The map preview (only when a valid map exists), then its overlays.
  if (result.ok) {
    const cam = previewCamera(result.map, viewport, topTextBottom, playButton.rect.y);
    renderFrame(ctx, { dots: [], capturePoints: capturePointsOf(result.map), obstacles: obstaclesOf(result.map) }, cam, viewport);
    drawSpawns(ctx, result.map, cam);
    if (state.overlay === 'passability') fillPassability(ctx, result.map, cam);
    else if (state.overlay === 'footprints') outlineObstacles(ctx, result.map, cam);
  } else {
    ctx.fillStyle = COLORS.background;
    ctx.fillRect(0, 0, width, height);
  }

  // 2. The control bar: opaque controls that tile the whole bar (selected theme highlighted).
  for (const b of buttons) {
    if (b.region.kind === 'play') continue; // drawn last, in the bottom bar
    const selected = b.region.kind === 'theme' && b.region.theme === state.theme;
    ctx.fillStyle = selected ? PLAYGROUND_COLORS.selected : PLAYGROUND_COLORS.button;
    ctx.fillRect(b.rect.x, b.rect.y, b.rect.width, b.rect.height);
    const label = b.region.kind === 'overlay' ? `OVERLAY: ${state.overlay.toUpperCase()}` : b.label;
    drawText(ctx, label, b.rect.x + b.rect.width / 2, b.rect.y + b.rect.height / 2, labelFont, COLORS.hudText, 'center');
  }

  // 3. Header: game type, theme, and the resolved seed (always visible and copyable).
  drawText(ctx, `5CP · ${themeLabel(state.theme)} · SEED ${state.seed}`, width / 2, headerY, titleFont, COLORS.hudText, 'center');

  // 4. Validation report on a scrim, left-aligned under the header.
  const pad = Math.round(width * 0.02);
  const blockHeight = (statusLines.length + rejectedLines.length) * lineStep + pad;
  ctx.fillStyle = COLORS.hudScrim;
  ctx.fillRect(0, textY - Math.round(lineStep / 2), width, blockHeight);
  for (const line of statusLines) {
    drawText(ctx, line, pad, textY, statusFont, result.ok ? COLORS.hudText : COLORS.hudWarning, 'left');
    textY += lineStep;
  }
  for (const line of rejectedLines) {
    drawText(ctx, line, pad, textY, lineFont, COLORS.route, 'left');
    textY += lineStep;
  }

  // 5. "Play this map" — muted when the current seed produced no valid map.
  ctx.fillStyle = result.ok ? PLAYGROUND_COLORS.selected : PLAYGROUND_COLORS.disabled;
  ctx.fillRect(playButton.rect.x, playButton.rect.y, playButton.rect.width, playButton.rect.height);
  drawText(
    ctx,
    playButton.label,
    playButton.rect.x + playButton.rect.width / 2,
    playButton.rect.y + playButton.rect.height / 2,
    labelFont,
    COLORS.hudText,
    'center',
  );
}
