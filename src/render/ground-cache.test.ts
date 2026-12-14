import { describe, expect, it } from 'vitest';
import { rectFootprint } from '../core/footprint';
import { createObstacle } from '../core/obstacle';
import { fitCamera, worldToScreen } from './camera';
import type { Camera, Viewport } from './camera';
import { CameraMotion, GroundCache, GroundOverview, OVERVIEW_MAX_PX, SETTLE_MS } from './ground-cache';
import type { GroundPlan, GroundView } from './ground-cache';

const WORLD = { width: 200, height: 100 };
const VIEWPORT = { width: 800, height: 400 };
const SCENERY: GroundView['scenery'] = [];

function view(overrides: Partial<GroundView> = {}): GroundView {
  return {
    viewport: VIEWPORT,
    cam: fitCamera(WORLD, VIEWPORT),
    obstacles: [],
    scenery: SCENERY,
    assetsReady: 0,
    ...overrides,
  };
}

function panned(cam: Camera, dx: number, dy: number): Camera {
  return { ...cam, offsetX: cam.offsetX + dx, offsetY: cam.offsetY + dy };
}

/** Whether the layer, placed as planned, covers the whole screen. */
function covers(plan: GroundPlan, viewport: Viewport): boolean {
  return plan.x <= 0 && plan.y <= 0
    && plan.x + plan.size.width >= viewport.width && plan.y + plan.size.height >= viewport.height;
}

/** The placed layer shows each world point where the live camera puts it, and covers the screen. */
function expectLayerUnderCamera(plan: GroundPlan, cam: Camera): void {
  for (const p of [{ x: 0, y: 0 }, { x: 37, y: 81 }, { x: 200, y: 100 }]) {
    const painted = worldToScreen(plan.cam, p);
    const live = worldToScreen(cam, p);
    expect(painted.x + plan.x).toBeCloseTo(live.x, 9);
    expect(painted.y + plan.y).toBeCloseTo(live.y, 9);
  }
  expect(covers(plan, VIEWPORT)).toBe(true);
}

describe('GroundCache', () => {
  it('paints the ground once, then reuses it while nothing about it changes', () => {
    const cache = new GroundCache();
    expect(cache.plan(view()).repaint).toBe(true);
    expect(cache.plan(view()).repaint).toBe(false);
  });

  it('slides the painted ground under a small pan, with either camera orientation', () => {
    for (const flip of [false, true]) {
      const cache = new GroundCache();
      const cam = fitCamera(WORLD, VIEWPORT, 0, flip);
      expectLayerUnderCamera(cache.plan(view({ cam })), cam);
      const moved = panned(cam, 13.5, -9);

      const plan = cache.plan(view({ cam: moved }));

      expect(plan.repaint).toBe(false);
      expectLayerUnderCamera(plan, moved);
    }
  });

  it('never shows ground it has not painted, however far the view pans', () => {
    const cam = fitCamera(WORLD, VIEWPORT);
    let reused = 0, repainted = 0;
    for (let d = -300; d <= 300; d += 7) {
      for (const [dx, dy] of [[d, 0], [0, d], [d, d]] as const) {
        const cache = new GroundCache();
        cache.plan(view({ cam }));
        const plan = cache.plan(view({ cam: panned(cam, dx, dy) }));
        if (plan.repaint) repainted++; else reused++;
        expect(plan.repaint || covers(plan, VIEWPORT)).toBe(true);
      }
    }
    expect(reused).toBeGreaterThan(0);
    expect(repainted).toBeGreaterThan(0);
  });

  it('repaints on a zoom, a flip, a resize or a new world size', () => {
    const cam = fitCamera(WORLD, VIEWPORT);
    const resized = { width: 900, height: 400 };
    const nextViews = [
      view({ cam: { ...cam, scale: cam.scale * 1.1 } }),
      view({ cam: { ...cam, flip: true } }),
      view({ viewport: resized, cam: fitCamera(WORLD, resized) }),
      view({ cam: { ...cam, worldWidth: 220 } }),
    ];
    for (const next of nextViews) {
      const cache = new GroundCache();
      cache.plan(view({ cam }));
      expect(cache.plan(next).repaint).toBe(true);
    }
  });

  it('repaints when an obstacle is switched off or back on, though the list is the same array', () => {
    const wall = createObstacle({ id: 'wall', pos: { x: 50, y: 50 }, footprint: rectFootprint(4, 4, { x: 1, y: 0 }) });
    const gate = createObstacle({ id: 'gate', pos: { x: 60, y: 50 }, footprint: rectFootprint(4, 4, { x: 1, y: 0 }) });
    const active = [wall, gate];
    const cache = new GroundCache();
    cache.plan(view({ obstacles: active }));

    active.splice(1, 1);
    expect(cache.plan(view({ obstacles: active })).repaint).toBe(true);
    expect(cache.plan(view({ obstacles: active })).repaint).toBe(false);

    active.push(gate);
    expect(cache.plan(view({ obstacles: active })).repaint).toBe(true);
  });

  it('repaints when more artwork has loaded or a different scenery list arrives', () => {
    const cache = new GroundCache();
    cache.plan(view({ assetsReady: 3 }));
    expect(cache.plan(view({ assetsReady: 4 })).repaint).toBe(true);
    expect(cache.plan(view({ assetsReady: 4, scenery: [] })).repaint).toBe(true);
  });
});

describe('CameraMotion', () => {
  it('is still until the camera changes, and for SETTLE_MS after it last changed', () => {
    const motion = new CameraMotion();
    const cam = fitCamera(WORLD, VIEWPORT);
    expect(motion.update(cam, 0)).toBe(false);
    expect(motion.update(cam, 16)).toBe(false);
    const zoomed = { ...cam, scale: cam.scale * 1.1 };
    expect(motion.update(zoomed, 32)).toBe(true);
    expect(motion.update(panned(zoomed, 5, 0), 48)).toBe(true);
    expect(motion.update(panned(zoomed, 5, 0), 48 + SETTLE_MS - 1)).toBe(true);
    expect(motion.update(panned(zoomed, 5, 0), 48 + SETTLE_MS)).toBe(false);
  });
});

describe('GroundOverview', () => {
  it('paints the whole world once and stretches it under any camera', () => {
    const overview = new GroundOverview();
    const fit = fitCamera(WORLD, VIEWPORT);
    const first = overview.plan(view({ cam: fit }));
    expect(first.repaint).toBe(true);
    const zoomed = { ...fit, scale: fit.scale * 3, offsetX: -500, offsetY: -120 };
    const plan = overview.plan(view({ cam: zoomed }));
    expect(plan.repaint).toBe(false);
    for (const p of [{ x: 0, y: 0 }, { x: 37, y: 81 }, { x: 200, y: 100 }]) {
      const inOverview = worldToScreen(plan.cam, p);
      const live = worldToScreen(zoomed, p);
      expect(plan.x + inOverview.x * plan.width / plan.world.width).toBeCloseTo(live.x, 9);
      expect(plan.y + inOverview.y * plan.height / plan.world.height).toBeCloseTo(live.y, 9);
    }
  });

  it('keeps a flipped view flipped', () => {
    const overview = new GroundOverview();
    const cam = fitCamera(WORLD, VIEWPORT, 0, true);
    const plan = overview.plan(view({ cam }));
    const p = { x: 30, y: 20 };
    const inOverview = worldToScreen(plan.cam, p);
    const live = worldToScreen(cam, p);
    expect(plan.x + inOverview.x * plan.width / plan.world.width).toBeCloseTo(live.x, 9);
    expect(plan.y + inOverview.y * plan.height / plan.world.height).toBeCloseTo(live.y, 9);
  });

  it('covers the viewport at full zoom-out, capped in size', () => {
    const overview = new GroundOverview();
    const plan = overview.plan(view());
    expect(plan.size.width).toBeGreaterThanOrEqual(VIEWPORT.width);
    expect(plan.size.height).toBeGreaterThanOrEqual(VIEWPORT.height);
    const big = new GroundOverview().plan(view({ viewport: { width: 8000, height: 4000 }, cam: fitCamera(WORLD, { width: 8000, height: 4000 }) }));
    expect(Math.max(big.size.width, big.size.height)).toBeLessThanOrEqual(OVERVIEW_MAX_PX);
  });

  it('paints again when an obstacle switches or artwork loads', () => {
    const overview = new GroundOverview();
    overview.plan(view());
    expect(overview.plan(view({ assetsReady: 1 })).repaint).toBe(true);
    const gate = createObstacle({ id: 'g', pos: { x: 10, y: 10 }, footprint: rectFootprint(2, 2, { x: 1, y: 0 }) });
    expect(overview.plan(view({ assetsReady: 1, obstacles: [gate] })).repaint).toBe(true);
    expect(overview.plan(view({ assetsReady: 1, obstacles: [gate] })).repaint).toBe(false);
  });
});

describe('GroundCache.reusable', () => {
  it('says whether plan would slide the layer rather than paint it', () => {
    const cache = new GroundCache();
    expect(cache.reusable(view())).toBe(false);
    cache.plan(view());
    expect(cache.reusable(view())).toBe(true);
    const cam = fitCamera(WORLD, VIEWPORT);
    expect(cache.reusable(view({ cam: { ...cam, scale: cam.scale * 2 } }))).toBe(false);
  });
});
