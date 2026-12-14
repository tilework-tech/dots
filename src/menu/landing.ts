/**
 * Landing the table on a match's first frame. A match draws its whole map fitted to the
 * screen; the table ends a Start on a drawing of that same map (a plan on the sheet, or
 * a mission chart lying beside the war map) framed so the drawing covers exactly the
 * screen rectangle the game will draw the map into, then fades over the live game. Pure;
 * `app/table/reveal.ts` and the screens that start matches drive it.
 */
import { SHEET } from './shots';
import type { Shot } from './shots';

type Rect = { x: number; y: number; width: number; height: number };
type Size = { width: number; height: number };

/** The wooden table top in sheet units (the 3D scene's table plane, centred on the sheet). */
export const TABLE: Rect = Object.freeze({ x: SHEET.width / 2 - SHEET.width * 1.6, y: SHEET.height / 2 - SHEET.width * 0.8, width: SHEET.width * 3.2, height: SHEET.width * 1.6 });

/** The game's margin round its whole-map fit before the HUD is measured (CSS px). */
const GAME_MARGIN = 16;

export type Margins = { top: number; right: number; bottom: number; left: number };
export type MatchKind = 'mission' | 'skirmish';
/** What matches have shown about the HUD's room on each screen size, by kind of match. */
export type MarginMemory = Readonly<Record<string, Margins>>;
const key = (viewport: Size, kind: MatchKind): string => `${Math.round(viewport.width)}x${Math.round(viewport.height)}|${kind}`;

/**
 * The room the game's HUD will leave round the map: what a match on this screen size
 * showed before, else a guess from the HUD's usual layout (its top bar and bottom strip;
 * a mission also has its dialogue box at the top). Measured in headless Chrome
 * (2026-11-19): desktop 1280x800 skirmish 65/66 top/bottom, mission 142/66; landscape
 * phone 844x390 skirmish 53/16, mission 98/16. A wrong guess costs only a short eased
 * correction once the first frame is drawn (`reveal.ts`).
 */
export function landingMargins(viewport: Size, kind: MatchKind, memory: MarginMemory): Margins {
  const known = memory[key(viewport, kind)];
  if (known) return known;
  const short = viewport.height < 500;
  const top = kind === 'mission' ? (short ? 98 : 142) : (short ? 53 : 65);
  return { top, right: GAME_MARGIN, bottom: short ? GAME_MARGIN : 66, left: GAME_MARGIN };
}

/** `memory` plus the margins a match on `viewport` showed by drawing its `bounds` map at `drawn`. */
export function rememberMargins(memory: MarginMemory, viewport: Size, kind: MatchKind, bounds: Size, drawn: Rect): MarginMemory {
  const guess = landingMargins(viewport, kind, memory);
  const heightBound = drawn.width / bounds.width < (viewport.width - guess.left - guess.right) / bounds.width - 1e-6;
  const margins = heightBound
    ? { ...guess, top: drawn.y, bottom: viewport.height - drawn.y - drawn.height }
    : (() => {
      // Only the difference of top and bottom shows when the width binds; keep the guess's total.
      const total = guess.top + guess.bottom;
      const top = drawn.y - (viewport.height - total - drawn.height) / 2;
      return { left: drawn.x, right: viewport.width - drawn.x - drawn.width, top, bottom: total - top };
    })();
  return { ...memory, [key(viewport, kind)]: margins };
}

/**
 * Where the game will draw a map of `bounds` on a `viewport` (CSS px): the whole map
 * fitted inside the margins (`landingMargins`), centred between them.
 */
export function predictWorldRect(bounds: Size, viewport: Size, margins: Margins = { top: GAME_MARGIN, right: GAME_MARGIN, bottom: GAME_MARGIN, left: GAME_MARGIN }): Rect {
  const w = viewport.width - margins.left - margins.right;
  const h = viewport.height - margins.top - margins.bottom;
  const scale = Math.max(0, Math.min(w / bounds.width, h / bounds.height));
  return { x: margins.left + (w - bounds.width * scale) / 2, y: margins.top + (h - bounds.height * scale) / 2, width: bounds.width * scale, height: bounds.height * scale };
}

/** The shot (no inset) that puts sheet rect `plan` exactly over screen rect `screen` on a `width` × `height` view. */
export function landingShot(plan: Rect, screen: Rect, width: number, height: number): Shot {
  const s = screen.width / plan.width;
  const tx = screen.x - plan.x * s;
  const ty = screen.y - plan.y * s;
  // fitShot: s = min(width, height / aspect) / shot.width, tx = width / 2 - shot.x * s.
  return { x: (width / 2 - tx) / s, y: (height / 2 - ty) / s, width: Math.min(width, height / (SHEET.height / SHEET.width)) / s };
}

/** The largest map drawing on a chart, sheet units. */
const CHART_PLAN = Object.freeze({ width: 620, height: 400 });
const CHART_MARGIN = 34;
const CHART_TITLE = 64;
/** Wood between the war map's right edge and the chart. */
const CHART_GAP = 110;

/**
 * A mission's chart: a sheet of paper lying on the table right of the war map, with the
 * mission's map drawn whole (`plan`, at the map's proportions) under a title band.
 */
export function missionChart(bounds: Size): { paper: Rect; plan: Rect; title: { x: number; y: number } } {
  const k = Math.min(CHART_PLAN.width / bounds.width, CHART_PLAN.height / bounds.height);
  const pw = bounds.width * k;
  const ph = bounds.height * k;
  const paper = { width: pw + CHART_MARGIN * 2, height: ph + CHART_MARGIN + CHART_TITLE };
  const x = SHEET.width + CHART_GAP;
  const y = SHEET.height / 2 - paper.height / 2;
  return {
    paper: { x, y, ...paper },
    plan: { x: x + CHART_MARGIN, y: y + CHART_TITLE, width: pw, height: ph },
    title: { x: x + CHART_MARGIN, y: y + CHART_TITLE * 0.62 },
  };
}

/** The flight from `from` across the table to the chart: up to a shot holding both ends, then down onto `to`. */
export function chartFlight(from: Shot, to: Shot): { via: Shot } {
  const dx = Math.abs(to.x - from.x);
  const width = Math.max(from.width, to.width) + dx * 0.55;
  return { via: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2, width } };
}
