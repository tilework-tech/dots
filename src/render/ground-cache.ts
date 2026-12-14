/**
 * When the field's static ground — terrain, scenery, walls, buildings and obstacle
 * art — can be reused from an offscreen layer rather than drawn again. The layer is
 * the viewport plus a margin on every side, painted through a camera shifted by
 * that margin, so a small pan only slides it; a pan past the margin, a zoom, a flip,
 * a resize, an obstacle switched on or off, a scenery change or newly loaded artwork
 * paints it afresh. Pure and DOM-free: the app owns the layer and does the painting.
 */

import type { MapScenery } from '../core/map';
import type { Obstacle } from '../core/obstacle';
import type { Camera, Viewport } from './camera';

/** What the ground looks like this frame. */
export interface GroundView {
  viewport: Viewport;
  cam: Camera;
  /** The obstacles switched on (the simulation rebuilds this array in place). */
  obstacles: readonly Obstacle[];
  scenery: readonly MapScenery[] | undefined;
  /** How many of the ground's images have loaded. */
  assetsReady: number;
}

/** How to show the ground this frame. */
export interface GroundPlan {
  /** Whether the layer must be painted (again) before it is shown. */
  repaint: boolean;
  /** The layer's size, in device pixels. */
  size: Viewport;
  /** The camera the layer is (or was) painted through. */
  cam: Camera;
  /** Where the layer's top-left corner goes on screen. */
  x: number;
  y: number;
}

/** The layer's spare pixels on each side: a quarter of the shorter side, at most 128. */
function marginFor(viewport: Viewport): number {
  return Math.min(128, Math.ceil(Math.min(viewport.width, viewport.height) / 4));
}

export class GroundCache {
  private painted: {
    viewport: Viewport;
    cam: Camera;
    layerCam: Camera;
    margin: number;
    obstacles: Obstacle[];
    scenery: readonly MapScenery[] | undefined;
    assetsReady: number;
  } | null = null;

  /** Whether the painted layer can be slid under `view` without painting it again. */
  reusable(view: GroundView): boolean {
    const { viewport, cam } = view;
    const last = this.painted;
    return last !== null
      && last.viewport.width === viewport.width && last.viewport.height === viewport.height
      && last.cam.scale === cam.scale && last.cam.flip === cam.flip
      && last.cam.worldWidth === cam.worldWidth && last.cam.worldHeight === cam.worldHeight
      && Math.abs(cam.offsetX - last.cam.offsetX) <= last.margin
      && Math.abs(cam.offsetY - last.cam.offsetY) <= last.margin
      && last.scenery === view.scenery && last.assetsReady === view.assetsReady
      && last.obstacles.length === view.obstacles.length
      && view.obstacles.every((o, i) => last.obstacles[i] === o);
  }

  plan(view: GroundView): GroundPlan {
    const { viewport, cam } = view;
    const last = this.painted;
    if (last !== null && this.reusable(view)) {
      const size = { width: viewport.width + 2 * last.margin, height: viewport.height + 2 * last.margin };
      return {
        repaint: false,
        size,
        cam: last.layerCam,
        x: cam.offsetX - last.layerCam.offsetX,
        y: cam.offsetY - last.layerCam.offsetY,
      };
    }
    const margin = marginFor(viewport);
    const layerCam = { ...cam, offsetX: cam.offsetX + margin, offsetY: cam.offsetY + margin };
    this.painted = {
      viewport: { ...viewport },
      cam: { ...cam },
      layerCam,
      margin,
      obstacles: view.obstacles.slice(),
      scenery: view.scenery,
      assetsReady: view.assetsReady,
    };
    return {
      repaint: true,
      size: { width: viewport.width + 2 * margin, height: viewport.height + 2 * margin },
      cam: layerCam,
      x: -margin,
      y: -margin,
    };
  }
}

/** How long the camera must hold still before the sharp layer is painted again. */
export const SETTLE_MS = 150;
/** Longest side of the whole-map overview, in pixels. */
export const OVERVIEW_MAX_PX = 2048;

/**
 * Whether the view is moving: the (unshaken) camera changed within the last
 * {@link SETTLE_MS}. While it moves, a ground layer that no longer fits is not painted
 * again each frame; the overview stands in until the camera settles.
 */
export class CameraMotion {
  private last: Camera | null = null;
  private movedAt = -Infinity;

  update(cam: Camera, now: number): boolean {
    const last = this.last;
    if (last !== null && (last.scale !== cam.scale || last.offsetX !== cam.offsetX
      || last.offsetY !== cam.offsetY || last.flip !== cam.flip)) this.movedAt = now;
    this.last = { ...cam };
    return now - this.movedAt < SETTLE_MS;
  }
}

/** How to show the whole-map overview this frame. */
export interface OverviewPlan {
  /** Whether the overview must be painted (again) before it is shown. */
  repaint: boolean;
  /** The overview's size, in pixels: the world at {@link cam}'s scale. */
  size: Viewport;
  /** The camera the overview is (or was) painted through: no offsets, the view's flip. */
  cam: Camera;
  /** The world rectangle's extent within the overview, in its pixels. */
  world: Viewport;
  /** Where the world rectangle goes on screen, scaled to the live camera. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The whole world painted once, at a scale that covers the viewport at full zoom-out
 * (capped at {@link OVERVIEW_MAX_PX}), and stretched under a moving camera.
 */
export class GroundOverview {
  private painted: {
    cam: Camera;
    obstacles: Obstacle[];
    scenery: readonly MapScenery[] | undefined;
    assetsReady: number;
  } | null = null;

  plan(view: GroundView): OverviewPlan {
    const { viewport, cam } = view;
    const cover = Math.max(viewport.width / cam.worldWidth, viewport.height / cam.worldHeight);
    const scale = Math.min(cover, OVERVIEW_MAX_PX / cam.worldWidth, OVERVIEW_MAX_PX / cam.worldHeight);
    const last = this.painted;
    const reuse = last !== null && last.cam.scale === scale && last.cam.flip === cam.flip
      && last.cam.worldWidth === cam.worldWidth && last.cam.worldHeight === cam.worldHeight
      && last.scenery === view.scenery && last.assetsReady === view.assetsReady
      && last.obstacles.length === view.obstacles.length
      && view.obstacles.every((o, i) => last.obstacles[i] === o);
    const overviewCam = reuse ? last.cam
      : { scale, offsetX: 0, offsetY: 0, flip: cam.flip, worldWidth: cam.worldWidth, worldHeight: cam.worldHeight };
    if (!reuse) {
      this.painted = { cam: overviewCam, obstacles: view.obstacles.slice(), scenery: view.scenery, assetsReady: view.assetsReady };
    }
    return {
      repaint: !reuse,
      size: { width: Math.ceil(cam.worldWidth * scale), height: Math.ceil(cam.worldHeight * scale) },
      cam: overviewCam,
      world: { width: cam.worldWidth * scale, height: cam.worldHeight * scale },
      x: cam.offsetX,
      y: cam.offsetY,
      width: cam.worldWidth * cam.scale,
      height: cam.worldHeight * cam.scale,
    };
  }
}
