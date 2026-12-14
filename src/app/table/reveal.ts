/**
 * From the table into a match without a cut. The camera lands on a drawing of the
 * match's map (a plan on the sheet, or a mission chart beside it) at the screen rectangle
 * the game will draw that map into (`menu/landing.ts`). Once it is still, the table is
 * lifted into a layer above everything, the match is launched underneath it, and the
 * game's first frame reports where it really drew the map: the camera eases onto that
 * (the HUD can push the game's margins out a little), then the table fades away over the
 * live game. Loading happens while the picture is still, so no stall shows as a hitch.
 */
import { chartFlight, landingMargins, landingShot, predictWorldRect, rememberMargins } from '../../menu/landing';
import type { MarginMemory, MatchKind } from '../../menu/landing';
import type { Shot } from '../../menu/shots';
import type { TableStage } from './stage';

type Rect = { x: number; y: number; width: number; height: number };

export interface MatchLanding {
  stage: TableStage;
  /** Where the match's map is drawn, sheet units. */
  plan: Rect;
  /** A mission flies over the table to its chart; a skirmish moves straight in to its plan. */
  kind: MatchKind;
  /** The screen that started the match: removed once the table has been lifted out of it. */
  leave: () => void;
}

/** How long the table takes to land (ms): straight in, or flown across the table to a chart. */
export const LAND_MS = 1100;
export const FLY_MS = 1900;
const CORRECT_MS = 240;
/** On a narrow screen the game starts zoomed in on the army: the landing eases on into that. */
const ZOOM_IN_MS = 650;
/** The game starts zoomed in on canvases narrower than this (CSS px; `runMatch` in `main.ts`). */
const ZOOMED_BELOW = 700;
const FADE_MS = 520;
/** If a match never reports its first frame, the table still goes. */
const GIVE_UP_MS = 4000;

/** What this page's matches have shown about where the game draws its map. */
let memory: MarginMemory = {};

/** Device pixels per sheet unit a drawing of `plan` needs to be sharp once landed. */
export function landingPx(plan: Rect, bounds: { width: number; height: number }, kind: MatchKind): number {
  const viewport = { width: innerWidth, height: innerHeight };
  const screen = predictWorldRect(bounds, viewport, landingMargins(viewport, kind, memory));
  const zoom = innerWidth < ZOOMED_BELOW ? 2 : 1;
  return Math.min(4096 / (plan.width + 20), (screen.width / plan.width) * zoom * (devicePixelRatio || 1));
}

/**
 * Land `landing.stage` on `landing.plan` (a map of `bounds`), then call `launch` with a
 * callback the match calls with its first frame's map rectangle (CSS px).
 */
export function landOnMatch(landing: MatchLanding, bounds: { width: number; height: number }, launch: (drawn: (rect: Rect, zoom: number) => void) => void): void {
  const { stage, plan } = landing;
  const width = innerWidth;
  const height = innerHeight;
  const viewport = { width, height };
  const predicted = predictWorldRect(bounds, viewport, landingMargins(viewport, landing.kind, memory));
  const to = landingShot(plan, predicted, width, height);
  const fly = landing.kind === 'mission';
  const ms = stage.reducedMotion ? 0 : fly ? FLY_MS : LAND_MS;
  const via: Shot | undefined = fly ? chartFlight(stage.current(), to).via : undefined;
  stage.setInset(0, ms);
  stage.land(to, ms, via);
  setTimeout(() => {
    const layer = document.createElement('div');
    layer.className = 'table-reveal';
    // Opaque, it takes the taps: nothing reaches the game until the game can be seen.
    layer.style.cssText = 'position:fixed;inset:0;z-index:2147483000';
    document.body.append(layer);
    layer.append(stage.element);
    landing.leave();
    let done = false;
    const fade = (): void => {
      if (done) return;
      done = true;
      layer.style.pointerEvents = 'none';
      const out = layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: stage.reducedMotion ? 200 : FADE_MS, easing: 'ease-in-out', fill: 'forwards' });
      void out.finished.then(() => { stage.dispose(); layer.remove(); });
    };
    let giveUp = 0;
    try {
      launch((rect, zoom) => {
        clearTimeout(giveUp);
        // The screen may have turned during the flight: land on what the game drew, at the size it drew it.
        const now = { width: innerWidth, height: innerHeight };
        if (zoom === 1) memory = rememberMargins(memory, now, landing.kind, bounds, rect);
        (window as { __dotsLanding?: unknown }).__dotsLanding = { predicted, drawn: rect, zoom };
        const off = Math.max(Math.abs(rect.x - predicted.x), Math.abs(rect.y - predicted.y), Math.abs(rect.width - predicted.width));
        if (off < 0.5 && now.width === width && now.height === height) { fade(); return; }
        const settle = stage.reducedMotion ? 0 : zoom > 1 ? ZOOM_IN_MS : CORRECT_MS;
        stage.frame(landingShot(plan, rect, now.width, now.height), settle);
        setTimeout(fade, settle);
      });
    } catch (error) {
      fade();
      throw error;
    }
    if (!done) giveUp = window.setTimeout(fade, GIVE_UP_MS);
  }, ms + 50);
}
