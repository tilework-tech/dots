import { describe, expect, it } from 'vitest';
import {
  EDGE_PAN_BAND, EDGE_PAN_SPEED, MapNavigation, NavigationPointers, PanFling,
  edgePanVelocity,
} from './navigation';
import type { EdgePanInput } from './navigation';
import { screenToWorld, worldToScreen, shakeCamera } from './camera';

const world = { width: 200, height: 100 };
const viewport = { width: 400, height: 300 };
describe('wheel navigation', () => {
  const anchor = { x: 130, y: 110 };
  for (const flip of [false, true]) {
    it.each([
      { deltaMode: 0, deltaX: 12.5, deltaY: -3.25, dx: 12.5, dy: -3.25 },
      { deltaMode: 1, deltaX: -2, deltaY: 3, dx: -40, dy: 60 },
      { deltaMode: 2, deltaX: 1, deltaY: -1, dx: 400, dy: -300 },
    ])(`scrolls in screen units without changing scale, mode=$deltaMode, flip=${flip}`, ({ dx, dy, ...input }) => {
      const nav = new MapNavigation(world, flip);
      nav.zoom = 4;
      const before = nav.camera(viewport);
      nav.wheel(viewport, anchor, { ...input, ctrlKey: false });
      const after = nav.camera(viewport);
      expect(after.scale).toBe(before.scale);
      expect(after.offsetX).toBeCloseTo(before.offsetX - dx);
      expect(after.offsetY).toBeCloseTo(before.offsetY - dy);
    });

    it(`zooms at the cursor with Ctrl even on diagonal input, flip=${flip}`, () => {
      const nav = new MapNavigation(world, flip);
      nav.zoom = 2;
      const before = nav.camera(viewport);
      const point = screenToWorld(before, anchor);
      nav.wheel(viewport, anchor, { ctrlKey: true, deltaMode: 1, deltaX: 2, deltaY: -3 });
      const zoomed = nav.camera(viewport);
      expect(zoomed.scale).toBeGreaterThan(before.scale);
      expect(worldToScreen(zoomed, point).x).toBeCloseTo(anchor.x);
      expect(worldToScreen(zoomed, point).y).toBeCloseTo(anchor.y);
      nav.wheel(viewport, anchor, { ctrlKey: true, deltaMode: 0, deltaX: 0, deltaY: 60 });
      expect(nav.camera(viewport).scale).toBeCloseTo(before.scale);
    });
  }

  it('stops at either map edge and keeps the fitted axis covered', () => {
    const nav = new MapNavigation(world);
    for (const direction of [1, -1]) {
      nav.wheel(viewport, anchor, { ctrlKey: false, deltaMode: 0, deltaX: direction * 1000, deltaY: 1000 });
      const cam = nav.camera(viewport);
      expect(cam.offsetX).toBe(direction === 1 ? -200 : 0);
      expect(cam.offsetY).toBe(0);
    }
  });
});

describe('match navigation', () => {
  for (const flip of [false, true]) {
    it(`keeps the pinch anchor under the fingers, flip=${flip}`, () => {
      const nav = new MapNavigation(world, flip);
      nav.zoom = 2;
      const anchor = { x: 160, y: 130 };
      const before = screenToWorld(nav.camera(viewport), anchor);
      nav.transform(viewport, anchor, { x: 180, y: 150 }, 1.5);
      const after = worldToScreen(nav.camera(viewport), before);
      expect(after.x).toBeCloseTo(180);
      expect(after.y).toBeCloseTo(150);
    });
    it(`bounds panning and survives rotation, flip=${flip}`, () => {
      const nav = new MapNavigation(world, flip);
      nav.zoom = 3;
      nav.transform(viewport, { x: 0, y: 0 }, { x: 100000, y: -100000 });
      for (const v of [viewport, { width: 300, height: 400 }]) {
        const cam = nav.camera(v);
        expect(cam.offsetX).toBeLessThanOrEqual(0);
        expect(cam.offsetX + cam.scale * world.width).toBeGreaterThanOrEqual(v.width);
        expect(cam.offsetY).toBeLessThanOrEqual(0);
        expect(cam.offsetY + cam.scale * world.height).toBeGreaterThanOrEqual(v.height);
      }
    });
  }
  for (const flip of [false, true]) {
    it(`keeps an off-centre pinch anchor under the fingers when zooming in from full zoom-out, flip=${flip}`, () => {
      const wide = { width: 400, height: 100 };
      const nav = new MapNavigation(wide, flip);
      for (const anchor of [{ x: 100, y: 120 }, { x: 300, y: 180 }, { x: 30, y: 190 }]) {
        nav.reset();
        const before = screenToWorld(nav.camera(viewport), anchor);
        let finger = anchor;
        for (const step of [1.2, 1.3, 1.5, 1.4]) {
          const next = { x: finger.x + 3, y: finger.y - 2 };
          nav.transform(viewport, finger, next, step);
          finger = next;
          const after = worldToScreen(nav.camera(viewport), before);
          expect(Math.hypot(after.x - finger.x, after.y - finger.y)).toBeLessThan(0.5);
        }
      }
    });
  }
  it('says which ways the view can still pan', () => {
    const nav = new MapNavigation(world);
    expect(nav.panRoom(viewport)).toEqual({ left: true, right: true, up: false, down: false });
    nav.zoom = 3;
    expect(nav.panRoom(viewport)).toEqual({ left: true, right: true, up: true, down: true });
    nav.transform(viewport, { x: 0, y: 0 }, { x: 100000, y: 100000 });
    expect(nav.panRoom(viewport)).toEqual({ left: false, right: true, up: false, down: true });
    nav.transform(viewport, { x: 0, y: 0 }, { x: -200000, y: -200000 });
    expect(nav.panRoom(viewport)).toEqual({ left: true, right: false, up: true, down: false });
  });
  it('limits zoom and returns to full zoom-out', () => {
    const nav = new MapNavigation(world);
    nav.transform(viewport, { x: 200, y: 150 }, { x: 200, y: 150 }, 1000);
    const max = nav.zoom;
    expect(max).toBeLessThan(1000);
    nav.transform(viewport, { x: 200, y: 150 }, { x: 200, y: 150 }, 1000);
    expect(nav.zoom).toBe(max);
    nav.transform(viewport, { x: 10, y: 10 }, { x: 200, y: 150 }, 0.0001);
    expect(nav.zoom).toBe(1);
    expect(nav.camera(viewport).scale).toBeCloseTo(3);
  });
  it('reset() snaps zoom and center back to full zoom-out', () => {
    const nav = new MapNavigation(world);
    nav.transform(viewport, { x: 200, y: 150 }, { x: 200, y: 150 }, 4);
    nav.transform(viewport, { x: 0, y: 0 }, { x: 100000, y: -100000 });
    expect(nav.zoom).toBeGreaterThan(1);
    expect(nav.center).not.toEqual({ x: world.width / 2, y: world.height / 2 });

    nav.reset();

    expect(nav.zoom).toBe(1);
    expect(nav.center).toEqual({ x: world.width / 2, y: world.height / 2 });
    const shown = worldToScreen(nav.camera(viewport), { x: world.width / 2, y: world.height / 2 });
    expect(shown.x).toBeCloseTo(viewport.width / 2);
    expect(shown.y).toBeCloseTo(viewport.height / 2);
  });
  it('does not resume troop input when one finger remains after a pinch', () => {
    const input = new NavigationPointers();
    input.down(1, { x: 10, y: 20 });
    expect(input.navigating).toBe(false);
    input.down(2, { x: 30, y: 20 });
    expect(input.pair()).toEqual({ center: { x: 20, y: 20 }, distance: 20 });
    expect(input.navigating).toBe(true);
    input.up(2);
    expect(input.navigating).toBe(true);
    input.down(3, { x: 30, y: 20 });
    input.up(1); input.up(3);
    expect(input.navigating).toBe(false);
  });
});

describe('edge panning', () => {
  const hover = (point: { x: number; y: number }, extra: Partial<EdgePanInput> = {}) =>
    edgePanVelocity({ point, viewport, pointerType: 'mouse', dragging: false, pannable: true, ...extra });
  const speed = (v: { x: number; y: number }) => Math.hypot(v.x, v.y);

  it('stays still away from the edges', () => {
    expect(speed(hover({ x: 200, y: 150 }))).toBe(0);
    expect(speed(hover({ x: EDGE_PAN_BAND, y: viewport.height - EDGE_PAN_BAND }))).toBe(0);
  });

  it('pans toward each edge the mouse rests against', () => {
    const left = hover({ x: 2, y: 150 });
    const right = hover({ x: viewport.width - 2, y: 150 });
    const top = hover({ x: 200, y: 2 });
    const bottom = hover({ x: 200, y: viewport.height - 2 });
    expect(left.x).toBeLessThan(0); expect(left.y).toBe(0);
    expect(right.x).toBeGreaterThan(0); expect(right.y).toBe(0);
    expect(top.y).toBeLessThan(0); expect(top.x).toBe(0);
    expect(bottom.y).toBeGreaterThan(0); expect(bottom.x).toBe(0);
  });

  it('pans diagonally in a corner at the same top speed as along an edge', () => {
    const corner = hover({ x: 0, y: 0 });
    expect(corner.x).toBeLessThan(0);
    expect(corner.y).toBeLessThan(0);
    expect(Math.abs(corner.x)).toBeCloseTo(Math.abs(corner.y));
    expect(speed(corner)).toBeCloseTo(EDGE_PAN_SPEED);
  });

  it('speeds up closer to the edge and tops out at the edge', () => {
    const inner = speed(hover({ x: EDGE_PAN_BAND - 1, y: 150 }));
    const middle = speed(hover({ x: EDGE_PAN_BAND / 2, y: 150 }));
    const edge = speed(hover({ x: 0, y: 150 }));
    expect(inner).toBeGreaterThan(0);
    expect(middle).toBeGreaterThan(inner);
    expect(edge).toBeGreaterThan(middle);
    expect(edge).toBeCloseTo(EDGE_PAN_SPEED);
  });

  it('treats the far edges like the near ones', () => {
    for (const d of [1, EDGE_PAN_BAND / 2]) {
      expect(speed(hover({ x: viewport.width - d, y: 150 }))).toBeCloseTo(speed(hover({ x: d, y: 150 })));
      expect(speed(hover({ x: 200, y: viewport.height - d }))).toBeCloseTo(speed(hover({ x: 200, y: d })));
    }
  });

  it('only hovers with a mouse', () => {
    for (const pointerType of ['touch', 'pen', '']) {
      expect(speed(hover({ x: 0, y: 150 }, { pointerType }))).toBe(0);
    }
  });

  it('does nothing when the view cannot pan', () => {
    expect(speed(hover({ x: 0, y: 0 }, { pannable: false }))).toBe(0);
    expect(speed(hover({ x: 0, y: 0 }, { pannable: false, dragging: true, pointerType: 'touch' }))).toBe(0);
  });

  it('ignores a hover point left outside the canvas', () => {
    expect(speed(hover({ x: -5, y: 150 }))).toBe(0);
    expect(speed(hover({ x: 200, y: viewport.height + 5 }))).toBe(0);
  });

  it('pans a drag in the band like a hover, and not in the interior', () => {
    const drag = (point: { x: number; y: number }) =>
      edgePanVelocity({ point, viewport, pointerType: 'touch', dragging: true, pannable: true });
    expect(speed(drag({ x: 200, y: 150 }))).toBe(0);
    expect(drag({ x: EDGE_PAN_BAND / 2, y: 150 })).toEqual(hover({ x: EDGE_PAN_BAND / 2, y: 150 }));
  });

  it('pans a drag past a corner diagonally at top speed', () => {
    const v = edgePanVelocity({ point: { x: -50, y: -500 }, viewport, pointerType: 'mouse', dragging: true, pannable: true });
    expect(v.x).toBeCloseTo(v.y);
    expect(speed(v)).toBeCloseTo(EDGE_PAN_SPEED);
  });

  it('keeps a drag panning at full speed past the edge, for any pointer', () => {
    for (const pointerType of ['mouse', 'touch', 'pen']) {
      const v = edgePanVelocity({ point: { x: -100, y: 150 }, viewport, pointerType, dragging: true, pannable: true });
      expect(v.x).toBeCloseTo(-EDGE_PAN_SPEED);
      expect(v.y).toBe(0);
    }
  });

  for (const flip of [false, true]) {
    it(`brings the map beyond the edge the mouse rests against into view, flip=${flip}`, () => {
      const nav = new MapNavigation(world, flip);
      nav.zoom = 2;
      const probe = screenToWorld(nav.camera(viewport), { x: 200, y: 150 });
      nav.pan(viewport, hover({ x: 0, y: 2 }), 0.1);
      const moved = worldToScreen(nav.camera(viewport), probe);
      expect(moved.x).toBeGreaterThan(200);
      expect(moved.y).toBeGreaterThan(150);
    });

    it(`moves the map at the same screen speed at any zoom, flip=${flip}`, () => {
      for (const zoom of [2, 4]) {
        const nav = new MapNavigation(world, flip);
        nav.zoom = zoom;
        const probe = screenToWorld(nav.camera(viewport), { x: 200, y: 150 });
        nav.pan(viewport, { x: 100, y: -50 }, 0.1);
        const moved = worldToScreen(nav.camera(viewport), probe);
        expect(moved.x).toBeCloseTo(190);
        expect(moved.y).toBeCloseTo(155);
      }
    });

    it(`stops at the map edge, flip=${flip}`, () => {
      const nav = new MapNavigation(world, flip);
      nav.zoom = 3;
      nav.pan(viewport, { x: -1e6, y: -1e6 }, 1);
      const cam = nav.camera(viewport);
      expect(cam.offsetX).toBeCloseTo(0);
      expect(cam.offsetY).toBeCloseTo(0);
      nav.pan(viewport, { x: -EDGE_PAN_SPEED, y: -EDGE_PAN_SPEED }, 1 / 60);
      expect(nav.camera(viewport).offsetX).toBeCloseTo(cam.offsetX);
      expect(nav.camera(viewport).offsetY).toBeCloseTo(cam.offsetY);
    });
  }

  it('stays still when the map and screen have the same aspect at full zoom-out', () => {
    const nav = new MapNavigation(viewport);
    const before = nav.camera(viewport);
    nav.pan(viewport, { x: EDGE_PAN_SPEED, y: EDGE_PAN_SPEED }, 1);
    expect(nav.camera(viewport)).toEqual(before);
  });

  it('stays put for a zero step', () => {
    const nav = new MapNavigation(world);
    nav.zoom = 2;
    const before = nav.camera(viewport);
    nav.pan(viewport, { x: EDGE_PAN_SPEED, y: 0 }, 0);
    nav.pan(viewport, { x: 0, y: 0 }, 1);
    expect(nav.camera(viewport).offsetX).toBeCloseTo(before.offsetX);
    expect(nav.camera(viewport).offsetY).toBeCloseTo(before.offsetY);
  });
});

describe('a map that always fills the screen', () => {
  const tall = { width: 300, height: 400 };
  /** The map's on-screen rectangle under `cam`. */
  const rect = (nav: MapNavigation, v = viewport) => {
    const cam = nav.camera(v);
    return { left: cam.offsetX, top: cam.offsetY, right: cam.offsetX + world.width * cam.scale, bottom: cam.offsetY + world.height * cam.scale };
  };
  const covers = (nav: MapNavigation, v = viewport) => {
    const r = rect(nav, v);
    expect(r.left).toBeLessThanOrEqual(1e-9);
    expect(r.top).toBeLessThanOrEqual(1e-9);
    expect(r.right).toBeGreaterThanOrEqual(v.width - 1e-9);
    expect(r.bottom).toBeGreaterThanOrEqual(v.height - 1e-9);
  };

  it('fills the screen at full zoom-out, edge to edge on the tighter axis, without stretching', () => {
    const nav = new MapNavigation(world);
    covers(nav);
    expect(nav.camera(viewport).scale).toBeCloseTo(3);
    const r = rect(nav);
    expect(r.bottom - r.top).toBeCloseTo(viewport.height);
  });

  it('never shows past the map edges, however far it is panned, pinched or zoomed out', () => {
    for (const flip of [false, true]) {
      const nav = new MapNavigation(world, flip);
      nav.pan(viewport, { x: 1e6, y: 1e6 }, 1);
      covers(nav);
      nav.pan(viewport, { x: -1e6, y: -1e6 }, 1);
      covers(nav);
      nav.transform(viewport, { x: 200, y: 150 }, { x: 900, y: -400 }, 0.2);
      covers(nav);
      expect(nav.zoom).toBe(1);
      nav.zoom = 4;
      nav.transform(viewport, { x: 0, y: 0 }, { x: 5000, y: 5000 });
      covers(nav);
      covers(nav, tall);
    }
  });

  it('reaches each map edge by panning at full zoom-out', () => {
    const nav = new MapNavigation(world);
    expect(nav.pannable(viewport)).toBe(true);
    nav.pan(viewport, { x: -1e6, y: 0 }, 1);
    expect(nav.panRoom(viewport)).toEqual({ left: false, right: true, up: false, down: false });
    expect(screenToWorld(nav.camera(viewport), { x: 0, y: 0 }).x).toBeCloseTo(0);
    nav.pan(viewport, { x: 1e6, y: 0 }, 1);
    expect(screenToWorld(nav.camera(viewport), { x: viewport.width, y: 0 }).x).toBeCloseTo(world.width);
  });
});

describe('desktop match camera', () => {
  for (const flip of [false, true]) {
    it(`reaches the far edge with a stationary mouse route at minimum zoom, flip=${flip}`, () => {
      const nav = new MapNavigation(world, flip);
      const point = { x: viewport.width, y: viewport.height / 2 };
      const start = screenToWorld(nav.camera(viewport), point);
      const velocity = edgePanVelocity({ point, viewport, pointerType: 'mouse', dragging: true, pannable: nav.pannable(viewport) });
      for (let frame = 0; frame < 60; frame++) nav.pan(viewport, velocity, 1 / 60);
      const end = screenToWorld(nav.camera(viewport), point);
      expect(end.x).not.toBeCloseTo(start.x);
      expect(end.x).toBeCloseTo(flip ? 0 : world.width);
      expect(end.y).toBeCloseTo(start.y);
    });
  }

  it('allows shake into the map but never past an edge', () => {
    const nav = new MapNavigation(world);
    for (const direction of [-1, 1]) {
      nav.pan(viewport, { x: direction * 1000, y: 0 }, 1);
      const steady = nav.camera(viewport);
      const outward = shakeCamera(steady, viewport, { x: -direction * 7, y: direction * 7 });
      expect(outward).toEqual(steady);
      const inward = shakeCamera(steady, viewport, { x: direction * 7, y: 0 });
      expect(inward.offsetX - steady.offsetX).toBeCloseTo(direction * 7);
    }
  });
});

describe('fling', () => {
  const coast = (fling: PanFling, seconds = 3) => {
    const total = { x: 0, y: 0 };
    for (let t = 0; t < seconds; t += 1 / 60) {
      const step = fling.step(1 / 60);
      total.x += step.x;
      total.y += step.y;
    }
    return total;
  };

  it('coasts on in the direction the finger moved, slowing to a stop', () => {
    const fling = new PanFling();
    for (let i = 0; i <= 6; i++) fling.track({ x: 100 + i * 10, y: 50 }, i / 60);
    fling.release(6 / 60);
    expect(fling.moving).toBe(true);
    const first = fling.step(1 / 60);
    const second = fling.step(1 / 60);
    expect(first.x).toBeGreaterThan(second.x);
    expect(first.x).toBeGreaterThan(0);
    expect(first.y).toBe(0);
    const total = coast(fling);
    expect(total.x).toBeGreaterThan(50);
    expect(total.x).toBeLessThan(400);
    expect(fling.moving).toBe(false);
  });

  it('does not coast after the finger came to rest before lifting', () => {
    const fling = new PanFling();
    for (let i = 0; i <= 6; i++) fling.track({ x: 100 + i * 10, y: 50 }, i / 60);
    fling.release(6 / 60 + 0.2);
    expect(fling.moving).toBe(false);
  });

  it('does not coast after a slow drag, or a stop', () => {
    const slow = new PanFling();
    slow.track({ x: 0, y: 0 }, 0);
    slow.track({ x: 1, y: 0 }, 0.05);
    slow.release(0.05);
    expect(slow.moving).toBe(false);
    const stopped = new PanFling();
    stopped.track({ x: 0, y: 0 }, 0);
    stopped.track({ x: 30, y: 0 }, 0.05);
    stopped.release(0.05);
    expect(stopped.moving).toBe(true);
    stopped.stop();
    expect(stopped.moving).toBe(false);
  });

  it('stops along an axis on request', () => {
    const fling = new PanFling();
    fling.track({ x: 0, y: 0 }, 0);
    fling.track({ x: 30, y: 30 }, 0.05);
    fling.release(0.05);
    fling.stopAxis('x');
    const step = fling.step(1 / 60);
    expect(step.x).toBe(0);
    expect(step.y).toBeGreaterThan(0);
  });
});
