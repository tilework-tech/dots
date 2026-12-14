import { describe, expect, it } from 'vitest';
import { fitCamera, screenToWorld, worldLengthToScreen, worldToScreen } from './camera';

describe('fitCamera world-to-screen fit', () => {
  it('fits a wide world to the full viewport width and letterboxes it vertically', () => {
    const cam = fitCamera({ width: 200, height: 48 }, { width: 800, height: 800 });

    // Width is the limiting axis (200 * 4 = 800), so scale is 4.
    expect(cam.scale).toBeCloseTo(4, 10);

    const topLeft = worldToScreen(cam, { x: 0, y: 0 });
    const bottomRight = worldToScreen(cam, { x: 200, y: 48 });

    // Spans the full width, centered as a vertical band (letterbox bars top/bottom).
    expect(topLeft.x).toBeCloseTo(0, 10);
    expect(bottomRight.x).toBeCloseTo(800, 10);
    expect(topLeft.y).toBeCloseTo(304, 10);
    expect(bottomRight.y).toBeCloseTo(496, 10);
  });

  it('pillarboxes a world that is relatively taller than the viewport', () => {
    const cam = fitCamera({ width: 100, height: 100 }, { width: 800, height: 400 });

    // Height limits (100 * 4 = 400), so horizontal bars appear (pillarbox).
    expect(cam.scale).toBeCloseTo(4, 10);
    const topLeft = worldToScreen(cam, { x: 0, y: 0 });
    expect(topLeft.x).toBeCloseTo(200, 10);
    expect(topLeft.y).toBeCloseTo(0, 10);
  });

  it('maps the world center to the viewport center for any fit', () => {
    const cam = fitCamera({ width: 200, height: 48 }, { width: 800, height: 800 });

    const center = worldToScreen(cam, { x: 100, y: 24 });

    expect(center.x).toBeCloseTo(400, 10);
    expect(center.y).toBeCloseTo(400, 10);
  });

  it('preserves aspect ratio (equal scale on both axes)', () => {
    const cam = fitCamera({ width: 100, height: 100 }, { width: 800, height: 400 });

    const origin = worldToScreen(cam, { x: 0, y: 0 });
    const right = worldToScreen(cam, { x: 10, y: 0 });
    const down = worldToScreen(cam, { x: 0, y: 10 });

    expect(right.x - origin.x).toBeCloseTo(down.y - origin.y, 10);
  });

  it('scales a length by the fit scale with no offset applied', () => {
    const cam = fitCamera({ width: 200, height: 48 }, { width: 800, height: 800 });

    expect(worldLengthToScreen(cam, 10)).toBeCloseTo(40, 10);
    expect(worldLengthToScreen(cam, 0)).toBeCloseTo(0, 10);
  });

  it('insets the fit by a padding and keeps it centered', () => {
    const cam = fitCamera({ width: 200, height: 48 }, { width: 800, height: 800 }, 50);

    // Available width is 700, so scale is 700 / 200 = 3.5, left edge at the padding.
    expect(cam.scale).toBeCloseTo(3.5, 10);
    expect(worldToScreen(cam, { x: 0, y: 0 }).x).toBeCloseTo(50, 10);
  });

  it('never produces a negative scale for a viewport too small for the padding', () => {
    const cam = fitCamera({ width: 200, height: 48 }, { width: 10, height: 10 }, 16);

    // A degenerate viewport must not yield a negative scale, which would make
    // shape radii negative (canvas throws on those) instead of just vanishing.
    expect(cam.scale).toBeGreaterThanOrEqual(0);
    expect(worldLengthToScreen(cam, 6)).toBeGreaterThanOrEqual(0);
  });
});

describe('screenToWorld inverse projection', () => {
  it('recovers the original world point after a round trip through the screen', () => {
    const cam = fitCamera({ width: 200, height: 48 }, { width: 800, height: 800 }, 16);

    // Project several world points to the screen and back; each must return.
    for (const p of [
      { x: 0, y: 0 },
      { x: 200, y: 48 },
      { x: 100, y: 24 },
      { x: 37.5, y: 11.25 },
    ]) {
      const back = screenToWorld(cam, worldToScreen(cam, p));
      expect(back.x).toBeCloseTo(p.x, 10);
      expect(back.y).toBeCloseTo(p.y, 10);
    }
  });

  it('returns a finite point for a degenerate zero-scale viewport', () => {
    // A viewport too small for the padding collapses the fit (scale 0); the
    // inverse is undefined there but must stay finite (no NaN/Infinity) so a
    // stray pointer event on a not-yet-sized canvas cannot poison sim state.
    const cam = fitCamera({ width: 200, height: 48 }, { width: 10, height: 10 }, 16);

    const world = screenToWorld(cam, { x: 5, y: 5 });

    expect(Number.isFinite(world.x)).toBe(true);
    expect(Number.isFinite(world.y)).toBe(true);
  });
});

describe('flipped 180° view (per-team camera orientation)', () => {
  const world = { width: 200, height: 100 };
  const viewport = { width: 800, height: 400 };

  it('projects a world corner to the diagonally opposite screen position of the unflipped view', () => {
    const plain = fitCamera(world, viewport);
    const flipped = fitCamera(world, viewport, 0, true);

    // The origin corner (team A's base end) under a flipped camera lands exactly
    // where the opposite corner (team B's base end) sits under the unflipped one —
    // the behavioural definition of the half-turn view (each player sees their own
    // base where the other player sees the enemy's).
    const flippedOrigin = worldToScreen(flipped, { x: 0, y: 0 });
    const plainFarCorner = worldToScreen(plain, { x: world.width, y: world.height });
    expect(flippedOrigin.x).toBeCloseTo(plainFarCorner.x, 10);
    expect(flippedOrigin.y).toBeCloseTo(plainFarCorner.y, 10);

    // ...and it is genuinely reoriented, not the unflipped projection of the corner.
    const plainOrigin = worldToScreen(plain, { x: 0, y: 0 });
    expect(flippedOrigin.x).not.toBeCloseTo(plainOrigin.x, 5);
    expect(flippedOrigin.y).not.toBeCloseTo(plainOrigin.y, 5);
  });

  it('uses the same fit — the world center is fixed and lengths (radii) are unchanged and positive', () => {
    const plain = fitCamera(world, viewport, 16);
    const flipped = fitCamera(world, viewport, 16, true);

    // A reflection through the world center maps the world rectangle onto itself,
    // so the fit is unchanged: the center projects identically and world lengths
    // scale identically — radii stay positive (the flip never negates the scale).
    const center = { x: world.width / 2, y: world.height / 2 };
    expect(worldToScreen(flipped, center)).toEqual(worldToScreen(plain, center));
    expect(worldLengthToScreen(flipped, 10)).toBeCloseTo(worldLengthToScreen(plain, 10), 10);
    expect(worldLengthToScreen(flipped, 10)).toBeGreaterThan(0);
  });

  it('round-trips screen<->world under the flip so a tap lands under the finger', () => {
    const flipped = fitCamera(world, viewport, 16, true);

    for (const p of [
      { x: 0, y: 0 },
      { x: 200, y: 100 },
      { x: 100, y: 50 },
      { x: 37.5, y: 11.25 },
    ]) {
      const back = screenToWorld(flipped, worldToScreen(flipped, p));
      expect(back.x).toBeCloseTo(p.x, 10);
      expect(back.y).toBeCloseTo(p.y, 10);
    }
  });

  it('reads a shared screen pixel as the point-reflected world location of the unflipped view', () => {
    const plain = fitCamera(world, viewport, 16);
    const flipped = fitCamera(world, viewport, 16, true);

    // The same physical screen pixel the unflipped camera reads as world `p` is
    // read by the flipped camera as `p` reflected through the world center — the
    // property that keeps each player's tap on their own perceived position while
    // render and pointer-inverse share one camera.
    const p = { x: 60, y: 25 };
    const sharedPixel = worldToScreen(plain, p);
    const seen = screenToWorld(flipped, sharedPixel);
    expect(seen.x).toBeCloseTo(world.width - p.x, 10);
    expect(seen.y).toBeCloseTo(world.height - p.y, 10);
  });
});
